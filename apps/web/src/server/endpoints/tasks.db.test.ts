import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { fulfilled, raceN } from "@/test/race";
import { dbAvailable } from "@/test/db-harness";
import { setTransport, type RealtimeTransport } from "@/server/realtime";
import { buildWorld, type World } from "./__suites__/harness";
import { create as createBoard } from "./boards";
import { create, move, snapshot, update } from "./tasks";

describe.skipIf(!dbAvailable)("task endpoints", () => {
  let w: World;
  const published: [string, number][] = [];
  beforeAll(async () => {
    w = await buildWorld();
    const transport: RealtimeTransport = {
      publish: (boardId, seq) => void published.push([boardId, seq]),
      subscribe: () => () => {},
    } as RealtimeTransport;
    setTransport(transport);
  }, 120_000);
  afterAll(async () => {
    setTransport(undefined);
    await w.close();
  });
  beforeEach(async () => {
    published.length = 0;
    await w.reset();
  });

  const counts = async (boardId: string) => {
    const r = await w.db.owner.db.execute<{ e: number; a: number }>(sql`
      select (select count(*) from board_events where board_id = ${boardId})::int as e,
             (select count(*) from audit_events where board_id = ${boardId})::int as a`);
    return r.rows[0]!;
  };
  const lastSeq = async (boardId: string) =>
    Number(
      (
        await w.db.owner.db.execute<{ s: number }>(
          sql`select last_seq as s from boards where id = ${boardId}`,
        )
      ).rows[0]!.s,
    );

  it("create writes task, event, audit in one transaction and publishes after commit", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const before = await counts(w.a.board.id);
    const res = await create.run(ctx, {
      boardId: w.a.board.id,
      columnId: w.a.columns[0]!.id,
      mutationId: w.id(),
      title: "Ship it",
      assigneeId: w.a.users.admin.id,
    });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.events).toHaveLength(1);
    expect(res.data.events[0]).toMatchObject({ seq: 2, type: "task.created" });
    expect(res.data.task.version).toBe(1);
    const after = await counts(w.a.board.id);
    expect(after).toEqual({ e: before.e + 1, a: before.a + 1 });
    expect(published).toEqual([[w.a.board.id, 2]]);
    const num = await w.db.owner.db.execute<{ number: number }>(
      sql`select number from tasks where id = ${res.data.task.id}`,
    );
    expect(num.rows[0]?.number).toBe(3); // the world seeds numbers 1 and 2
  });

  it("a failed mutation publishes nothing and writes nothing", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const before = await counts(w.a.board.id);
    const res = await create.run(ctx, {
      boardId: w.a.board.id,
      columnId: w.a.columns[0]!.id,
      mutationId: w.id(),
      title: "x",
      assigneeId: w.b.users.owner.id, // not a member of organization a
    });
    expect(res).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await counts(w.a.board.id)).toEqual(before);
    expect(published).toEqual([]);
  });

  it("a stale expectedVersion returns stale, writes nothing and consumes no seq", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const before = await counts(w.a.board.id);
    const seq = await lastSeq(w.a.board.id);
    const res = await update.run(ctx, {
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      mutationId: w.id(),
      expectedVersion: 7,
      title: "late",
    });
    expect(res).toMatchObject({ ok: false, error: { code: "stale" } });
    const moved = await move.run(ctx, {
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      mutationId: w.id(),
      expectedVersion: 7,
      toColumnId: w.a.columns[1]!.id,
    });
    expect(moved).toMatchObject({ ok: false, error: { code: "stale" } });
    expect(await counts(w.a.board.id)).toEqual(before);
    expect(await lastSeq(w.a.board.id)).toBe(seq);
  });

  it("the same mutationId twice yields one event and the same result", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const input = {
      boardId: w.a.board.id,
      columnId: w.a.columns[0]!.id,
      mutationId: w.id(),
      title: "Once",
    };
    const first = await create.run(ctx, input);
    const second = await create.run(ctx, input);
    expect(second).toEqual(first);
    const n = await w.db.owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from tasks where title = 'Once' and board_id = ${w.a.board.id}`,
    );
    expect(n.rows[0]?.n).toBe(1);

    const upd = {
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      priority: "high" as const,
    };
    const u1 = await update.run(ctx, upd);
    const u2 = await update.run(ctx, upd); // version is now 2, but the mutation is a replay
    expect(u2).toEqual(u1);
  });

  it("update bumps the version and carries the changed fields", async () => {
    const ctx = await w.ctxOf(w.a.users.admin);
    const res = await update.run(ctx, {
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      title: "Renamed",
      dueDate: "2026-12-01",
    });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.task.version).toBe(2);
    expect(res.data.events[0]).toMatchObject({
      type: "task.updated",
      payload: { taskId: w.a.tasks[0]!.id, version: 2, title: "Renamed", dueDate: "2026-12-01" },
    });
  });

  it("move positions between neighbours, and a done column sets completed_at", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const [t1, t2] = w.a.tasks;
    // Both tasks are in column 0 at positions a0, a1; move t1 below t2.
    const r1 = await move.run(ctx, {
      boardId: w.a.board.id,
      taskId: t1!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      toColumnId: w.a.columns[0]!.id,
      afterId: t2!.id,
    });
    if (!r1.ok) throw new Error(r1.error.message);
    const snap = await snapshot.run(ctx, { boardId: w.a.board.id });
    if (!snap.ok) throw new Error(snap.error.message);
    const col0 = snap.data.tasks.filter((t) => t.columnId === w.a.columns[0]!.id);
    expect(col0.map((t) => t.id)).toEqual([t2!.id, t1!.id]);

    // Column 1 is the done column in the world.
    const r2 = await move.run(ctx, {
      boardId: w.a.board.id,
      taskId: t1!.id,
      mutationId: w.id(),
      expectedVersion: 2,
      toColumnId: w.a.columns[1]!.id,
    });
    if (!r2.ok) throw new Error(r2.error.message);
    const done = await w.db.owner.db.execute<{ completed_at: Date | null }>(
      sql`select completed_at from tasks where id = ${t1!.id}`,
    );
    expect(done.rows[0]?.completed_at).not.toBeNull();
    // And back out clears it.
    await move.run(ctx, {
      boardId: w.a.board.id,
      taskId: t1!.id,
      mutationId: w.id(),
      expectedVersion: 3,
      toColumnId: w.a.columns[0]!.id,
    });
    const reopened = await w.db.owner.db.execute<{ completed_at: Date | null }>(
      sql`select completed_at from tasks where id = ${t1!.id}`,
    );
    expect(reopened.rows[0]?.completed_at).toBeNull();
  });

  it("move rejects neighbours from another column and a foreign column", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const [t1, t2] = w.a.tasks;
    const bad = await move.run(ctx, {
      boardId: w.a.board.id,
      taskId: t1!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      toColumnId: w.a.columns[1]!.id,
      afterId: t2!.id, // t2 lives in column 0
    });
    expect(bad).toMatchObject({ ok: false, error: { code: "not_found" } });
    const foreign = await move.run(ctx, {
      boardId: w.a.board.id,
      taskId: t1!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      toColumnId: w.b.columns[0]!.id,
    });
    expect(foreign).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("concurrent moves between the same two neighbours get distinct positions between them", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const boardId = w.a.board.id;
    const [from, to] = w.a.columns;
    const add = async (columnId: string, title: string) => {
      const r = await create.run(ctx, { boardId, columnId, mutationId: w.id(), title });
      if (!r.ok) throw new Error(r.error.message);
      return r.data.task.id;
    };
    const top = await add(to!.id, "top");
    const bottom = await add(to!.id, "bottom");
    const movers: string[] = [];
    for (let i = 0; i < 5; i++) movers.push(await add(from!.id, `mover ${i}`));

    // Every client still sees `top` directly above `bottom`.
    const results = fulfilled(
      await raceN(movers.length, (i) =>
        move.run(ctx, {
          boardId,
          taskId: movers[i]!,
          mutationId: w.id(),
          expectedVersion: 1,
          toColumnId: to!.id,
          afterId: top,
          beforeId: bottom,
        }),
      ),
    );
    expect(results.map((r) => r.ok)).toEqual(movers.map(() => true));
    const snap = await snapshot.run(ctx, { boardId });
    if (!snap.ok) throw new Error(snap.error.message);
    const column = snap.data.tasks.filter((t) => t.columnId === to!.id);
    expect(new Set(column.map((t) => t.position)).size).toBe(7);
    expect([column[0]!.id, column.at(-1)!.id]).toEqual([top, bottom]);
  });

  it("a card can be placed next to two cards that already share a position", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const boardId = w.a.board.id;
    const columnId = w.a.columns[0]!.id;
    const made = await create.run(ctx, { boardId, columnId, mutationId: w.id(), title: "mover" });
    if (!made.ok) throw new Error(made.error.message);
    await w.db.owner.db.execute(
      sql`update tasks set position = 'a0' where id in (${w.a.tasks[0]!.id}, ${w.a.tasks[1]!.id})`,
    );
    const moveTo = (expectedVersion: number, where: object) =>
      move.run(ctx, {
        boardId,
        taskId: made.data.task.id,
        mutationId: w.id(),
        expectedVersion,
        toColumnId: columnId,
        ...where,
      });
    for (const [i, t] of w.a.tasks.entries()) {
      expect(await moveTo(1 + 2 * i, { afterId: t.id })).toMatchObject({ ok: true });
      expect(await moveTo(2 + 2 * i, { beforeId: t.id })).toMatchObject({ ok: true });
    }
  });

  it("a viewer is forbidden to mutate and may read the snapshot", async () => {
    const ctx = await w.ctxOf(w.a.users.viewer);
    const res = await create.run(ctx, {
      boardId: w.a.board.id,
      columnId: w.a.columns[0]!.id,
      mutationId: w.id(),
      title: "nope",
    });
    expect(res).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect((await snapshot.run(ctx, { boardId: w.a.board.id })).ok).toBe(true);
  });

  it("enforces title and description length limits", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const base = { boardId: w.a.board.id, columnId: w.a.columns[0]!.id };
    const long = (n: number) => "x".repeat(n);
    expect(await create.run(ctx, { ...base, mutationId: w.id(), title: long(201) })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(
      await create.run(ctx, { ...base, mutationId: w.id(), title: "ok", description: long(5001) }),
    ).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(
      (
        await create.run(ctx, {
          ...base,
          mutationId: w.id(),
          title: long(200),
          description: long(5000),
        })
      ).ok,
    ).toBe(true);
  });

  it("50 concurrent creates on one board produce seq 2..51 with no gap or duplicate", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const startSeq = await lastSeq(w.a.board.id);
    const results = fulfilled(
      await raceN(50, (i) =>
        create.run(ctx, {
          boardId: w.a.board.id,
          columnId: w.a.columns[0]!.id,
          mutationId: w.id(),
          title: `Race ${i}`,
        }),
      ),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    const rows = await w.db.owner.db.execute<{ seq: number; n: number }>(
      sql`select e.seq, t.number as n from board_events e join tasks t on t.id = e.task_id
          where e.board_id = ${w.a.board.id} and e.seq > ${startSeq} order by e.seq`,
    );
    expect(rows.rows.map((r) => Number(r.seq))).toEqual(
      Array.from({ length: 50 }, (_, i) => startSeq + 1 + i),
    );
    const nums = rows.rows.map((r) => Number(r.n));
    expect(new Set(nums).size).toBe(50);
  }, 60_000);

  it("a task on a fresh board gets number 1, 2, ... and boards.create's columns accept it", async () => {
    const owner = await w.ctxOf(w.a.users.owner);
    const b = await createBoard.run(owner, { name: "Fresh" });
    if (!b.ok) throw new Error(b.error.message);
    const snap = await snapshot.run(owner, { boardId: b.data.id });
    if (!snap.ok) throw new Error(snap.error.message);
    expect(snap.data.lastSeq).toBe(0);
    const col = snap.data.columns[0]!.id;
    const numbers: number[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await create.run(owner, {
        boardId: b.data.id,
        columnId: col,
        mutationId: w.id(),
        title: `t${i}`,
      });
      if (!r.ok) throw new Error(r.error.message);
      const ev = r.data.events[0]!;
      numbers.push((ev.payload as { number: number }).number);
    }
    expect(numbers).toEqual([1, 2, 3]);
  });

  it("snapshot returns board, columns, tasks and lastSeq; a foreign board is not_found", async () => {
    const res = await snapshot.run(await w.ctxOf(w.a.users.member), { boardId: w.a.board.id });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.board.id).toBe(w.a.board.id);
    expect(res.data.columns).toHaveLength(w.a.columns.length);
    expect(res.data.tasks).toHaveLength(w.a.tasks.length);
    expect(res.data.lastSeq).toBe(1);
    const foreign = await snapshot.run(await w.ctxOf(w.b.users.owner), { boardId: w.a.board.id });
    expect(foreign).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

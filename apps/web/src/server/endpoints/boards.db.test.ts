import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { dbAvailable } from "@/test/db-harness";
import { fulfilled, raceN } from "@/test/race";
import { buildWorld, type World } from "./__suites__/harness";
import { archive, create, list, rename } from "./boards";

describe.skipIf(!dbAvailable)("boards endpoints", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await w.close();
  });
  beforeEach(async () => {
    await w.reset();
  });

  it("create makes four default columns, the last one done, plus an audit row", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const res = await create.run(ctx, { name: "  Roadmap " });
    if (!res.ok) throw new Error(res.error.message);
    const cols = await w.db.owner.db.execute<{ name: string; is_done: boolean }>(
      sql`select name, is_done from board_columns where board_id = ${res.data.id} order by position collate "C"`,
    );
    expect(cols.rows.map((r) => r.name)).toEqual(["Backlog", "In progress", "Review", "Done"]);
    expect(cols.rows.map((r) => r.is_done)).toEqual([false, false, false, true]);
    const audit = await w.db.owner.db.execute<{ action: string }>(
      sql`select action from audit_events where target_id = ${res.data.id}`,
    );
    expect(audit.rows.map((r) => r.action)).toEqual(["board.created"]);
  });

  it("20 concurrent creates at one below the limit: exactly 1 succeeds", async () => {
    const ctx = await w.ctxOf(w.a.users.owner);
    const limit = PLAN_LIMITS.free.boards;
    expect(limit).toBeGreaterThan(1);
    // The world has one board; fill up to limit - 1.
    for (let i = 1; i < limit - 1; i++) {
      expect((await create.run(ctx, { name: `Filler ${i}` })).ok).toBe(true);
    }
    const results = fulfilled(await raceN(20, (i) => create.run(ctx, { name: `Racer ${i}` })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(
      results.filter((r) => !r.ok && r.error.code === "limit_reached"),
    ).toHaveLength(19);
    const n = await w.db.owner.db.execute<{ n: number }>(
      sql`select count(*)::int as n from boards where organization_id = ${w.a.id} and archived_at is null`,
    );
    expect(n.rows[0]?.n).toBe(limit);
  }, 60_000);

  it("archived boards do not count toward the limit", async () => {
    const ctx = await w.ctxOf(w.a.users.owner);
    const limit = PLAN_LIMITS.free.boards;
    for (let i = 1; i < limit; i++) await create.run(ctx, { name: `Filler ${i}` });
    expect(await create.run(ctx, { name: "Over" })).toMatchObject({
      ok: false,
      error: { code: "limit_reached" },
    });
    expect((await archive.run(ctx, { boardId: w.a.board.id })).ok).toBe(true);
    expect((await create.run(ctx, { name: "Fits again" })).ok).toBe(true);
  }, 30_000);

  it("list returns task counts and usage; archived boards are hidden", async () => {
    const ctx = await w.ctxOf(w.a.users.viewer);
    const res = await list.run(ctx, {});
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.usage).toEqual({ used: 1, limit: PLAN_LIMITS.free.boards, plan: "free" });
    expect(res.data.boards).toHaveLength(1);
    expect(res.data.boards[0]).toMatchObject({ id: w.a.board.id, taskCount: w.a.tasks.length });
  });

  it("rename writes a board.renamed event and audit; archive writes audit", async () => {
    const ctx = await w.ctxOf(w.a.users.admin);
    const r = await rename.run(ctx, { boardId: w.a.board.id, name: "New name" });
    expect(r).toMatchObject({ ok: true, data: { name: "New name" } });
    const ev = await w.db.owner.db.execute<{ seq: number; type: string }>(
      sql`select seq::int as seq, type from board_events where board_id = ${w.a.board.id} order by seq desc limit 1`,
    );
    expect(ev.rows[0]).toMatchObject({ seq: 2, type: "board.renamed" });
    expect((await archive.run(ctx, { boardId: w.a.board.id })).ok).toBe(true);
    const audit = await w.db.owner.db.execute<{ action: string }>(
      sql`select action from audit_events where board_id = ${w.a.board.id} order by created_at`,
    );
    expect(audit.rows.map((x) => x.action)).toEqual(["board.renamed", "board.archived"]);
    expect(await rename.run(ctx, { boardId: w.a.board.id, name: "x" })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("a foreign board id is not_found for rename and archive", async () => {
    const ctx = await w.ctxOf(w.b.users.owner);
    for (const res of [
      await rename.run(ctx, { boardId: w.a.board.id, name: "Hijack" }),
      await archive.run(ctx, { boardId: w.a.board.id }),
    ]) {
      expect(res).toMatchObject({ ok: false, error: { code: "not_found" } });
    }
  });
});

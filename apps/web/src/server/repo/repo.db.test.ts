import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auditEvents, subscriptions } from "@/db/schema/tenant";
import type { OrgTx, Tx } from "@/db/tx";
import { NotFound } from "@/server/kit/errors";
import { enterOrg, systemOrgContext } from "@/server/kit/system-context";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { dbAvailable } from "@/test/db-harness";
import { listAuditPage, listBoardAudit } from "./audit";
import { countActiveBoards, listActiveBoards, organizationPlan } from "./boards";
import { boardHead, readEventsAfter } from "./events";
import { loadSummaryInput, SUMMARY_MAX_TASKS } from "./summary";
import {
  columnPositions,
  getColumn,
  getTask,
  isOrgMember,
  maxTaskNumber,
  toBoardEvent,
} from "./tasks";

describe("toBoardEvent", () => {
  const base = {
    seq: 3,
    type: "board.renamed",
    payload: { name: "Roadmap" },
    mutationId: null,
  };

  it("accepts a driver timestamp string and maps a missing actor to the system actor", () => {
    const ev = toBoardEvent({ ...base, actorId: null, createdAt: "2026-11-29T10:00:00.000Z" });
    expect(ev).toMatchObject({ seq: 3, actorId: "system", at: "2026-11-29T10:00:00.000Z" });
  });

  it("serializes a Date to ISO and keeps a real actor", () => {
    const ev = toBoardEvent({
      ...base,
      actorId: "user-1",
      createdAt: new Date("2026-11-29T10:00:00.000Z"),
    });
    expect(ev).toMatchObject({ actorId: "user-1", at: "2026-11-29T10:00:00.000Z" });
  });

  it("fails loudly on a persisted row that is not a valid event", () => {
    expect(() =>
      toBoardEvent({ ...base, type: "not.an.event", actorId: "u", createdAt: new Date() }),
    ).toThrow();
  });
});

describe.skipIf(!dbAvailable)("tenant-scoped repository against Postgres", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await w.close();
  });

  /** Runs `fn` as the app role (RLS on) inside the organization `orgId`. */
  const asOrg = <T>(orgId: string, fn: (tx: OrgTx) => Promise<T>): Promise<T> =>
    w.db.app.db.transaction(async (tx) => fn(await enterOrg(tx as Tx, systemOrgContext(orgId))));

  describe("boards", () => {
    it("lists and counts only the organization's active boards", async () => {
      const boards = await asOrg(w.a.id, (tx) => listActiveBoards(tx, w.a.id));
      expect(boards.map((b) => b.id)).toEqual([w.a.board.id]);
      expect(await asOrg(w.a.id, (tx) => countActiveBoards(tx, w.a.id))).toBe(1);
    });

    it("asking for another organization's rows through this scope returns nothing", async () => {
      expect(await asOrg(w.a.id, (tx) => listActiveBoards(tx, w.b.id))).toEqual([]);
      expect(await asOrg(w.a.id, (tx) => countActiveBoards(tx, w.b.id))).toBe(0);
    });

    it("reads the plan, and treats an organization without a subscription row as free", async () => {
      expect(await asOrg(w.a.id, (tx) => organizationPlan(tx, w.a.id))).toBe("free");
      const owner = w.db.owner.db;
      await owner
        .update(subscriptions)
        .set({ plan: "pro" })
        .where(eq(subscriptions.organizationId, w.a.id));
      await owner.delete(subscriptions).where(eq(subscriptions.organizationId, w.b.id));
      try {
        expect(await asOrg(w.a.id, (tx) => organizationPlan(tx, w.a.id))).toBe("pro");
        expect(await asOrg(w.b.id, (tx) => organizationPlan(tx, w.b.id))).toBe("free");
      } finally {
        await w.reset();
      }
    });
  });

  describe("events", () => {
    it("boardHead is the head sequence, and null for a board of another organization", async () => {
      expect(await asOrg(w.a.id, (tx) => boardHead(tx, w.a.id, w.a.board.id))).toBe(1);
      expect(await asOrg(w.a.id, (tx) => boardHead(tx, w.a.id, w.b.board.id))).toBeNull();
      expect(await asOrg(w.a.id, (tx) => boardHead(tx, w.a.id, randomUUID()))).toBeNull();
    });

    it("readEventsAfter returns only newer events, in order, with ISO timestamps", async () => {
      const all = await asOrg(w.a.id, (tx) => readEventsAfter(tx, w.a.id, w.a.board.id, 0, 10));
      expect(all.map((e) => e.seq)).toEqual([1]);
      expect(new Date(all[0]!.createdAt).toISOString()).toBe(all[0]!.createdAt);
      const after = await asOrg(w.a.id, (tx) => readEventsAfter(tx, w.a.id, w.a.board.id, 1, 10));
      expect(after).toEqual([]);
      const foreign = await asOrg(w.a.id, (tx) => readEventsAfter(tx, w.a.id, w.b.board.id, 0, 10));
      expect(foreign).toEqual([]);
    });
  });

  describe("tasks", () => {
    it("getTask and getColumn return the row, and NotFound for a foreign or unknown id", async () => {
      const task = await asOrg(w.a.id, (tx) => getTask(tx, w.a.id, w.a.board.id, w.a.tasks[0]!.id));
      expect(task.number).toBe(1);
      const col = await asOrg(w.a.id, (tx) =>
        getColumn(tx, w.a.id, w.a.board.id, w.a.columns[0]!.id),
      );
      expect(col.boardId).toBe(w.a.board.id);

      await expect(
        asOrg(w.a.id, (tx) => getTask(tx, w.a.id, w.a.board.id, w.b.tasks[0]!.id)),
      ).rejects.toBeInstanceOf(NotFound);
      await expect(
        asOrg(w.a.id, (tx) => getTask(tx, w.b.id, w.b.board.id, w.b.tasks[0]!.id)),
      ).rejects.toBeInstanceOf(NotFound);
      await expect(
        asOrg(w.a.id, (tx) => getColumn(tx, w.a.id, w.a.board.id, w.b.columns[0]!.id)),
      ).rejects.toBeInstanceOf(NotFound);
      await expect(
        asOrg(w.a.id, (tx) => getColumn(tx, w.a.id, w.a.board.id, randomUUID())),
      ).rejects.toBeInstanceOf(NotFound);
    });

    it("isOrgMember is true for a member and false for a user of another organization", async () => {
      expect(await asOrg(w.a.id, (tx) => isOrgMember(tx, w.a.id, w.a.users.viewer.id))).toBe(true);
      expect(await asOrg(w.a.id, (tx) => isOrgMember(tx, w.a.id, w.b.users.viewer.id))).toBe(false);
    });

    it("maxTaskNumber is the highest number, and 0 for a board without tasks", async () => {
      expect(await asOrg(w.a.id, (tx) => maxTaskNumber(tx, w.a.id, w.a.board.id))).toBe(2);
      expect(await asOrg(w.a.id, (tx) => maxTaskNumber(tx, w.a.id, randomUUID()))).toBe(0);
    });

    it("columnPositions lists a column in order and can leave one task out", async () => {
      const col = w.a.columns[0]!.id;
      const all = await asOrg(w.a.id, (tx) => columnPositions(tx, w.a.id, w.a.board.id, col));
      expect(all.map((t) => t.id)).toEqual(w.a.tasks.map((t) => t.id));
      const rest = await asOrg(w.a.id, (tx) =>
        columnPositions(tx, w.a.id, w.a.board.id, col, w.a.tasks[0]!.id),
      );
      expect(rest.map((t) => t.id)).toEqual([w.a.tasks[1]!.id]);
    });
  });

  describe("audit", () => {
    it("pages newest first with a cursor and never shows another organization's rows", async () => {
      const page = await asOrg(w.a.id, (tx) => listAuditPage(tx, w.a.id, null, 10));
      expect(page.rows.map((r) => r.id)).toEqual([w.a.auditEvent.id]);
      expect(page.next).toBeNull();
      expect(page.rows[0]).not.toHaveProperty("cursorTs");

      const none = await asOrg(w.a.id, (tx) =>
        listAuditPage(tx, w.a.id, { ts: "2000-01-01T00:00:00.000Z", id: randomUUID() }, 10),
      );
      expect(none.rows).toEqual([]);

      const foreign = await asOrg(w.a.id, (tx) => listAuditPage(tx, w.b.id, null, 10));
      expect(foreign.rows.map((r) => r.id)).not.toContain(w.a.auditEvent.id);
      expect(foreign.rows).toEqual([]);
    });

    it("listBoardAudit only returns rows that name the board", async () => {
      expect(await asOrg(w.a.id, (tx) => listBoardAudit(tx, w.a.id, randomUUID(), 5))).toEqual([]);
      const owner = w.db.owner.db;
      const forBoard = randomUUID();
      const forNoBoard = randomUUID();
      const row = (id: string, boardId: string | null) => ({
        id,
        organizationId: w.a.id,
        actorType: "user",
        actorId: w.a.users.owner.id,
        action: "task.create",
        targetType: "task",
        boardId,
        summary: {},
      });
      await owner.insert(auditEvents).values([row(forBoard, w.a.board.id), row(forNoBoard, null)]);
      try {
        const own = await asOrg(w.a.id, (tx) => listBoardAudit(tx, w.a.id, w.a.board.id, 5));
        expect(own.length).toBeGreaterThan(0);
        expect(own.map((r) => r.id)).toContain(forBoard);
        expect(own.map((r) => r.id)).not.toContain(forNoBoard);
        expect(own.every((r) => r.boardId === w.a.board.id)).toBe(true);
        // The same board ID seen through the other organization's scope yields nothing.
        expect(await asOrg(w.b.id, (tx) => listBoardAudit(tx, w.b.id, w.a.board.id, 5))).toEqual(
          [],
        );
      } finally {
        await w.reset();
      }
    });
  });

  describe("summary", () => {
    it("is NotFound for a board of another organization", async () => {
      await expect(
        asOrg(w.a.id, (tx) => loadSummaryInput(tx, w.a.id, w.b.board.id)),
      ).rejects.toBeInstanceOf(NotFound);
    });

    it("counts a quiet board as zeros instead of failing", async () => {
      const far = new Date("2031-01-01T00:00:00Z");
      const s = await asOrg(w.a.id, (tx) => loadSummaryInput(tx, w.a.id, w.a.board.id, far));
      expect(s.counts.created).toBe(0);
      expect(s.counts.completed).toBe(0);
      expect(s.events).toEqual([]);
      expect(s.truncated).toBe(false);
    });

    it("past the task limit, shows this week's tasks and open ones first and says it was cut", async () => {
      try {
        await w.db.owner.db.execute(sql`insert into tasks
          (id, organization_id, board_id, column_id, number, title, position, created_by, created_at, completed_at)
          select 'old-' || g, ${w.a.id}, ${w.a.board.id}, ${w.a.columns[0]!.id}, 100 + g, 'Old ' || g, 'b',
            ${w.a.users.owner.id}, now() - interval '60 days',
            case when g <= 50 then now() - interval '30 days' end
          from generate_series(1, 210) g`);
        await w.db.owner.db.execute(sql`insert into tasks
          (id, organization_id, board_id, column_id, number, title, position, created_by)
          select 'new-' || g, ${w.a.id}, ${w.a.board.id}, ${w.a.columns[0]!.id}, 1000 + g, 'New ' || g, 'c',
            ${w.a.users.owner.id}
          from generate_series(1, 3) g`);
        await w.db.owner.db.execute(sql`insert into board_events
          (id, organization_id, board_id, seq, type, payload, task_id)
          select gen_random_uuid()::text, ${w.a.id}, ${w.a.board.id}, 1 + g, 'task.created', '{}'::jsonb, 'new-' || g
          from generate_series(1, 3) g`);
        const s = await asOrg(w.a.id, (tx) => loadSummaryInput(tx, w.a.id, w.a.board.id));
        const shown = s.tasks.map((t) => t.number);
        expect(shown).toHaveLength(SUMMARY_MAX_TASKS);
        expect(shown).toEqual([...shown].sort((a, b) => a - b));
        expect(shown).toEqual(expect.arrayContaining([1001, 1002, 1003]));
        // 165 tasks are open; the other places go to the newest closed ones.
        expect(s.tasks.filter((t) => !t.done)).toHaveLength(165);
        expect(s.truncated).toBe(true);
        expect(s.eventsTruncated).toBe(false);
      } finally {
        await w.reset();
      }
    });
  });
});

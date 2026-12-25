import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { dbAvailable } from "@/test/db-harness";
import { buildWorld, type World } from "./__suites__/harness";
import { boardActivity, decodeCursor, list, redactAudit } from "./audit";

describe("audit cursors", () => {
  it("rejects a malformed cursor", () => {
    expect(() => decodeCursor("not-a-cursor")).toThrow();
    expect(() => decodeCursor(Buffer.from("junk|x").toString("base64url"))).toThrow();
  });
});

describe("redactAudit", () => {
  const row = {
    id: "a",
    actorType: "user" as const,
    actorId: "u",
    action: "invitation.created",
    targetType: "invitation",
    targetId: "cap",
    boardId: null,
    summary: { role: "owner" },
    requestId: null,
    createdAt: new Date().toISOString(),
  };
  it("hides an owner-role invitation ID from everyone but owners", () => {
    expect(redactAudit(row, "owner").targetId).toBe("cap");
    expect(redactAudit(row, "admin").targetId).toBeNull();
    expect(redactAudit(row, "member").targetId).toBeNull();
    expect(redactAudit(row, "viewer").targetId).toBeNull();
  });
  it("keeps other rows intact", () => {
    const other = { ...row, summary: { role: "member" } };
    expect(redactAudit(other, "admin").targetId).toBe("cap");
  });
});

describe.skipIf(!dbAvailable)("audit endpoints", () => {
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

  const seedEvents = async (
    organizationId: string,
    n: number,
    boardId: string | null,
    tag = "bulk",
  ) => {
    // Many rows share a timestamp, so the id tiebreak is what keeps paging exact.
    await w.db.owner.db.execute(sql`
      insert into audit_events (id, organization_id, actor_type, actor_id, action, target_type, board_id, summary, created_at)
      select ${tag + "-"} || ${organizationId} || '-' || g, ${organizationId}, 'user', null, 'task.moved', 'task', ${boardId},
             '{}'::jsonb, now() - ((g / 6) || ' seconds')::interval + (((g % 6) / 3) || ' microseconds')::interval
      from generate_series(1, ${n}) g`);
  };

  it("pages through 600 events returning each exactly once", async () => {
    await seedEvents(w.a.users.owner.organizationId, 600, null);
    const ctx = await w.ctxOf(w.a.users.admin);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const res = await list.run(ctx, { cursor });
      if (!res.ok) throw new Error(res.error.message);
      expect(res.data.events.length).toBeLessThanOrEqual(50);
      seen.push(...res.data.events.map((e) => e.id));
      cursor = res.data.nextCursor ?? undefined;
      pages += 1;
    } while (cursor && pages < 100);
    const bulk = seen.filter((id) => id.startsWith("bulk-"));
    expect(bulk).toHaveLength(600);
    expect(new Set(seen).size).toBe(seen.length);
  }, 60_000);

  it("is limited to owner and admin", async () => {
    for (const role of ["member", "viewer"] as const) {
      const res = await list.run(await w.ctxOf(w.a.users[role]), {});
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("forbidden");
    }
  });

  it("hides an owner-role invitation ID from admins but not owners", async () => {
    const org = w.a.users.owner.organizationId;
    await w.db.owner.db.execute(sql`
      insert into audit_events (id, organization_id, actor_type, actor_id, action, target_type, target_id, summary)
      values ('inv-owner-row', ${org}, 'user', ${w.a.users.owner.id}, 'invitation.created', 'invitation', 'capability-id', '{"role":"owner"}'::jsonb)`);
    const find = async (u: typeof w.a.users.owner) => {
      const res = await list.run(await w.ctxOf(u), {});
      if (!res.ok) throw new Error(res.error.message);
      return res.data.events.find((e) => e.id === "inv-owner-row");
    };
    expect((await find(w.a.users.owner))?.targetId).toBe("capability-id");
    expect((await find(w.a.users.admin))?.targetId).toBeNull();
  });

  it("boardActivity is board-scoped, capped at 50 and open to every role", async () => {
    const org = w.a.users.owner.organizationId;
    await seedEvents(org, 80, w.a.board.id);
    await seedEvents(org, 10, null, "other");
    for (const role of ["owner", "admin", "member", "viewer"] as const) {
      const res = await boardActivity.run(await w.ctxOf(w.a.users[role]), {
        boardId: w.a.board.id,
      });
      if (!res.ok) throw new Error(res.error.message);
      expect(res.data.events).toHaveLength(50);
    }
    const res = await boardActivity.run(await w.ctxOf(w.a.users.owner), { boardId: w.a.board.id });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.events.every((e) => e.boardId === w.a.board.id)).toBe(true);
  });

  it("boardActivity answers not_found for another organization's board", async () => {
    const res = await boardActivity.run(await w.ctxOf(w.b.users.owner), { boardId: w.a.board.id });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("not_found");
  });
});

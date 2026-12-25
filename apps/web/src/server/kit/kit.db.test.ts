import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { boards, usageCounters } from "@/db/schema/tenant";
import { dbAvailable } from "@/test/db-harness";
import { raceN } from "@/test/race";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { writeAudit } from "./audit";
import { defineAction } from "./endpoint";
import { assertWithinLimit, consumeAiAction, PlanLimitReached } from "./limits";
import { pruneRateLimits, rateLimit } from "./rate-limit";
import { systemOrgContext } from "./system-context";

const access = { kind: "org", permission: ["board", "create"] } as const;
const empty = z.object({});

describe.skipIf(!dbAvailable)("kit helpers against Postgres", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await w.close();
  });

  const auditRows = async (orgId: string) => (await w.counts(orgId)).audit_events ?? 0;

  describe("writeAudit", () => {
    it("is written with the change, and a handler that throws afterwards leaves no row", async () => {
      const ctx = await w.ctxOf(w.a.users.owner);
      const before = await auditRows(w.a.id);
      const ok = defineAction({
        id: "kit.audit.ok",
        access,
        input: empty,
        handler: async (c, tx, _i, meta) => {
          await writeAudit(tx, {
            actorId: c.userId,
            action: "kit.test",
            targetType: "thing",
            summary: { n: 1 },
            requestId: meta.requestId,
          });
          return "done";
        },
      });
      const res = await ok.run(ctx, {});
      expect(res.ok).toBe(true);
      expect(await auditRows(w.a.id)).toBe(before + 1);
      const [row] = await w.db.owner.db
        .execute<{ organization_id: string; request_id: string }>(
          sql`select organization_id, request_id from audit_events where action = 'kit.test'`,
        )
        .then((r) => r.rows);
      expect(row?.organization_id).toBe(w.a.id);
      expect(row?.request_id).toBeTruthy();

      const boom = defineAction({
        id: "kit.audit.boom",
        access,
        input: empty,
        handler: async (c, tx) => {
          await writeAudit(tx, { actorId: c.userId, action: "kit.boom", targetType: "thing" });
          throw new Error("after audit");
        },
      });
      expect(await boom.run(ctx, {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
      expect(await auditRows(w.a.id)).toBe(before + 1);
    });

    it("refuses a transaction that is not organization-scoped (types) and has no org at runtime", async () => {
      const ep = defineAction({
        id: "kit.audit.unscoped",
        access: { kind: "user" },
        input: empty,
        handler: async (_c, tx) => {
          // @ts-expect-error a plain Tx is not an OrgTx
          await writeAudit(tx, { actorId: null, action: "x", targetType: "y" });
        },
      });
      const user = await w.userCtxOf(w.a.users.owner);
      expect(await ep.run(user, {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
    });
  });

  describe("assertWithinLimit", () => {
    const addBoard = defineAction({
      id: "kit.limit.board",
      access,
      input: empty,
      handler: async (c, tx) => {
        await assertWithinLimit(tx, "boards", async () => (await tx.select().from(boards)).length);
        await tx.insert(boards).values({
          id: randomUUID(),
          organizationId: c.organizationId,
          name: "n",
          createdBy: c.userId,
        });
      },
    });

    it("throws limit_reached carrying plan, limit and current count", async () => {
      const ctx = await w.ctxOf(w.a.users.owner);
      const full = defineAction({
        id: "kit.limit.full",
        access,
        input: empty,
        handler: async (_c, tx) =>
          assertWithinLimit(tx, "boards", async () => PLAN_LIMITS.free.boards),
      });
      const res = await full.run(ctx, {});
      expect(res).toMatchObject({ ok: false, error: { code: "limit_reached" } });
      const probe = defineAction({
        id: "kit.limit.probe",
        access,
        input: empty,
        handler: async (_c, tx) => {
          try {
            await assertWithinLimit(tx, "boards", async () => PLAN_LIMITS.free.boards);
          } catch (e) {
            if (e instanceof PlanLimitReached)
              return { plan: e.plan, limit: e.limit, current: e.current };
            throw e;
          }
          return null;
        },
      });
      expect(await probe.run(ctx, {})).toEqual({
        ok: true,
        data: { plan: "free", limit: 2, current: 2 },
      });
      const ok = defineAction({
        id: "kit.limit.fits",
        access,
        input: empty,
        handler: async (_c, tx) => assertWithinLimit(tx, "boards", async () => 1),
      });
      expect((await ok.run(ctx, {})).ok).toBe(true);
    });

    it("serializes racing creators on the subscription row: only the last free slot is taken", async () => {
      await w.reset(); // one board exists; the Free plan allows two
      const ctx = await w.ctxOf(w.a.users.owner);
      const results = await raceN(6, () => addBoard.run(ctx, {}));
      const settled = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      expect(settled.filter((r) => r.ok)).toHaveLength(1);
      expect(settled.filter((r) => !r.ok && r.error.code === "limit_reached")).toHaveLength(5);
      expect(settled).toHaveLength(6);
      const [n] = await w.db.owner.db
        .execute<{ n: number }>(
          sql`select count(*)::int as n from boards where organization_id = ${w.a.id}`,
        )
        .then((r) => r.rows);
      expect(n?.n).toBe(2);
    });
  });

  describe("consumeAiAction", () => {
    it("is atomic: 15 racing calls on the Free plan consume exactly 10", async () => {
      await w.reset();
      const ctx = await w.ctxOf(w.a.users.owner);
      const consume = defineAction({
        id: "kit.ai.consume",
        access: { kind: "org", permission: ["ai", "use"] },
        input: empty,
        handler: (_c, tx) => consumeAiAction(tx),
      });
      const results = await raceN(15, () => consume.run(ctx, {}));
      const settled = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const limit = PLAN_LIMITS.free.aiActionsPerMonth;
      expect(settled.filter((r) => r.ok)).toHaveLength(limit);
      expect(settled.filter((r) => !r.ok && r.error.code === "limit_reached")).toHaveLength(
        15 - limit,
      );
      const rows = await w.db.owner.db
        .select()
        .from(usageCounters)
        .where(eq(usageCounters.organizationId, w.a.id));
      const month = rows.find((r) => r.metric === "ai_actions" && r.periodStart !== "2026-01-01");
      expect(month?.count).toBe(limit);
    });

    it("uses the Pro limit after an upgrade", async () => {
      await w.reset();
      await w.db.owner.db.execute(
        sql`update subscriptions set plan = 'pro' where organization_id = ${w.a.id}`,
      );
      const ctx = await w.ctxOf(w.a.users.owner);
      const consume = defineAction({
        id: "kit.ai.consume.pro",
        access: { kind: "org", permission: ["ai", "use"] },
        input: empty,
        handler: (_c, tx) => consumeAiAction(tx),
      });
      for (let i = 1; i <= PLAN_LIMITS.free.aiActionsPerMonth + 1; i++) {
        expect(await consume.run(ctx, {})).toEqual({ ok: true, data: i });
      }
    });
  });

  describe("rateLimit", () => {
    it("call N+1 inside the window is rate_limited, a new window resets, and keys are independent", async () => {
      const db = w.db.app.db;
      const key = `k-${randomUUID()}`;
      for (let i = 0; i < 3; i++) await rateLimit(key, 3, 60, db);
      const rejected = rateLimit(key, 3, 60, db);
      await expect(rejected).rejects.toMatchObject({ code: "rate_limited" });
      await expect(rejected).rejects.toSatisfy((e: Error) => !e.message.includes(key));
      await rateLimit(`other-${key}`, 3, 60, db);
      await w.db.owner.db.execute(
        sql`update rate_limits set window_start = now() - interval '1 hour' where key = ${key}`,
      );
      await rateLimit(key, 3, 60, db);
    });

    it("pruning deletes counters that are over an hour old and keeps the others", async () => {
      const db = w.db.app.db;
      const [old, fresh] = [`old-${randomUUID()}`, `fresh-${randomUUID()}`];
      for (const key of [old, fresh]) await rateLimit(key, 3, 60, db);
      await w.db.owner.db.execute(
        sql`update rate_limits set window_start = now() - interval '61 minutes' where key = ${old}`,
      );
      await pruneRateLimits(db);
      const { rows } = await db.execute<{ key: string }>(
        sql`select key from rate_limits where key in (${old}, ${fresh})`,
      );
      expect(rows).toEqual([{ key: fresh }]);
    });

    it("counts atomically under concurrency", async () => {
      const key = `race-${randomUUID()}`;
      const results = await raceN(20, () => rateLimit(key, 5, 60, w.db.app.db));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(15);
    });
  });

  it("systemOrgContext mints a context that scopes a transaction to its organization", async () => {
    const ctx = systemOrgContext(w.a.id);
    expect(ctx).toMatchObject({ organizationId: w.a.id, userId: "system", role: "owner" });
    expect(systemOrgContext(w.a.id, { userId: "u", role: "viewer" })).toMatchObject({
      userId: "u",
      role: "viewer",
    });
    const { withOrgTx } = await import("@/db/tx");
    const seen = await withOrgTx(ctx, async (tx) => (await tx.select().from(boards)).length);
    expect(seen).toBe(1);
  });
});

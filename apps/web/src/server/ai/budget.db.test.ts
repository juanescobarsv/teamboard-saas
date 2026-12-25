import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { withOrgTx } from "@/db/tx";
import { dbAvailable } from "@/test/db-harness";
import { fulfilled, raceN, rejected } from "@/test/race";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { PlanLimitReached } from "@/server/kit/limits";
import {
  authorizeAiCall,
  closeGuardDb,
  consumeDailyGuard,
  dailyGuardUsed,
  DailyGuardExhausted,
} from "./budget";
import { recordAiCall } from "./calls";

const LIMIT = PLAN_LIMITS.free.aiActionsPerMonth;

describe.skipIf(!dbAvailable)("AI budget and ai_calls against Postgres", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await closeGuardDb();
    await w.close();
  });

  const owner = () => w.db.owner.db;
  const used = async (orgId: string) => {
    const r = await owner().execute<{ count: number }>(
      sql`select count from usage_counters where organization_id = ${orgId} and metric = 'ai_actions'
          and period_start = date_trunc('month', now() at time zone 'utc')::date`,
    );
    return Number(r.rows[0]?.count ?? 0);
  };
  const setUsed = async (orgId: string, n: number) => {
    await owner().execute(
      sql`delete from usage_counters where organization_id = ${orgId} and metric = 'ai_actions'`,
    );
    if (n > 0) {
      await owner().execute(
        sql`insert into usage_counters (organization_id, metric, period_start, count)
            values (${orgId}, 'ai_actions', date_trunc('month', now() at time zone 'utc')::date, ${n})`,
      );
    }
  };
  const daily = async (bucket: string) => {
    const r = await owner().execute<{ count: number }>(
      sql`select count from llm_daily_usage where bucket = ${bucket}`,
    );
    return Number(r.rows[0]?.count ?? 0);
  };

  beforeEach(async () => {
    await w.reset();
    await owner().execute(sql`delete from llm_daily_usage`);
    await setUsed(w.a.id, 0);
  });

  it("10 concurrent live authorizations through the runtime pool settle (no pool deadlock)", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const results = await Promise.race([
      raceN(10, () =>
        withOrgTx(ctx, (tx) =>
          authorizeAiCall(tx, { provider: "claude-cli", limits: { app: 1000 } }),
        ),
      ),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("deadlock")), 10_000)),
    ]);
    expect(fulfilled(results)).toHaveLength(10);
  }, 30_000);

  it("20 concurrent replay calls at limit minus one: exactly 1 succeeds", async () => {
    await setUsed(w.a.id, LIMIT - 1);
    const ctx = await w.ctxOf(w.a.users.member);
    const results = await raceN(20, () =>
      withOrgTx(ctx, (tx) => authorizeAiCall(tx, { provider: "replay" })),
    );
    expect(fulfilled(results)).toHaveLength(1);
    const errs = rejected(results);
    expect(errs).toHaveLength(19);
    expect(errs.every((e) => e instanceof PlanLimitReached)).toBe(true);
    expect(await used(w.a.id)).toBe(LIMIT);
    expect(await daily("app")).toBe(0); // replay never touches the daily guard
  });

  it("live providers consume the daily guard in the chosen bucket; fake and replay do not", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const live = await withOrgTx(ctx, (tx) =>
      authorizeAiCall(tx, { provider: "claude-cli", bucket: "eval" }),
    );
    expect(live).toEqual({
      monthlyUsed: 1,
      dailyUsed: 1,
      chargedPeriod: `${new Date().toISOString().slice(0, 7)}-01`,
    });
    await withOrgTx(ctx, (tx) => authorizeAiCall(tx, { provider: { id: "fake" } }));
    expect(await daily("eval")).toBe(1);
    expect(await daily("app")).toBe(0);
    expect(await used(w.a.id)).toBe(2);
  });

  it("a daily-guard refusal consumes no monthly quota, even if the caller catches it and commits", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    await withOrgTx(ctx, (tx) =>
      authorizeAiCall(tx, { provider: "claude-cli", limits: { app: 1 } }),
    );
    expect(await used(w.a.id)).toBe(1);
    const outcome = await withOrgTx(ctx, async (tx) => {
      try {
        await authorizeAiCall(tx, { provider: "claude-cli", limits: { app: 1 } });
        return "allowed";
      } catch (e) {
        return e;
      }
    });
    expect(outcome).toBeInstanceOf(DailyGuardExhausted);
    expect(outcome).toMatchObject({ code: "unavailable", bucket: "app" });
    expect(await used(w.a.id)).toBe(1);
    expect(await daily("app")).toBe(1);
  });

  it("a quota refusal consumes no daily guard", async () => {
    await setUsed(w.a.id, LIMIT);
    const ctx = await w.ctxOf(w.a.users.member);
    await expect(
      withOrgTx(ctx, (tx) => authorizeAiCall(tx, { provider: "claude-cli" })),
    ).rejects.toMatchObject({ code: "limit_reached" });
    expect(await daily("app")).toBe(0);
  });

  it("the daily guard is atomic: 12 racers against a limit of 5 admit exactly 5", async () => {
    const results = await raceN(12, () => consumeDailyGuard("app", 5));
    expect(fulfilled(results)).toHaveLength(5);
    expect(await daily("app")).toBe(5);
    expect(await dailyGuardUsed("app")).toBe(5);
  });

  it("recordAiCall writes one row for the caller's organization with cost and no prompt text", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const id = await withOrgTx(ctx, (tx) =>
      recordAiCall(tx, {
        feature: "nl_task_draft",
        provider: "claude-cli",
        model: "sonnet",
        usage: { inputTokens: 2000, outputTokens: 1000 },
        latencyMs: 1234.6,
        status: "ok",
        userId: ctx.userId,
        requestId: "req-1",
      }),
    );
    const rows = await owner().execute<Record<string, unknown>>(
      sql`select * from ai_calls where id = ${id}`,
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      organization_id: w.a.id,
      user_id: ctx.userId,
      feature: "nl_task_draft",
      provider: "claude-cli",
      model: "sonnet",
      input_tokens: 2000,
      output_tokens: 1000,
      latency_ms: 1235,
      status: "ok",
      request_id: "req-1",
    });
    expect(Number(rows.rows[0]?.cost_estimate_usd)).toBeGreaterThan(0);
  });

  it("recordAiCall rolls back with the transaction", async () => {
    const ctx = await w.ctxOf(w.a.users.member);
    const before = (await w.counts(w.a.id)).ai_calls ?? 0;
    await expect(
      withOrgTx(ctx, async (tx) => {
        await recordAiCall(tx, { feature: "x", provider: "fake", status: "error" });
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await w.counts(w.a.id)).ai_calls ?? 0).toBe(before);
  });
});

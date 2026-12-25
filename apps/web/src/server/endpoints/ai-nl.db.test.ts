import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { dbAvailable } from "@/test/db-harness";
import { createFakeProvider, createReplayProvider, LlmError, replayKey } from "@/server/ai";
import { closeGuardDb } from "@/server/ai/budget";
import { setActiveProvider } from "@/server/ai/active";
import { CURATED_SENTENCES } from "@/server/ai/nl-create";
import { buildWorld, type World } from "./__suites__/harness";
import { draftTask } from "./ai-nl";

describe.skipIf(!dbAvailable)("ai.draftTask (real Postgres)", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    setActiveProvider(undefined);
    await closeGuardDb();
    await w.close();
  });
  beforeEach(async () => {
    await w.reset();
  });
  afterEach(() => {
    setActiveProvider(undefined);
    delete process.env.DAILY_LLM_CALL_LIMIT;
  });

  const owner = () => w.db.owner.db;
  const PERIOD = sql`date_trunc('month', now() at time zone 'utc')::date`;
  const scalar = async (q: ReturnType<typeof sql>) =>
    Number((await owner().execute<{ n: number }>(q)).rows[0]!.n);
  const used = () =>
    scalar(sql`select coalesce(sum(count),0)::int as n from usage_counters
      where organization_id = ${w.a.id} and metric = 'ai_actions'
      and period_start = ${PERIOD}`);
  const setUsed = (n: number) =>
    owner().execute(sql`insert into usage_counters (organization_id, metric, period_start, count)
      values (${w.a.id}, 'ai_actions', ${PERIOD}, ${n})
      on conflict (organization_id, metric, period_start) do update set count = ${n}`);
  const input = (sentence = "Review the copy tomorrow, high priority") => ({
    boardId: w.a.board.id,
    sentence,
  });
  const json = (o: unknown) => ({ text: JSON.stringify(o) });

  it("returns a resolved draft and writes no task and no board event, only ai_calls and audit", async () => {
    const fake = createFakeProvider([
      json({
        title: "Review copy",
        columnAlias: "c2",
        assigneeAlias: "m1",
        priority: "high",
        dueOffsetDays: 1,
      }),
    ]);
    setActiveProvider(fake);
    const before = await w.counts(w.a.id);
    const res = await draftTask.run(await w.ctxOf(w.a.users.member), input());
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.status).toBe("ok");
    expect(res.data.draft.columnId).toBe(w.a.columns[1]!.id);
    expect(res.data.draft.priority).toBe("high");

    const after = await w.counts(w.a.id);
    expect(after.tasks).toBe(before.tasks);
    expect(after.board_events).toBe(before.board_events);
    expect(after.ai_calls).toBe(before.ai_calls! + 1);
    expect(after.audit_events).toBe(before.audit_events! + 1);
    expect(
      await scalar(sql`select count(*)::int as n from audit_events
        where organization_id = ${w.a.id} and action = 'ai.draft_requested'`),
    ).toBe(1);
    expect(await used()).toBe(1);
    // No database ID reaches the prompt.
    const prompt = `${fake.calls[0]!.system}${fake.calls[0]!.user}`;
    for (const id of [...w.a.ids, w.a.board.id]) expect(prompt).not.toContain(id);
  });

  it("needs task:create (viewer is forbidden) and a board of the caller's organization", async () => {
    setActiveProvider(createFakeProvider([json({ title: "x" })]));
    expect(await draftTask.run(await w.ctxOf(w.a.users.viewer), input())).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await draftTask.run(await w.ctxOf(w.b.users.owner), input())).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("more drafts than pooled connections run at the same time, and none holds one", async () => {
    let arrived = 0;
    let open!: () => void;
    const all = new Promise<void>((r) => (open = r));
    const slow = createFakeProvider();
    slow.generate = async () => {
      if (++arrived === 7) open();
      // Every call waits for the last one: a call that blocks another one ends in this error.
      await Promise.race([
        all,
        new Promise((_, no) => setTimeout(() => no(new Error("calls did not overlap")), 3_000)),
      ]);
      return {
        ...json({ title: "x" }),
        usage: { inputTokens: 1, outputTokens: 1 },
        model: "haiku",
        latencyMs: 1,
      };
    };
    setActiveProvider(slow);
    const ctx = await w.ctxOf(w.a.users.member);
    const res = await Promise.all(Array.from({ length: 7 }, () => draftTask.run(ctx, input())));
    expect(res.map((r) => (r.ok ? r.data.status : r.error.code))).toEqual(Array(7).fill("ok"));
    expect(await used()).toBe(7);
  }, 30_000);

  it("a provider failure gives the charge back, and the call is still recorded", async () => {
    const down = createFakeProvider();
    down.generate = async () => {
      throw new LlmError("exit", "down");
    };
    setActiveProvider(down);
    await setUsed(3);
    const res = await draftTask.run(await w.ctxOf(w.a.users.owner), input("Write the docs"));
    expect(res).toMatchObject({ ok: true, data: { status: "fallback" } });
    expect(await used()).toBe(3);
    expect(
      await scalar(sql`select count(*)::int as n from ai_calls
        where organization_id = ${w.a.id} and status = 'unavailable'`),
    ).toBe(1);
  });

  it("rejects a sentence over 500 characters", async () => {
    const res = await draftTask.run(await w.ctxOf(w.a.users.owner), input("x".repeat(501)));
    expect(res).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("falls back to a plain draft after one repair retry, with fallback: true", async () => {
    const fake = createFakeProvider([{ text: "nope" }, { text: "still nope" }]);
    setActiveProvider(fake);
    const res = await draftTask.run(await w.ctxOf(w.a.users.owner), input("Write the docs"));
    if (!res.ok) throw new Error(res.error.message);
    expect(fake.calls).toHaveLength(2);
    expect(res.data).toMatchObject({
      status: "fallback",
      draft: { title: "Write the docs", fallback: true },
    });
  });

  it("replay miss: plain draft plus curated sentences, and no quota consumed", async () => {
    setActiveProvider(createReplayProvider({}));
    const before = await used();
    const res = await draftTask.run(await w.ctxOf(w.a.users.owner), input("Something unrecorded"));
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data).toMatchObject({
      status: "replay_miss",
      draft: { title: "Something unrecorded", fallback: true },
      curatedSentences: CURATED_SENTENCES,
    });
    expect(await used()).toBe(before);
  });

  it("quota exhausted is limit_reached", async () => {
    setActiveProvider(createFakeProvider([json({ title: "x" })]));
    await setUsed(PLAN_LIMITS.free.aiActionsPerMonth);
    const res = await draftTask.run(await w.ctxOf(w.a.users.owner), input());
    expect(res).toMatchObject({ ok: false, error: { code: "limit_reached" } });
  });

  it("daily guard exhausted is unavailable with a reason", async () => {
    const live = Object.assign(createFakeProvider([json({ title: "x" })]), {
      id: "claude-cli" as const,
    });
    setActiveProvider(live);
    process.env.DAILY_LLM_CALL_LIMIT = "1";
    await owner().execute(sql`insert into llm_daily_usage (day, bucket, count)
      values ((now() at time zone 'utc')::date, 'app', 1)
      on conflict (day, bucket) do update set count = 1`);
    const res = await draftTask.run(await w.ctxOf(w.a.users.owner), input());
    expect(res).toMatchObject({ ok: false, error: { code: "unavailable" } });
    if (!res.ok) expect(res.error.message).toMatch(/daily/);
    await owner().execute(sql`delete from llm_daily_usage`);
  });

  it("replay p95 over 50 calls stays under the CI bound", async () => {
    const probe = createFakeProvider([json({ title: "Review copy", dueOffsetDays: 1 })]);
    setActiveProvider(probe);
    const ctx = await w.ctxOf(w.a.users.owner);
    await draftTask.run(ctx, input("Review the copy tomorrow"));
    const req = probe.calls[0]!;
    const key = replayKey(req.feature, req);
    setActiveProvider(
      createReplayProvider({
        [key]: {
          key,
          feature: req.feature,
          input: { system: req.system, user: req.user },
          chunks: [JSON.stringify({ title: "Review copy", dueOffsetDays: 1 })],
          usage: { inputTokens: 100, outputTokens: 20 },
          model: "haiku",
          date: "2026-11-29",
        },
      }),
    );
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      // Quota is per month; reset it so 50 calls fit (the point here is latency).
      await setUsed(0);
      const t0 = performance.now();
      const r = await draftTask.run(ctx, input("Review the copy tomorrow"));
      times.push(performance.now() - t0);
      expect(r.ok && r.data.status).toBe("ok");
    }
    const sorted = [...times].sort((a, b) => a - b);
    const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1]!;
    process.stdout.write(`ai.draftTask replay p95 over 50 calls: ${p95.toFixed(1)} ms\n`);
    expect(p95).toBeLessThan(1000);
  }, 60_000);
});

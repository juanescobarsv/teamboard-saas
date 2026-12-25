import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/db/client";
import { withOrgTx } from "@/db/tx";
import { resetEnvCache } from "@/lib/env";
import { dbAvailable } from "@/test/db-harness";

const session = vi.hoisted(() => ({ user: null as unknown, org: null as unknown }));
vi.mock("@/server/auth/org-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth/org-context")>();
  return {
    ...actual,
    resolveSessionContexts: async () => ({ user: session.user, org: session.org }),
  };
});

import { createFakeProvider, createReplayProvider } from "@/server/ai";
import { closeGuardDb } from "@/server/ai/budget";
import { setActiveProvider } from "@/server/ai/active";
import { consumeAiAction } from "@/server/kit/limits";
import { NO_ACTIVITY_TEXT, type SummaryFrame } from "@/server/ai/summary";
import { buildWorld, type World } from "./__suites__/harness";
import { weeklySummary } from "./ai-summary";

describe.skipIf(!dbAvailable)("POST /api/ai/summary (real Postgres)", () => {
  let w: World;
  const prev = process.env.DATABASE_URL_APP;
  beforeAll(async () => {
    w = await buildWorld();
    process.env.DATABASE_URL_APP = w.db.appUrl;
    resetEnvCache();
    await closeDb();
  }, 120_000);
  afterAll(async () => {
    setActiveProvider(undefined);
    await closeGuardDb();
    await w.close();
    if (prev === undefined) delete process.env.DATABASE_URL_APP;
    else process.env.DATABASE_URL_APP = prev;
    resetEnvCache();
  });
  beforeEach(async () => {
    await w.reset();
  });
  afterEach(() => setActiveProvider(undefined));

  const owner = () => w.db.owner.db;
  const scalar = async (q: ReturnType<typeof sql>) =>
    Number((await owner().execute<{ n: number }>(q)).rows[0]!.n);
  const used = () =>
    scalar(sql`select coalesce(sum(count),0)::int as n from usage_counters
      where organization_id = ${w.a.id} and metric = 'ai_actions'
      and period_start = date_trunc('month', now() at time zone 'utc')::date`);

  const signIn = async (user: World["a"]["users"][keyof World["a"]["users"]]) => {
    session.org = await w.ctxOf(user);
    session.user = {
      userId: user.id,
      email: user.email,
      activeOrganizationId: user.organizationId,
    };
  };
  const post = (boardId: string, init: { origin?: string } = {}) =>
    weeklySummary.handler(
      new Request("http://localhost:3000/api/ai/summary", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(init.origin ? { origin: init.origin } : {}),
        },
        body: JSON.stringify({ boardId }),
      }),
    );
  const frames = async (res: Response): Promise<SummaryFrame[]> =>
    (await res.text())
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as SummaryFrame);

  /** Gives the world's two tasks events inside the window and one task a past due date. */
  const seedActivity = async () => {
    await owner().execute(sql`update tasks set due_date = (now() - interval '3 days')::date
      where id = ${w.a.tasks[0]!.id}`);
    await owner().execute(sql`update tasks set completed_at = now() - interval '1 day'
      where id = ${w.a.tasks[1]!.id}`);
    await owner().execute(sql`update board_events set task_id = ${w.a.tasks[0]!.id},
      payload = ${JSON.stringify({ title: "Task 1" })}::jsonb where id = ${w.a.event.id}`);
  };

  it("streams counts (from SQL), validated items and done; writes ai_calls and audit", async () => {
    await seedActivity();
    await signIn(w.a.users.member);
    const fake = createFakeProvider([
      {
        chunks: [
          '{"kind":"highlight","text":"Task 1 moved","citations":["T1","T77"]}\n{"kind":"ri',
          'sk","text":"Task 2 finished","citations":["T2"]}\nnot json\n',
        ],
      },
    ]);
    setActiveProvider(fake);
    const res = await post(w.a.board.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("ndjson");
    const out = await frames(res);

    expect(out[0]).toEqual({
      type: "counts",
      created: 2,
      completed: 1,
      overdue: 1,
      truncated: false,
    });
    const items = out.filter((f) => f.type === "item");
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ citations: ["T1"] });
    expect(out.some((f) => f.type === "flag" && f.reason === "citation_removed")).toBe(true);
    expect(out.at(-1)).toMatchObject({ type: "done", ok: true, items: 2, recording: false });

    // The prompt carries the task text in data blocks and no IDs.
    const req = fake.calls[0]!;
    expect(req.user).toContain("<task_data>Task 1</task_data>");
    for (const id of [...w.a.ids, w.a.board.id]) expect(req.user).not.toContain(id);
    expect(req.maxOutputTokens).toBeLessThanOrEqual(1000);

    expect(await used()).toBe(1);
    expect(
      await scalar(sql`select count(*)::int as n from ai_calls where organization_id = ${w.a.id}
        and feature = 'weekly_summary' and status = 'ok'`),
    ).toBe(1);
    expect(
      await scalar(sql`select count(*)::int as n from audit_events where organization_id = ${w.a.id}
        and action = 'ai.summary_generated'`),
    ).toBe(1);
  });

  it("no events in the window: fixed response, no provider call, no quota", async () => {
    await owner().execute(sql`delete from board_events where board_id = ${w.a.board.id}`);
    await signIn(w.a.users.owner);
    const fake = createFakeProvider([{ text: "unused" }]);
    setActiveProvider(fake);
    const out = await frames(await post(w.a.board.id));
    expect(fake.calls).toHaveLength(0);
    expect(await used()).toBe(0);
    expect(out.map((f) => f.type)).toEqual(["counts", "item", "done"]);
    expect(out[1]).toMatchObject({ text: NO_ACTIVITY_TEXT });
    expect(out[2]).toMatchObject({ noActivity: true });
  });

  it("a replay recording is marked recording: true; a miss is a 404 replay_miss with no quota spent", async () => {
    await signIn(w.a.users.member);
    const probe = createFakeProvider([{ text: '{"text":"x","citations":[]}' }]);
    setActiveProvider(probe);
    await post(w.a.board.id).then((r) => r.text());
    const req = probe.calls[0]!;
    const { replayKey } = await import("@/server/ai");
    const key = replayKey(req.feature, req);
    await owner().execute(sql`delete from usage_counters where organization_id = ${w.a.id}`);
    setActiveProvider(
      createReplayProvider({
        [key]: {
          key,
          feature: req.feature,
          input: { system: req.system, user: req.user },
          chunks: ['{"kind":"next","text":"Recorded line","citations":["T1"]}\n'],
          usage: { inputTokens: 1, outputTokens: 1 },
          model: "sonnet",
          date: "2026-11-29",
        },
      }),
    );
    const out = await frames(await post(w.a.board.id));
    expect(out.at(-1)).toMatchObject({ type: "done", recording: true, ok: true });

    setActiveProvider(createReplayProvider({}));
    await owner().execute(sql`delete from usage_counters where organization_id = ${w.a.id}`);
    const miss = await post(w.a.board.id);
    expect(miss.status).toBe(404);
    expect(await miss.json()).toMatchObject({ error: { code: "replay_miss" } });
    expect(await used()).toBe(0);
  });

  it("rejects cross-origin requests, other organizations' boards and malformed bodies", async () => {
    await signIn(w.a.users.member);
    setActiveProvider(createFakeProvider([{ text: "" }]));
    expect((await post(w.a.board.id, { origin: "https://evil.example" })).status).toBe(403);
    expect((await post(w.b.board.id)).status).toBe(404);
    const bad = await weeklySummary.handler(
      new Request("http://localhost:3000/api/ai/summary", { method: "POST", body: "{}" }),
    );
    expect(bad.status).toBe(400);
  });

  it("a viewer (board:read, no ai:use) gets 403 and spends no quota", async () => {
    await signIn(w.a.users.viewer);
    setActiveProvider(createFakeProvider([{ text: "" }]));
    const before = await scalar(sql`select count(*)::int as n from ai_calls`);
    expect((await post(w.a.board.id)).status).toBe(403);
    expect(await used()).toBe(0);
    expect(await scalar(sql`select count(*)::int as n from ai_calls`)).toBe(before);
  });

  it("limits events to 300 and flags truncation", async () => {
    await owner()
      .execute(sql`insert into board_events (id, organization_id, board_id, seq, type, payload)
      select gen_random_uuid()::text, ${w.a.id}, ${w.a.board.id}, 1 + g, 'task.updated', '{}'::jsonb
      from generate_series(1, 305) g`);
    await signIn(w.a.users.owner);
    const fake = createFakeProvider([{ text: "" }]);
    setActiveProvider(fake);
    const out = await frames(await post(w.a.board.id));
    expect(out[0]).toMatchObject({ type: "counts", truncated: true });
    expect(fake.calls[0]!.user.match(/task\.updated/g)).toHaveLength(300);
  });

  it("waits for the first words of the model without holding the quota row", async () => {
    await signIn(w.a.users.owner);
    const slow = createFakeProvider([{ text: "" }]);
    const stream = slow.stream.bind(slow);
    const ctx = await w.ctxOf(w.a.users.admin);
    let during: unknown;
    slow.stream = async function* (req) {
      during = await Promise.race([
        withOrgTx(ctx, (tx) => consumeAiAction(tx)),
        new Promise((r) => setTimeout(() => r("blocked"), 2_000)),
      ]);
      yield* stream(req);
    };
    setActiveProvider(slow);
    await frames(await post(w.a.board.id));
    expect(during).toBe(2);
  });
});

import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb } from "@/db/client";
import { seed } from "@/db/seed";
import { resetEnvCache } from "@/lib/env";
import { DEMO_USERS_BY_ORG, SEED_BOARDS, SEED_ORGS, SEED_USERS } from "@/lib/seed-manifest";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { auditDigest, bottlenecksRun, triageApply, triageRun } from "@/server/endpoints/ai-agent";
import { systemOrgContext } from "@/server/kit/system-context";
import { RECORDINGS as AGENT_RECORDINGS } from "../../../../fixtures/llm/agent";
import { setActiveProvider } from "../active";
import { closeGuardDb } from "../budget";
import { createProvider } from "../index";

/**
 * The committed agent recordings answer every agent request of the seeded demo, through the real
 * endpoints (tool calls re-executed against the database, answers validated). A prompt change
 * that alters a replay key, or a reseed that changes task ids, fails here.
 */
describe.skipIf(!dbAvailable)("agent recordings (real Postgres, canonical seed)", () => {
  let db: TestDatabase;
  const prev = process.env.DATABASE_URL_APP;

  beforeAll(async () => {
    db = await createTestDatabase();
    await seed(db.owner.db, { referenceDate: new Date("2026-11-30T12:00:00Z"), rngSeed: 20261129 });
    process.env.DATABASE_URL_APP = db.appUrl;
    resetEnvCache();
    await closeDb();
    setActiveProvider(createProvider("replay"));
  }, 120_000);

  // The free plan has 10 monthly AI actions; this suite runs more.
  beforeEach(async () => {
    await db.owner.db.execute(sql`delete from usage_counters`);
  });

  afterAll(async () => {
    setActiveProvider(undefined);
    await closeGuardDb();
    await closeDb();
    await db.close();
    if (prev === undefined) delete process.env.DATABASE_URL_APP;
    else process.env.DATABASE_URL_APP = prev;
    resetEnvCache();
  });

  const ownerOf = (org: keyof typeof SEED_ORGS) =>
    systemOrgContext(SEED_ORGS[org].id, {
      userId: SEED_USERS[DEMO_USERS_BY_ORG[org].owner].id,
      role: "owner",
    });

  it("every recording is a real claude-cli run", () => {
    expect(Object.keys(AGENT_RECORDINGS)).toHaveLength(
      SEED_BOARDS.length * 2 + Object.keys(SEED_ORGS).length,
    );
    for (const rec of Object.values(AGENT_RECORDINGS))
      expect(rec).toMatchObject({
        provider: "claude-cli",
        model: expect.stringMatching(/^claude-/),
      });
  });

  it.each(SEED_BOARDS.map((b) => [b.name, b] as const))(
    "%s: triage and bottlenecks replay with evidence",
    async (_n, b) => {
      const ctx = ownerOf(b.org);
      const t = await triageRun.run(ctx, { boardId: b.id });
      if (!t.ok) throw new Error(t.error.message);
      expect(t.data.invalid).toBe(false);
      expect(t.data.meta.toolCalls.length).toBeGreaterThan(0);
      expect(t.data.meta.toolCalls.every((c) => c.ok)).toBe(true);
      expect(t.data.meta.usage.inputTokens).toBeGreaterThan(0);
      const first = t.data.suggestions[0];
      if (first) {
        const applied = await triageApply.run(ctx, {
          boardId: b.id,
          taskId: first.taskId,
          priority: first.priority,
          assigneeId: first.assigneeId,
          source: {
            feature: "backlog_triage",
            provider: t.data.meta.provider,
            runId: t.data.meta.runId,
          },
        });
        expect(applied.ok).toBe(true);
      }
      const n = await bottlenecksRun.run(ctx, { boardId: b.id });
      if (!n.ok) throw new Error(n.error.message);
      expect(n.data.invalid).toBe(false);
      for (const f of n.data.findings) expect(f.evidence.length).toBeGreaterThan(0);
    },
    30_000,
  );

  it.each(Object.keys(SEED_ORGS) as (keyof typeof SEED_ORGS)[])(
    "%s: audit digest replays with valid citations",
    async (org) => {
      const res = await auditDigest.run(ownerOf(org), {});
      if (!res.ok) throw new Error(res.error.message);
      expect(res.data.invalid).toBe(false);
      expect(res.data.items.length).toBeGreaterThan(0);
      for (const item of res.data.items) expect(item.citations.length).toBeGreaterThan(0);
    },
    30_000,
  );
});

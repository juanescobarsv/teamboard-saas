import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/db/client";
import { dbAvailable } from "@/test/db-harness";
import { buildWorld, type World } from "./__suites__/harness";
import { usage } from "./ai-usage";
import { overview } from "./billing";

// Runs on the owner role (RLS bypassed) so only the endpoints' own organization filters are under
// test; as the app role, RLS alone would hide the other org's row. The runtime refuses a non-app
// role, so that guard is switched off here.
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, ensureAppRole: () => Promise.resolve(null) };
});

describe.skipIf(!dbAvailable)("ai.usage and billing.overview usage (real Postgres)", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
    process.env.DATABASE_URL_APP = w.db.ownerUrl;
    await closeDb();
  }, 120_000);
  afterAll(async () => {
    await w.close();
  });

  it("reports only the caller's own organization counter, never another's", async () => {
    const owner = w.db.owner.db;
    const period = sql`date_trunc('month', now() at time zone 'utc')::date`;
    for (const [org, n] of [
      [w.a.id, 3],
      [w.b.id, 7],
    ] as const) {
      await owner.execute(sql`insert into usage_counters (organization_id, metric, period_start, count)
        values (${org}, 'ai_actions', ${period}, ${n})
        on conflict (organization_id, metric, period_start) do update set count = ${n}`);
    }
    await closeDb();
    const a = await usage.run(await w.ctxOf(w.a.users.member), {});
    const b = await usage.run(await w.ctxOf(w.b.users.member), {});
    expect(a.ok && a.data.used).toBe(3);
    expect(b.ok && b.data.used).toBe(7);
    const o = await overview.run(await w.ctxOf(w.a.users.owner), {});
    expect(o.ok && o.data.usage.aiActions.used).toBe(3);
    const ob = await overview.run(await w.ctxOf(w.b.users.owner), {});
    expect(ob.ok && ob.data.usage.aiActions.used).toBe(7);
  }, 60_000);
});

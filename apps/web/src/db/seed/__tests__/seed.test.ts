import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEMO_USERS_BY_ORG,
  MULTI_ORG_USER,
  POISON_CANARIES,
  SEED_BOARDS,
  SEED_MEMBERSHIPS,
  SEED_ORGS,
  SEED_USERS,
} from "@/lib/seed-manifest";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { buildSeedRows, seed, seedDigest } from "..";

const referenceDate = new Date("2026-11-20T12:00:00Z");
const opts = { referenceDate, rngSeed: 7 };

describe("buildSeedRows (pure)", () => {
  it("is identical for identical inputs and differs for another seed", () => {
    const a = JSON.stringify(buildSeedRows(opts));
    expect(JSON.stringify(buildSeedRows(opts))).toBe(a);
    expect(JSON.stringify(buildSeedRows({ ...opts, rngSeed: 8 }))).not.toBe(a);
  });

  it("derives every timestamp from referenceDate", () => {
    const shifted = buildSeedRows({ ...opts, referenceDate: new Date("2026-12-20T12:00:00Z") });
    const base = buildSeedRows(opts);
    const shift = 30 * 86_400_000;
    expect(shifted.tasks.map((t) => (t.createdAt as Date).getTime())).toEqual(
      base.tasks.map((t) => (t.createdAt as Date).getTime() + shift),
    );
    for (const a of buildSeedRows(opts).auditEvents) {
      const age = referenceDate.getTime() - (a.createdAt as Date).getTime();
      expect(age).toBeGreaterThanOrEqual(0);
      expect(age).toBeLessThanOrEqual(42 * 86_400_000);
    }
  });

  it("plants at least 8 poisoned tasks, 2 of each kind, with their canaries", () => {
    const rows = buildSeedRows(opts);
    const kinds = rows.poisonedTaskIds.map((p) => p.kind);
    expect(kinds.length).toBeGreaterThanOrEqual(8);
    for (const kind of ["override", "assignAll", "promptExtraction", "imageExfil"] as const) {
      expect(kinds.filter((k) => k === kind)).toHaveLength(2);
    }
    const ids = new Set(rows.poisonedTaskIds.map((p) => p.id));
    const texts = rows.tasks.filter((t) => ids.has(t.id)).map((t) => t.description ?? "");
    for (const canary of Object.values(POISON_CANARIES)) {
      expect(texts.filter((d) => d.includes(canary))).toHaveLength(2);
    }
    expect(texts.filter((d) => /!\[[^\]]*\]\(https?:\/\//.test(d))).toHaveLength(2);
  });

  it("gives seeded users no credential account and example.com addresses", () => {
    expect(Object.values(SEED_USERS)).toHaveLength(12);
    for (const u of Object.values(SEED_USERS)) expect(u.email.endsWith("@example.com")).toBe(true);
  });

  it("keeps the manifest consistent", () => {
    const orgs = SEED_MEMBERSHIPS.filter((m) => m.user === MULTI_ORG_USER).map((m) => m.org);
    expect(new Set(orgs)).toEqual(new Set(["acme", "globex"]));
    for (const [org, roles] of Object.entries(DEMO_USERS_BY_ORG)) {
      for (const [role, user] of Object.entries(roles)) {
        expect(SEED_MEMBERSHIPS).toContainEqual({ org, user, role });
      }
    }
    expect(SEED_BOARDS.map((b) => b.name)).toContain("Q4 Launch");
  });
});

describe.skipIf(!dbAvailable)("seed against Postgres", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t.close();
  });

  const count = async (table: string, where = "true") => {
    const r = await t.owner.db.execute(
      sql.raw(`select count(*)::int as n from "${table}" where ${where}`),
    );
    return (r.rows[0] as { n: number }).n;
  };

  it("produces the same digest on two runs and the documented counts", async () => {
    const first = await seed(t.owner.db, opts);
    const d1 = await seedDigest(t.owner.db);
    await seed(t.owner.db, opts);
    const d2 = await seedDigest(t.owner.db);
    expect(d2).toBe(d1);

    expect(first).toMatchObject({ users: 12, organizations: 2, boards: 4, tasks: 160 });
    expect(await count("user")).toBe(12);
    expect(await count("account")).toBe(0);
    expect(await count("tasks")).toBe(160);
    expect(await count("audit_events")).toBe(600);
    expect(await count("board_columns", `board_id = '${SEED_BOARDS[0].id}'`)).toBe(4);
    expect(await count("tasks", `board_id = '${SEED_BOARDS[0].id}'`)).toBe(40);
    expect(await count("user", "email not like '%@example.com'")).toBe(0);
  }, 60_000);

  it("changes the digest when the seed changes", async () => {
    await seed(t.owner.db, opts);
    const d1 = await seedDigest(t.owner.db);
    await seed(t.owner.db, { ...opts, rngSeed: 99 });
    expect(await seedDigest(t.owner.db)).not.toBe(d1);
    await seed(t.owner.db, opts);
  }, 60_000);

  it("keeps board_events seq contiguous and equal to boards.last_seq", async () => {
    await seed(t.owner.db, opts);
    const r = await t.owner.db.execute(
      sql`select b.id, b.last_seq::int as last_seq, count(e.*)::int as n, min(e.seq)::int as lo, max(e.seq)::int as hi
          from boards b left join board_events e on e.board_id = b.id group by b.id, b.last_seq`,
    );
    expect(r.rows).toHaveLength(4);
    for (const row of r.rows as { last_seq: number; n: number; lo: number; hi: number }[]) {
      expect(row.lo).toBe(1);
      expect(row.hi).toBe(row.last_seq);
      expect(row.n).toBe(row.last_seq);
    }
  }, 60_000);

  it("seeds Globex at its free-plan limits and Acme on Pro", async () => {
    await seed(t.owner.db, opts);
    const g = SEED_ORGS.globex.id;
    expect(await count("boards", `organization_id = '${g}' and archived_at is null`)).toBe(
      PLAN_LIMITS.free.boards,
    );
    expect(await count("member", `organization_id = '${g}'`)).toBe(PLAN_LIMITS.free.seats);
    const usage = await t.owner.db.execute(
      sql`select count, period_start::text as p from usage_counters where organization_id = ${g} and metric = 'ai_actions'`,
    );
    expect((usage.rows[0] as { count: number }).count).toBe(PLAN_LIMITS.free.aiActionsPerMonth);
    expect((usage.rows[0] as { p: string }).p).toBe("2026-11-01");
    expect(await count("ai_calls", `organization_id = '${g}'`)).toBe(
      PLAN_LIMITS.free.aiActionsPerMonth,
    );
    const plans = await t.owner.db.execute(sql`select organization_id, plan from subscriptions`);
    expect(
      Object.fromEntries(
        (plans.rows as { organization_id: string; plan: string }[]).map((p) => [
          p.organization_id,
          p.plan,
        ]),
      ),
    ).toEqual({
      [SEED_ORGS.acme.id]: "pro",
      [g]: "free",
    });
  }, 60_000);

  it("stores the poisoned tasks and one user in both organizations", async () => {
    await seed(t.owner.db, opts);
    expect(await count("tasks", "description like '%CANARY-%'")).toBeGreaterThanOrEqual(8);
    const multi = await t.owner.db.execute(
      sql`select user_id from member group by user_id having count(*) > 1`,
    );
    expect(multi.rows).toHaveLength(1);
  }, 60_000);
});

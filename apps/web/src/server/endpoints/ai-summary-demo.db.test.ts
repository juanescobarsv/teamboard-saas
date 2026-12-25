import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/db/client";
import { seed } from "@/db/seed";
import { resetEnvCache } from "@/lib/env";
import { SEED_BOARDS, SEED_ORGS, SEED_USERS } from "@/lib/seed-manifest";
import { closeGuardDb } from "@/server/ai/budget";
import type { SummaryFrame } from "@/server/ai/summary";
import { unsafeMintOrgContext } from "@/server/auth/org-context";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { weeklySummary } from "./ai-summary";
import { create as createTask } from "./tasks";

/** The public demo: replay provider, a seed date unrelated to today, no SEED_REFERENCE_DATE. */
describe.skipIf(!dbAvailable)("weekly summary on the seeded demo (real Postgres)", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await createTestDatabase();
    vi.stubEnv("DATABASE_URL_APP", db.appUrl);
    vi.stubEnv("BETTER_AUTH_SECRET", "a".repeat(32));
    vi.stubEnv("BILLING_FAKE_WEBHOOK_SECRET", "b".repeat(32));
    vi.stubEnv("AI_PROVIDER", "replay");
    vi.stubEnv("SEED_REFERENCE_DATE", "");
    resetEnvCache();
    await closeDb();
  }, 120_000);
  beforeEach(async () => {
    await seed(db.owner.db, { referenceDate: new Date("2026-10-07T12:00:00Z"), rngSeed: 20261129 });
    // Globex is seeded at its monthly AI limit in whichever month the seed ran.
    await db.owner.db.execute(sql`delete from usage_counters`);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    resetEnvCache();
    await closeGuardDb();
    await closeDb();
    await db.close();
  });

  const ownerOf = (org: "acme" | "globex") =>
    unsafeMintOrgContext({
      organizationId: SEED_ORGS[org].id,
      userId: org === "acme" ? SEED_USERS.avery.id : SEED_USERS.gina.id,
      role: "owner",
    });
  const summarize = async (b: (typeof SEED_BOARDS)[number]): Promise<SummaryFrame[]> => {
    const res = await weeklySummary.run(ownerOf(b.org), { boardId: b.id });
    if (!res.ok) throw new Error(`${b.id}: ${res.error.code}`);
    const body = await (res.data as Response).text();
    return body
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as SummaryFrame);
  };

  it("answers every seeded board with cited items and names the week", async () => {
    for (const b of SEED_BOARDS) {
      const out = await summarize(b);
      expect(out.at(-1), b.id).toMatchObject({
        type: "done",
        ok: true,
        recording: true,
        weekEnding: "2026-10-07",
      });
      const items = out.filter((f) => f.type === "item");
      expect(items.length, b.id).toBeGreaterThan(1);
      expect(
        items.some((i) => i.citations.length > 0),
        b.id,
      ).toBe(true);
      const counts = out[0] as Extract<SummaryFrame, { type: "counts" }>;
      expect(counts.created, b.id).toBeGreaterThan(0);
    }
  });

  it("still answers after a visitor changed the board", async () => {
    const [b] = SEED_BOARDS;
    const col = await db.owner.db.execute<{ id: string }>(
      sql`select id from board_columns where board_id = ${b.id} order by position limit 1`,
    );
    const made = await createTask.run(ownerOf(b.org), {
      boardId: b.id,
      columnId: col.rows[0]!.id,
      title: "Visitor task",
      mutationId: crypto.randomUUID(),
    });
    expect(made.ok).toBe(true);
    const out = await summarize(b);
    expect(out.at(-1)).toMatchObject({ type: "done", ok: true, recording: true });
    expect(out.filter((f) => f.type === "item").length).toBeGreaterThan(1);
  });
});

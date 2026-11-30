import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb } from "@/db/client";
import { seed } from "@/db/seed";
import { resetEnvCache } from "@/lib/env";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { RECORDINGS } from "../../../fixtures/llm/replay";
import { loadDemoBoards, runDemo, seedReferenceInstant } from "../../../evals/demo";
import { CURATED_SENTENCES } from "./nl-create";
import { createReplayProvider } from "./replay";

/**
 * The committed demo recordings (T33) answer every request the app makes on the seeded demo: each
 * curated sentence on every seeded board, and each board's week ending at the seed's reference
 * instant. Seeded here with another reference date than the recording run, so the hit also proves
 * the prompts carry no absolute date. A prompt change that alters a replay key fails this test.
 */
describe.skipIf(!dbAvailable)("demo recordings (real Postgres, canonical seed)", () => {
  let db: TestDatabase;
  const prev = process.env.DATABASE_URL_APP;
  const date = "2026-12-15";

  beforeAll(async () => {
    db = await createTestDatabase();
    await seed(db.owner.db, { referenceDate: seedReferenceInstant(date), rngSeed: 20261129 });
    process.env.DATABASE_URL_APP = db.appUrl;
    resetEnvCache();
    await closeDb();
  }, 120_000);

  afterAll(async () => {
    await closeDb();
    await db.close();
    if (prev === undefined) delete process.env.DATABASE_URL_APP;
    else process.env.DATABASE_URL_APP = prev;
    resetEnvCache();
  });

  it("serves every curated sentence and every seeded week from a recording", async () => {
    const boards = await loadDemoBoards(seedReferenceInstant(date));
    expect(boards).toHaveLength(4);
    const run = await runDemo(boards, createReplayProvider(RECORDINGS), date);
    expect(run.drafts).toHaveLength(4 * CURATED_SENTENCES.length);
    expect(run.drafts.filter((d) => d.outcome.status !== "ok")).toEqual([]);
    expect(run.summaries.map((s) => s.boardId)).toEqual(boards.map((b) => b.boardId));
    for (const s of run.summaries) expect(s.text.trim().length).toBeGreaterThan(0);
    for (const rec of Object.values(RECORDINGS))
      expect(rec).toMatchObject({
        provider: "claude-cli",
        model: expect.stringMatching(/^claude-/),
      });
  });

  it("re-anchors a recorded offset to the day it is asked", async () => {
    const [board] = await loadDemoBoards(seedReferenceInstant(date));
    const run = await runDemo([board!], createReplayProvider(RECORDINGS), date);
    const tomorrow = run.drafts.find((d) => d.sentence.includes("tomorrow"))!;
    expect(tomorrow.outcome.draft.dueDate).toBe("2026-12-16");
  });
});

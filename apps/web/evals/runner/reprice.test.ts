import { describe, expect, it } from "vitest";
import { repriceFrom } from "./reprice";
import type { CaseResult, RunResult } from "./types";

const kase = (id: string, costUsd: number | null, latencyMs = 5000): CaseResult => ({
  id,
  kind: "standard",
  latencyMs,
  model: "claude-haiku-5-5",
  costUsd,
  error: null,
  scores: { schemaValid: 1 },
});

const run = (results: CaseResult[], extra: Partial<RunResult> = {}): RunResult => ({
  suite: "nl",
  split: "heldout",
  provider: "claude-cli",
  model: "claude-haiku-5-5",
  date: "2026-11-30",
  datasetVersion: "v1",
  datasetHash: "h",
  subject: "product",
  judgeModel: null,
  cases: results.length,
  errors: 0,
  scores: { latencyP95Ms: 6000, medianCostUsd: 0.004, schemaValidRate: 1 },
  priceTableAsOf: "2026-11-29",
  results,
  ...extra,
});

describe("repriceFrom", () => {
  it("takes each case's cost from the replay and keeps latency and quality scores", () => {
    const live = run([kase("a", 0.004), kase("b", 0.005), kase("c", 0.003)]);
    const replay = run([kase("a", 0.0004, 1), kase("b", 0.0005, 1), kase("c", 0.0003, 1)], {
      provider: "replay",
      priceTableAsOf: "2026-11-30",
    });
    const out = repriceFrom(live, replay);
    expect(out.results.map((r) => [r.costUsd, r.latencyMs])).toEqual([
      [0.0004, 5000],
      [0.0005, 5000],
      [0.0003, 5000],
    ]);
    expect(out.scores).toEqual({ latencyP95Ms: 6000, medianCostUsd: 0.0004, schemaValidRate: 1 });
    expect(out).toMatchObject({ provider: "claude-cli", priceTableAsOf: "2026-11-30" });
  });

  it("refuses a replay with errors, missing cases or another suite", () => {
    const live = run([kase("a", 0.004)]);
    expect(() => repriceFrom(live, run([kase("a", 1)], { errors: 1 }))).toThrow(/errored/);
    expect(() => repriceFrom(live, run([kase("z", 1)]))).toThrow(/not replayed/);
    expect(() => repriceFrom(live, run([kase("a", 1)], { suite: "summary" }))).toThrow(/differs/);
  });
});

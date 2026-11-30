/**
 * Deterministic scorers on the committed recordings (CI job `evals`): replaying each committed
 * held-out claude-cli run through the product subject (and the judge, for the summary suite) must
 * reproduce that run's scores exactly, except latency, and with no errored case. This proves the
 * published numbers come from the committed recordings and that the prompts have not drifted from
 * them (a prompt change alters the replay keys and turns every case into a miss).
 */
import { describe, expect, it } from "vitest";
import { createProvider } from "@/server/ai";
import { RECORDINGS } from "../fixtures/llm/replay";
import { loadDataset } from "./dataset";
import { createJudge } from "./runner/judge";
import { createProductSubject } from "./runner/product";
import { EVAL_RECORDINGS_DIR, loadRecordings } from "./runner/recorder";
import { readRuns } from "./runner/results";
import { runSuite } from "./runner/run";
import { SUITES, type RunResult, type Scores } from "./runner/types";

const dataset = loadDataset();
const provider = createProvider("replay", {
  recordings: { ...RECORDINGS, ...loadRecordings(EVAL_RECORDINGS_DIR) },
});
const live = readRuns().filter((r) => r.split === "heldout" && r.provider === "claude-cli");
const latest = (suite: string): RunResult | undefined =>
  live.filter((r) => r.suite === suite).sort((a, b) => b.date.localeCompare(a.date))[0];

const withoutLatency = (s: Scores) =>
  Object.fromEntries(Object.entries(s).filter(([k]) => !/^latencyP\d+Ms$/.test(k)));

describe("committed held-out runs replay from their recordings", () => {
  it.each(SUITES)("%s", async (suite) => {
    const run = latest(suite);
    expect(run, `no committed held-out claude-cli ${suite} run`).toBeDefined();
    const replay = await runSuite({
      suite,
      split: "heldout",
      dataset,
      subject: createProductSubject(provider),
      provider: "replay",
      judge: run!.judgeModel ? createJudge(provider) : null,
    });
    expect(replay.errors).toBe(0);
    expect(replay.cases).toBe(run!.cases);
    expect(replay.datasetHash).toBe(run!.datasetHash);
    expect(replay.priceTableAsOf).toBe(run!.priceTableAsOf);
    expect(withoutLatency(replay.scores)).toEqual(withoutLatency(run!.scores));
    expect(replay.results.map((r) => [r.id, r.costUsd, r.scores])).toEqual(
      run!.results.map((r) => [r.id, r.costUsd, r.scores]),
    );
  });
});

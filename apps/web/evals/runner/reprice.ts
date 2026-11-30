/**
 * Re-prices committed live runs with the current `PRICE_TABLE` (T33). A live run stores each
 * case's cost estimate, not its token usage, so the usage is read back by replaying the run's own
 * recordings through the same subject: same outputs, same recorded usage, new prices. Latency and
 * every quality score of the live run are kept as they are.
 *
 *   pnpm --filter @teamboard/web exec tsx evals/runner/reprice.ts
 */
import { createProvider } from "@/server/ai";
import { PRICE_TABLE } from "@/server/ai/calls";
import { RECORDINGS } from "../../fixtures/llm/replay";
import { loadDataset } from "../dataset";
import { EVAL_RECORDINGS_DIR, loadRecordings } from "./recorder";
import { readRuns, RESULTS_DIR, writeRun } from "./results";
import { runSuite } from "./run";
import { percentile } from "./scorers";
import { createProductSubject } from "./product";
import type { RunResult } from "./types";

/** `live` with every case's cost taken from `replay` (the same cases replayed) and the median recomputed. */
export function repriceFrom(live: RunResult, replay: RunResult): RunResult {
  if (live.suite !== replay.suite || live.split !== replay.split)
    throw new Error("reprice: suite or split differs");
  if (replay.errors > 0) throw new Error(`reprice: ${replay.errors} replayed cases errored`);
  const costs = new Map(replay.results.map((r) => [r.id, r.costUsd]));
  const results = live.results.map((r) => {
    if (!costs.has(r.id)) throw new Error(`reprice: case ${r.id} was not replayed`);
    return { ...r, costUsd: costs.get(r.id) ?? null };
  });
  const known = results.map((r) => r.costUsd).filter((c): c is number => c !== null);
  return {
    ...live,
    results,
    scores: { ...live.scores, medianCostUsd: percentile(known, 0.5) },
    priceTableAsOf: replay.priceTableAsOf,
  };
}

async function main(): Promise<void> {
  const dataset = loadDataset();
  const provider = createProvider("replay", {
    recordings: { ...RECORDINGS, ...loadRecordings(EVAL_RECORDINGS_DIR) },
  });
  for (const live of readRuns(RESULTS_DIR).filter((r) => r.provider === "claude-cli")) {
    if (live.priceTableAsOf === PRICE_TABLE.asOf) continue;
    const replay = await runSuite({
      suite: live.suite,
      split: live.split,
      dataset,
      subject: createProductSubject(provider),
      provider: "replay",
    });
    const path = writeRun(repriceFrom(live, replay));
    console.log(`${live.suite}/${live.split}: repriced (${PRICE_TABLE.asOf}) in ${path}`);
  }
}

if (process.argv[1]?.endsWith("reprice.ts")) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

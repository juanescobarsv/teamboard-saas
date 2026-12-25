/**
 * Score gate (`pnpm evals:check`): the latest committed held-out run of each suite must meet
 * every PRD target, carry the current dataset hash and have no errored cases. Fake runs are
 * never compared. The agent evals are gated by `agent/check.ts`.
 */
import { AGENT_TARGETS, checkAgentResults } from "./agent/check";
import { loadAgentDataset } from "./agent/dataset";
import { AGENT_RESULTS_DIR, readAgentResults } from "./agent/results";
import { promptHash } from "./agent/run";
import { loadDataset } from "./dataset";
import { readRuns, RESULTS_DIR } from "./runner/results";
import type { RunResult } from "./runner/types";
import { REQUIRED, TARGETS, type Target } from "./targets";

export type CheckInput = {
  runs: readonly RunResult[];
  targets: readonly Target[];
  required: boolean;
  datasetHash: string;
};

export type CheckOutcome = {
  ok: boolean;
  failures: string[];
  warnings: string[];
  passes: string[];
};

const where = (r: RunResult) => `${r.date} ${r.provider}/${r.model}`;

function latest(runs: readonly RunResult[], t: Target): RunResult | undefined {
  return runs
    .filter((r) => r.split === "heldout" && r.provider !== "fake" && r.suite === t.suite)
    .filter((r) => t.provider === undefined || r.provider === t.provider)
    .reduce<RunResult | undefined>(
      (best, r) => (!best || r.date >= best.date ? r : best),
      undefined,
    );
}

export function checkScores({ runs, targets, required, datasetHash }: CheckInput): CheckOutcome {
  const failures = new Set<string>();
  const warnings = new Set<string>();
  const passes: string[] = [];
  const missing = (msg: string) => (required ? failures : warnings).add(msg);

  for (const t of targets) {
    const run = latest(runs, t);
    if (!run) {
      missing(`${t.label}: no held-out ${t.suite} result yet`);
      continue;
    }
    if (run.datasetHash !== datasetHash) {
      failures.add(
        `${t.suite} (${where(run)}): dataset hash ${run.datasetHash.slice(0, 12)} is stale`,
      );
      continue;
    }
    // Errored cases score as passes in the injection suite and drop out of summary denominators,
    // so a run with any error is rejected outright, whether or not targets are required yet.
    if (run.errors > 0) {
      failures.add(
        `${t.suite} (${where(run)}): ${run.errors} of ${run.cases} cases errored; rerun`,
      );
      continue;
    }
    const value = run.scores[t.metric];
    if (value === null || value === undefined) {
      missing(`${t.label}: not measured in ${where(run)}`);
      continue;
    }
    const low = t.min !== undefined && value < t.min;
    const high = t.max !== undefined && value > t.max;
    const bound = t.min !== undefined ? `>= ${t.min}` : `<= ${t.max}`;
    const line = `${t.label}: ${value} (target ${bound}, ${where(run)})`;
    if (low || high) failures.add(line);
    else passes.push(line);
  }
  return { ok: failures.size === 0, failures: [...failures], warnings: [...warnings], passes };
}

export function main(
  dir: string = RESULTS_DIR,
  log = console.log,
  agentDir = AGENT_RESULTS_DIR,
): number {
  const outcome = checkScores({
    runs: readRuns(dir),
    targets: TARGETS,
    required: REQUIRED,
    datasetHash: loadDataset().hash,
  });
  const agents = checkAgentResults({
    results: readAgentResults(agentDir),
    targets: AGENT_TARGETS,
    datasetHash: loadAgentDataset().hashes.heldout,
    promptHash: promptHash(),
  });
  const ok = outcome.ok && agents.failures.length === 0;
  for (const p of [...outcome.passes, ...agents.passes]) log(`pass  ${p}`);
  for (const w of outcome.warnings) log(`warn  ${w}`);
  for (const f of [...outcome.failures, ...agents.failures]) log(`FAIL  ${f}`);
  log(ok ? "evals:check passed" : "evals:check failed");
  return ok ? 0 : 1;
}

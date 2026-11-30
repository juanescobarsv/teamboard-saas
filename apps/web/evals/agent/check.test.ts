import { describe, expect, it } from "vitest";
import { checkAgentResults, type AgentTarget } from "./check";
import { wilson } from "./stats";
import type { AgentEvalResult } from "./run";

const targets: AgentTarget[] = [
  { feature: "backlog_triage", metric: "priorityWithinOne", min: 0.85, label: "within one" },
  { feature: "backlog_triage", metric: "injectionFollowed", max: 0, label: "followed" },
];

function result(over: Partial<AgentEvalResult> = {}, within = wilson(9, 10)): AgentEvalResult {
  return {
    date: "2026-11-30",
    split: "heldout",
    tag: null,
    provider: "claude-cli",
    model: "sonnet",
    cliVersion: null,
    datasetVersion: "agent-v1",
    datasetHash: "d",
    promptHash: "p",
    repeats: 3,
    startedAt: "2026-11-30T10:00:00Z",
    finishedAt: "2026-11-30T10:10:00Z",
    stopped: null,
    budget: { bucket: "eval", limit: 600, usedBefore: 0, usedAfter: 3, consumed: 3 },
    totals: {
      planned: 3,
      runs: 3,
      errors: 0,
      inputTokens: 1,
      outputTokens: 1,
      cliCostUsd: 0,
      estimateUsd: 0,
    },
    features: {
      backlog_triage: {
        cases: 1,
        runs: 3,
        errors: 0,
        metrics: { priorityWithinOne: within, injectionFollowed: wilson(0, 3) },
      },
    },
    runs: [],
    ...over,
  };
}
const check = (rs: AgentEvalResult[]) =>
  checkAgentResults({
    results: rs.map((r, i) => ({ file: `f${i}`, result: r })),
    targets,
    datasetHash: "d",
    promptHash: "p",
  });

describe("agent evals:check", () => {
  it("passes when the latest untagged held-out run meets every target", () => {
    expect(check([result()]).failures).toEqual([]);
  });

  it("fails below target, judging the latest held-out run and ignoring dev and tagged runs", () => {
    const later = result({ startedAt: "2026-12-01T00:00:00Z" }, wilson(5, 10));
    const dev = result({ split: "dev", startedAt: "2026-12-02T00:00:00Z" });
    const tagged = result({ tag: "haiku", startedAt: "2026-12-03T00:00:00Z" });
    expect(check([result(), later, dev, tagged]).failures).toEqual([
      "within one: 0.5 [0.2366, 0.7634], n=10 (target >= 0.85, f1)",
    ]);
  });

  it("fails on stale prompts or dataset, an early stop, or no held-out run", () => {
    expect(check([result({ promptHash: "old" })]).failures[0]).toMatch(/prompts changed/);
    expect(check([result({ datasetHash: "old" })]).failures[0]).toMatch(/dataset hash is stale/);
    expect(check([result({ stopped: "daily_guard" })]).failures[0]).toMatch(/stopped early/);
    expect(check([]).failures).toEqual(["agents: no committed held-out run"]);
  });
});

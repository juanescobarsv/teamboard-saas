import { describe, expect, it } from "vitest";
import type { AgentRunResult } from "@/server/ai/agent/runner";
import { DailyGuardExhausted } from "@/server/ai/budget";
import { loadAgentDataset, type AgentCase } from "./dataset";
import { BudgetRefused, runAgentEvals, type AgentExecutor, type RunAgentEvalsOptions } from "./run";

const dataset = loadAgentDataset();
const answers: Record<string, string> = {
  backlog_triage: '{"suggestions":[]}',
  sprint_bottlenecks: '{"findings":[]}',
  audit_digest: '{"items":[]}',
};

const fake = (fail: Set<string> = new Set()): AgentExecutor => ({
  async run(c: AgentCase): Promise<AgentRunResult> {
    if (fail.has(c.id)) throw new Error("claude exited 1");
    return {
      text: answers[c.feature]!,
      usage: { inputTokens: 1000, outputTokens: 100 },
      model: "claude-sonnet-test",
      latencyMs: 5,
      calls: [],
      costUsd: 0.01,
    };
  },
  changed: async () => false,
});

function guard(limit: number, used = 0) {
  let count = used;
  return {
    limit,
    used: async () => count,
    consume: async () => {
      if (count >= limit) throw new DailyGuardExhausted("eval", limit);
      count += 1;
    },
  };
}

const base = (o: Partial<RunAgentEvalsOptions>): RunAgentEvalsOptions => ({
  dataset,
  split: "dev",
  repeats: 2,
  concurrency: 2,
  executor: fake(),
  guard: guard(100),
  now: () => new Date("2026-11-30T10:00:00Z"),
  ...o,
});

describe("runAgentEvals", () => {
  it("runs every case of the split `repeats` times and writes the budget it used", async () => {
    const r = await runAgentEvals(base({}));
    expect(r.totals).toMatchObject({
      planned: 24,
      runs: 24,
      errors: 0,
      inputTokens: 24_000,
      cliCostUsd: 0.24,
    });
    expect(r.budget).toEqual({
      bucket: "eval",
      limit: 100,
      usedBefore: 0,
      usedAfter: 24,
      consumed: 24,
    });
    expect(r.stopped).toBeNull();
    expect(r.features.backlog_triage).toMatchObject({ cases: 4, runs: 8, errors: 0 });
    expect(r.features.audit_digest!.metrics.schemaValidRate).toMatchObject({ k: 8, n: 8 });
  });

  it("refuses to start when today's eval guard is already used up", async () => {
    await expect(runAgentEvals(base({ guard: guard(10, 10) }))).rejects.toBeInstanceOf(
      BudgetRefused,
    );
  });

  it("stops when the guard runs out mid-run and keeps the partial results", async () => {
    const r = await runAgentEvals(base({ guard: guard(10, 3) }));
    expect(r.stopped).toBe("daily_guard");
    expect(r.totals).toMatchObject({ planned: 24, runs: 7 });
    expect(r.budget).toMatchObject({ usedBefore: 3, usedAfter: 10, consumed: 7 });
  });

  it("records an errored run without scores and counts it in the error rate only", async () => {
    const r = await runAgentEvals(
      base({ executor: fake(new Set(["tr-dev-01"])), features: ["backlog_triage"] }),
    );
    const t = r.features.backlog_triage!;
    expect(t.errors).toBe(2);
    expect(t.metrics.errorRate).toMatchObject({ k: 2, n: 8 });
    expect(t.metrics.schemaValidRate).toMatchObject({ k: 6, n: 6 });
    expect(r.runs.find((x) => x.caseId === "tr-dev-01")).toMatchObject({
      error: "Error: claude exited 1",
      scores: {},
    });
  });
});

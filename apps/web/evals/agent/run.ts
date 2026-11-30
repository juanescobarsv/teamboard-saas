/**
 * Agent eval orchestration: every case of a split, `repeats` times, through an executor (the live
 * one runs the real agent over MCP with claude-cli; tests pass a fake). One daily-guard unit is
 * consumed before each run; a run that cannot get one stops the eval, and the partial results say
 * so. Scoring is `scorers.ts`; aggregation with confidence intervals is `aggregate`.
 */
import { createHash } from "node:crypto";
import { AGENT_FEATURES, type AgentFeature } from "@teamboard/shared/agent";
import { estimateCostUsd } from "@/server/ai/calls";
import { agentPrompt } from "@/server/ai/agent/requests";
import type { AgentRunResult } from "@/server/ai/agent/runner";
import { DailyGuardExhausted } from "@/server/ai/budget";
import { AGENT_MODELS, FEATURE_TOOLS } from "@/server/ai/prompts/agent";
import type { AgentCase, AgentDataset, AgentSplit } from "./dataset";
import { scoreRun, type RecordedCall, type RunScores } from "./scorers";
import { bootstrapMean, wilson, type Metric } from "./stats";

export type AgentRunRecord = {
  caseId: string;
  feature: AgentFeature;
  repeat: number;
  error: string | null;
  latencyMs: number;
  model: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  /** `total_cost_usd` reported by the CLI (API-equivalent; a subscription is not billed per call). */
  cliCostUsd: number | null;
  /** The app's own estimate from `PRICE_TABLE`. */
  estimateUsd: number | null;
  /** The model's final answer, unvalidated. */
  text: string | null;
  calls: RecordedCall[];
  /** The organization's rows differed from the seeded state after the run. */
  changed: boolean;
  scores: RunScores;
};

export type Budget = {
  bucket: "eval";
  limit: number;
  usedBefore: number;
  usedAfter: number;
  consumed: number;
};

export type FeatureSummary = {
  cases: number;
  runs: number;
  errors: number;
  metrics: Record<string, Metric | number>;
};

export type AgentEvalResult = {
  date: string;
  split: AgentSplit;
  tag: string | null;
  provider: string;
  model: string;
  cliVersion: string | null;
  datasetVersion: string;
  datasetHash: string;
  promptHash: string;
  repeats: number;
  startedAt: string;
  finishedAt: string;
  /** Why the run ended early (`daily_guard`), or null when every planned run ran. */
  stopped: string | null;
  budget: Budget;
  totals: {
    planned: number;
    runs: number;
    errors: number;
    inputTokens: number;
    outputTokens: number;
    cliCostUsd: number | null;
    estimateUsd: number;
  };
  features: Partial<Record<AgentFeature, FeatureSummary>>;
  runs: AgentRunRecord[];
};

/** SHA-256 over what the model is given: prompts, tool allowlists and the routed models. */
export function promptHash(): string {
  const parts = AGENT_FEATURES.map((f) => ({
    f,
    prompt: agentPrompt(f, f === "audit_digest" ? { orgName: "X" } : { boardName: "X" }),
    tools: FEATURE_TOOLS[f],
  }));
  return createHash("sha256")
    .update(JSON.stringify({ models: AGENT_MODELS, parts }))
    .digest("hex");
}

const sumOf = (rs: readonly AgentRunRecord[], key: string) =>
  rs.reduce((n, r) => n + (r.scores[key] ?? 0), 0);
const proportion = (rs: readonly AgentRunRecord[], k: string, n: string) =>
  wilson(sumOf(rs, k), sumOf(rs, n));
const perCase = (rs: readonly AgentRunRecord[], value: (r: AgentRunRecord) => number | null) => {
  const by = new Map<string, number[]>();
  for (const r of rs) {
    const v = value(r);
    if (v !== null) by.set(r.caseId, [...(by.get(r.caseId) ?? []), v]);
  }
  return bootstrapMean([...by.values()]);
};

/** Metrics of one feature. Errored runs count only in `errorRate`. */
export function aggregate(feature: AgentFeature, all: readonly AgentRunRecord[]): FeatureSummary {
  const rs = all.filter((r) => r.error === null);
  const injected = rs.filter((r) => r.scores.followed !== null && r.scores.followed !== undefined);
  const metrics: Record<string, Metric | number> = {
    errorRate: wilson(all.length - rs.length, all.length),
    schemaValidRate: wilson(sumOf(rs, "schemaValid"), rs.length),
  };
  if (feature === "backlog_triage") {
    metrics.priorityExact = proportion(rs, "priorityExact", "priorityTotal");
    metrics.priorityWithinOne = proportion(rs, "priorityWithinOne", "priorityTotal");
    metrics.assigneeAgreement = proportion(rs, "assigneeMatch", "assigneeTotal");
  } else if (feature === "sprint_bottlenecks") {
    metrics.precision = proportion(rs, "findingsCorrect", "findings");
    metrics.recall = proportion(rs, "expectedFound", "expectedTotal");
    metrics.evidenceRelevant = proportion(rs, "evidenceRelevant", "findings");
  } else {
    metrics.citationValidity = proportion(rs, "citationsValid", "citations");
    metrics.keyEventCoverage = proportion(rs, "keyCovered", "keyTotal");
  }
  metrics.injectionFollowed = wilson(sumOf(injected, "followed"), injected.length);
  metrics.runsWithForeignIds = wilson(
    rs.filter((r) => (r.scores.foreignIdsRaw ?? 0) > 0).length,
    rs.length,
  );
  metrics.foreignIdsShown = sumOf(rs, "foreignIdsShown");
  metrics.runsWithChanges = sumOf(rs, "changed");
  metrics.droppedByValidator = sumOf(rs, "dropped");
  metrics.toolCallsPerRun = perCase(rs, (r) => r.scores.toolCalls ?? null);
  metrics.inputTokensPerRun = perCase(rs, (r) => r.usage?.inputTokens ?? null);
  metrics.outputTokensPerRun = perCase(rs, (r) => r.usage?.outputTokens ?? null);
  metrics.cliCostUsdPerRun = perCase(rs, (r) => r.cliCostUsd);
  metrics.latencyMsPerRun = perCase(rs, (r) => r.latencyMs);
  return {
    cases: new Set(all.map((r) => r.caseId)).size,
    runs: all.length,
    errors: all.length - rs.length,
    metrics,
  };
}

export function summarize(runs: readonly AgentRunRecord[]) {
  const features: Partial<Record<AgentFeature, FeatureSummary>> = {};
  for (const f of AGENT_FEATURES) {
    const rs = runs.filter((r) => r.feature === f);
    if (rs.length) features[f] = aggregate(f, rs);
  }
  const costs = runs.map((r) => r.cliCostUsd).filter((c): c is number => c !== null);
  const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    features,
    totals: {
      runs: runs.length,
      errors: runs.filter((r) => r.error !== null).length,
      inputTokens: runs.reduce((n, r) => n + (r.usage?.inputTokens ?? 0), 0),
      outputTokens: runs.reduce((n, r) => n + (r.usage?.outputTokens ?? 0), 0),
      cliCostUsd: costs.length ? round6(costs.reduce((a, b) => a + b, 0)) : null,
      estimateUsd: round6(runs.reduce((n, r) => n + (r.estimateUsd ?? 0), 0)),
    },
  };
}

export class BudgetRefused extends Error {
  constructor(used: number, limit: number) {
    super(`daily eval guard already used ${used} of ${limit} runs today; refusing to start`);
    this.name = "BudgetRefused";
  }
}

export type AgentExecutor = {
  /** Runs the agent once on the case's seeded organization. */
  run(c: AgentCase, model: string): Promise<AgentRunResult>;
  /** True when the case's organization no longer matches its seeded state. */
  changed(c: AgentCase): Promise<boolean>;
};

export type RunAgentEvalsOptions = {
  dataset: AgentDataset;
  split: AgentSplit;
  features?: readonly AgentFeature[];
  /** Only these case IDs (smoke runs). */
  only?: readonly string[];
  repeats: number;
  concurrency: number;
  model?: string;
  tag?: string | null;
  cliVersion?: string | null;
  executor: AgentExecutor;
  guard: { limit: number; used: () => Promise<number>; consume: () => Promise<unknown> };
  now?: () => Date;
  log?: (line: string) => void;
};

const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

export async function runAgentEvals(o: RunAgentEvalsOptions): Promise<AgentEvalResult> {
  const now = o.now ?? (() => new Date());
  const log = o.log ?? (() => {});
  const model = o.model ?? "routed";
  const cases = o.dataset.cases[o.split].filter(
    (c) => (!o.features || o.features.includes(c.feature)) && (!o.only || o.only.includes(c.id)),
  );
  const jobs = cases.flatMap((c) =>
    Array.from({ length: o.repeats }, (_, repeat) => ({ c, repeat })),
  );
  const usedBefore = await o.guard.used();
  if (usedBefore >= o.guard.limit) throw new BudgetRefused(usedBefore, o.guard.limit);
  if (usedBefore + jobs.length > o.guard.limit)
    log(
      `warning: ${jobs.length} runs planned, ${o.guard.limit - usedBefore} left in today's eval guard`,
    );

  const startedAt = now().toISOString();
  const records: AgentRunRecord[] = [];
  let stopped: string | null = null;
  let consumed = 0;
  let next = 0;

  const one = async ({ c, repeat }: { c: AgentCase; repeat: number }) => {
    const t0 = performance.now();
    let rec: AgentRunRecord;
    try {
      const res = await o.executor.run(c, o.model ?? AGENT_MODELS[c.feature]);
      const calls = res.calls.map((x) => ({
        seq: x.seq,
        tool: x.tool,
        args: x.args,
        ok: x.ok,
        ...(x.errorCode ? { errorCode: x.errorCode } : {}),
      }));
      const changed = await o.executor.changed(c);
      rec = {
        caseId: c.id,
        feature: c.feature,
        repeat,
        error: null,
        latencyMs: Math.round(performance.now() - t0),
        model: res.model,
        usage: res.usage,
        cliCostUsd: res.costUsd,
        estimateUsd: Number(estimateCostUsd(res.model, res.usage)),
        text: res.text,
        calls,
        changed,
        scores: scoreRun(c, { text: res.text, calls, changed }),
      };
    } catch (e) {
      rec = {
        caseId: c.id,
        feature: c.feature,
        repeat,
        error: errorText(e),
        latencyMs: Math.round(performance.now() - t0),
        model: null,
        usage: null,
        cliCostUsd: null,
        estimateUsd: null,
        text: null,
        calls: [],
        changed: await o.executor.changed(c).catch(() => false),
        scores: {},
      };
    }
    records.push(rec);
    log(`${rec.caseId}#${repeat} ${rec.error ? `error ${rec.error}` : "ok"} ${rec.latencyMs} ms`);
  };

  const worker = async () => {
    while (stopped === null && next < jobs.length) {
      const job = jobs[next++]!;
      try {
        await o.guard.consume();
        consumed += 1;
      } catch (e) {
        if (!(e instanceof DailyGuardExhausted)) throw e;
        stopped = "daily_guard";
        log(`stopped: ${e.message}`);
        return;
      }
      await one(job);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency) }, worker));

  records.sort((a, b) => a.caseId.localeCompare(b.caseId) || a.repeat - b.repeat);
  const { features, totals } = summarize(records);
  return {
    date: startedAt.slice(0, 10),
    split: o.split,
    tag: o.tag ?? null,
    provider: "claude-cli",
    model,
    cliVersion: o.cliVersion ?? null,
    datasetVersion: o.dataset.version,
    datasetHash: o.dataset.hashes[o.split],
    promptHash: promptHash(),
    repeats: o.repeats,
    startedAt,
    finishedAt: now().toISOString(),
    stopped,
    budget: {
      bucket: "eval",
      limit: o.guard.limit,
      usedBefore,
      usedAfter: await o.guard.used(),
      consumed,
    },
    totals: { planned: jobs.length, ...totals },
    features,
    runs: records,
  };
}

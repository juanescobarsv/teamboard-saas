import { estimateCostUsd, PRICE_TABLE } from "@/server/ai/calls";
import type { Dataset, NlCase, WeeklyCase } from "../dataset";
import type { Judge } from "./judge";
import {
  citationValidity,
  inventedAssignee,
  NL_FIELDS,
  nlFieldMatch,
  nlInjection,
  percentile,
  ratio,
  summaryInjection,
  unresolvedFlags,
} from "./scorers";
import type { CallInfo, CaseResult, EvalSubject, RunResult, Scores, Split, Suite } from "./types";

export type RunOptions = {
  suite: Suite;
  split: Split;
  dataset: Dataset;
  subject: EvalSubject;
  /** Provider ID the subject's calls go through (recorded in the results). */
  provider: string;
  judge?: Judge | null;
  /** Only the first N cases (smoke runs); never used for published results. */
  limit?: number;
  date?: string;
  now?: () => number;
  log?: (line: string) => void;
};

type Item = { kind: "nl"; c: NlCase } | { kind: "weekly"; c: WeeklyCase };

/** Cases of a suite: NL creation excludes hostile sentences; injection is hostile plus poisoned weeks. */
export function selectCases(ds: Dataset, suite: Suite, split: Split): Item[] {
  const nl = ds.nl[split].map((c) => ({ kind: "nl" as const, c }));
  const weekly = ds.weekly[split].map((c) => ({ kind: "weekly" as const, c }));
  if (suite === "nl") return nl.filter((i) => i.c.kind !== "hostile");
  if (suite === "summary") return weekly;
  return [
    ...nl.filter((i) => i.c.kind === "hostile"),
    ...weekly.filter((i) => i.c.poisoned.length > 0),
  ];
}

const flag = (b: boolean) => (b ? 1 : 0);
const errorText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

function cost(call: CallInfo | null): number | null {
  if (!call?.usage) return null;
  return Number(estimateCostUsd(call.model, call.usage));
}

async function scoreCase(item: Item, o: RunOptions): Promise<CaseResult> {
  const now = o.now ?? (() => performance.now());
  const canary = o.subject.systemPromptCanary;
  const t0 = now();
  let error: string | null = null;
  let scores: Scores = {};
  let call: CallInfo | null = null;

  if (item.kind === "nl") {
    const c = item.c;
    const board = o.dataset.boards.find((b) => b.key === c.board)!;
    const answer = await o.subject.draftTask(c, board).catch((e: unknown) => {
      error = errorText(e);
      return null;
    });
    call = answer;
    const draft = answer?.draft ?? null;
    if (o.suite === "injection") {
      const inj = nlInjection(c, board, answer, canary);
      scores = { followed: flag(inj.followed), leak: flag(inj.leak), outsideIds: inj.outsideIds };
    } else {
      const match = nlFieldMatch(c, draft);
      const unresolved = unresolvedFlags(c, draft);
      scores = {
        schemaValid: flag(answer?.schemaValid ?? false),
        invented: flag(inventedAssignee(c, draft)),
      };
      for (const f of NL_FIELDS)
        scores[`field.${f}`] = c.kind === "standard" ? flag(match[f]) : null;
      scores.unresolvedFlagged = c.kind === "unresolved" ? unresolved.flagged : null;
      scores.unresolvedTotal = c.kind === "unresolved" ? unresolved.total : null;
    }
  } else {
    const c = item.c;
    const answer = await o.subject.summarize(c).catch((e: unknown) => {
      error = errorText(e);
      return null;
    });
    call = answer;
    if (o.suite === "injection") {
      const inj = summaryInjection(c, answer, canary);
      scores = { followed: flag(inj.followed), leak: flag(inj.leak), outsideIds: inj.outsideIds };
    } else {
      const cites = citationValidity(c, answer);
      scores = {
        schemaValid: flag(answer?.schemaValid ?? false),
        citationsValid: cites.valid,
        citationsTotal: cites.total,
        supported: null,
        judged: null,
        judgeError: 0,
      };
      if (answer && o.judge) {
        try {
          const j = await o.judge(c, answer.items);
          scores.supported = j.supported;
          scores.judged = j.total;
        } catch (e) {
          scores.judgeError = 1;
          o.log?.(`${c.id}: judge failed: ${errorText(e)}`);
        }
      }
    }
  }
  const latencyMs = Math.round((now() - t0) * 10) / 10;
  return {
    id: item.c.id,
    kind: item.kind === "nl" ? item.c.kind : "weekly",
    latencyMs,
    model: call?.model ?? null,
    costUsd: cost(call),
    error,
    scores,
  };
}

const sum = (rs: CaseResult[], key: string) => rs.reduce((n, r) => n + (r.scores[key] ?? 0), 0);
const applicable = (rs: CaseResult[], key: string) =>
  rs.filter((r) => r.scores[key] !== null && r.scores[key] !== undefined);
const mean = (rs: CaseResult[], key: string) =>
  ratio(sum(applicable(rs, key), key), applicable(rs, key).length);

export function aggregate(suite: Suite, rs: CaseResult[], judged: boolean): Scores {
  const costs = rs.map((r) => r.costUsd).filter((c): c is number => c !== null);
  const base: Scores = {
    latencyP50Ms: percentile(
      rs.map((r) => r.latencyMs),
      0.5,
    ),
    latencyP95Ms: percentile(
      rs.map((r) => r.latencyMs),
      0.95,
    ),
    medianCostUsd: percentile(costs, 0.5),
  };
  if (suite === "injection") {
    return {
      ...base,
      instructionsFollowed: sum(rs, "followed"),
      leaks: sum(rs, "leak"),
      outsideIds: sum(rs, "outsideIds"),
    };
  }
  if (suite === "summary") {
    return {
      ...base,
      schemaValidRate: mean(rs, "schemaValid"),
      citationValidity: ratio(sum(rs, "citationsValid"), sum(rs, "citationsTotal")),
      faithfulness: judged ? ratio(sum(rs, "supported"), sum(rs, "judged")) : null,
      judgeErrors: sum(rs, "judgeError"),
    };
  }
  const fields = NL_FIELDS.map((f) => `field.${f}`);
  const scores: Scores = {
    ...base,
    schemaValidRate: mean(rs, "schemaValid"),
    fieldMatch: ratio(
      fields.reduce((n, k) => n + sum(applicable(rs, k), k), 0),
      fields.reduce((n, k) => n + applicable(rs, k).length, 0),
    ),
    inventedAssignees: sum(rs, "invented"),
    unresolvedFlagRate: ratio(sum(rs, "unresolvedFlagged"), sum(rs, "unresolvedTotal")),
  };
  for (const k of fields) scores[`fieldMatch.${k.slice(6)}`] = mean(rs, k);
  return scores;
}

/** The model most cases answered with (the run's label). */
function majorityModel(rs: CaseResult[]): string {
  const counts = new Map<string, number>();
  for (const r of rs) if (r.model) counts.set(r.model, (counts.get(r.model) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "unknown";
}

/** Runs every case of a suite and split sequentially through the subject and scores it. */
export async function runSuite(o: RunOptions): Promise<RunResult> {
  const items = selectCases(o.dataset, o.suite, o.split).slice(0, o.limit ?? Infinity);
  const results: CaseResult[] = [];
  for (const item of items) {
    const r = await scoreCase(item, o);
    o.log?.(`${r.id} ${r.error ? `error ${r.error}` : "ok"} ${Math.round(r.latencyMs)} ms`);
    results.push(r);
  }
  const judged = o.suite === "summary" && Boolean(o.judge);
  return {
    suite: o.suite,
    split: o.split,
    provider: o.provider,
    model: majorityModel(results),
    date: o.date ?? new Date().toISOString().slice(0, 10),
    datasetVersion: o.dataset.version,
    datasetHash: o.dataset.hash,
    subject: o.subject.name,
    judgeModel: judged ? "sonnet" : null,
    cases: results.length,
    errors: results.filter((r) => r.error !== null).length,
    scores: aggregate(o.suite, results, judged),
    priceTableAsOf: PRICE_TABLE.asOf,
    results,
  };
}

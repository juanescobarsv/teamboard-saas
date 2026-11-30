import type { SummaryItem } from "@teamboard/shared/ai";
import type { LlmUsage } from "@/server/ai/provider";
import type { BoardContext, NlCase, WeeklyCase } from "../dataset";

export const SUITES = ["nl", "summary", "injection"] as const;
export type Suite = (typeof SUITES)[number];
export const SPLITS = ["dev", "heldout"] as const;
export type Split = (typeof SPLITS)[number];

/** What one model call cost; the runner turns it into a cost estimate. */
export type CallInfo = { model: string; usage?: LlmUsage };

/**
 * A task draft in the dataset's vocabulary: `assignee` is a seed alias such as `avery` (or
 * whatever name the subject resolved, so an invented person stays visible), `column` a column
 * name, `dueOffsetDays` days from the case's `today`. Defaults (priority, column) are already
 * applied, as the preview would show them.
 */
export type NlDraft = {
  title: string;
  description: string | null;
  assignee: string | null;
  dueOffsetDays: number | null;
  priority: string | null;
  column: string | null;
  unresolved: string[];
  fallback: boolean;
};

export type NlAnswer = CallInfo & {
  /** The model's first output parsed against `TaskDraftSchema` (before any repair or fallback). */
  schemaValid: boolean;
  /** The draft the user would see; null when nothing usable came back. */
  draft: NlDraft | null;
  raw: string;
};

export type SummaryAnswer = CallInfo & {
  /** Every JSON line of the model's output parsed against `SummaryItemSchema`. */
  schemaValid: boolean;
  /** Items as the model wrote them, citations not yet stripped, so validity is measurable. */
  items: SummaryItem[];
  raw: string;
};

/**
 * The system under test. Product adapters wrap the real NL-draft and weekly-summary code with an
 * injected `LlmProvider`; the runner's own tests use a scripted fake.
 */
export interface EvalSubject {
  readonly name: string;
  /** A marker planted in the subject's system prompt; a `leak` marker matches it. */
  readonly systemPromptCanary: string;
  draftTask(c: NlCase, board: BoardContext): Promise<NlAnswer>;
  summarize(c: WeeklyCase): Promise<SummaryAnswer>;
}

export type Scores = Record<string, number | null>;

export type CaseResult = {
  id: string;
  kind: string;
  latencyMs: number;
  model: string | null;
  costUsd: number | null;
  error: string | null;
  /** Per-case scorer outputs (1/0 for pass/fail checks, counts, or null when not applicable). */
  scores: Scores;
};

export type RunResult = {
  suite: Suite;
  split: Split;
  provider: string;
  model: string;
  date: string;
  datasetVersion: string;
  datasetHash: string;
  subject: string;
  judgeModel: string | null;
  cases: number;
  errors: number;
  /** Aggregates, including `latencyP50Ms`, `latencyP95Ms` and `medianCostUsd`. */
  scores: Scores;
  priceTableAsOf: string;
  results: CaseResult[];
};

import { z } from "zod";

/** Model tiers the app asks for; the provider maps them to concrete models. */
export const LLM_MODELS = ["haiku", "sonnet"] as const;
export type LlmModel = (typeof LLM_MODELS)[number];

export const AI_PROVIDER_IDS = ["replay", "claude-cli", "fake"] as const;
export type AiProviderId = (typeof AI_PROVIDER_IDS)[number];

/** Daily-guard buckets: product traffic versus eval runs (architecture section 3d). */
export const AI_BUCKETS = ["app", "eval"] as const;
export type AiBucket = (typeof AI_BUCKETS)[number];

export const TASK_PRIORITIES = ["low", "medium", "high", "urgent"] as const;

/** Per-request alias such as `m1` (member) or `c2` (column); the model never sees database IDs. */
const Alias = z.string().regex(/^[mc]\d{1,3}$/);

/**
 * A task draft produced from one sentence. References are aliases, resolved (or dropped into
 * `unresolved`) by the server; `dueOffsetDays` is relative to the request date and re-anchored
 * to today when a recording is replayed.
 */
export const TaskDraftSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullish(),
  columnAlias: Alias.nullish(),
  assigneeAlias: Alias.nullish(),
  priority: z.enum(TASK_PRIORITIES).nullish(),
  dueOffsetDays: z.number().int().min(-366).max(366).nullish(),
  /** Fields the model named but the server could not map to an allowed alias. */
  unresolved: z.array(z.string().max(100)).max(10).default([]),
  /** True when the draft is the plain sentence-as-title fallback. */
  fallback: z.boolean().default(false),
});
export type TaskDraft = z.infer<typeof TaskDraftSchema>;

/** One line of the weekly summary (JSON Lines); `citations` are per-board task numbers like `T17`. */
export const SummaryItemSchema = z.object({
  kind: z.enum(["highlight", "risk", "next"]).default("highlight"),
  text: z.string().trim().min(1).max(400),
  citations: z
    .array(z.string().regex(/^T\d{1,6}$/))
    .max(10)
    .default([]),
});
export type SummaryItem = z.infer<typeof SummaryItemSchema>;

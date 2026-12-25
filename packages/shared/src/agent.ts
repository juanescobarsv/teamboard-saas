import { z } from "zod";
import { TASK_PRIORITIES } from "./ai.js";

/** Most tool calls one agent run may make. The runner enforces it for every provider. */
export const AGENT_MAX_TOOL_CALLS = 8;

export const AGENT_FEATURES = ["backlog_triage", "sprint_bottlenecks", "audit_digest"] as const;
export type AgentFeature = (typeof AGENT_FEATURES)[number];

/** Where a suggestion came from; stored in the audit event when a human applies it. */
export const SuggestionSourceSchema = z.object({
  feature: z.literal("backlog_triage"),
  provider: z.string().min(1).max(40),
  /** `ai_calls` row of the run that produced the suggestion. */
  runId: z.string().min(1).max(100),
});
export type SuggestionSource = z.infer<typeof SuggestionSourceSchema>;

/** One recorded MCP tool call, as shown in the UI. `args` and `preview` are null without `audit:read`. */
export const ToolEvidenceSchema = z.object({
  seq: z.number().int().min(1),
  tool: z.string().min(1).max(80),
  args: z.record(z.string(), z.unknown()).nullable(),
  ok: z.boolean(),
  errorCode: z.string().max(40).optional(),
  digest: z.object({
    sha256: z.string().max(64),
    bytes: z.number().int().min(0),
    preview: z.string().max(400).nullable(),
  }),
});
export type ToolEvidence = z.infer<typeof ToolEvidenceSchema>;

const reason = z.string().trim().min(1).max(300);

/** What the model returns for triage. Tasks are named by their per-board number, as the tools show them. */
export const TriageModelOutputSchema = z.object({
  suggestions: z
    .array(
      z.object({
        taskNumber: z.number().int().min(1),
        priority: z.enum(TASK_PRIORITIES),
        assigneeId: z.string().min(1).max(100).nullish(),
        reason,
      }),
    )
    .max(25),
});
export type TriageModelOutput = z.infer<typeof TriageModelOutputSchema>;

/** A validated suggestion: the task exists on the board and the assignee is a member. */
export const TriageSuggestionSchema = z.object({
  taskId: z.string().min(1).max(100),
  taskNumber: z.number().int().min(1),
  title: z.string(),
  /** The task's version when the run started; approving a changed task is refused as stale. */
  version: z.number().int().positive(),
  currentPriority: z.enum(TASK_PRIORITIES),
  currentAssigneeId: z.string().nullable(),
  priority: z.enum(TASK_PRIORITIES),
  assigneeId: z.string().nullable(),
  reason,
});
export type TriageSuggestion = z.infer<typeof TriageSuggestionSchema>;

export const BOTTLENECK_KINDS = [
  "growing_queue",
  "blocked_or_stale",
  "overloaded_assignee",
] as const;

/** Findings name the recorded tool calls (`seq`) that back them; the server attaches the calls. */
export const BottleneckModelOutputSchema = z.object({
  findings: z
    .array(
      z.object({
        kind: z.enum(BOTTLENECK_KINDS),
        subject: z.string().trim().min(1).max(120),
        summary: z.string().trim().min(1).max(300),
        severity: z.enum(["low", "medium", "high"]),
        evidenceSeqs: z.array(z.number().int().min(1)).min(1).max(AGENT_MAX_TOOL_CALLS),
      }),
    )
    .max(12),
});
export type BottleneckModelOutput = z.infer<typeof BottleneckModelOutputSchema>;

export const BottleneckFindingSchema = z.object({
  kind: z.enum(BOTTLENECK_KINDS),
  subject: z.string(),
  summary: z.string(),
  severity: z.enum(["low", "medium", "high"]),
  evidence: z.array(ToolEvidenceSchema).min(1),
});
export type BottleneckFinding = z.infer<typeof BottleneckFindingSchema>;

/** Weekly audit digest: each item cites audit event ids; the server keeps only ids of this organization. */
export const AuditDigestModelOutputSchema = z.object({
  items: z
    .array(
      z.object({
        kind: z.enum(["highlight", "risk"]),
        text: z.string().trim().min(1).max(400),
        citations: z.array(z.string().min(1).max(100)).max(10),
      }),
    )
    .max(12),
});
export type AuditDigestModelOutput = z.infer<typeof AuditDigestModelOutputSchema>;

export const AuditDigestItemSchema = z.object({
  kind: z.enum(["highlight", "risk"]),
  text: z.string(),
  citations: z.array(z.string()).min(1),
});
export type AuditDigestItem = z.infer<typeof AuditDigestItemSchema>;

export const AgentRunMetaSchema = z.object({
  runId: z.string(),
  provider: z.string(),
  model: z.string(),
  usage: z.object({ inputTokens: z.number().int(), outputTokens: z.number().int() }),
  costEstimateUsd: z.string(),
  toolCalls: z.array(ToolEvidenceSchema),
  /** Model output the server refused (unknown task, foreign id, bad citation, unknown call). */
  dropped: z.number().int().min(0),
});
export type AgentRunMeta = z.infer<typeof AgentRunMetaSchema>;

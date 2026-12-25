import { z } from "zod";
import { and, eq } from "drizzle-orm";
import {
  SuggestionSourceSchema,
  type AgentFeature,
  type AgentRunMeta,
  type AuditDigestItem,
  type BottleneckFinding,
  type TriageSuggestion,
} from "@teamboard/shared/agent";
import { PRIORITIES } from "@teamboard/shared/board";
import { can } from "@teamboard/shared/permissions";
import { Forbidden, InvalidInput, NotFound } from "@teamboard/shared/errors";
import { aiCalls, boards, tasks } from "@/db/schema/tenant";
import type { OrgTx } from "@/db/tx";
import { authorizeAiCall, estimateCostUsd, recordAiCall } from "@/server/ai";
import { activeProvider } from "@/server/ai/active";
import {
  parseDigest,
  validateBottlenecks,
  validateDigest,
  validateTriage,
} from "@/server/ai/agent/features";
import {
  runAgent,
  toEvidence,
  type AgentRunResult,
  type CliAgentConfig,
} from "@/server/ai/agent/runner";
import { agentPrompt, type AgentScope } from "@/server/ai/agent/requests";
import type { OrgContext } from "@/server/auth/org-context";
import { writeAudit } from "@/server/kit/audit";
import { defineAction } from "@/server/kit/endpoint";
import { limitWrites } from "@/server/kit/write-limits";
import { publishBoardEvent } from "@/server/realtime";
import { loadDraftContext, loadOrgName, loadTriageTasks } from "@/server/repo/ai-context";
import { existingAuditIds } from "@/server/repo/audit";
import {
  appendEvent,
  findMutation,
  getTask,
  isOrgMember,
  lockBoard,
} from "@/server/repo/tasks";

const id = z.string().min(1).max(100);
const boardInput = z.object({ boardId: id });

function cliConfig(): CliAgentConfig {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for the claude-cli agent");
  return { secret, webDir: process.cwd() };
}

type Run = { result: AgentRunResult; provider: string };

/**
 * Gate, then run. Quota and the daily guard are charged first in a savepoint (`limit_reached` or
 * `unavailable` stop the run); a failed run throws and the whole request, quota included, is undone.
 */
async function execute(
  ctx: OrgContext,
  tx: OrgTx,
  feature: AgentFeature,
  scope: AgentScope,
  boardId: string | undefined,
  meta: { request?: Request },
): Promise<Run> {
  await limitWrites("ai", ctx, meta, tx);
  const { system, user } = agentPrompt(feature, scope);
  const provider = activeProvider();
  const result = await tx.transaction(async (sp) => {
    await authorizeAiCall(sp as OrgTx, { provider });
    return runAgent(
      { feature, system, user, ctx, boardId, provider, signal: meta.request?.signal },
      provider.id === "claude-cli" ? cliConfig() : undefined,
    );
  });
  return { result, provider: provider.id };
}

async function finish(
  ctx: OrgContext,
  tx: OrgTx,
  meta: { requestId: string },
  feature: AgentFeature,
  run: Run,
  outcome: { dropped: number; invalid: boolean; count: number },
  audit: { action: string; targetType: string; targetId: string | null; boardId: string | null },
): Promise<AgentRunMeta> {
  const { result, provider } = run;
  const runId = await recordAiCall(tx, {
    feature,
    provider: provider as "replay" | "claude-cli" | "fake",
    model: result.model,
    usage: result.usage,
    latencyMs: result.latencyMs,
    status: outcome.invalid ? "invalid_output" : "ok",
    userId: ctx.userId,
    requestId: meta.requestId,
  });
  await writeAudit(tx, {
    actorId: ctx.userId,
    action: audit.action,
    targetType: audit.targetType,
    targetId: audit.targetId,
    boardId: audit.boardId,
    summary: {
      provider,
      results: outcome.count,
      dropped: outcome.dropped,
      toolCalls: result.calls.length,
      ok: !outcome.invalid,
    },
    requestId: meta.requestId,
  });
  return {
    runId,
    provider,
    model: result.model,
    usage: result.usage,
    costEstimateUsd: estimateCostUsd(result.model, result.usage),
    toolCalls: toEvidence(result.calls, can(ctx.role, "audit", "read")),
    dropped: outcome.dropped,
  };
}

export type TriageRunResult = { meta: AgentRunMeta; invalid: boolean; suggestions: TriageSuggestion[] };

/**
 * `ai.triageRun`: the agent reads the backlog through the read-only MCP tools and proposes
 * priorities and assignees. Nothing is written to a task; `ai.triageApply` does that, per
 * suggestion, for a human with `task:update`.
 */
export const triageRun = defineAction({
  id: "ai.triageRun",
  access: { kind: "org", permission: ["ai", "use"] },
  input: boardInput,
  handler: async (ctx, tx, input, meta): Promise<TriageRunResult> => {
    if (!can(ctx.role, "task", "read")) throw new Forbidden();
    const [{ members }, open] = await Promise.all([
      loadDraftContext(tx, ctx.organizationId, input.boardId),
      loadTriageTasks(tx, ctx.organizationId, input.boardId),
    ]);
    const board = await boardName(tx, ctx, input.boardId);
    const run = await execute(
      ctx,
      tx,
      "backlog_triage",
      { boardName: board },
      input.boardId,
      meta,
    );
    const v = validateTriage(run.result.text, open, new Set(members.map((m) => m.id)));
    const info = await finish(
      ctx,
      tx,
      meta,
      "backlog_triage",
      run,
      { dropped: v.dropped, invalid: v.invalid, count: v.items.length },
      { action: "ai.triage_generated", targetType: "board", targetId: input.boardId, boardId: input.boardId },
    );
    return { meta: info, invalid: v.invalid, suggestions: v.items };
  },
});

export type BottlenecksRunResult = { meta: AgentRunMeta; invalid: boolean; findings: BottleneckFinding[] };

/** `ai.bottlenecksRun`: findings backed by the recorded tool calls; read-only. */
export const bottlenecksRun = defineAction({
  id: "ai.bottlenecksRun",
  access: { kind: "org", permission: ["ai", "use"] },
  input: boardInput,
  handler: async (ctx, tx, input, meta): Promise<BottlenecksRunResult> => {
    if (!can(ctx.role, "board", "read")) throw new Forbidden();
    const board = await boardName(tx, ctx, input.boardId);
    const run = await execute(
      ctx,
      tx,
      "sprint_bottlenecks",
      { boardName: board },
      input.boardId,
      meta,
    );
    const evidence = toEvidence(run.result.calls, can(ctx.role, "audit", "read"));
    const v = validateBottlenecks(run.result.text, evidence);
    const info = await finish(
      ctx,
      tx,
      meta,
      "sprint_bottlenecks",
      run,
      { dropped: v.dropped, invalid: v.invalid, count: v.items.length },
      { action: "ai.bottlenecks_generated", targetType: "board", targetId: input.boardId, boardId: input.boardId },
    );
    return { meta: info, invalid: v.invalid, findings: v.items };
  },
});

export type AuditDigestResult = {
  meta: AgentRunMeta;
  invalid: boolean;
  items: AuditDigestItem[];
  removedCitations: number;
};

/**
 * `ai.auditDigest`: weekly summary of the audit log with citations to event IDs. Declared access
 * is `audit:read` (owner, admin); the handler adds `ai:use`. A citation that is not an audit event
 * of this organization is stripped, and an item left without citation is dropped.
 */
export const auditDigest = defineAction({
  id: "ai.auditDigest",
  access: { kind: "org", permission: ["audit", "read"] },
  input: z.object({}),
  handler: async (ctx, tx, _input, meta): Promise<AuditDigestResult> => {
    if (!can(ctx.role, "ai", "use")) throw new Forbidden();
    const org = await loadOrgName(tx, ctx.organizationId);
    const run = await execute(
      ctx,
      tx,
      "audit_digest",
      { orgName: org },
      undefined,
      meta,
    );
    const parsed = parseDigest(run.result.text);
    const cited = parsed ? [...new Set(parsed.flatMap((i) => i.citations))] : [];
    const known = await existingAuditIds(tx, ctx.organizationId, cited);
    const v = parsed
      ? validateDigest(parsed, known)
      : { items: [], dropped: 0, invalid: true, removedCitations: 0 };
    const info = await finish(
      ctx,
      tx,
      meta,
      "audit_digest",
      run,
      { dropped: v.dropped + v.removedCitations, invalid: v.invalid, count: v.items.length },
      { action: "ai.audit_digest_generated", targetType: "organization", targetId: ctx.organizationId, boardId: null },
    );
    return { meta: info, invalid: v.invalid, items: v.items, removedCitations: v.removedCitations };
  },
});

async function boardName(tx: OrgTx, ctx: OrgContext, boardId: string): Promise<string> {
  const [row] = await tx
    .select({ name: boards.name })
    .from(boards)
    .where(and(eq(boards.organizationId, ctx.organizationId), eq(boards.id, boardId)));
  if (!row) throw new NotFound();
  return row.name;
}

/**
 * `ai.triageApply`: a human approves one suggestion. The write goes through the same locked,
 * versioned path as `tasks.update` (board event included) and the audit event
 * `task.triage_applied`, with the suggestion's source, commits in the same transaction. The
 * assignee must be a member; a task of another organization is `not_found`. Idempotent per
 * (run, task).
 */
export const triageApply = defineAction({
  id: "ai.triageApply",
  access: { kind: "org", permission: ["task", "update"] },
  input: z
    .object({
      boardId: id,
      taskId: id,
      priority: z.enum(PRIORITIES).optional(),
      assigneeId: id.nullable().optional(),
      source: SuggestionSourceSchema,
    })
    .refine((v) => v.priority !== undefined || v.assigneeId !== undefined, {
      message: "nothing to apply",
    }),
  handler: async (ctx, tx, input, meta) => {
    const org = ctx.organizationId;
    const board = await lockBoard(tx, org, input.boardId);
    const mutationId = `triage:${input.source.runId}:${input.taskId}`;
    const prior = await findMutation(tx, org, board.id, mutationId);
    if (prior) return { events: [prior.event], task: { id: input.taskId, version: 0 }, replayed: true };

    // The run must be one of this organization's triage runs (RLS plus the explicit filter).
    const [run] = await tx
      .select({ provider: aiCalls.provider })
      .from(aiCalls)
      .where(
        and(
          eq(aiCalls.organizationId, org),
          eq(aiCalls.id, input.source.runId),
          eq(aiCalls.feature, "backlog_triage"),
        ),
      );
    if (!run) throw new NotFound();
    const task = await getTask(tx, org, board.id, input.taskId);
    if (input.assigneeId && !(await isOrgMember(tx, org, input.assigneeId))) throw new NotFound();
    if (task.completedAt !== null) throw new InvalidInput("the task is already done");

    const changes: Record<string, unknown> = {};
    if (input.priority !== undefined) changes.priority = input.priority;
    if (input.assigneeId !== undefined) changes.assigneeId = input.assigneeId;
    const version = task.version + 1;
    await tx
      .update(tasks)
      .set({ ...changes, version, updatedAt: new Date() })
      .where(and(eq(tasks.organizationId, org), eq(tasks.id, task.id)));
    const event = await appendEvent(tx, board, {
      organizationId: org,
      actorId: ctx.userId,
      mutationId,
      taskId: task.id,
      type: "task.updated",
      payload: { taskId: task.id, version, ...changes },
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "task.triage_applied",
      targetType: "task",
      targetId: task.id,
      boardId: board.id,
      summary: {
        number: task.number,
        fields: Object.keys(changes),
        from: { priority: task.priority, assigneeId: task.assigneeId },
        source: { ...input.source, provider: run.provider },
      },
      requestId: meta.requestId,
    });
    meta.afterCommit(() => publishBoardEvent(board.id, event.seq));
    return { events: [event], task: { id: task.id, version }, replayed: false };
  },
});

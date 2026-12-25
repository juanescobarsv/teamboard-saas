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
import { Forbidden, InvalidInput, NotFound, Stale } from "@teamboard/shared/errors";
import { aiCalls, boards, tasks } from "@/db/schema/tenant";
import { withOrgTx, type OrgTx } from "@/db/tx";
import { estimateCostUsd, recordAiCall, runCharged } from "@/server/ai";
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
import { isSuggestionProof, signSuggestion } from "@/server/ai/agent/suggestion-proof";
import type { OrgContext } from "@/server/auth/org-context";
import { writeAudit } from "@/server/kit/audit";
import { defineAction } from "@/server/kit/endpoint";
import { limitWrites } from "@/server/kit/write-limits";
import { publishBoardEvent } from "@/server/realtime";
import { loadDraftContext, loadOrgName, loadTriageTasks } from "@/server/repo/ai-context";
import { existingAuditIds } from "@/server/repo/audit";
import { appendEvent, findMutation, getTask, lockBoard, lockMember } from "@/server/repo/tasks";

const id = z.string().min(1).max(100);
const boardInput = z.object({ boardId: id });

function cliConfig(): CliAgentConfig {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("BETTER_AUTH_SECRET is required for the claude-cli agent");
  return { secret, webDir: process.cwd() };
}

type Run = { result: AgentRunResult; provider: string };

/**
 * Gate, run, then record. `load` runs in the transaction that charges the quota; the model works
 * outside any transaction; `done` validates the answer and writes the run's rows in another one. A
 * run that fails, or whose rows cannot be written, costs no quota.
 */
async function execute<L extends { scope: AgentScope }, R>(
  ctx: OrgContext,
  feature: AgentFeature,
  boardId: string | undefined,
  meta: { request?: Request },
  load: (tx: OrgTx) => Promise<L>,
  done: (tx: OrgTx, run: Run, loaded: L) => Promise<R>,
): Promise<R> {
  const provider = activeProvider();
  return runCharged(
    ctx,
    provider,
    async (tx) => {
      await limitWrites("ai", ctx, meta, tx);
      return load(tx);
    },
    async (loaded) => {
      const { system, user } = agentPrompt(feature, loaded.scope);
      const result = await runAgent(
        { feature, system, user, ctx, boardId, provider, signal: meta.request?.signal },
        provider.id === "claude-cli" ? cliConfig() : undefined,
      );
      return withOrgTx(ctx, (tx) => done(tx, { result, provider: provider.id }, loaded));
    },
  );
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

export type TriageRunResult = {
  meta: AgentRunMeta;
  invalid: boolean;
  /** `proof` goes back to `ai.triageApply` with the suggestion (see `signSuggestion`). */
  suggestions: (TriageSuggestion & { proof: string })[];
};

/**
 * `ai.triageRun`: the agent reads the backlog through the read-only MCP tools and proposes
 * priorities and assignees. Nothing is written to a task; `ai.triageApply` does that, per
 * suggestion, for a human with `task:update`.
 */
export const triageRun = defineAction({
  id: "ai.triageRun",
  access: { kind: "org", permission: ["ai", "use"], tx: "own" },
  input: boardInput,
  handler: async (ctx, _tx, input, meta): Promise<TriageRunResult> => {
    if (!can(ctx.role, "task", "read")) throw new Forbidden();
    return execute(
      ctx,
      "backlog_triage",
      input.boardId,
      meta,
      async (tx) => {
        const [{ members }, open] = await Promise.all([
          loadDraftContext(tx, ctx.organizationId, input.boardId),
          loadTriageTasks(tx, ctx.organizationId, input.boardId),
        ]);
        return { members, open, scope: { boardName: await boardName(tx, ctx, input.boardId) } };
      },
      async (tx, run, { members, open }) => {
        const v = validateTriage(run.result.text, open, new Set(members.map((m) => m.id)));
        const info = await finish(
          ctx,
          tx,
          meta,
          "backlog_triage",
          run,
          { dropped: v.dropped, invalid: v.invalid, count: v.items.length },
          {
            action: "ai.triage_generated",
            targetType: "board",
            targetId: input.boardId,
            boardId: input.boardId,
          },
        );
        const origin = {
          organizationId: ctx.organizationId,
          boardId: input.boardId,
          runId: info.runId,
        };
        return {
          meta: info,
          invalid: v.invalid,
          suggestions: v.items.map((s) => ({
            ...s,
            proof: signSuggestion({ ...origin, ...s }),
          })),
        };
      },
    );
  },
});

export type BottlenecksRunResult = {
  meta: AgentRunMeta;
  invalid: boolean;
  findings: BottleneckFinding[];
};

/** `ai.bottlenecksRun`: findings backed by the recorded tool calls; read-only. */
export const bottlenecksRun = defineAction({
  id: "ai.bottlenecksRun",
  access: { kind: "org", permission: ["ai", "use"], tx: "own" },
  input: boardInput,
  handler: async (ctx, _tx, input, meta): Promise<BottlenecksRunResult> => {
    if (!can(ctx.role, "board", "read")) throw new Forbidden();
    return execute(
      ctx,
      "sprint_bottlenecks",
      input.boardId,
      meta,
      async (tx) => ({ scope: { boardName: await boardName(tx, ctx, input.boardId) } }),
      async (tx, run) => {
        const evidence = toEvidence(run.result.calls, can(ctx.role, "audit", "read"));
        const v = validateBottlenecks(run.result.text, evidence);
        const info = await finish(
          ctx,
          tx,
          meta,
          "sprint_bottlenecks",
          run,
          { dropped: v.dropped, invalid: v.invalid, count: v.items.length },
          {
            action: "ai.bottlenecks_generated",
            targetType: "board",
            targetId: input.boardId,
            boardId: input.boardId,
          },
        );
        return { meta: info, invalid: v.invalid, findings: v.items };
      },
    );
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
  access: { kind: "org", permission: ["audit", "read"], tx: "own" },
  input: z.object({}),
  handler: async (ctx, _tx, _input, meta): Promise<AuditDigestResult> => {
    if (!can(ctx.role, "ai", "use")) throw new Forbidden();
    return execute(
      ctx,
      "audit_digest",
      undefined,
      meta,
      async (tx) => ({ scope: { orgName: await loadOrgName(tx, ctx.organizationId) } }),
      async (tx, run) => {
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
          {
            action: "ai.audit_digest_generated",
            targetType: "organization",
            targetId: ctx.organizationId,
            boardId: null,
          },
        );
        return {
          meta: info,
          invalid: v.invalid,
          items: v.items,
          removedCitations: v.removedCitations,
        };
      },
    );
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
 * `task.triage_applied`, with the suggestion's source, commits in the same transaction. Only the
 * values the run suggested are accepted, and a task changed since the run is `stale`. The
 * assignee must be a member; a task of another organization is `not_found`. Idempotent per
 * (run, task).
 */
export const triageApply = defineAction({
  id: "ai.triageApply",
  access: { kind: "org", permission: ["task", "update"] },
  input: z.object({
    boardId: id,
    taskId: id,
    version: z.number().int().positive(),
    priority: z.enum(PRIORITIES),
    assigneeId: id.nullable(),
    proof: z.string().max(100),
    source: SuggestionSourceSchema,
  }),
  handler: async (ctx, tx, input, meta) => {
    const org = ctx.organizationId;
    const assignable = !input.assigneeId || (await lockMember(tx, org, input.assigneeId));
    const board = await lockBoard(tx, org, input.boardId);
    const mutationId = `triage:${input.source.runId}:${input.taskId}`;
    const prior = await findMutation(tx, org, board.id, mutationId);
    if (prior) {
      const { version } = prior.event.payload as { version: number };
      return { events: [prior.event], task: { id: input.taskId, version }, replayed: true };
    }

    await limitWrites("edit", ctx, meta, tx);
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
    const claim = { ...input, organizationId: org, runId: input.source.runId };
    if (!isSuggestionProof(claim, input.proof)) {
      throw new InvalidInput("this is not what the run suggested");
    }
    const task = await getTask(tx, org, board.id, input.taskId);
    if (task.version !== input.version) throw new Stale();
    if (!assignable) throw new NotFound();
    if (task.completedAt !== null) throw new InvalidInput("the task is already done");

    const changes = { priority: input.priority, assigneeId: input.assigneeId };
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

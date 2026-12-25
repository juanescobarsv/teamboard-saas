import { z } from "zod";
import { can } from "@teamboard/shared/permissions";
import { Forbidden } from "@teamboard/shared/errors";
import type { OrgTx } from "@/db/tx";
import { authorizeAiCall, LlmError, recordAiCall, type AiCallRecord } from "@/server/ai";
import { activeProvider } from "@/server/ai/active";
import { plainDraft, runDraft, type DraftOutcome, type DraftRun } from "@/server/ai/nl-create";
import { NL_MODEL, SENTENCE_MAX } from "@/server/ai/prompts/nl";
import { writeAudit } from "@/server/kit/audit";
import { defineAction } from "@/server/kit/endpoint";
import { limitWrites } from "@/server/kit/write-limits";
import { loadDraftContext } from "@/server/repo/ai-context";

/** Thrown inside the quota savepoint to undo the quota charge while still returning a draft. */
class Uncharged extends Error {
  constructor(
    readonly run: DraftRun,
    readonly callStatus: AiCallRecord["status"],
  ) {
    super("uncharged");
  }
}

/**
 * `ai.draftTask`: one sentence to a task draft. Writes no task and no board event; the client
 * creates the task through `tasks.create` after the user confirms. Gated by `ai:use` plus
 * `task:create`. A replay miss or provider failure returns a plain draft and consumes no quota.
 */
export const draftTask = defineAction({
  id: "ai.draftTask",
  access: { kind: "org", permission: ["ai", "use"] },
  input: z.object({
    boardId: z.string().min(1).max(100),
    sentence: z.string().trim().min(1).max(SENTENCE_MAX),
  }),
  handler: async (ctx, tx, input, meta): Promise<DraftOutcome> => {
    if (!can(ctx.role, "task", "create")) throw new Forbidden();
    await limitWrites("ai", ctx, meta, tx);
    const { columns, members } = await loadDraftContext(tx, ctx.organizationId, input.boardId);
    const provider = activeProvider();

    let run: DraftRun;
    let callStatus: AiCallRecord["status"] = "ok";
    try {
      run = await tx.transaction(async (sp) => {
        // Quota and daily guard first (limit_reached / unavailable propagate); the quota
        // charge is undone with the savepoint when the call yields nothing worth charging for.
        // The daily guard is not: it writes through its own connection and an attempted live call
        // counts against the cost guard.
        await authorizeAiCall(sp as OrgTx, { provider });
        let result: DraftRun;
        try {
          result = await runDraft({
            sentence: input.sentence,
            today: new Date().toISOString().slice(0, 10),
            columns,
            members,
            provider,
          });
        } catch (err) {
          if (err instanceof LlmError) {
            throw new Uncharged(
              { calls: 1, outcome: { status: "fallback", draft: plainDraft(input.sentence) } },
              "unavailable",
            );
          }
          throw err;
        }
        if (result.outcome.status === "replay_miss") throw new Uncharged(result, "replay_miss");
        return result;
      });
    } catch (err) {
      if (!(err instanceof Uncharged)) throw err;
      run = err.run;
      callStatus = err.callStatus;
    }
    if (callStatus === "ok" && run.outcome.status === "fallback") callStatus = "invalid_output";

    await recordAiCall(tx, {
      feature: "nl_task_draft",
      provider: provider.id,
      model: run.model ?? NL_MODEL,
      usage: run.usage,
      latencyMs: run.latencyMs,
      status: callStatus,
      userId: ctx.userId,
      requestId: meta.requestId,
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "ai.draft_requested",
      targetType: "board",
      targetId: input.boardId,
      boardId: input.boardId,
      summary: { status: run.outcome.status, provider: provider.id, calls: run.calls },
      requestId: meta.requestId,
    });
    return run.outcome;
  },
});

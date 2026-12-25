import { z } from "zod";
import { can } from "@teamboard/shared/permissions";
import { Forbidden, InvalidInput } from "@teamboard/shared/errors";
import { withOrgTx } from "@/db/tx";
import { recordAiCall, runCharged } from "@/server/ai";
import { activeProvider } from "@/server/ai/active";
import {
  buildSummaryRequest,
  encodeFrame,
  noActivityFrames,
  summaryFrames,
  type StreamStats,
} from "@/server/ai/summary";
import { SUMMARY_MODEL } from "@/server/ai/prompts/summary";
import { writeAudit } from "@/server/kit/audit";
import { defineRoute } from "@/server/kit/endpoint";
import { limitWrites } from "@/server/kit/write-limits";
import { logInvocation } from "@/lib/logger";
import { recordedWeek, seededWeekEnd } from "@/server/ai/recorded-week";
import { loadBoardCreatedAt, loadSummaryInput } from "@/server/repo/summary";

const boardId = z.string().min(1).max(100);
// The route has no path segment: `boardId` comes from the JSON body. The optional params field
// lets the suites (`.run`) pass it directly.
const params = z.object({ boardId: boardId.optional() });
const body = z.object({ boardId });

const NDJSON = {
  "content-type": "application/x-ndjson; charset=utf-8",
  "cache-control": "no-store",
};

async function readBoardId(
  fromParams: string | undefined,
  request: Request | undefined,
): Promise<string> {
  if (fromParams) return fromParams;
  if (!request) throw new InvalidInput("boardId is required");
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    throw new InvalidInput("body must be JSON");
  }
  const parsed = body.safeParse(raw);
  if (!parsed.success) throw new InvalidInput("boardId is required");
  return parsed.data.boardId;
}

/**
 * `POST /api/ai/summary { boardId }`. Needs `ai:use` (declared) plus `board:read` (handler) and a same-origin request (both by the
 * kit). Streams NDJSON frames `counts`, `item`, `flag`, `done`; counts come from SQL, items only
 * after validation. Quota is charged before the first byte and refunded when the
 * provider cannot start, so a replay miss or provider failure is a plain HTTP error.
 *
 * With the replay provider a seeded board is answered from the recording of its seeded week: the
 * window ends at the board's seed instant instead of now, and `done.weekEnding` tells the reader.
 */
export const weeklySummary = defineRoute({
  id: "ai.summary",
  method: "POST",
  access: { kind: "org", permission: ["ai", "use"], tx: "own" },
  params,
  handler: async (ctx, _tx, p, meta) => {
    // `ai:use` is declared (kit rejects viewers before any input load or quota charge); the
    // second cell, `board:read`, is checked here, mirroring `ai.draftTask`.
    if (!can(ctx.role, "board", "read")) throw new Forbidden();
    const id = await readBoardId(p.boardId, meta.request);
    const provider = activeProvider();
    const recorded = provider.id === "replay" ? recordedWeek(id) : null;
    const { input, now } = await withOrgTx(ctx, async (tx) => {
      await limitWrites("ai", ctx, meta, tx);
      const end = recorded
        ? seededWeekEnd(await loadBoardCreatedAt(tx, ctx.organizationId, id))
        : new Date();
      return { input: await loadSummaryInput(tx, ctx.organizationId, id, end), now: end };
    });

    if (input.events.length === 0) {
      const text = noActivityFrames(input).map(encodeFrame).join("");
      return new Response(text, { headers: NDJSON });
    }

    const req = { ...buildSummaryRequest(input, meta.request?.signal), ...recorded };
    const iterator = provider.stream(req)[Symbol.asyncIterator]();
    // A replay miss or provider error throws on the first chunk and gives the charge back.
    const first = await runCharged(
      ctx,
      provider,
      async () => undefined,
      () => iterator.next(),
    );

    const stats: StreamStats = { items: 0, ok: false };
    const frames = summaryFrames({
      input,
      first,
      rest: iterator,
      recording: provider.id === "replay",
      weekEnding: recorded ? now.toISOString().slice(0, 10) : undefined,
      stats,
    });
    const encoder = new TextEncoder();
    let finished = false;
    const finish = async () => {
      if (finished) return;
      finished = true;
      try {
        await withOrgTx(ctx, async (t) => {
          await recordAiCall(t, {
            feature: req.feature,
            provider: provider.id,
            model: stats.model ?? SUMMARY_MODEL,
            usage: stats.usage,
            latencyMs: stats.latencyMs,
            status: stats.ok ? "ok" : "error",
            userId: ctx.userId,
            requestId: meta.requestId,
          });
          await writeAudit(t, {
            actorId: ctx.userId,
            action: "ai.summary_generated",
            targetType: "board",
            targetId: id,
            boardId: id,
            summary: { provider: provider.id, items: stats.items, ok: stats.ok },
            requestId: meta.requestId,
          });
        });
      } catch (err) {
        logInvocation({
          requestId: meta.requestId,
          endpoint: "ai.summary.finalize",
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          outcome: "unavailable",
          durationMs: 0,
          errorName: err instanceof Error ? err.constructor.name : typeof err,
        });
      }
    };

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const step = await frames.next();
        if (step.done) {
          await finish();
          controller.close();
          return;
        }
        controller.enqueue(encoder.encode(encodeFrame(step.value)));
      },
      async cancel() {
        await frames.return(undefined);
        await finish();
      },
    });
    return new Response(stream, { headers: NDJSON });
  },
});

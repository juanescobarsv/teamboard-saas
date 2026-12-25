import { z } from "zod";
import { InvalidInput, NotFound } from "@teamboard/shared/errors";
import { getEnv } from "@/lib/env";
import { withOrgTx } from "@/db/tx";
import { getTransport } from "@/server/realtime";
import {
  createEventStream,
  needsReset,
  RESET_THRESHOLD,
  type TailRead,
} from "@/server/realtime/stream";
import { boardHead, readEventsAfter, type BoardEventRow } from "@/server/repo/events";
import { defineRoute } from "@/server/kit/endpoint";

export type EventsPage = {
  events: BoardEventRow[];
  /** Seq of the last event returned, or the cursor when there were none. */
  lastSeq: number;
  /** Set when the client is more than 500 events behind, or ahead of the board: reload a snapshot instead. */
  reset?: true;
};

const params = z.object({ boardId: z.string().min(1).max(100) });

function parseAfter(request: Request | undefined): number {
  const raw = request ? new URL(request.url).searchParams.get("after") : null;
  if (raw === null || raw === "") return 0;
  if (!/^\d{1,15}$/.test(raw)) throw new InvalidInput("after must be a non-negative integer");
  return Number(raw);
}

const wantsStream = (request: Request | undefined) =>
  (request?.headers.get("accept") ?? "").includes("text/event-stream");

/**
 * `GET /api/boards/:boardId/events?after=N`. Authorized per request (session, membership,
 * `board:read`, board lookup in the org transaction, all by the kit). A board of another
 * organization is `not_found` before any stream exists. Each tail read is its own `withOrgTx`.
 */
export const boardEvents = defineRoute({
  id: "realtime.events",
  method: "GET",
  access: { kind: "org", permission: ["board", "read"] },
  params,
  handler: async (ctx, tx, { boardId }, meta) => {
    const after = parseAfter(meta.request);
    const head = await boardHead(tx, ctx.organizationId, boardId);
    if (head === null) throw new NotFound();

    if (meta.request && wantsStream(meta.request)) {
      const env = getEnv();
      const body = createEventStream({
        boardId,
        after,
        pollMs: env.REALTIME_POLL_MS,
        maxMs: env.REALTIME_STREAM_MAX_MS,
        transport: getTransport(),
        signal: meta.request.signal,
        // A fresh transaction per read: RLS applies on every poll and nothing is held between.
        read: (cursor): Promise<TailRead | null> =>
          withOrgTx(ctx, async (t) => {
            const current = await boardHead(t, ctx.organizationId, boardId);
            if (current === null) return null;
            const events = await readEventsAfter(
              t,
              ctx.organizationId,
              boardId,
              cursor,
              RESET_THRESHOLD,
            );
            return { events, head: current };
          }),
      });
      return new Response(body, {
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          "x-accel-buffering": "no",
        },
      });
    }

    let page: EventsPage;
    if (needsReset(after, head)) {
      page = { events: [], lastSeq: after, reset: true };
    } else {
      const events = await readEventsAfter(tx, ctx.organizationId, boardId, after, RESET_THRESHOLD);
      page = { events, lastSeq: events.at(-1)?.seq ?? after };
    }
    // Plain JSON body (not the `{ ok, data }` envelope) when served over HTTP.
    return meta.request ? Response.json(page) : (page as unknown as Response);
  },
});

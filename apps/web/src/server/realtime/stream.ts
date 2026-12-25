import type { BoardEventRow } from "@/server/repo/events";
import type { RealtimeTransport } from "./transport";

/** More events than this behind: send `reset` and let the client reload a snapshot. */
export const RESET_THRESHOLD = 500;

/** Too far behind, or ahead of the board: the database was restored or seeded again. */
export const needsReset = (cursor: number, head: number): boolean =>
  cursor > head || head - cursor > RESET_THRESHOLD;

export const RETRY_MS = 300;

export type TailRead = { events: BoardEventRow[]; head: number };

export type EventStreamOptions = {
  boardId: string;
  after: number;
  /** One call is one `withOrgTx`; returns null when the board is gone or no longer readable. */
  read: (after: number) => Promise<TailRead | null>;
  transport: RealtimeTransport;
  pollMs: number;
  maxMs: number;
  signal?: AbortSignal;
};

export const frame = (fields: { id?: number; event?: string; data?: unknown }): string =>
  (fields.id === undefined ? "" : `id: ${fields.id}\n`) +
  (fields.event ? `event: ${fields.event}\n` : "") +
  `data: ${JSON.stringify(fields.data ?? {})}\n\n`;

/**
 * The SSE body: read after the cursor, write frames, wait for a hint or the poll timer, repeat.
 * Ends with `bye` at `maxMs`, with `reset` when the cursor is unusable, and silently on abort or cancel.
 * Every timer and the subscription are released on any exit path.
 */
export function createEventStream(opts: EventStreamOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let stop: (() => void) | undefined;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      let stopped = false;
      let wake: (() => void) | undefined;
      let hinted = false;
      let maxTimer: ReturnType<typeof setTimeout> | undefined = undefined;
      let pollTimer: ReturnType<typeof setTimeout> | undefined;
      let unsubscribe: (() => void) | undefined = undefined;

      const write = (text: string) => {
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          finish();
        }
      };
      const onAbort = () => finish();

      function finish(closing?: string) {
        if (stopped) return;
        stopped = true;
        if (closing) {
          try {
            controller.enqueue(encoder.encode(closing));
          } catch {
            /* already closed */
          }
        }
        clearTimeout(maxTimer);
        clearTimeout(pollTimer);
        unsubscribe?.();
        opts.signal?.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
        wake?.();
      }
      stop = () => finish();

      const waitForHint = () =>
        new Promise<void>((resolve) => {
          if (hinted || stopped) return resolve();
          wake = resolve;
          pollTimer = setTimeout(resolve, opts.pollMs);
        }).finally(() => {
          clearTimeout(pollTimer);
          wake = undefined;
          hinted = false;
        });

      if (opts.signal?.aborted) return finish();
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      // Subscribe before the first read so a hint during it is not lost.
      unsubscribe = opts.transport.subscribe(opts.boardId, () => {
        hinted = true;
        wake?.();
      });
      maxTimer = setTimeout(() => finish(frame({ event: "bye" })), opts.maxMs);
      write(`retry: ${RETRY_MS}\n\n`);

      void (async () => {
        let cursor = opts.after;
        try {
          while (!stopped) {
            const tail = await opts.read(cursor);
            if (stopped) return;
            if (!tail) return finish();
            if (needsReset(cursor, tail.head)) {
              return finish(frame({ event: "reset", data: { head: tail.head } }));
            }
            for (const event of tail.events) {
              if (event.seq <= cursor) continue;
              write(frame({ id: event.seq, data: event }));
              cursor = event.seq;
            }
            await waitForHint();
          }
        } catch {
          // Read failed (database or access lost): close without detail; the client reconnects
          // and is authorized again, which answers 404 or 401 as appropriate.
          finish();
        }
      })();
    },
    cancel() {
      stop?.();
    },
  });
}

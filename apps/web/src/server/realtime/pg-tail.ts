import { MemoryTransport } from "./memory";
import type { RealtimeTransport } from "./transport";

export type PgTailOptions = {
  /** How often a subscribed board is checked for events published by another instance. */
  pollMs: number;
  /**
   * Cheap "what is the head seq of this board" probe. When given, a poll hints only if the head
   * moved. Without it every poll hints, which is safe because a hint only means "read again".
   */
  probe?: (boardId: string) => Promise<number>;
};

type Watch = { timer: ReturnType<typeof setInterval>; head: number | undefined; busy: boolean };

/**
 * ADR-012: the log (`board_events`) is the shared state, so the cross-instance path is polling.
 * A publish on the same instance hints at once (in-process); other instances find out within
 * `pollMs`. One timer per board with subscribers, cleared with the last one.
 */
export class PgTailTransport implements RealtimeTransport {
  private readonly local = new MemoryTransport();
  private readonly watches = new Map<string, Watch>();
  private readonly counts = new Map<string, number>();

  constructor(private readonly options: PgTailOptions) {}

  publish(boardId: string, seq: number): void {
    this.local.publish(boardId, seq);
  }

  subscribe(boardId: string, onHint: (seq?: number) => void): () => void {
    const off = this.local.subscribe(boardId, onHint);
    this.counts.set(boardId, (this.counts.get(boardId) ?? 0) + 1);
    if (!this.watches.has(boardId)) this.startWatch(boardId);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      off();
      const left = (this.counts.get(boardId) ?? 1) - 1;
      if (left > 0) {
        this.counts.set(boardId, left);
        return;
      }
      this.counts.delete(boardId);
      const watch = this.watches.get(boardId);
      if (watch) clearInterval(watch.timer);
      this.watches.delete(boardId);
    };
  }

  /** Live timers, for the no-leak assertions. */
  watching(): number {
    return this.watches.size;
  }

  private startWatch(boardId: string): void {
    const { pollMs, probe } = this.options;
    const watch: Watch = {
      head: undefined,
      busy: false,
      timer: setInterval(() => {
        if (!probe) return this.local.emit(boardId);
        if (watch.busy) return;
        watch.busy = true;
        probe(boardId)
          .then((head) => {
            const moved = watch.head !== undefined && head !== watch.head;
            watch.head = head;
            if (moved) this.local.emit(boardId, head);
          })
          .catch(() => {
            /* a failed probe is one missed hint; the next tick retries */
          })
          .finally(() => {
            watch.busy = false;
          });
      }, pollMs),
    };
    this.watches.set(boardId, watch);
  }
}

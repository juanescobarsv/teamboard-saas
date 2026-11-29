import type { RealtimeTransport } from "./transport";

type Listener = (seq?: number) => void;

/** In-process fan-out. Single-instance and tests; it cannot cross processes. */
export class MemoryTransport implements RealtimeTransport {
  private readonly listeners = new Map<string, Set<Listener>>();

  publish(boardId: string, seq: number): void {
    this.emit(boardId, seq);
  }

  /** A hint without a known seq ("look again"). */
  emit(boardId: string, seq?: number): void {
    // Copy: a listener may unsubscribe while we iterate.
    for (const listener of [...(this.listeners.get(boardId) ?? [])]) {
      try {
        listener(seq);
      } catch {
        /* a failing subscriber must not block the others */
      }
    }
  }

  subscribe(boardId: string, onHint: Listener): () => void {
    let set = this.listeners.get(boardId);
    if (!set) this.listeners.set(boardId, (set = new Set()));
    const entry: Listener = (seq) => onHint(seq);
    set.add(entry);
    return () => {
      const current = this.listeners.get(boardId);
      if (!current?.delete(entry)) return;
      if (current.size === 0) this.listeners.delete(boardId);
    };
  }

  /** Number of live subscriptions (tests assert nothing is left behind). */
  size(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }
}

/**
 * A hint channel, never a data channel (ADR-012): `publish` says "board X reached seq N, look
 * again" and the reader always re-reads `board_events`. Losing or duplicating a hint costs at most
 * one poll interval.
 */
export interface RealtimeTransport {
  publish(boardId: string, seq: number): void;
  /** Calls `onHint` whenever the board may have new events. Returns an idempotent unsubscribe. */
  subscribe(boardId: string, onHint: (seq?: number) => void): () => void;
}

export type TransportName = "memory" | "pg-tail";

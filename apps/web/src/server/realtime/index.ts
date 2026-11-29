import { getEnv } from "@/lib/env";
import { MemoryTransport } from "./memory";
import { PgTailTransport } from "./pg-tail";
import type { RealtimeTransport } from "./transport";

export type { RealtimeTransport, TransportName } from "./transport";
export { MemoryTransport } from "./memory";
export { PgTailTransport, type PgTailOptions } from "./pg-tail";

const KEY = Symbol.for("teamboard.realtime.transport");
type Holder = { [KEY]?: RealtimeTransport };
const holder = globalThis as Holder;

/** Builds the transport the environment asks for (`REALTIME_TRANSPORT`, `REALTIME_POLL_MS`). */
export function createTransport(
  name: "memory" | "pg-tail" = getEnv().REALTIME_TRANSPORT,
  pollMs: number = getEnv().REALTIME_POLL_MS,
): RealtimeTransport {
  return name === "memory" ? new MemoryTransport() : new PgTailTransport({ pollMs });
}

/** Process-wide transport (kept on `globalThis` so dev reloads and route bundles share it). */
export function getTransport(): RealtimeTransport {
  return (holder[KEY] ??= createTransport());
}

/** Mutations call this after commit: `publishBoardEvent(boardId, seq)`. Never throws. */
export function publishBoardEvent(boardId: string, seq: number): void {
  try {
    getTransport().publish(boardId, seq);
  } catch {
    /* a lost hint costs one poll interval */
  }
}

/** Test hook. */
export function setTransport(transport: RealtimeTransport | undefined): void {
  holder[KEY] = transport;
}

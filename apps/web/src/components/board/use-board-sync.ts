"use client";

import { useEffect, useRef, useState } from "react";
import type { BoardState, SyncEngine } from "@teamboard/shared/board";
import { RealtimeClient, type RealtimeStatus } from "@/lib/realtime-client";

export type UseBoardSyncOptions = {
  boardId: string;
  engine: SyncEngine;
  loadSnapshot?: () => Promise<BoardState>;
  onAccessLost?: () => void;
};

/** Runs a RealtimeClient for the life of the component. Returns the connection status. */
export function useBoardSync(opts: UseBoardSyncOptions): RealtimeStatus {
  const [status, setStatus] = useState<RealtimeStatus>("catching-up");
  const latest = useRef(opts);
  const { boardId, engine } = opts;
  useEffect(() => {
    latest.current = opts;
  });

  useEffect(() => {
    const client = new RealtimeClient({
      boardId,
      engine,
      loadSnapshot: () => {
        const load = latest.current.loadSnapshot;
        return load ? load() : Promise.reject(new Error("no snapshot loader"));
      },
      onStatus: setStatus,
      onAccessLost: () => latest.current.onAccessLost?.(),
    });
    client.start();
    return () => client.stop();
  }, [boardId, engine]);

  return status;
}

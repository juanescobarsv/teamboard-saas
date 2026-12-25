"use client";

import { useSyncExternalStore } from "react";
import {
  SyncEngine,
  compareTasks,
  type BoardEvent,
  type BoardState,
  type BoardTask,
  type BoardView,
  type Mutation,
} from "@teamboard/shared/board";
import type { ErrorCode, Result } from "@teamboard/shared/errors";

export type SnapshotData = {
  board: { id: string; name: string };
  columns: { id: string; name: string; position: string | number; isDone: boolean }[];
  tasks: (BoardTask & { completedAt?: string | null })[];
  lastSeq: number;
};

type MutationResult = Result<{ events: BoardEvent[]; task: { id: string; version: number } }>;

/** The task actions the store dispatches through. Injected so tests need no server. */
export type TaskActions = {
  create(input: Record<string, unknown>): Promise<MutationResult>;
  update(input: Record<string, unknown>): Promise<MutationResult>;
  move(input: Record<string, unknown>): Promise<MutationResult>;
};

/** Plain, serialisable board state from a `tasks.snapshot` payload. */
export function snapshotToState(s: SnapshotData): BoardState {
  const tasks: Record<string, BoardTask> = {};
  for (const t of s.tasks) {
    tasks[t.id] = {
      id: t.id,
      number: t.number,
      title: t.title,
      columnId: t.columnId,
      position: t.position,
      version: t.version,
      description: t.description,
      assigneeId: t.assigneeId,
      priority: t.priority,
      dueDate: t.dueDate,
    };
  }
  return { seq: s.lastSeq, name: s.board.name, tasks };
}

export interface BoardStore {
  engine: SyncEngine;
  subscribe(listener: () => void): () => void;
  getView(): BoardView;
  /** Optimistic: the view changes before this returns; the server result then confirms or rolls back. */
  dispatch(mutation: Mutation): Promise<void>;
}

export function createBoardStore(opts: {
  boardId: string;
  initial: BoardState;
  actions: TaskActions;
}): BoardStore {
  const engine = new SyncEngine(opts.initial);
  const { boardId, actions } = opts;
  /** Last in-flight write per task. */
  const tails = new Map<string, Promise<void>>();

  async function send(m: Mutation): Promise<MutationResult | ErrorCode> {
    const op = m.op;
    const base = { boardId, mutationId: m.mutationId };
    switch (op.kind) {
      case "create":
        return actions.create({
          ...base,
          columnId: op.columnId,
          title: op.title,
          description: op.description,
          assigneeId: op.assigneeId,
          priority: op.priority,
          dueDate: op.dueDate,
        });
      case "update": {
        const task = engine.getConfirmed().tasks[op.taskId];
        if (!task) return "conflict";
        return actions.update({
          ...base,
          taskId: op.taskId,
          expectedVersion: task.version,
          ...op.patch,
        });
      }
      case "move": {
        const task = engine.getConfirmed().tasks[op.taskId];
        if (!task) return "conflict";
        // A card still being created has only a provisional id, which the server does not know.
        const known = engine.getConfirmed().tasks;
        const siblings = engine
          .getView()
          .tasks.filter((t) => t.columnId === op.toColumnId && t.id !== op.taskId && known[t.id])
          .sort(compareTasks);
        const before = siblings.find((t) => t.position > op.position);
        const after = [...siblings].reverse().find((t) => t.position < op.position);
        return actions.move({
          ...base,
          taskId: op.taskId,
          expectedVersion: task.version,
          toColumnId: op.toColumnId,
          afterId: after?.id ?? null,
          beforeId: before?.id ?? null,
        });
      }
      case "rename":
        // No rename action exists yet; boards are renamed elsewhere.
        return "invalid_input";
    }
  }

  return {
    engine,
    subscribe: (l) => engine.subscribe(l),
    getView: () => engine.getView(),
    async dispatch(mutation) {
      engine.dispatch(mutation);
      // Writes to one task go out one at a time: `expectedVersion` is read from confirmed state, so a second
      // write sent before the first is confirmed would be stale against the first one.
      const taskId =
        mutation.op.kind === "update" || mutation.op.kind === "move" ? mutation.op.taskId : null;
      const previous = taskId ? tails.get(taskId) : undefined;
      const run = (async () => {
        if (previous) await previous;
        let res: MutationResult | ErrorCode;
        try {
          res = await send(mutation);
        } catch {
          res = "unavailable";
        }
        if (typeof res === "string") engine.reject(mutation.mutationId, res);
        else if (res.ok) for (const e of res.data.events) engine.receive(e);
        else engine.reject(mutation.mutationId, res.error.code);
      })();
      if (taskId) {
        tails.set(taskId, run);
        void run.then(() => {
          if (tails.get(taskId) === run) tails.delete(taskId);
        });
      }
      await run;
    },
  };
}

/** Binds the engine's referentially stable view to React. The server render uses the same view. */
export function useBoardView(store: BoardStore): BoardView {
  return useSyncExternalStore(store.subscribe, store.getView, store.getView);
}

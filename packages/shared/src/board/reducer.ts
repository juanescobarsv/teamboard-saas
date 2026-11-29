import type { BoardEvent, Priority } from "./events.js";

export interface BoardTask {
  id: string;
  number: number;
  title: string;
  columnId: string;
  position: string;
  version: number;
  description: string | null;
  assigneeId: string | null;
  priority: Priority;
  dueDate: string | null;
}

/** Confirmed board state at `seq`. Plain data, safe to compare structurally. */
export interface BoardState {
  seq: number;
  name: string;
  tasks: Readonly<Record<string, BoardTask>>;
}

export function emptyBoard(name = "", seq = 0): BoardState {
  return { seq, name, tasks: {} };
}

export type ApplyOutcome = "applied" | "duplicate" | "gap";

export interface ApplyResult {
  state: BoardState;
  outcome: ApplyOutcome;
}

/**
 * Pure and idempotent. `seq <= state.seq` is a no-op ("duplicate"); `seq > state.seq + 1` is
 * detected and not applied ("gap"), so the caller must catch up from the persisted log.
 */
export function applyEvent(state: BoardState, event: BoardEvent): ApplyResult {
  if (event.seq <= state.seq) return { state, outcome: "duplicate" };
  if (event.seq !== state.seq + 1) return { state, outcome: "gap" };
  return { state: { ...reduce(state, event), seq: event.seq }, outcome: "applied" };
}

function reduce(state: BoardState, event: BoardEvent): BoardState {
  switch (event.type) {
    case "board.renamed":
      return { ...state, name: event.payload.name };
    case "task.created": {
      const p = event.payload;
      const task: BoardTask = {
        id: p.taskId,
        number: p.number,
        title: p.title,
        columnId: p.columnId,
        position: p.position,
        version: 1,
        description: p.description ?? null,
        assigneeId: p.assigneeId ?? null,
        priority: p.priority ?? "medium",
        dueDate: p.dueDate ?? null,
      };
      return { ...state, tasks: { ...state.tasks, [p.taskId]: task } };
    }
    case "task.updated": {
      const { taskId, ...rest } = event.payload;
      const prev = state.tasks[taskId];
      if (!prev) return state;
      const next: BoardTask = { ...prev, version: rest.version };
      if (rest.title !== undefined) next.title = rest.title;
      if (rest.description !== undefined) next.description = rest.description;
      if (rest.assigneeId !== undefined) next.assigneeId = rest.assigneeId;
      if (rest.priority !== undefined) next.priority = rest.priority;
      if (rest.dueDate !== undefined) next.dueDate = rest.dueDate;
      return { ...state, tasks: { ...state.tasks, [taskId]: next } };
    }
    case "task.moved": {
      const p = event.payload;
      const prev = state.tasks[p.taskId];
      if (!prev) return state;
      const next: BoardTask = {
        ...prev,
        columnId: p.toColumnId,
        position: p.position,
        version: p.version,
      };
      return { ...state, tasks: { ...state.tasks, [p.taskId]: next } };
    }
  }
}

/** Fold a log in order, stopping at the first gap. Duplicates are skipped. */
export function applyEvents(
  state: BoardState,
  events: readonly BoardEvent[],
): { state: BoardState; gapAt: number | null } {
  let cur = state;
  for (const e of events) {
    const r = applyEvent(cur, e);
    if (r.outcome === "gap") return { state: cur, gapAt: e.seq };
    cur = r.state;
  }
  return { state: cur, gapAt: null };
}

/** Order by (position, id). Fractional keys are ASCII, so code-unit order is bytewise order. */
export function compareTasks(
  a: { position: string; id: string },
  b: { position: string; id: string },
): number {
  if (a.position !== b.position) return a.position < b.position ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

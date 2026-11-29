import type { ErrorCode } from "../errors.js";
import type { BoardEvent, Priority } from "./events.js";
import {
  applyEvent,
  compareTasks,
  emptyBoard,
  type ApplyOutcome,
  type BoardState,
  type BoardTask,
} from "./reducer.js";

export interface TaskPatch {
  title?: string;
  description?: string | null;
  assigneeId?: string | null;
  priority?: Priority;
  dueDate?: string | null;
}

export type MutationOp =
  | {
      kind: "create";
      columnId: string;
      position: string;
      title: string;
      description?: string | null;
      assigneeId?: string | null;
      priority?: Priority;
      dueDate?: string | null;
    }
  | { kind: "update"; taskId: string; patch: TaskPatch }
  | { kind: "move"; taskId: string; toColumnId: string; position: string }
  | { kind: "rename"; name: string };

export interface Mutation {
  /** Client-generated, unique. A locally created task uses it as its provisional id. */
  mutationId: string;
  op: MutationOp;
}

export interface ViewTask extends BoardTask {
  /** Stable React key: the mutation ID for tasks created locally, otherwise the task id. */
  key: string;
  /** True while a pending mutation touches this task. */
  pending: boolean;
}

export interface BoardView {
  seq: number;
  name: string;
  /** Sorted by (position, id). */
  tasks: ViewTask[];
}

export interface RollbackNotification {
  mutationId: string;
  op: MutationOp;
  code: ErrorCode;
  message: string;
}

/** User-facing text for every rejection code. Exhaustive by type. */
export const ROLLBACK_MESSAGES: Record<ErrorCode, string> = {
  unauthenticated: "Your session has expired. Sign in again.",
  not_found: "That item no longer exists.",
  forbidden: "You do not have permission to do that.",
  invalid_input: "That change was not valid.",
  stale: "Someone else changed this first. Your change was undone.",
  conflict: "That change conflicted with another one and was undone.",
  limit_reached: "Your plan limit was reached.",
  rate_limited: "Too many requests. Try again in a moment.",
  replay_miss: "No recorded response was available.",
  unavailable: "The service is unavailable. Try again shortly.",
};

export type SyncListener = () => void;
export type RollbackListener = (n: RollbackNotification) => void;

export class SyncEngine {
  private confirmed: BoardState;
  private queue: Mutation[] = [];
  private catchUpNeeded = false;
  /** Provisional id (mutationId) -> server task id, once a create is confirmed. */
  private readonly serverIds = new Map<string, string>();
  /** Server task id -> mutationId of the create that made it (stable key). */
  private readonly keys = new Map<string, string>();
  private cached: BoardView | null = null;
  private readonly listeners = new Set<SyncListener>();
  private readonly rollbackListeners = new Set<RollbackListener>();

  constructor(initial: BoardState = emptyBoard()) {
    this.confirmed = initial;
  }

  get seq(): number {
    return this.confirmed.seq;
  }

  get needsCatchUp(): boolean {
    return this.catchUpNeeded;
  }

  get pending(): readonly Mutation[] {
    return this.queue;
  }

  getConfirmed(): BoardState {
    return this.confirmed;
  }

  /** Pending mutations rebased over confirmed state. Referentially stable between changes. */
  getView(): BoardView {
    this.cached ??= this.buildView();
    return this.cached;
  }

  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onRollback(listener: RollbackListener): () => void {
    this.rollbackListeners.add(listener);
    return () => this.rollbackListeners.delete(listener);
  }

  /** Queue a mutation; the view reflects it before this returns. */
  dispatch(mutation: Mutation): BoardView {
    if (this.queue.some((m) => m.mutationId === mutation.mutationId)) {
      throw new Error(`duplicate mutationId ${mutation.mutationId}`);
    }
    this.queue = [...this.queue, mutation];
    this.changed();
    return this.getView();
  }

  /** Feed one server event. Returns the reducer outcome. */
  receive(event: BoardEvent): ApplyOutcome {
    const result = applyEvent(this.confirmed, event);
    if (result.outcome === "gap") {
      this.catchUpNeeded = true;
      return "gap";
    }
    this.confirmed = result.state;
    this.confirmMutation(event);
    this.changed();
    return result.outcome;
  }

  /** Feed a batch from the persisted log (any order). Clears `needsCatchUp` when no gap remains. */
  catchUp(events: readonly BoardEvent[]): void {
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    let gap = false;
    for (const e of sorted) {
      if (this.receive(e) === "gap") gap = true;
    }
    this.catchUpNeeded = gap;
  }

  /** Replace confirmed state from a server snapshot; pending mutations stay and are rebased. */
  resetTo(snapshot: BoardState): void {
    this.confirmed = snapshot;
    this.catchUpNeeded = false;
    this.changed();
  }

  /** Drop a pending mutation after the server refused it and notify listeners. */
  reject(mutationId: string, code: ErrorCode): RollbackNotification | null {
    const m = this.queue.find((q) => q.mutationId === mutationId);
    if (!m) return null;
    this.queue = this.queue.filter((q) => q !== m);
    const note: RollbackNotification = {
      mutationId,
      op: m.op,
      code,
      message: ROLLBACK_MESSAGES[code],
    };
    this.changed();
    for (const l of [...this.rollbackListeners]) l(note);
    return note;
  }

  private confirmMutation(event: BoardEvent): void {
    const id = event.mutationId;
    if (id === null) return;
    const m = this.queue.find((q) => q.mutationId === id);
    if (!m) return;
    this.queue = this.queue.filter((q) => q !== m);
    if (m.op.kind === "create" && event.type === "task.created") {
      this.serverIds.set(id, event.payload.taskId);
      this.keys.set(event.payload.taskId, id);
    }
  }

  private changed(): void {
    this.cached = null;
    for (const l of [...this.listeners]) l();
  }

  private resolve(id: string): string {
    return this.serverIds.get(id) ?? id;
  }

  private buildView(): BoardView {
    const tasks: Record<string, BoardTask> = { ...this.confirmed.tasks };
    const touched = new Set<string>();
    let name = this.confirmed.name;
    for (const m of this.queue) {
      const op = m.op;
      switch (op.kind) {
        case "rename":
          name = op.name;
          break;
        case "create":
          tasks[m.mutationId] = {
            id: m.mutationId,
            number: 0,
            title: op.title,
            columnId: op.columnId,
            position: op.position,
            version: 0,
            description: op.description ?? null,
            assigneeId: op.assigneeId ?? null,
            priority: op.priority ?? "medium",
            dueDate: op.dueDate ?? null,
          };
          touched.add(m.mutationId);
          break;
        case "update": {
          const id = this.resolve(op.taskId);
          const prev = tasks[id];
          if (!prev) break;
          tasks[id] = { ...prev, ...definedOnly(op.patch) };
          touched.add(id);
          break;
        }
        case "move": {
          const id = this.resolve(op.taskId);
          const prev = tasks[id];
          if (!prev) break;
          tasks[id] = { ...prev, columnId: op.toColumnId, position: op.position };
          touched.add(id);
          break;
        }
      }
    }
    const list: ViewTask[] = Object.values(tasks).map((t) => ({
      ...t,
      key: this.keys.get(t.id) ?? t.id,
      pending: touched.has(t.id),
    }));
    list.sort(compareTasks);
    return { seq: this.confirmed.seq, name, tasks: list };
  }
}

function definedOnly(patch: TaskPatch): Partial<BoardTask> {
  const out: Partial<BoardTask> = {};
  if (patch.title !== undefined) out.title = patch.title;
  if (patch.description !== undefined) out.description = patch.description;
  if (patch.assigneeId !== undefined) out.assigneeId = patch.assigneeId;
  if (patch.priority !== undefined) out.priority = patch.priority;
  if (patch.dueDate !== undefined) out.dueDate = patch.dueDate;
  return out;
}

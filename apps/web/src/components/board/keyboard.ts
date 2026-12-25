import { keyBetween, type ViewTask } from "@teamboard/shared/board";

export type Dir = "up" | "down" | "left" | "right";
export type MovePlan = { toColumnId: string; position: string; index: number };

/** Fractional position that puts `taskId` at `index` among the column's other tasks. */
export function positionAt(
  tasks: readonly ViewTask[],
  taskId: string,
  toColumnId: string,
  index: number,
): string {
  const siblings = tasks.filter((t) => t.columnId === toColumnId && t.id !== taskId);
  const i = Math.max(0, Math.min(index, siblings.length));
  return keyBetween(siblings[i - 1]?.position ?? null, siblings[i]?.position ?? null);
}

/** Where a task lands when moved one step: up/down reorder, left/right change column keeping the row. Null at an edge. */
export function planMove(
  tasks: readonly ViewTask[],
  columnIds: readonly string[],
  taskId: string,
  dir: Dir,
): MovePlan | null {
  const task = tasks.find((t) => t.id === taskId);
  if (!task) return null;
  const col = columnIds.indexOf(task.columnId);
  if (col < 0) return null;
  const own = tasks.filter((t) => t.columnId === task.columnId);
  const row = own.findIndex((t) => t.id === taskId);
  let toColumnId = task.columnId;
  let index: number;
  if (dir === "up" || dir === "down") {
    index = dir === "up" ? row - 1 : row + 1;
    if (index < 0 || index >= own.length) return null;
  } else {
    const next = columnIds[dir === "left" ? col - 1 : col + 1];
    if (!next) return null;
    toColumnId = next;
    index = Math.min(row, tasks.filter((t) => t.columnId === next).length);
  }
  return { toColumnId, index, position: positionAt(tasks, taskId, toColumnId, index) };
}

/** Insert index for dropping `activeId` on the card `overId`: before it, or after it when moving down within a column. */
export function dropIndexOnCard(
  tasks: readonly ViewTask[],
  activeId: string,
  overId: string,
): { toColumnId: string; index: number } | null {
  const active = tasks.find((t) => t.id === activeId);
  const over = tasks.find((t) => t.id === overId);
  if (!active || !over || active.id === over.id) return null;
  const siblings = tasks.filter((t) => t.columnId === over.columnId && t.id !== activeId);
  const at = siblings.findIndex((t) => t.id === overId);
  const sameColumn = active.columnId === over.columnId;
  const activeRow = tasks
    .filter((t) => t.columnId === active.columnId)
    .findIndex((t) => t.id === activeId);
  const overRow = tasks
    .filter((t) => t.columnId === over.columnId)
    .findIndex((t) => t.id === overId);
  return { toColumnId: over.columnId, index: sameColumn && activeRow < overRow ? at + 1 : at };
}

/** The documented shortcuts, registered for the help overlay by `DndLayer`. */
export const MOVE_KEYS: { keys: string; dir: Dir; description: string }[] = [
  { keys: "alt+shift+arrowup", dir: "up", description: "Move the focused task up" },
  { keys: "alt+shift+arrowdown", dir: "down", description: "Move the focused task down" },
  {
    keys: "alt+shift+arrowleft",
    dir: "left",
    description: "Move the focused task to the previous column",
  },
  {
    keys: "alt+shift+arrowright",
    dir: "right",
    description: "Move the focused task to the next column",
  },
];
export const FOCUS_KEYS: { keys: string; dir: Dir; description: string }[] = [
  { keys: "arrowup", dir: "up", description: "Focus the previous card" },
  { keys: "arrowdown", dir: "down", description: "Focus the next card" },
  { keys: "arrowleft", dir: "left", description: "Focus the previous column" },
  { keys: "arrowright", dir: "right", description: "Focus the next column" },
];

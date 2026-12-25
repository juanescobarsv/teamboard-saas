import { useSyncExternalStore } from "react";
import type { Dir } from "./keyboard";

/** Pure: next cell in a board whose columns hold `counts[i]` cards. Row -1 is the column itself. */
export function nextCell(
  counts: readonly number[],
  col: number,
  row: number,
  dir: Dir,
): { col: number; row: number } | null {
  if (dir === "up") return row >= 0 ? { col, row: row - 1 } : null;
  if (dir === "down") return row + 1 < (counts[col] ?? 0) ? { col, row: row + 1 } : null;
  const c = dir === "left" ? col - 1 : col + 1;
  if (c < 0 || c >= counts.length) return null;
  return { col: c, row: Math.min(row, (counts[c] ?? 0) - 1) };
}

/** Focuses a card by task id (after a keyboard move re-renders it). */
export function focusCard(root: ParentNode, taskId: string): void {
  root.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(taskId)}"]`)?.focus();
}

/** Moves focus between cards and columns from the current focus. Returns whether focus moved. */
export function moveFocus(root: ParentNode, active: Element | null, dir: Dir): boolean {
  const card = active?.closest<HTMLElement>("[data-task-id]") ?? null;
  const column = active?.closest<HTMLElement>("[data-column-id]") ?? null;
  if (!column || !root.contains(column) || (active && active !== card && active !== column))
    return false;
  const columns = [...root.querySelectorAll<HTMLElement>("[data-column-id]")];
  const cards = columns.map((c) => [...c.querySelectorAll<HTMLElement>("[data-task-id]")]);
  const col = columns.indexOf(column);
  const row = card ? cards[col]!.indexOf(card) : -1;
  const next = nextCell(
    cards.map((c) => c.length),
    col,
    row,
    dir,
  );
  if (!next) return false;
  (next.row < 0 ? columns[next.col] : cards[next.col]![next.row])?.focus();
  return true;
}

const noop = () => () => undefined;

/** False during server render and hydration, true afterwards. Keeps lazy drag parts out of the streamed HTML. */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
}

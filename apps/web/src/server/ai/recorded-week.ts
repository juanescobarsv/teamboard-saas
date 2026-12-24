import { SEED_BOARD_AGE_DAYS, SEED_BOARDS } from "@/lib/seed-manifest";
import { RECORDINGS } from "../../../fixtures/llm/replay";
import { SUMMARY_FEATURE } from "./prompts/summary";

/**
 * The recorded weekly summary of a seeded board, or null for any other board. The recording is of
 * the board as seeded, so it is found by board and not by the board's current content: a visitor's
 * edit must not turn the demo's summary into a `replay_miss`.
 */
export function recordedWeek(boardId: string): { system: string; user: string } | null {
  const board = SEED_BOARDS.find((b) => b.id === boardId);
  if (!board) return null;
  const recording = Object.values(RECORDINGS).find(
    (r) => r.feature === SUMMARY_FEATURE && r.input.user.startsWith(`BOARD: ${board.name}\n`),
  );
  return recording?.input ?? null;
}

/** End of the seeded week: the reference instant the board was seeded with, whatever today is. */
export function seededWeekEnd(boardCreatedAt: Date): Date {
  return new Date(boardCreatedAt.getTime() + SEED_BOARD_AGE_DAYS * 86_400_000);
}

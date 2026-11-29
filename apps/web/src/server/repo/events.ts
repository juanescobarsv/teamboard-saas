import { and, asc, eq, gt } from "drizzle-orm";
import type { OrgTx } from "@/db/tx";
import { boardEvents, boards } from "@/db/schema/tenant";

/**
 * A `board_events` row as the route serves it.
 * TODO(T14): replace with `BoardEvent` from `@teamboard/shared/board` once it lands on main.
 */
export type BoardEventRow = {
  seq: number;
  type: string;
  payload: unknown;
  taskId: string | null;
  actorId: string | null;
  mutationId: string | null;
  createdAt: string;
};

/** The board's head sequence, or null when the board is not in this organization. */
export async function boardHead(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<number | null> {
  const [row] = await tx
    .select({ lastSeq: boards.lastSeq })
    .from(boards)
    .where(and(eq(boards.organizationId, organizationId), eq(boards.id, boardId)))
    .limit(1);
  return row ? row.lastSeq : null;
}

/** Events with `seq > after`, in `seq` order, at most `limit`. */
export async function readEventsAfter(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  after: number,
  limit: number,
): Promise<BoardEventRow[]> {
  const rows = await tx
    .select({
      seq: boardEvents.seq,
      type: boardEvents.type,
      payload: boardEvents.payload,
      taskId: boardEvents.taskId,
      actorId: boardEvents.actorId,
      mutationId: boardEvents.mutationId,
      createdAt: boardEvents.createdAt,
    })
    .from(boardEvents)
    .where(
      and(
        eq(boardEvents.organizationId, organizationId),
        eq(boardEvents.boardId, boardId),
        gt(boardEvents.seq, after),
      ),
    )
    .orderBy(asc(boardEvents.seq))
    .limit(limit);
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
  }));
}

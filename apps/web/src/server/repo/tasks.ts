import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { BoardEventSchema, type BoardEvent } from "@teamboard/shared/board";
import { NotFound } from "@teamboard/shared/errors";
import type { OrgTx } from "@/db/tx";
import { boardColumns, boardEvents, boards, tasks } from "@/db/schema/tenant";

export type LockedBoard = { id: string; name: string; lastSeq: number; taskCounter: number };

/**
 * Takes the board row lock (`FOR UPDATE`) and returns the board. Every mutation of a board's tasks
 * runs under it, so `seq`, task numbers and positions are serialized per board. An archived board
 * or one of another organization is `not_found`.
 */
export async function lockBoard(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<LockedBoard> {
  const [row] = await tx
    .select({
      id: boards.id,
      name: boards.name,
      lastSeq: boards.lastSeq,
      taskCounter: boards.taskCounter,
      archivedAt: boards.archivedAt,
    })
    .from(boards)
    .where(and(eq(boards.organizationId, organizationId), eq(boards.id, boardId)))
    .for("update");
  if (!row || row.archivedAt) throw new NotFound();
  return row;
}

type EventRow = {
  seq: number;
  type: string;
  payload: unknown;
  mutationId: string | null;
  actorId: string | null;
  createdAt: Date | string;
};

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/** A persisted row as the shared `BoardEvent` (validated, so a bad row fails loudly). */
export function toBoardEvent(row: EventRow): BoardEvent {
  return BoardEventSchema.parse({
    seq: row.seq,
    type: row.type,
    payload: row.payload,
    mutationId: row.mutationId,
    actorId: row.actorId ?? "system",
    at: iso(row.createdAt),
  });
}

/** The event this client mutation already produced on the board, if any (idempotency). */
export async function findMutation(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  mutationId: string,
): Promise<{ event: BoardEvent; taskId: string | null } | null> {
  const [row] = await tx
    .select({
      seq: boardEvents.seq,
      type: boardEvents.type,
      payload: boardEvents.payload,
      mutationId: boardEvents.mutationId,
      actorId: boardEvents.actorId,
      createdAt: boardEvents.createdAt,
      taskId: boardEvents.taskId,
    })
    .from(boardEvents)
    .where(
      and(
        eq(boardEvents.organizationId, organizationId),
        eq(boardEvents.boardId, boardId),
        eq(boardEvents.mutationId, mutationId),
      ),
    )
    .limit(1);
  return row ? { event: toBoardEvent(row), taskId: row.taskId } : null;
}

/**
 * Appends the next event of a locked board: `seq = last_seq + 1`, one `board_events` row. The
 * caller holds the lock from `lockBoard`, so the sequence has no gap or duplicate.
 */
export async function appendEvent(
  tx: OrgTx,
  board: LockedBoard,
  entry: {
    organizationId: string;
    actorId: string;
    mutationId: string | null;
    taskId: string | null;
    type: BoardEvent["type"];
    payload: Record<string, unknown>;
  },
): Promise<BoardEvent> {
  const seq = board.lastSeq + 1;
  const [row] = await tx
    .insert(boardEvents)
    .values({
      id: randomUUID(),
      organizationId: entry.organizationId,
      boardId: board.id,
      seq,
      type: entry.type,
      payload: entry.payload,
      taskId: entry.taskId,
      actorId: entry.actorId,
      mutationId: entry.mutationId,
    })
    .returning({ createdAt: boardEvents.createdAt });
  await tx
    .update(boards)
    .set({ lastSeq: seq })
    .where(and(eq(boards.organizationId, entry.organizationId), eq(boards.id, board.id)));
  board.lastSeq = seq;
  return toBoardEvent({
    seq,
    type: entry.type,
    payload: entry.payload,
    mutationId: entry.mutationId,
    actorId: entry.actorId,
    createdAt: row!.createdAt,
  });
}

export type TaskRow = typeof tasks.$inferSelect;

export async function getTask(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  taskId: string,
): Promise<TaskRow> {
  const [row] = await tx
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.organizationId, organizationId),
        eq(tasks.boardId, boardId),
        eq(tasks.id, taskId),
      ),
    );
  if (!row) throw new NotFound();
  return row;
}

/**
 * Unassigns every task of `userId`, as a versioned change with one `task.updated` event per task
 * under each board's lock, so open boards learn about it. Boards are locked in id order; archived
 * ones are included. Returns the new head of every board touched.
 */
export async function unassignMember(
  tx: OrgTx,
  organizationId: string,
  userId: string,
  actorId: string,
): Promise<{ boardId: string; seq: number }[]> {
  const assigned = and(eq(tasks.organizationId, organizationId), eq(tasks.assigneeId, userId));
  const locked = await tx
    .select({ id: boards.id, lastSeq: boards.lastSeq })
    .from(boards)
    .where(
      and(
        eq(boards.organizationId, organizationId),
        inArray(boards.id, tx.select({ id: tasks.boardId }).from(tasks).where(assigned)),
      ),
    )
    .orderBy(asc(boards.id))
    .for("update");
  const heads: { boardId: string; seq: number }[] = [];
  for (const board of locked) {
    // One statement per board, however many tasks the member had.
    const res = await tx.execute<{ seq: number }>(sql`
      with changed as (
        update tasks set assignee_id = null, version = version + 1, updated_at = now()
        where organization_id = ${organizationId} and board_id = ${board.id} and assignee_id = ${userId}
        returning id, version, number
      )
      insert into board_events (id, organization_id, board_id, seq, type, payload, task_id, actor_id)
      select gen_random_uuid()::text, ${organizationId}, ${board.id},
        ${board.lastSeq}::int + (row_number() over (order by number))::int, 'task.updated',
        jsonb_build_object('taskId', id, 'version', version, 'assigneeId', null), id, ${actorId}
      from changed
      returning seq`);
    if (res.rows.length === 0) continue;
    const seq = board.lastSeq + res.rows.length;
    await tx
      .update(boards)
      .set({ lastSeq: seq })
      .where(and(eq(boards.organizationId, organizationId), eq(boards.id, board.id)));
    heads.push({ boardId: board.id, seq });
  }
  return heads;
}

export type ColumnRow = typeof boardColumns.$inferSelect;

export async function getColumn(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  columnId: string,
): Promise<ColumnRow> {
  const [row] = await tx
    .select()
    .from(boardColumns)
    .where(
      and(
        eq(boardColumns.organizationId, organizationId),
        eq(boardColumns.boardId, boardId),
        eq(boardColumns.id, columnId),
      ),
    );
  if (!row) throw new NotFound();
  return row;
}

/**
 * Whether `userId` is a member of the organization, holding the membership (`FOR KEY SHARE`) until
 * the transaction ends, so a removal waits for it and then finds the task to unassign. Take it
 * before `lockBoard`: a removal locks the membership first and the boards second.
 */
export async function lockMember(
  tx: OrgTx,
  organizationId: string,
  userId: string,
): Promise<boolean> {
  const res = await tx.execute(
    sql`select 1 from member where organization_id = ${organizationId} and user_id = ${userId} for key share`,
  );
  return res.rows.length > 0;
}

/** Highest task number ever used on the board (tasks are never deleted by T20, the counter covers gaps). */
export async function maxTaskNumber(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<number> {
  const res = await tx.execute<{ n: number }>(
    sql`select coalesce(max(number), 0)::int as n from tasks where organization_id = ${organizationId} and board_id = ${boardId}`,
  );
  return Number(res.rows[0]?.n ?? 0);
}

export async function setTaskCounter(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  value: number,
): Promise<void> {
  await tx
    .update(boards)
    .set({ taskCounter: value })
    .where(and(eq(boards.organizationId, organizationId), eq(boards.id, boardId)));
}

/** Positions of a column's tasks in order (`collate "C"`), optionally leaving one task out. */
export async function columnPositions(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  columnId: string,
  excludeTaskId?: string,
): Promise<{ id: string; position: string }[]> {
  return tx
    .select({ id: tasks.id, position: tasks.position })
    .from(tasks)
    .where(
      and(
        eq(tasks.organizationId, organizationId),
        eq(tasks.boardId, boardId),
        eq(tasks.columnId, columnId),
        excludeTaskId ? ne(tasks.id, excludeTaskId) : undefined,
      ),
    )
    .orderBy(asc(sql`${tasks.position} collate "C"`), asc(tasks.id));
}

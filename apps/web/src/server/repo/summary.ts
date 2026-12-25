import { and, desc, eq, gte, isNull, max, sql } from "drizzle-orm";
import { NotFound } from "@teamboard/shared/errors";
import type { OrgTx } from "@/db/tx";
import { boardColumns, boardEvents, boards, tasks } from "@/db/schema/tenant";

export const SUMMARY_WINDOW_DAYS = 7;
export const SUMMARY_MAX_EVENTS = 300;
export const SUMMARY_MAX_TASKS = 200;

export type SummaryCounts = { created: number; completed: number; overdue: number };

export type SummaryEvent = {
  /** 0 = today (UTC), -1 = yesterday, ... */
  dayOffset: number;
  type: string;
  taskNumber: number | null;
  title: string | null;
};

export type SummaryTask = {
  number: number;
  title: string;
  column: string;
  priority: string;
  dueInDays: number | null;
  done: boolean;
};

export type SummaryInput = {
  boardName: string;
  counts: SummaryCounts;
  /** Oldest first, at most `SUMMARY_MAX_EVENTS` (the newest ones when truncated). */
  events: SummaryEvent[];
  /** Older events of the window were left out. */
  eventsTruncated: boolean;
  /** Something was left out: events of the window, or tasks of the board. */
  truncated: boolean;
  /** By number, at most `SUMMARY_MAX_TASKS`: this week's tasks, then open ones, then the newest. */
  tasks: SummaryTask[];
};

const DAY_MS = 86_400_000;
const utcDay = (d: Date) => Math.floor(d.getTime() / DAY_MS);

function titleOf(type: string, payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as { title?: unknown; name?: unknown };
  const value = type === "board.renamed" ? p.name : p.title;
  return typeof value === "string" ? value.slice(0, 200) : null;
}

/** When the board was created; `not_found` for a foreign or archived board. */
export async function loadBoardCreatedAt(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<Date> {
  const [board] = await tx
    .select({ createdAt: boards.createdAt })
    .from(boards)
    .where(
      and(
        eq(boards.organizationId, organizationId),
        eq(boards.id, boardId),
        isNull(boards.archivedAt),
      ),
    );
  if (!board) throw new NotFound();
  return board.createdAt;
}

/**
 * The last 7 days of one board, loaded through the tenant-scoped transaction: events (newest 300
 * at most), a task snapshot, and the three counts computed in SQL (the model never writes them).
 */
export async function loadSummaryInput(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  now: Date = new Date(),
): Promise<SummaryInput> {
  const [board] = await tx
    .select({ name: boards.name })
    .from(boards)
    .where(
      and(
        eq(boards.organizationId, organizationId),
        eq(boards.id, boardId),
        isNull(boards.archivedAt),
      ),
    );
  if (!board) throw new NotFound();

  const since = new Date(now.getTime() - SUMMARY_WINDOW_DAYS * DAY_MS);
  const taskScope = and(eq(tasks.organizationId, organizationId), eq(tasks.boardId, boardId));

  const countRes = await tx.execute<{ created: number; completed: number; overdue: number }>(sql`
    select
      count(*) filter (where created_at >= ${since.toISOString()}::timestamptz)::int as created,
      count(*) filter (where completed_at >= ${since.toISOString()}::timestamptz)::int as completed,
      count(*) filter (where completed_at is null and due_date < (${now.toISOString()}::timestamptz at time zone 'utc')::date)::int as overdue
    from tasks
    where organization_id = ${organizationId} and board_id = ${boardId}`);
  const c = countRes.rows[0];

  const rows = await tx
    .select({
      type: boardEvents.type,
      payload: boardEvents.payload,
      createdAt: boardEvents.createdAt,
      taskNumber: tasks.number,
    })
    .from(boardEvents)
    .leftJoin(
      tasks,
      and(eq(tasks.organizationId, boardEvents.organizationId), eq(tasks.id, boardEvents.taskId)),
    )
    .where(
      and(
        eq(boardEvents.organizationId, organizationId),
        eq(boardEvents.boardId, boardId),
        gte(boardEvents.createdAt, since),
      ),
    )
    .orderBy(desc(boardEvents.seq))
    .limit(SUMMARY_MAX_EVENTS + 1);
  const eventsTruncated = rows.length > SUMMARY_MAX_EVENTS;
  const today = utcDay(now);
  const events: SummaryEvent[] = rows
    .slice(0, SUMMARY_MAX_EVENTS)
    .reverse()
    .map((r) => ({
      dayOffset: utcDay(r.createdAt) - today,
      type: r.type,
      taskNumber: r.taskNumber ?? null,
      title: titleOf(r.type, r.payload),
    }));

  const touched = tx
    .select({ taskId: boardEvents.taskId, seq: max(boardEvents.seq).as("last_touched") })
    .from(boardEvents)
    .where(
      and(
        eq(boardEvents.organizationId, organizationId),
        eq(boardEvents.boardId, boardId),
        gte(boardEvents.createdAt, since),
      ),
    )
    .groupBy(boardEvents.taskId)
    .as("touched");
  const candidates = await tx
    .select({
      number: tasks.number,
      title: tasks.title,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      completedAt: tasks.completedAt,
      column: boardColumns.name,
      isDone: boardColumns.isDone,
    })
    .from(tasks)
    .innerJoin(
      boardColumns,
      and(
        eq(boardColumns.organizationId, tasks.organizationId),
        eq(boardColumns.id, tasks.columnId),
      ),
    )
    .leftJoin(touched, eq(touched.taskId, tasks.id))
    .where(taskScope)
    .orderBy(
      sql`${touched.seq} desc nulls last`,
      sql`${tasks.completedAt} is null desc`,
      desc(tasks.number),
    )
    .limit(SUMMARY_MAX_TASKS + 1);
  const taskRows = candidates.slice(0, SUMMARY_MAX_TASKS).sort((a, b) => a.number - b.number);

  return {
    boardName: board.name,
    counts: {
      created: Number(c?.created ?? 0),
      completed: Number(c?.completed ?? 0),
      overdue: Number(c?.overdue ?? 0),
    },
    events,
    eventsTruncated,
    truncated: eventsTruncated || candidates.length > SUMMARY_MAX_TASKS,
    tasks: taskRows.map((t) => ({
      number: t.number,
      title: t.title,
      column: t.column,
      priority: t.priority,
      dueInDays: t.dueDate ? utcDay(new Date(`${t.dueDate}T00:00:00Z`)) - today : null,
      done: t.isDone || t.completedAt !== null,
    })),
  };
}

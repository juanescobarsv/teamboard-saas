import { and, asc, eq, isNull } from "drizzle-orm";
import { NotFound } from "@teamboard/shared/errors";
import type { OrgTx } from "@/db/tx";
import { boardColumns, boards, tasks } from "@/db/schema/tenant";

/** Upper bound of tasks one MCP read scans; `truncated` tells the caller when it was hit. */
export const MCP_SCAN_MAX_TASKS = 1000;

export type ScanColumn = { id: string; name: string; isDone: boolean };
export type ScanTask = {
  number: number;
  title: string;
  columnId: string;
  assigneeId: string | null;
  priority: string;
  dueDate: string | null;
  createdAt: Date;
  completedAt: Date | null;
};
export type BoardScan = {
  boardName: string;
  columns: ScanColumn[];
  tasks: ScanTask[];
  truncated: boolean;
};

/**
 * Read-only snapshot of one board for the MCP tools: columns in order and its tasks (no
 * descriptions). A board of another organization or an archived one is `not_found`.
 */
export async function loadBoardScan(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<BoardScan> {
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
  const columns = await tx
    .select({ id: boardColumns.id, name: boardColumns.name, isDone: boardColumns.isDone })
    .from(boardColumns)
    .where(and(eq(boardColumns.organizationId, organizationId), eq(boardColumns.boardId, boardId)))
    .orderBy(asc(boardColumns.position));
  const rows = await tx
    .select({
      number: tasks.number,
      title: tasks.title,
      columnId: tasks.columnId,
      assigneeId: tasks.assigneeId,
      priority: tasks.priority,
      dueDate: tasks.dueDate,
      createdAt: tasks.createdAt,
      completedAt: tasks.completedAt,
    })
    .from(tasks)
    .where(and(eq(tasks.organizationId, organizationId), eq(tasks.boardId, boardId)))
    .orderBy(asc(tasks.number))
    .limit(MCP_SCAN_MAX_TASKS + 1);
  return {
    boardName: board.name,
    columns,
    tasks: rows.slice(0, MCP_SCAN_MAX_TASKS),
    truncated: rows.length > MCP_SCAN_MAX_TASKS,
  };
}

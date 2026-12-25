import { and, asc, eq, isNull } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { OrgTx } from "@/db/tx";
import { boardColumns, boards, tasks } from "@/db/schema/tenant";
import { NotFound } from "@teamboard/shared/errors";

export type NamedId = { id: string; name: string };

/** Columns (in order) and member display names of a board's organization, for alias building. */
export async function loadDraftContext(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<{ columns: NamedId[]; members: NamedId[] }> {
  const [board] = await tx
    .select({ id: boards.id })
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
    .select({ id: boardColumns.id, name: boardColumns.name })
    .from(boardColumns)
    .where(and(eq(boardColumns.organizationId, organizationId), eq(boardColumns.boardId, boardId)))
    .orderBy(asc(boardColumns.position));
  // Raw SQL: the auth tables are import-restricted (same approach as `isOrgMember`).
  const res = await tx.execute<{ id: string; name: string }>(sql`
    select u.id as id, u.name as name
    from member m join "user" u on u.id = m.user_id
    where m.organization_id = ${organizationId}
    order by m.created_at asc, u.id asc
    limit 50`);
  return { columns, members: res.rows.map((r) => ({ id: r.id, name: r.name })) };
}

export type TriageTask = {
  id: string;
  number: number;
  title: string;
  version: number;
  priority: "low" | "medium" | "high" | "urgent";
  assigneeId: string | null;
};

/**
 * Open tasks of one board (not completed, not in a done column) with their IDs: the allowlist a
 * triage answer is validated against. A board of another organization is `not_found`.
 */
export async function loadTriageTasks(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<TriageTask[]> {
  await loadDraftContext(tx, organizationId, boardId);
  const rows = await tx
    .select({
      id: tasks.id,
      number: tasks.number,
      title: tasks.title,
      version: tasks.version,
      priority: tasks.priority,
      assigneeId: tasks.assigneeId,
      completedAt: tasks.completedAt,
      isDone: boardColumns.isDone,
    })
    .from(tasks)
    .innerJoin(boardColumns, eq(boardColumns.id, tasks.columnId))
    .where(and(eq(tasks.organizationId, organizationId), eq(tasks.boardId, boardId)))
    .orderBy(asc(tasks.number));
  return rows
    .filter((r) => r.completedAt === null && !r.isDone)
    .map((r) => ({
      id: r.id,
      number: r.number,
      title: r.title,
      version: r.version,
      priority: r.priority as TriageTask["priority"],
      assigneeId: r.assigneeId,
    }));
}

/** Display name of the session's organization (raw SQL: the auth tables are import-restricted). */
export async function loadOrgName(tx: OrgTx, organizationId: string): Promise<string> {
  const res = await tx.execute<{ name: string }>(
    sql`select name from organization where id = ${organizationId} limit 1`,
  );
  const row = res.rows[0];
  if (!row) throw new NotFound();
  return row.name;
}

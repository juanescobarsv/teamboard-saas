import { and, asc, eq, isNull } from "drizzle-orm";
import { sql } from "drizzle-orm";
import type { OrgTx } from "@/db/tx";
import { boardColumns, boards } from "@/db/schema/tenant";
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

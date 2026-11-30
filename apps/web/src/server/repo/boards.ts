import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { PlanSchema, type Plan } from "@teamboard/shared/plan-limits";
import type { OrgTx } from "@/db/tx";
import { boards, subscriptions, tasks } from "@/db/schema/tenant";

export type BoardSummary = {
  id: string;
  name: string;
  taskCount: number;
  createdAt: string;
};

/** Active (not archived) boards of the organization with their task counts, oldest first. */
export async function listActiveBoards(tx: OrgTx, organizationId: string): Promise<BoardSummary[]> {
  const rows = await tx
    .select({
      id: boards.id,
      name: boards.name,
      createdAt: boards.createdAt,
      taskCount: count(tasks.id),
    })
    .from(boards)
    .leftJoin(
      tasks,
      and(eq(tasks.organizationId, boards.organizationId), eq(tasks.boardId, boards.id)),
    )
    .where(and(eq(boards.organizationId, organizationId), isNull(boards.archivedAt)))
    .groupBy(boards.id)
    .orderBy(asc(boards.createdAt), asc(boards.id));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    taskCount: Number(r.taskCount),
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function countActiveBoards(tx: OrgTx, organizationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(boards)
    .where(and(eq(boards.organizationId, organizationId), isNull(boards.archivedAt)));
  return Number(row?.n ?? 0);
}

export async function organizationPlan(tx: OrgTx, organizationId: string): Promise<Plan> {
  const [row] = await tx
    .select({ plan: subscriptions.plan })
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, organizationId));
  return PlanSchema.parse(row?.plan ?? "free");
}

export async function setBoardName(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  name: string,
): Promise<void> {
  await tx
    .update(boards)
    .set({ name })
    .where(and(eq(boards.organizationId, organizationId), eq(boards.id, boardId)));
}

export async function archiveBoardRow(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
): Promise<void> {
  await tx
    .update(boards)
    .set({ archivedAt: sql`now()` })
    .where(and(eq(boards.organizationId, organizationId), eq(boards.id, boardId)));
}

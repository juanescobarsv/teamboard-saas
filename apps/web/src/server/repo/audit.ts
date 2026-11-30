import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { OrgTx } from "@/db/tx";
import { auditEvents } from "@/db/schema/tenant";

export type AuditRow = {
  id: string;
  actorType: "user" | "system";
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  boardId: string | null;
  summary: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
};

export type AuditCursor = { ts: string; id: string };

/** The sort key is read as Postgres prints it: microseconds survive, a JS Date would round them. */
const columns = {
  id: auditEvents.id,
  actorType: auditEvents.actorType,
  actorId: auditEvents.actorId,
  action: auditEvents.action,
  targetType: auditEvents.targetType,
  targetId: auditEvents.targetId,
  boardId: auditEvents.boardId,
  summary: auditEvents.summary,
  requestId: auditEvents.requestId,
  createdAt: auditEvents.createdAt,
  cursorTs: sql<string>`${auditEvents.createdAt}::text`,
};

type Selected = {
  id: string;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  boardId: string | null;
  summary: unknown;
  requestId: string | null;
  createdAt: Date | string;
  cursorTs: string;
};

function toRow(r: Selected): AuditRow & { cursorTs: string } {
  return {
    id: r.id,
    actorType: r.actorType === "system" ? "system" : "user",
    actorId: r.actorId,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    boardId: r.boardId,
    summary:
      typeof r.summary === "object" && r.summary !== null && !Array.isArray(r.summary)
        ? (r.summary as Record<string, unknown>)
        : {},
    requestId: r.requestId,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    cursorTs: r.cursorTs,
  };
}

const strip = (r: AuditRow & { cursorTs: string }): AuditRow => ({
  id: r.id,
  actorType: r.actorType,
  actorId: r.actorId,
  action: r.action,
  targetType: r.targetType,
  targetId: r.targetId,
  boardId: r.boardId,
  summary: r.summary,
  requestId: r.requestId,
  createdAt: r.createdAt,
});

/** Newest first by (created_at, id); `after` is the last row of the previous page. */
export async function listAuditPage(
  tx: OrgTx,
  organizationId: string,
  after: AuditCursor | null,
  limit: number,
): Promise<{ rows: AuditRow[]; next: AuditCursor | null }> {
  const scope = eq(auditEvents.organizationId, organizationId);
  const where = after
    ? and(
        scope,
        sql`(${auditEvents.createdAt}, ${auditEvents.id}) < (${after.ts}::timestamptz, ${after.id})`,
      )
    : scope;
  const found = await tx
    .select(columns)
    .from(auditEvents)
    .where(where)
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit + 1);
  const keyed = found.map(toRow);
  const page = keyed.slice(0, limit);
  const last = page.at(-1);
  const next = keyed.length > limit && last ? { ts: last.cursorTs, id: last.id } : null;
  return { rows: page.map(strip), next };
}

/** The latest rows of one board. */
export async function listBoardAudit(
  tx: OrgTx,
  organizationId: string,
  boardId: string,
  limit: number,
): Promise<AuditRow[]> {
  const found = await tx
    .select(columns)
    .from(auditEvents)
    .where(and(eq(auditEvents.organizationId, organizationId), eq(auditEvents.boardId, boardId)))
    .orderBy(desc(auditEvents.createdAt), desc(auditEvents.id))
    .limit(limit);
  return found.map(toRow).map(strip);
}

/** The subset of `ids` that are audit events of `organizationId`; the citation allowlist of a digest. */
export async function existingAuditIds(
  tx: OrgTx,
  organizationId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await tx
    .select({ id: auditEvents.id })
    .from(auditEvents)
    .where(and(eq(auditEvents.organizationId, organizationId), inArray(auditEvents.id, [...ids])));
  return new Set(rows.map((r) => r.id));
}

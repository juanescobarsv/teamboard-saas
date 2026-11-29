import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { OrgTx } from "@/db/tx";
import { auditEvents } from "@/db/schema/tenant";

export type AuditEntry = {
  actorType?: "user" | "system";
  actorId: string | null;
  action: string; // "org.create", "board.delete"
  targetType: string;
  targetId?: string | null;
  boardId?: string | null;
  /** Small JSON facts for the log line; never task text or emails. */
  summary?: Record<string, unknown>;
  requestId?: string | null;
};

/**
 * Appends an audit row inside the caller's transaction, so it commits or rolls back with the change.
 * `OrgTx` only; the organization comes from the transaction's `app.org_id` (`app_org()`), never
 * from the entry.
 */
export async function writeAudit(tx: OrgTx, entry: AuditEntry): Promise<void> {
  await tx.insert(auditEvents).values({
    id: randomUUID(),
    organizationId: sql`app_org()`,
    actorType: entry.actorType ?? "user",
    actorId: entry.actorId,
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId ?? null,
    boardId: entry.boardId ?? null,
    summary: entry.summary ?? {},
    requestId: entry.requestId ?? null,
  });
}

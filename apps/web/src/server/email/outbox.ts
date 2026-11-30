import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { OrgTx } from "@/db/tx";
import { emailOutbox } from "@/db/schema/tenant";

export type OutboxMessage = {
  kind: "invitation";
  toEmail: string;
  /** Rendered later by a mailer; carries only what the recipient is meant to receive. */
  payload: Record<string, unknown>;
  invitationId?: string;
};

/** Appends a row to `email_outbox` inside the caller's transaction; nothing is sent. */
export async function enqueueEmail(tx: OrgTx, message: OutboxMessage): Promise<string> {
  const id = randomUUID();
  await tx.insert(emailOutbox).values({
    id,
    organizationId: sql`app_org()`,
    kind: message.kind,
    toEmail: message.toEmail,
    payload: message.payload,
    invitationId: message.invitationId ?? null,
  });
  return id;
}

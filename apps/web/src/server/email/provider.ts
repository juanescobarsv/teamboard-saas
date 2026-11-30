import type { OrgTx } from "@/db/tx";
import { enqueueEmail, type OutboxMessage } from "./outbox";

/**
 * Email goes through this seam. The only provider today is `outbox`: the message is recorded in
 * the same transaction as the change that caused it, and no email is sent (no SMTP, no vendor).
 */
export interface EmailProvider {
  readonly name: "outbox";
  deliver(tx: OrgTx, message: OutboxMessage): Promise<void>;
}

export const outboxProvider: EmailProvider = {
  name: "outbox",
  async deliver(tx, message) {
    await enqueueEmail(tx, message);
  },
};

export function getEmailProvider(): EmailProvider {
  return outboxProvider;
}

import { and, eq, inArray, sql } from "drizzle-orm";
import type { OrgTx, Tx } from "@/db/tx";
import { billingCustomers, subscriptions, webhookEvents } from "@/db/schema/tenant";

export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type WebhookEventRow = typeof webhookEvents.$inferSelect;

/**
 * The one lookup that runs without a tenant: provider customer ID to organization ID, through the
 * SECURITY DEFINER function (migration 0002). Null when the customer is unknown.
 */
export async function resolveBillingOrg(
  tx: Tx,
  provider: string,
  customerId: string,
): Promise<string | null> {
  const res = await tx.execute(
    sql`select app_resolve_billing_org(${provider}, ${customerId}) as organization_id`,
  );
  const row = res.rows[0] as { organization_id: string | null } | undefined;
  return row?.organization_id ?? null;
}

/**
 * Scopes a webhook transaction to the organization that owns the verified event's customer. The ID
 * comes from `resolveBillingOrg` after signature verification, never from the request body or a
 * session; RLS then applies to everything that follows.
 */
export async function scopeToBillingOrg(tx: Tx, organizationId: string): Promise<OrgTx> {
  await tx.execute(
    sql`select set_config('app.org_id', ${organizationId}, true), set_config('app.user_id', '', true)`,
  );
  return tx as OrgTx;
}

/** Inserts the event, or counts the repeat delivery. `inserted` is true only for the first one. */
export async function upsertWebhookEvent(
  tx: OrgTx,
  event: { id: string; provider: string; type: string; payload: unknown },
): Promise<{ inserted: boolean }> {
  const rows = await tx
    .insert(webhookEvents)
    .values({
      id: event.id,
      organizationId: sql`app_org()`,
      provider: event.provider,
      type: event.type,
      payload: event.payload,
    })
    .onConflictDoUpdate({
      target: webhookEvents.id,
      set: {
        deliveryCount: sql`${webhookEvents.deliveryCount} + 1`,
        lastDeliveryAt: sql`now()`,
      },
    })
    .returning({ inserted: sql<boolean>`(xmax = 0)` });
  return { inserted: rows[0]?.inserted === true };
}

const ownEvents = eq(webhookEvents.organizationId, sql`app_org()`);
const ownEvent = (id: string) => and(ownEvents, eq(webhookEvents.id, id));

/** Locks the event row for the rest of the transaction. Null when it is not visible to the tenant. */
export async function lockWebhookEvent(tx: OrgTx, id: string): Promise<WebhookEventRow | null> {
  const [row] = await tx.select().from(webhookEvents).where(ownEvent(id)).for("update");
  return row ?? null;
}

export async function markWebhookEventProcessed(tx: OrgTx, id: string): Promise<void> {
  await tx
    .update(webhookEvents)
    .set({ status: "processed", processedAt: sql`now()`, lastError: null })
    .where(ownEvent(id));
}

/** Records a failed attempt on the event row (visible on the billing page). */
export async function markWebhookEventFailed(
  tx: OrgTx,
  id: string,
  attempts: number,
  lastError: string,
  terminal: boolean,
): Promise<void> {
  // `webhook_events_status_check` allows only received/processed/failed (schema frozen), so
  // "retrying" is `received` with attempts and last_error set; `failed` means retries ran out.
  await tx
    .update(webhookEvents)
    .set({ status: terminal ? "failed" : "received", attempts, lastError })
    .where(and(ownEvent(id), sql`${webhookEvents.status} <> 'processed'`));
}

/**
 * Locks the organization's events whose job of `kind` ran out of attempts (or just `id`), in id
 * order, and returns their ids. Events are always locked before jobs, as the processor does.
 */
export async function lockExhaustedEvents(tx: OrgTx, kind: string, id?: string): Promise<string[]> {
  const rows = await tx
    .select({ id: webhookEvents.id })
    .from(webhookEvents)
    .where(
      and(
        id === undefined ? ownEvents : ownEvent(id),
        sql`${webhookEvents.id} in (select ref_id from jobs where kind = ${kind} and status = 'failed')`,
      ),
    )
    .orderBy(webhookEvents.id)
    .for("update");
  return rows.map((r) => r.id);
}

/** Back to "retrying" for events whose jobs were queued again; the last error stays visible. */
export async function reopenWebhookEvents(tx: OrgTx, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(webhookEvents)
    .set({ status: "received", attempts: 0 })
    .where(and(ownEvents, inArray(webhookEvents.id, ids), eq(webhookEvents.status, "failed")));
}

export async function getSubscriptionRow(tx: OrgTx): Promise<SubscriptionRow | null> {
  const [row] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, sql`app_org()`))
    .for("update");
  return row ?? null;
}

/** Whether the provider will charge this organization again. Locks the subscription row. */
export async function hasRenewingSubscription(tx: OrgTx): Promise<boolean> {
  const row = await getSubscriptionRow(tx);
  return !!row?.subscriptionId && row.plan === "pro" && !row.cancelAtPeriodEnd;
}

export async function getBillingCustomerId(tx: OrgTx): Promise<string | null> {
  const [row] = await tx
    .select({ customerId: billingCustomers.customerId })
    .from(billingCustomers)
    .where(eq(billingCustomers.organizationId, sql`app_org()`));
  return row?.customerId ?? null;
}

export type SubscriptionState = {
  provider: string;
  subscriptionId: string | null;
  status: string;
  plan: "free" | "pro";
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
};

/** Writes the organization's subscription row (it always exists, ADR-020). */
export async function writeSubscription(
  tx: OrgTx,
  state: SubscriptionState,
  lastEventId: string,
): Promise<void> {
  await tx
    .insert(subscriptions)
    .values({ organizationId: sql`app_org()`, ...state, lastEventId, updatedAt: sql`now()` })
    .onConflictDoUpdate({
      target: subscriptions.organizationId,
      set: { ...state, lastEventId, updatedAt: sql`now()` },
    });
}

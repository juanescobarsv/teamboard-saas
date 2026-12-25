import { sql } from "drizzle-orm";
import { z } from "zod";
import { planFromSubscription } from "@teamboard/shared/billing";
import { withOrgTx, type OrgTx } from "@/db/tx";
import { writeAudit } from "@/server/kit/audit";
import { systemOrgContext } from "@/server/kit/system-context";
import {
  getBillingCustomerId,
  getSubscriptionRow,
  lockExhaustedEvents,
  lockWebhookEvent,
  markWebhookEventFailed,
  markWebhookEventProcessed,
  reopenWebhookEvents,
  writeSubscription,
  type SubscriptionRow,
  type SubscriptionState,
} from "@/server/repo/billing";
import { getBillingProvider } from "./index";
import {
  describeError,
  markJobDone,
  requeueFailedJobs,
  runDueJobs,
  type ClaimedJob,
  type JobHandler,
} from "./jobs";
import type { BillingProvider, ProviderSubscription } from "./provider";

export const BILLING_JOB_KIND = "billing.webhook";

const idOrObject = z.union([z.string(), z.object({ id: z.string() })]).nullish();
const idOf = (v: z.infer<typeof idOrObject>): string | null =>
  typeof v === "string" ? v : (v?.id ?? null);

/** Only the reference IDs of the stored payload; its state is never used (re-fetch instead). */
const PayloadRefs = z.object({
  data: z.object({
    object: z.looseObject({
      id: z.string(),
      subscription: idOrObject,
      parent: z
        .looseObject({
          subscription_details: z.looseObject({ subscription: idOrObject }).nullish(),
        })
        .nullish(),
    }),
  }),
});

type EventRefs = { objectId: string; subscriptionId: string | null };

export function referencesOf(payload: unknown): EventRefs | null {
  const parsed = PayloadRefs.safeParse(payload);
  if (!parsed.success) return null;
  const o = parsed.data.data.object;
  return {
    objectId: o.id,
    subscriptionId: idOf(o.subscription) ?? idOf(o.parent?.subscription_details?.subscription),
  };
}

const isLive = (s: ProviderSubscription) =>
  s.status !== "canceled" && s.status !== "incomplete_expired";

/**
 * ASSUMPTION: a customer has at most one live (non-canceled) subscription. The fake enforces it
 * (`Conflict` on a second checkout) and T31's Stripe provider must preserve it (or list the
 * customer's subscriptions here). With two live subscriptions the result would depend on which
 * events arrive, because only the event's and the row's subscriptions are candidates.
 *
 * The subscription that describes the customer now, from the candidates we could re-fetch: a live
 * one beats a dead one, then the newest. Independent of the order the candidates arrive in, so any
 * delivery order of a customer's events ends in the same state.
 */
export function pickCurrent(candidates: ProviderSubscription[]): ProviderSubscription | null {
  const sorted = [...candidates].sort(
    (a, b) =>
      Number(isLive(b)) - Number(isLive(a)) ||
      b.created.getTime() - a.created.getTime() ||
      a.id.localeCompare(b.id),
  );
  return sorted[0] ?? null;
}

const sameInstant = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

function changed(row: SubscriptionRow | null, next: SubscriptionState): boolean {
  return (
    !row ||
    row.provider !== next.provider ||
    row.subscriptionId !== next.subscriptionId ||
    row.status !== next.status ||
    row.plan !== next.plan ||
    row.cancelAtPeriodEnd !== next.cancelAtPeriodEnd ||
    !sameInstant(row.currentPeriodEnd, next.currentPeriodEnd)
  );
}

/**
 * ADR-017 for one persisted event. One organization-scoped transaction: advisory lock per
 * organization, lock the event row (exit if already processed), re-fetch from the provider, write
 * `subscriptions` and one audit row only when the state changed, then mark the event processed and
 * the job done. Any throw rolls everything back.
 */
export async function processWebhookEvent(
  job: ClaimedJob,
  provider: BillingProvider = getBillingProvider(),
): Promise<void> {
  if (!job.organizationId) throw new Error("job has no organization");
  const ctx = systemOrgContext(job.organizationId);
  await withOrgTx(ctx, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`billing:${job.organizationId}`}, 0))`,
    );
    const event = await lockWebhookEvent(tx, job.refId);
    if (!event || event.status === "processed") {
      await markJobDone(tx, job.id);
      return;
    }
    await syncSubscription(tx, provider, event.id, event.type, event.payload);
    await markWebhookEventProcessed(tx, event.id);
    await markJobDone(tx, job.id);
  });
}

async function syncSubscription(
  tx: OrgTx,
  provider: BillingProvider,
  eventId: string,
  eventType: string,
  payload: unknown,
): Promise<void> {
  const customerId = await getBillingCustomerId(tx);
  const row = await getSubscriptionRow(tx);
  if (!customerId) return;
  const refs = referencesOf(payload);

  let eventSubscriptionId = refs?.subscriptionId ?? null;
  if (eventType === "checkout.session.completed" && refs) {
    const session = await provider.retrieveCheckoutSession(refs.objectId);
    // A session of another customer never moves this organization's subscription.
    eventSubscriptionId =
      session && session.customerId === customerId ? session.subscriptionId : null;
  } else if (eventType.startsWith("customer.subscription.") && refs) {
    eventSubscriptionId = refs.objectId;
  }

  const ids = new Set([eventSubscriptionId, row?.subscriptionId].filter((v): v is string => !!v));
  const fetched: ProviderSubscription[] = [];
  for (const id of ids) {
    const sub = await provider.retrieveSubscription(id);
    if (sub && sub.customerId === customerId) fetched.push(sub);
  }
  const current = pickCurrent(fetched);
  if (!current) return;

  const next: SubscriptionState = {
    provider: provider.name,
    subscriptionId: current.id,
    status: current.status,
    plan: planFromSubscription(current.status),
    cancelAtPeriodEnd: current.cancelAtPeriodEnd,
    currentPeriodEnd: current.currentPeriodEnd,
  };
  if (!changed(row, next)) return;

  await writeSubscription(tx, next, eventId);
  await writeAudit(tx, {
    actorType: "system",
    actorId: null,
    action: "billing.synced",
    targetType: "subscription",
    targetId: current.id,
    summary: {
      eventType,
      from: row ? { status: row.status, plan: row.plan } : null,
      to: { status: next.status, plan: next.plan },
      cancelAtPeriodEnd: next.cancelAtPeriodEnd,
    },
  });
}

/** Job runner binding for `billing.webhook`. */
export function billingJobHandler(provider?: BillingProvider): JobHandler {
  return {
    run: (job) => processWebhookEvent(job, provider),
    // The processing transaction rolled back; record the attempt on the event row separately.
    async onFailure(job, error, terminal) {
      if (!job.organizationId) return;
      const ctx = systemOrgContext(job.organizationId);
      await withOrgTx(ctx, (tx) =>
        markWebhookEventFailed(tx, job.refId, job.attempts, describeError(error), terminal),
      );
    },
  };
}

/** Gives the organization's webhook events that ran out of attempts (or just one) another run. */
export async function requeueFailedEvents(tx: OrgTx, eventId?: string): Promise<void> {
  const ids = await lockExhaustedEvents(tx, BILLING_JOB_KIND, eventId);
  await requeueFailedJobs(tx, BILLING_JOB_KIND, ids);
  await reopenWebhookEvents(tx, ids);
}

let drainQueue: Promise<unknown> = Promise.resolve();

/**
 * Drains due billing jobs. Triggers: `after()` of a webhook, the next webhook, page load, "Retry".
 *
 * Drains of one process run one at a time. Every delivery schedules a drain, so a burst would
 * otherwise start many at once, and each holds a pooled connection while it waits for the
 * organization's advisory lock; the drain that holds the lock needs a connection of its own (the
 * fake provider reads its state through the same pool), and once the waiters fill the pool nothing
 * can finish. A drain that waits here holds no connection, and the one running claims everything
 * that is due, so the later ones usually find nothing left to do.
 */
export function drainBillingJobs(provider?: BillingProvider, now?: () => Date) {
  const run = drainQueue.then(() =>
    runDueJobs({ [BILLING_JOB_KIND]: billingJobHandler(provider) }, { now }),
  );
  drainQueue = run.catch(() => undefined);
  return run;
}

import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { Conflict, NotFound } from "@teamboard/shared/errors";
import { PLAN_LIMITS, PlanSchema } from "@teamboard/shared/plan-limits";
import { withOrgTx, type OrgTx } from "@/db/tx";
import { billingCustomers, subscriptions, usageCounters, webhookEvents } from "@/db/schema/tenant";
import { getEnv } from "@/lib/env";
import type { OrgContext } from "@/server/auth/org-context";
import { getBillingProvider, getFakeBilling } from "@/server/billing";
import { scheduleBackground } from "@/server/billing/jobs";
import { drainBillingJobs, requeueFailedEvents } from "@/server/billing/processor";
import { writeAudit } from "@/server/kit/audit";
import { defineAction, defineQuery } from "@/server/kit/endpoint";
import { countActiveBoards, organizationPlan } from "@/server/repo/boards";
import { getBillingCustomerId, getSubscriptionRow } from "@/server/repo/billing";
import { seatsInUse } from "@/server/endpoints/members";

const Empty = z.object({});
const Id = z.string().trim().min(1).max(200);

/** The fake checkout page (`/billing/checkout/<sessionId>`); the page itself re-verifies ownership. */
export const FAKE_CHECKOUT_PATH = "/billing/checkout";

const baseUrl = () => getEnv().BETTER_AUTH_URL ?? "http://localhost:3000";

async function subscriptionRow(tx: OrgTx) {
  // No row lock: the webhook processor takes it, and it runs while we may still be open.
  const [row] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.organizationId, sql`app_org()`));
  return row ?? null;
}

async function aiActionsUsed(tx: OrgTx, organizationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: usageCounters.count })
    .from(usageCounters)
    .where(
      and(
        eq(usageCounters.organizationId, organizationId),
        eq(usageCounters.metric, "ai_actions"),
        eq(usageCounters.periodStart, sql`date_trunc('month', now() at time zone 'utc')::date`),
      ),
    );
  return row?.n ?? 0;
}

/**
 * The fake provider has no clock, so it never sends the monthly renewal webhook. An active fake
 * subscription whose period has passed is shown with the period it would have renewed into.
 */
export function renewedPeriodEnd(end: Date, now: Date): Date {
  for (let months = 0; ; months += 1) {
    // Day 0 of the following month is the last day of the target one: Jan 31 renews on Feb 28.
    const last = new Date(
      Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + months + 1, 0),
    ).getUTCDate();
    const next = new Date(end);
    next.setUTCDate(1);
    next.setUTCMonth(end.getUTCMonth() + months);
    next.setUTCDate(Math.min(end.getUTCDate(), last));
    if (next > now) return next;
  }
}

export const overview = defineQuery({
  id: "billing.overview",
  access: { kind: "org", permission: ["billing", "read"] },
  input: Empty,
  handler: async (ctx, tx) => {
    const [row, plan, boards, ai, seats] = await Promise.all([
      subscriptionRow(tx),
      organizationPlan(tx, ctx.organizationId),
      countActiveBoards(tx, ctx.organizationId),
      aiActionsUsed(tx, ctx.organizationId),
      seatsInUse(tx, ctx.organizationId),
    ]);
    const limits = PLAN_LIMITS[PlanSchema.parse(plan)];
    const renews = row?.provider === "fake" && row.status === "active" && !row.cancelAtPeriodEnd;
    const storedEnd = row?.currentPeriodEnd ?? null;
    const periodEnd = storedEnd && renews ? renewedPeriodEnd(storedEnd, new Date()) : storedEnd;
    return {
      plan,
      status: row?.status ?? "none",
      cancelAtPeriodEnd: row?.cancelAtPeriodEnd ?? false,
      currentPeriodEnd: periodEnd?.toISOString() ?? null,
      hasSubscription: !!row?.subscriptionId,
      provider: getBillingProvider().name,
      usage: {
        seats: { used: seats, limit: limits.seats },
        boards: { used: boards, limit: limits.boards },
        aiActions: { used: ai, limit: limits.aiActionsPerMonth },
      },
    };
  },
});

/**
 * The customer mapping is written before the session exists (a webhook for the new customer must
 * resolve to this organization), then the provider opens the checkout.
 */
export const startCheckout = defineAction({
  id: "billing.startCheckout",
  access: { kind: "org", permission: ["billing", "manage"] },
  input: Empty,
  handler: async (ctx, tx, _input, meta) => {
    const provider = getBillingProvider();
    // One checkout of the organization at a time: two first ones would each create a customer.
    await getSubscriptionRow(tx);
    let customerId = await getBillingCustomerId(tx);
    const [mapping] = await tx
      .select({ provider: billingCustomers.provider })
      .from(billingCustomers)
      .where(eq(billingCustomers.organizationId, sql`app_org()`));
    if (!customerId || mapping?.provider !== provider.name) {
      const created = await provider.createCustomer({ organizationId: ctx.organizationId });
      customerId = created.id;
      await tx
        .insert(billingCustomers)
        .values({ organizationId: sql`app_org()`, provider: provider.name, customerId })
        .onConflictDoUpdate({
          target: billingCustomers.organizationId,
          set: { provider: provider.name, customerId },
        });
    }
    const origin = baseUrl();
    const session = await provider.createCheckoutSession({
      customerId,
      organizationId: ctx.organizationId,
      successUrl: `${origin}/billing?checkout=success`,
      cancelUrl: `${origin}/billing?checkout=canceled`,
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "billing.checkout_started",
      targetType: "checkout_session",
      targetId: session.id,
      summary: { provider: provider.name },
      requestId: meta.requestId,
    });
    return { url: session.url, sessionId: session.id };
  },
});

/** Does `sessionId` belong to this organization's customer? Foreign or unknown sessions are not found. */
async function ownSession(tx: OrgTx, sessionId: string) {
  const provider = getBillingProvider();
  const customerId = await getBillingCustomerId(tx);
  const session = await provider.retrieveCheckoutSession(sessionId);
  if (!customerId || !session || session.customerId !== customerId) throw new NotFound();
  return session;
}

/** The checkout page's loader: the session, or 404 when it is not this organization's. */
export async function loadCheckoutSession(ctx: OrgContext, sessionId: string) {
  return withOrgTx(ctx, async (tx) => {
    const session = await ownSession(tx, sessionId);
    return { id: session.id, status: session.status, provider: getBillingProvider().name };
  });
}

/** Fake provider only: stands in for the customer paying on Stripe's page. */
export const completeFakeCheckout = defineAction({
  id: "billing.completeFakeCheckout",
  access: { kind: "org", permission: ["billing", "manage"] },
  input: z.object({ sessionId: Id }),
  handler: async (_ctx, tx, input) => {
    const fake = getFakeBilling();
    await ownSession(tx, input.sessionId);
    try {
      const { deliveries } = await fake.completeCheckout(input.sessionId);
      return { delivered: deliveries.length };
    } catch (e) {
      if (e instanceof Error && /checkout session is/.test(e.message))
        throw new Conflict("session already used");
      throw e;
    }
  },
});

async function changeCancellation(
  ctx: OrgContext,
  tx: OrgTx,
  meta: { requestId: string },
  mode: "cancel" | "resume",
) {
  const row = await subscriptionRow(tx);
  if (!row?.subscriptionId) throw new Conflict("no subscription to change");
  const provider = getBillingProvider();
  if (row.provider !== provider.name)
    throw new Conflict("subscription belongs to another billing provider");
  // Provider first: it answers with the webhook that moves `subscriptions`; we never edit it here.
  const next =
    mode === "cancel"
      ? await provider.cancelSubscription(row.subscriptionId)
      : await provider.resumeSubscription(row.subscriptionId);
  await writeAudit(tx, {
    actorId: ctx.userId,
    action: mode === "cancel" ? "billing.cancel_requested" : "billing.resume_requested",
    targetType: "subscription",
    targetId: row.subscriptionId,
    summary: { cancelAtPeriodEnd: next.cancelAtPeriodEnd },
    requestId: meta.requestId,
  });
  return { cancelAtPeriodEnd: next.cancelAtPeriodEnd };
}

export const cancel = defineAction({
  id: "billing.cancel",
  access: { kind: "org", permission: ["billing", "manage"] },
  input: Empty,
  handler: (ctx, tx, _input, meta) => changeCancellation(ctx, tx, meta, "cancel"),
});

export const resume = defineAction({
  id: "billing.resume",
  access: { kind: "org", permission: ["billing", "manage"] },
  input: Empty,
  handler: (ctx, tx, _input, meta) => changeCancellation(ctx, tx, meta, "resume"),
});

export const listEvents = defineQuery({
  id: "billing.listEvents",
  access: { kind: "org", permission: ["billing", "read"] },
  input: Empty,
  handler: async (_ctx, tx) => {
    const rows = await tx
      .select({
        id: webhookEvents.id,
        type: webhookEvents.type,
        status: webhookEvents.status,
        attempts: webhookEvents.attempts,
        deliveryCount: webhookEvents.deliveryCount,
        lastError: webhookEvents.lastError,
        receivedAt: webhookEvents.receivedAt,
        processedAt: webhookEvents.processedAt,
      })
      .from(webhookEvents)
      .where(eq(webhookEvents.organizationId, sql`app_org()`))
      .orderBy(desc(webhookEvents.receivedAt))
      .limit(50);
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status as "received" | "processed" | "failed",
      attempts: r.attempts,
      deliveryCount: r.deliveryCount,
      // Never the provider's raw error text: a short fixed label for the table.
      hasError: r.lastError !== null,
      receivedAt: r.receivedAt.toISOString(),
      processedAt: r.processedAt?.toISOString() ?? null,
    }));
  },
});

/** Fake provider only: sends a stored event again (same ID, fresh signature and timestamp). */
export const redeliver = defineAction({
  id: "billing.redeliver",
  access: { kind: "org", permission: ["billing", "manage"] },
  input: z.object({ eventId: Id }),
  handler: async (_ctx, tx, input) => {
    const fake = getFakeBilling();
    // RLS plus the filter: an event of another organization is simply not there.
    const [own] = await tx
      .select({ id: webhookEvents.id })
      .from(webhookEvents)
      .where(
        and(eq(webhookEvents.id, input.eventId), eq(webhookEvents.organizationId, sql`app_org()`)),
      );
    if (!own) throw new NotFound();
    const delivery = await fake.redeliver(input.eventId);
    return { status: delivery.status };
  },
});

/** The "Retry" button: requeues this organization's failed events, then runs every due billing job. */
export const retryJobs = defineAction({
  id: "billing.retryJobs",
  access: { kind: "org", permission: ["billing", "manage"] },
  input: Empty,
  // The drain takes its own connections, so it starts only after this transaction has committed
  // and released its own (never hold a pooled connection while waiting for another).
  handler: async (_ctx, tx, _input, meta) => {
    await requeueFailedEvents(tx);
    meta.afterCommit(() => scheduleBackground(() => drainBillingJobs()));
    return { scheduled: true as const };
  },
});

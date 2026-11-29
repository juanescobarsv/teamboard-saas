import { randomBytes } from "node:crypto";
import type Stripe from "stripe";
import type { HandledEventType } from "@teamboard/shared/billing";
import type { FakeSession, FakeSubscription } from "./store";

/** The six handled events, typed with the SDK's own event types. */
export type HandledStripeEvent =
  | Stripe.CheckoutSessionCompletedEvent
  | Stripe.CustomerSubscriptionCreatedEvent
  | Stripe.CustomerSubscriptionUpdatedEvent
  | Stripe.CustomerSubscriptionDeletedEvent
  | Stripe.InvoicePaidEvent
  | Stripe.InvoicePaymentFailedEvent;

export const newId = (prefix: string): string => `${prefix}_fake_${randomBytes(9).toString("hex")}`;

const seconds = (ms: number) => Math.floor(ms / 1000);

export function subscriptionObject(sub: FakeSubscription): Stripe.Subscription {
  const periodEnd = sub.currentPeriodEnd === null ? undefined : seconds(sub.currentPeriodEnd);
  const object = {
    id: sub.id,
    object: "subscription",
    customer: sub.customerId,
    status: sub.status,
    cancel_at_period_end: sub.cancelAtPeriodEnd,
    created: seconds(sub.created),
    livemode: false,
    metadata: {},
    items: {
      object: "list",
      has_more: false,
      url: "/v1/subscription_items",
      data: [{ id: `si_${sub.id}`, object: "subscription_item", current_period_end: periodEnd }],
    },
  } satisfies Partial<Record<keyof Stripe.Subscription, unknown>>;
  return object as unknown as Stripe.Subscription;
}

export function sessionObject(s: FakeSession): Stripe.Checkout.Session {
  const object = {
    id: s.id,
    object: "checkout.session",
    customer: s.customerId,
    subscription: s.subscriptionId,
    mode: "subscription",
    status: s.status,
    payment_status: s.status === "complete" ? "paid" : "unpaid",
    success_url: s.successUrl,
    cancel_url: s.cancelUrl,
    client_reference_id: s.organizationId,
    livemode: false,
    metadata: { organizationId: s.organizationId },
  } satisfies Partial<Record<keyof Stripe.Checkout.Session, unknown>>;
  return object as unknown as Stripe.Checkout.Session;
}

export function invoiceObject(sub: FakeSubscription, paid: boolean): Stripe.Invoice {
  const object = {
    id: newId("in"),
    object: "invoice",
    customer: sub.customerId,
    status: paid ? "paid" : "open",
    paid,
    livemode: false,
    // The 2025+ API nests the subscription under parent.subscription_details; keep both shapes.
    subscription: sub.id,
    parent: { type: "subscription_details", subscription_details: { subscription: sub.id } },
  } satisfies Partial<Record<keyof Stripe.Invoice | "subscription" | "paid", unknown>>;
  return object as unknown as Stripe.Invoice;
}

type ObjectOf<T extends HandledEventType> = Extract<
  HandledStripeEvent,
  { type: T }
>["data"]["object"];

/** A Stripe-shaped event envelope with a fresh ID. */
export function buildEvent<T extends HandledEventType>(
  type: T,
  object: ObjectOf<T>,
  at: number,
): Extract<HandledStripeEvent, { type: T }> {
  return {
    id: newId("evt"),
    object: "event",
    api_version: "fake",
    created: seconds(at),
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
    data: { object },
  } as unknown as Extract<HandledStripeEvent, { type: T }>;
}

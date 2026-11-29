import { z } from "zod";
import type { Plan } from "./plan-limits.js";

/** Stripe's subscription statuses (the provider's vocabulary; the fake uses the same). */
export const SUBSCRIPTION_STATUSES = [
  "active",
  "trialing",
  "past_due",
  "canceled",
  "unpaid",
  "incomplete",
  "incomplete_expired",
  "paused",
] as const;
export const SubscriptionStatusSchema = z.enum(SUBSCRIPTION_STATUSES);
export type SubscriptionStatus = z.infer<typeof SubscriptionStatusSchema>;

/**
 * ADR-020: `active`, `trialing` and `past_due` give Pro; `canceled`, `unpaid`, `incomplete_expired`
 * or no subscription give Free. `incomplete` (first payment pending) and `paused` are not in the
 * ADR; they grant nothing, so they map to Free.
 */
export function planFromSubscription(status: SubscriptionStatus | null | undefined): Plan {
  switch (status) {
    case "active":
    case "trialing":
    case "past_due":
      return "pro";
    case "canceled":
    case "unpaid":
    case "incomplete_expired":
    case "incomplete":
    case "paused":
    case null:
    case undefined:
      return "free";
    default: {
      const unreachable: never = status;
      return unreachable;
    }
  }
}

/** The six Stripe event types the webhook pipeline handles (architecture 3c). */
export const HANDLED_EVENT_TYPES = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
] as const;
export type HandledEventType = (typeof HANDLED_EVENT_TYPES)[number];

export function isHandledEventType(type: string): type is HandledEventType {
  return (HANDLED_EVENT_TYPES as readonly string[]).includes(type);
}

/** Named event sequences the fake provider can replay (also used by the webhook suites). */
export const FAKE_SEQUENCE_NAMES = ["upgrade", "payment_failure_recovery", "cancellation"] as const;
export type FakeSequenceName = (typeof FAKE_SEQUENCE_NAMES)[number];

import type { SubscriptionStatus } from "@teamboard/shared/billing";

/** What the app needs to know of a provider subscription (a projection of Stripe's object). */
export type ProviderSubscription = {
  id: string;
  customerId: string;
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: Date | null;
  /** Creation time; picks the newest of a customer's subscriptions deterministically. */
  created: Date;
};

export type CheckoutSessionStatus = "open" | "complete" | "expired";

export type ProviderCheckoutSession = {
  id: string;
  customerId: string;
  status: CheckoutSessionStatus;
  /** Set once the session is complete. */
  subscriptionId: string | null;
  /** Where to send the browser (the fake checkout page, or Stripe's hosted page). */
  url: string;
};

/**
 * The only door to a payment provider (`fake` by default, `stripe` in test mode locally). Methods
 * that Stripe answers with an event (cancel, resume, checkout) make the provider deliver that
 * event to the webhook pipeline; callers never edit `subscriptions` themselves.
 */
export interface BillingProvider {
  /** Stored in `billing_customers.provider` and `webhook_events.provider`. */
  readonly name: "fake" | "stripe";
  createCustomer(input: { organizationId: string; name?: string }): Promise<{ id: string }>;
  createCheckoutSession(input: {
    customerId: string;
    organizationId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<ProviderCheckoutSession>;
  retrieveCheckoutSession(id: string): Promise<ProviderCheckoutSession | null>;
  /** Null when the provider has no such subscription. */
  retrieveSubscription(id: string): Promise<ProviderSubscription | null>;
  /** Cancels at the end of the current period (`cancelAtPeriodEnd` becomes true). */
  cancelSubscription(id: string): Promise<ProviderSubscription>;
  /** Undoes a pending cancellation. */
  resumeSubscription(id: string): Promise<ProviderSubscription>;
  /** The secret that signs this provider's webhook deliveries. */
  webhookSecret(): string;
}

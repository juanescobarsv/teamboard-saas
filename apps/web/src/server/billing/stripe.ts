import { createHash } from "node:crypto";
import Stripe from "stripe";
import { SubscriptionStatusSchema } from "@teamboard/shared/billing";
import { AppError, Conflict, NotFound, RateLimited, Unavailable } from "@teamboard/shared/errors";
import type {
  BillingProvider,
  CheckoutSessionStatus,
  ProviderCheckoutSession,
  ProviderSubscription,
} from "./provider";

export type StripeProviderOptions = {
  /** An SDK client built from `STRIPE_SECRET_KEY` (test mode keys only; see the README). */
  client: Stripe;
  /** `STRIPE_PRICE_PRO`: the recurring price the Pro checkout sells. */
  priceId: string;
  /** `STRIPE_WEBHOOK_SECRET`: the signing secret of `stripe listen` or the dashboard endpoint. */
  webhookSecret: string;
  now?: () => number;
};

/** Same notion of live as the processor's `pickCurrent`. */
const isLive = (status: string) => status !== "canceled" && status !== "incomplete_expired";
/** Idempotency keys live 24 hours at Stripe; a one minute bucket makes a double click one session. */
const CHECKOUT_BUCKET_MS = 60_000;

const short = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 16);
const idOf = (v: string | { id: string } | null | undefined): string | null =>
  typeof v === "string" ? v : (v?.id ?? null);

/** Stripe's failures in the app's vocabulary. Messages never carry Stripe's text (it can echo input). */
export function mapStripeError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  if (error instanceof Stripe.errors.StripeError) {
    if (error instanceof Stripe.errors.StripeRateLimitError)
      return new RateLimited("billing provider is busy");
    if (error instanceof Stripe.errors.StripeInvalidRequestError) {
      if (error.statusCode === 404 || error.code === "resource_missing")
        return new NotFound("billing object");
      return new Conflict("billing provider rejected the request");
    }
    if (error instanceof Stripe.errors.StripeIdempotencyError)
      return new Conflict("billing request already in progress");
    return new Unavailable("billing provider is unavailable");
  }
  return new Unavailable("billing provider is unavailable");
}

const isMissing = (error: unknown) => mapStripeError(error) instanceof NotFound;

function projectSubscription(s: Stripe.Subscription): ProviderSubscription {
  const status = SubscriptionStatusSchema.safeParse(s.status);
  if (!status.success)
    throw new Unavailable(`unknown subscription status from the billing provider`);
  // API 2025+ moved the period end from the subscription to its items.
  const end = s.items?.data?.[0]?.current_period_end;
  return {
    id: s.id,
    customerId: idOf(s.customer) ?? "",
    status: status.data,
    cancelAtPeriodEnd: s.cancel_at_period_end,
    currentPeriodEnd: typeof end === "number" ? new Date(end * 1000) : null,
    created: new Date(s.created * 1000),
  };
}

function projectSession(s: Stripe.Checkout.Session): ProviderCheckoutSession {
  const status: CheckoutSessionStatus =
    s.status === "complete" ? "complete" : s.status === "expired" ? "expired" : "open";
  return {
    id: s.id,
    customerId: idOf(s.customer) ?? "",
    status,
    subscriptionId: idOf(s.subscription),
    url: s.url ?? "",
  };
}

/**
 * `BillingProvider` over the official SDK, for Stripe test mode on a developer machine (ADR-016).
 * Create calls carry idempotency keys and the organization ID travels in metadata. Stripe sends
 * the webhooks itself (`stripe listen --forward-to .../api/webhooks/billing`), so cancel and resume
 * only update the subscription.
 */
export class StripeBillingProvider implements BillingProvider {
  readonly name = "stripe" as const;
  private readonly client: Stripe;
  private readonly now: () => number;

  constructor(private readonly opts: StripeProviderOptions) {
    this.client = opts.client;
    this.now = opts.now ?? Date.now;
  }

  webhookSecret(): string {
    return this.opts.webhookSecret;
  }

  async createCustomer(input: { organizationId: string; name?: string }): Promise<{ id: string }> {
    try {
      const customer = await this.client.customers.create(
        { name: input.name, metadata: { organizationId: input.organizationId } },
        { idempotencyKey: `customer:${input.organizationId}:${short(input.name ?? "")}` },
      );
      return { id: customer.id };
    } catch (e) {
      throw mapStripeError(e);
    }
  }

  async createCheckoutSession(input: {
    customerId: string;
    organizationId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<ProviderCheckoutSession> {
    try {
      // The processor assumes one live subscription per customer (see `pickCurrent`).
      const existing = await this.client.subscriptions.list({
        customer: input.customerId,
        status: "all",
        limit: 20,
      });
      if (existing.data.some((s) => isLive(s.status))) {
        throw new Conflict("customer already has a live subscription");
      }
      // A session stays payable for 24 hours, so a second one could be paid too.
      const open = await this.client.checkout.sessions.list({
        customer: input.customerId,
        status: "open",
        limit: 1,
      });
      if (open.data[0]) return projectSession(open.data[0]);
      const bucket = Math.floor(this.now() / CHECKOUT_BUCKET_MS);
      const session = await this.client.checkout.sessions.create(
        {
          mode: "subscription",
          customer: input.customerId,
          line_items: [{ price: this.opts.priceId, quantity: 1 }],
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          client_reference_id: input.organizationId,
          metadata: { organizationId: input.organizationId },
          subscription_data: { metadata: { organizationId: input.organizationId } },
        },
        { idempotencyKey: `checkout:${input.organizationId}:${short(input.customerId)}:${bucket}` },
      );
      return projectSession(session);
    } catch (e) {
      throw mapStripeError(e);
    }
  }

  async retrieveCheckoutSession(id: string): Promise<ProviderCheckoutSession | null> {
    try {
      return projectSession(await this.client.checkout.sessions.retrieve(id));
    } catch (e) {
      if (isMissing(e)) return null;
      throw mapStripeError(e);
    }
  }

  async retrieveSubscription(id: string): Promise<ProviderSubscription | null> {
    try {
      return projectSubscription(await this.client.subscriptions.retrieve(id));
    } catch (e) {
      if (isMissing(e)) return null;
      throw mapStripeError(e);
    }
  }

  cancelSubscription(id: string): Promise<ProviderSubscription> {
    return this.setCancelAtPeriodEnd(id, true);
  }

  resumeSubscription(id: string): Promise<ProviderSubscription> {
    return this.setCancelAtPeriodEnd(id, false);
  }

  private async setCancelAtPeriodEnd(id: string, value: boolean): Promise<ProviderSubscription> {
    try {
      return projectSubscription(
        await this.client.subscriptions.update(id, { cancel_at_period_end: value }),
      );
    } catch (e) {
      throw mapStripeError(e);
    }
  }
}

/** Builds the provider from validated env values (`parseEnv` guarantees all three are present). */
export function createStripeProvider(env: {
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PRICE_PRO: string;
}): StripeBillingProvider {
  return new StripeBillingProvider({
    client: new Stripe(env.STRIPE_SECRET_KEY, { maxNetworkRetries: 1 }),
    priceId: env.STRIPE_PRICE_PRO,
    webhookSecret: env.STRIPE_WEBHOOK_SECRET,
  });
}

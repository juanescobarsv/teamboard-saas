import { describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { Conflict, NotFound, RateLimited, Unavailable } from "@teamboard/shared/errors";
import { mapStripeError, StripeBillingProvider } from "./stripe";

const WEBHOOK = ["whsec", "unit", "0123456789abcdef"].join("_");

const subscription = (over: Record<string, unknown> = {}) => ({
  id: "sub_1",
  customer: "cus_1",
  status: "active",
  cancel_at_period_end: false,
  created: 1_790_000_000,
  items: { data: [{ current_period_end: 1_792_592_000 }] },
  ...over,
});

function mocks() {
  const m = {
    customers: { create: vi.fn() },
    subscriptions: { list: vi.fn(), retrieve: vi.fn(), update: vi.fn() },
    checkout: { sessions: { create: vi.fn(), retrieve: vi.fn(), list: vi.fn() } },
  };
  const provider = new StripeBillingProvider({
    client: m as unknown as Stripe,
    priceId: "price_unit",
    webhookSecret: WEBHOOK,
    now: () => 120_000,
  });
  return { m, provider };
}

const stripeError = (Cls: new (raw: object) => Error, raw: object = { message: "boom" }) =>
  new Cls(raw);

describe("StripeBillingProvider", () => {
  it("identifies itself and exposes the webhook secret", () => {
    const { provider } = mocks();
    expect(provider.name).toBe("stripe");
    expect(provider.webhookSecret()).toBe(WEBHOOK);
  });

  it("createCustomer puts the organization in metadata and sends an idempotency key", async () => {
    const { m, provider } = mocks();
    m.customers.create.mockResolvedValue({ id: "cus_1" });
    expect(await provider.createCustomer({ organizationId: "org_1", name: "Acme" })).toEqual({
      id: "cus_1",
    });
    const [params, opts] = m.customers.create.mock.calls[0]!;
    expect(params).toEqual({ name: "Acme", metadata: { organizationId: "org_1" } });
    expect(opts.idempotencyKey).toMatch(/^customer:org_1:/);
  });

  it("createCheckoutSession sells the Pro price, tags the organization and is idempotent per minute", async () => {
    const { m, provider } = mocks();
    m.subscriptions.list.mockResolvedValue({ data: [subscription({ status: "canceled" })] });
    m.checkout.sessions.list.mockResolvedValue({ data: [] });
    m.checkout.sessions.create.mockResolvedValue({
      id: "cs_1",
      customer: "cus_1",
      status: "open",
      subscription: null,
      url: "https://checkout.example/pay/cs_1",
    });
    const input = {
      customerId: "cus_1",
      organizationId: "org_1",
      successUrl: "https://x/ok",
      cancelUrl: "https://x/no",
    };
    expect(await provider.createCheckoutSession(input)).toEqual({
      id: "cs_1",
      customerId: "cus_1",
      status: "open",
      subscriptionId: null,
      url: "https://checkout.example/pay/cs_1",
    });
    const [params, opts] = m.checkout.sessions.create.mock.calls[0]!;
    expect(params).toMatchObject({
      mode: "subscription",
      customer: "cus_1",
      line_items: [{ price: "price_unit", quantity: 1 }],
      client_reference_id: "org_1",
      metadata: { organizationId: "org_1" },
      subscription_data: { metadata: { organizationId: "org_1" } },
    });
    expect(opts.idempotencyKey).toMatch(/^checkout:org_1:[0-9a-f]{16}:2$/);
  });

  it("createCheckoutSession returns the customer's open session instead of a second payable one", async () => {
    const { m, provider } = mocks();
    m.subscriptions.list.mockResolvedValue({ data: [] });
    m.checkout.sessions.list.mockResolvedValue({
      data: [{ id: "cs_open", customer: "cus_1", status: "open", url: "https://x/cs_open" }],
    });
    m.checkout.sessions.create.mockResolvedValue({ id: "cs_new", customer: "cus_1" });
    const session = await provider.createCheckoutSession({
      customerId: "cus_1",
      organizationId: "o",
      successUrl: "u",
      cancelUrl: "u",
    });
    expect(session).toMatchObject({ id: "cs_open", status: "open", url: "https://x/cs_open" });
    expect(m.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("createCheckoutSession refuses a customer that already has a live subscription", async () => {
    const { m, provider } = mocks();
    m.subscriptions.list.mockResolvedValue({ data: [subscription({ status: "past_due" })] });
    await expect(
      provider.createCheckoutSession({
        customerId: "cus_1",
        organizationId: "o",
        successUrl: "u",
        cancelUrl: "u",
      }),
    ).rejects.toBeInstanceOf(Conflict);
    expect(m.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("retrieveCheckoutSession maps statuses, expanded ids and a missing session", async () => {
    const { m, provider } = mocks();
    m.checkout.sessions.retrieve.mockResolvedValueOnce({
      id: "cs_2",
      customer: { id: "cus_1" },
      status: "complete",
      subscription: { id: "sub_1" },
      url: null,
    });
    expect(await provider.retrieveCheckoutSession("cs_2")).toEqual({
      id: "cs_2",
      customerId: "cus_1",
      status: "complete",
      subscriptionId: "sub_1",
      url: "",
    });
    m.checkout.sessions.retrieve.mockRejectedValueOnce(
      stripeError(Stripe.errors.StripeInvalidRequestError, {
        message: "no",
        code: "resource_missing",
        statusCode: 404,
      }),
    );
    expect(await provider.retrieveCheckoutSession("cs_gone")).toBeNull();
  });

  it("retrieveSubscription projects the item period end, and is null when missing", async () => {
    const { m, provider } = mocks();
    m.subscriptions.retrieve.mockResolvedValueOnce(subscription({ cancel_at_period_end: true }));
    const sub = await provider.retrieveSubscription("sub_1");
    expect(sub).toMatchObject({
      id: "sub_1",
      customerId: "cus_1",
      status: "active",
      cancelAtPeriodEnd: true,
    });
    expect(sub?.currentPeriodEnd?.toISOString()).toBe(new Date(1_792_592_000_000).toISOString());
    expect(sub?.created.getTime()).toBe(1_790_000_000_000);

    m.subscriptions.retrieve.mockResolvedValueOnce(subscription({ items: { data: [] } }));
    expect((await provider.retrieveSubscription("sub_1"))?.currentPeriodEnd).toBeNull();

    m.subscriptions.retrieve.mockRejectedValueOnce(
      stripeError(Stripe.errors.StripeInvalidRequestError, { message: "no", statusCode: 404 }),
    );
    expect(await provider.retrieveSubscription("sub_gone")).toBeNull();
  });

  it("rejects a subscription status the app does not know", async () => {
    const { m, provider } = mocks();
    m.subscriptions.retrieve.mockResolvedValue(subscription({ status: "mystery" }));
    await expect(provider.retrieveSubscription("sub_1")).rejects.toBeInstanceOf(Unavailable);
  });

  it("cancel and resume set cancel_at_period_end", async () => {
    const { m, provider } = mocks();
    m.subscriptions.update.mockResolvedValueOnce(subscription({ cancel_at_period_end: true }));
    expect((await provider.cancelSubscription("sub_1")).cancelAtPeriodEnd).toBe(true);
    expect(m.subscriptions.update).toHaveBeenLastCalledWith("sub_1", {
      cancel_at_period_end: true,
    });
    m.subscriptions.update.mockResolvedValueOnce(subscription());
    expect((await provider.resumeSubscription("sub_1")).cancelAtPeriodEnd).toBe(false);
    expect(m.subscriptions.update).toHaveBeenLastCalledWith("sub_1", {
      cancel_at_period_end: false,
    });
  });

  it("maps provider failures on every method", async () => {
    const { m, provider } = mocks();
    const down = stripeError(Stripe.errors.StripeConnectionError);
    m.customers.create.mockRejectedValue(down);
    m.subscriptions.list.mockRejectedValue(down);
    m.checkout.sessions.retrieve.mockRejectedValue(down);
    m.subscriptions.retrieve.mockRejectedValue(down);
    m.subscriptions.update.mockRejectedValue(stripeError(Stripe.errors.StripeRateLimitError));
    await expect(provider.createCustomer({ organizationId: "o" })).rejects.toBeInstanceOf(
      Unavailable,
    );
    await expect(
      provider.createCheckoutSession({
        customerId: "c",
        organizationId: "o",
        successUrl: "u",
        cancelUrl: "u",
      }),
    ).rejects.toBeInstanceOf(Unavailable);
    await expect(provider.retrieveCheckoutSession("x")).rejects.toBeInstanceOf(Unavailable);
    await expect(provider.retrieveSubscription("x")).rejects.toBeInstanceOf(Unavailable);
    await expect(provider.cancelSubscription("x")).rejects.toBeInstanceOf(RateLimited);
    await expect(provider.resumeSubscription("x")).rejects.toBeInstanceOf(RateLimited);
  });
});

describe("mapStripeError", () => {
  it.each([
    [Stripe.errors.StripeRateLimitError, RateLimited],
    [Stripe.errors.StripeAuthenticationError, Unavailable],
    [Stripe.errors.StripePermissionError, Unavailable],
    [Stripe.errors.StripeAPIError, Unavailable],
    [Stripe.errors.StripeConnectionError, Unavailable],
    [Stripe.errors.StripeInvalidRequestError, Conflict],
    [Stripe.errors.StripeIdempotencyError, Conflict],
  ] as const)("%o", (Source, Target) => {
    expect(mapStripeError(stripeError(Source as never))).toBeInstanceOf(Target);
  });

  it("maps a 404 to not_found, passes app errors through and hides unknown ones", () => {
    expect(
      mapStripeError(
        stripeError(Stripe.errors.StripeInvalidRequestError, { message: "x", statusCode: 404 }),
      ),
    ).toBeInstanceOf(NotFound);
    const own = new Conflict("mine");
    expect(mapStripeError(own)).toBe(own);
    expect(mapStripeError(new Error("secret detail")).message).not.toContain("secret");
  });

  it("never copies Stripe's message", () => {
    const err = mapStripeError(
      stripeError(Stripe.errors.StripeAPIError, { message: "echoes customer input" }),
    );
    expect(err.message).not.toContain("echoes");
  });
});

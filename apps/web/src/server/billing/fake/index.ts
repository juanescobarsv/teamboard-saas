import type { FakeSequenceName } from "@teamboard/shared/billing";
import { Conflict, NotFound } from "@teamboard/shared/errors";
import type { Db } from "@/db/client";
import type { BillingProvider, ProviderCheckoutSession, ProviderSubscription } from "../provider";
import { signPayload } from "../signing";
import {
  buildEvent,
  invoiceObject,
  newId,
  sessionObject,
  subscriptionObject,
  type HandledStripeEvent,
} from "./events";
import { FakeStore, type FakeCustomer, type FakeSession, type FakeSubscription } from "./store";

/** Receives a signed delivery; in production wiring this is `handleWebhookRequest` (ADR-018). */
export type WebhookSink = (rawBody: string, signature: string) => Promise<{ status: number }>;

export type FakeOptions = {
  db: Db;
  /** Signs deliveries; `BILLING_FAKE_WEBHOOK_SECRET`. */
  secret: string;
  /** Without a sink events are recorded but not delivered. */
  sink?: WebhookSink;
  now?: () => number;
  /** Path prefix of the fake checkout page. */
  checkoutPath?: string;
};

type StoredEvent = { raw: string; type: string };

export type FakeDelivery = { eventId: string; type: string; status: number | null };
export type FakeEmission = { events: HandledStripeEvent[]; deliveries: FakeDelivery[] };

const DAY_MS = 86_400_000;
export const FAKE_PERIOD_MS = 30 * DAY_MS;
/**
 * Customer used by `replaySequence("upgrade")` when none is given: the seeded Free organization's,
 * which has no live subscription (acme already has one, and the fake allows one per customer).
 */
export const DEFAULT_SEQUENCE_CUSTOMER = "cus_seed_globex";

export class FakeBillingProvider implements BillingProvider {
  readonly name = "fake" as const;
  private readonly store: FakeStore;
  private readonly now: () => number;

  constructor(private readonly opts: FakeOptions) {
    this.store = new FakeStore(opts.db);
    this.now = opts.now ?? Date.now;
  }

  webhookSecret(): string {
    return this.opts.secret;
  }

  // ---- BillingProvider -------------------------------------------------------------------

  async createCustomer(input: { organizationId: string; name?: string }): Promise<{ id: string }> {
    const customer: FakeCustomer = {
      id: newId("cus"),
      organizationId: input.organizationId,
      name: input.name ?? null,
    };
    await this.store.put("customer", customer.id, customer);
    return { id: customer.id };
  }

  async createCheckoutSession(input: {
    customerId: string;
    organizationId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<ProviderCheckoutSession> {
    await this.requireCustomer(input.customerId);
    await this.assertNoLiveSubscription(input.customerId);
    const session: FakeSession = {
      id: newId("cs"),
      customerId: input.customerId,
      organizationId: input.organizationId,
      status: "open",
      subscriptionId: null,
      successUrl: input.successUrl,
      cancelUrl: input.cancelUrl,
    };
    await this.store.put("checkout_session", session.id, session);
    return this.projectSession(session);
  }

  async retrieveCheckoutSession(id: string): Promise<ProviderCheckoutSession | null> {
    const s = await this.store.get<FakeSession>("checkout_session", id);
    return s ? this.projectSession(s) : null;
  }

  async retrieveSubscription(id: string): Promise<ProviderSubscription | null> {
    const s = await this.store.get<FakeSubscription>("subscription", id);
    return s ? project(s) : null;
  }

  async cancelSubscription(id: string): Promise<ProviderSubscription> {
    const sub = await this.mutate(id, (s) => ({ ...s, cancelAtPeriodEnd: true }));
    await this.emit("customer.subscription.updated", subscriptionObject(sub));
    return project(sub);
  }

  async resumeSubscription(id: string): Promise<ProviderSubscription> {
    const sub = await this.mutate(id, (s) => ({ ...s, cancelAtPeriodEnd: false }));
    await this.emit("customer.subscription.updated", subscriptionObject(sub));
    return project(sub);
  }

  // ---- Control surface (what Stripe's servers would do on their own) -------------------------

  /** The customer pays: the session completes and a subscription starts (3 events). */
  async completeCheckout(sessionId: string): Promise<FakeEmission> {
    const session = await this.store.get<FakeSession>("checkout_session", sessionId);
    if (!session) throw new NotFound("checkout session");
    if (session.status !== "open") throw new Error(`checkout session is ${session.status}`);
    // Re-checked here: two sessions may have been opened before either completed.
    await this.assertNoLiveSubscription(session.customerId);
    const at = this.now();
    const sub: FakeSubscription = {
      id: newId("sub"),
      customerId: session.customerId,
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: at + FAKE_PERIOD_MS,
      created: at,
    };
    const done: FakeSession = { ...session, status: "complete", subscriptionId: sub.id };
    await this.store.put("subscription", sub.id, sub);
    await this.store.put("checkout_session", done.id, done);
    return this.emitAll([
      ["checkout.session.completed", sessionObject(done)],
      ["customer.subscription.created", subscriptionObject(sub)],
      ["invoice.paid", invoiceObject(sub, true)],
    ]);
  }

  /** A renewal payment fails: the subscription goes `past_due`. */
  async failPayment(subscriptionId: string): Promise<FakeEmission> {
    const sub = await this.mutate(subscriptionId, (s) => ({ ...s, status: "past_due" }));
    return this.emitAll([
      ["invoice.payment_failed", invoiceObject(sub, false)],
      ["customer.subscription.updated", subscriptionObject(sub)],
    ]);
  }

  /** The retry succeeds: back to `active`. */
  async recoverPayment(subscriptionId: string): Promise<FakeEmission> {
    const sub = await this.mutate(subscriptionId, (s) => ({ ...s, status: "active" }));
    return this.emitAll([
      ["invoice.paid", invoiceObject(sub, true)],
      ["customer.subscription.updated", subscriptionObject(sub)],
    ]);
  }

  /** The subscription ends (`canceled`). */
  async deleteSubscription(subscriptionId: string): Promise<FakeEmission> {
    const sub = await this.mutate(subscriptionId, (s) => ({
      ...s,
      status: "canceled",
      cancelAtPeriodEnd: false,
    }));
    return this.emitAll([["customer.subscription.deleted", subscriptionObject(sub)]]);
  }

  /** Re-sends a stored event: same event ID, fresh timestamp and signature. */
  async redeliver(eventId: string): Promise<FakeDelivery> {
    const stored = await this.store.get<StoredEvent>("event", eventId);
    if (!stored) throw new NotFound("event");
    return this.deliver(stored.raw, { eventId, type: stored.type });
  }

  /** Runs a named scenario against a customer's current subscription (see `FAKE_SEQUENCE_NAMES`). */
  async replaySequence(
    name: FakeSequenceName,
    opts: { customerId?: string } = {},
  ): Promise<FakeEmission> {
    const customerId = opts.customerId ?? DEFAULT_SEQUENCE_CUSTOMER;
    const out: FakeEmission = { events: [], deliveries: [] };
    const add = (e: FakeEmission) => {
      out.events.push(...e.events);
      out.deliveries.push(...e.deliveries);
    };
    switch (name) {
      case "upgrade": {
        const session = await this.createCheckoutSession({
          customerId,
          organizationId: (await this.requireCustomer(customerId)).organizationId ?? "unknown",
          successUrl: "/billing",
          cancelUrl: "/billing",
        });
        add(await this.completeCheckout(session.id));
        return out;
      }
      case "payment_failure_recovery": {
        const sub = await this.currentSubscription(customerId);
        add(await this.failPayment(sub.id));
        add(await this.recoverPayment(sub.id));
        return out;
      }
      case "cancellation": {
        const sub = await this.currentSubscription(customerId);
        const before = await this.mutate(sub.id, (s) => ({ ...s, cancelAtPeriodEnd: true }));
        add(await this.emitAll([["customer.subscription.updated", subscriptionObject(before)]]));
        add(await this.deleteSubscription(sub.id));
        return out;
      }
      default: {
        const unreachable: never = name;
        throw new NotFound(`sequence ${String(unreachable)}`);
      }
    }
  }

  // ---- internals -------------------------------------------------------------------------

  private async requireCustomer(id: string): Promise<FakeCustomer> {
    const c = await this.store.get<FakeCustomer>("customer", id);
    if (!c) throw new NotFound("customer");
    return c;
  }

  /** The fake, like the billing page, allows one live subscription per customer (see `pickCurrent`). */
  private async assertNoLiveSubscription(customerId: string): Promise<void> {
    const all = await this.store.listByKind<FakeSubscription>("subscription");
    if (all.some((s) => s.customerId === customerId && s.status !== "canceled")) {
      throw new Conflict("customer already has a live subscription");
    }
  }

  private async currentSubscription(customerId: string): Promise<FakeSubscription> {
    const all = await this.store.listByKind<FakeSubscription>("subscription");
    const mine = all
      .filter((s) => s.customerId === customerId)
      .sort((a, b) => b.created - a.created);
    const live = mine.find((s) => s.status !== "canceled") ?? mine[0];
    if (!live) throw new NotFound("subscription");
    return live;
  }

  private async mutate(
    id: string,
    fn: (s: FakeSubscription) => FakeSubscription,
  ): Promise<FakeSubscription> {
    const current = await this.store.get<FakeSubscription>("subscription", id);
    if (!current) throw new NotFound("subscription");
    const next = fn(current);
    await this.store.put("subscription", id, next);
    return next;
  }

  private projectSession(s: FakeSession): ProviderCheckoutSession {
    return {
      id: s.id,
      customerId: s.customerId,
      status: s.status,
      subscriptionId: s.subscriptionId,
      url: `${this.opts.checkoutPath ?? "/billing/checkout"}/${s.id}`,
    };
  }

  private async emit<T extends HandledStripeEvent["type"]>(
    type: T,
    object: Extract<HandledStripeEvent, { type: T }>["data"]["object"],
  ): Promise<FakeEmission> {
    return this.emitAll([[type, object]]);
  }

  private async emitAll(
    items: readonly (readonly [HandledStripeEvent["type"], unknown])[],
  ): Promise<FakeEmission> {
    const out: FakeEmission = { events: [], deliveries: [] };
    for (const [type, object] of items) {
      const event = buildEvent(type, object as never, this.now()) as HandledStripeEvent;
      // The raw JSON is kept as a string: jsonb would reorder keys, and a redelivery must carry
      // the same bytes as the original.
      const raw = JSON.stringify(event);
      await this.store.put("event", event.id, { raw, type: event.type } satisfies StoredEvent);
      out.events.push(event);
      if (this.opts.sink) {
        out.deliveries.push(await this.deliver(raw, { eventId: event.id, type: event.type }));
      }
    }
    return out;
  }

  /** Signs the raw JSON and hands it to the sink. Makes no network call. */
  private async deliver(
    rawBody: string,
    meta: { eventId: string; type: string },
  ): Promise<FakeDelivery> {
    const sink = this.opts.sink;
    if (!sink) return { ...meta, status: null };
    const signature = signPayload(rawBody, this.opts.secret, this.now());
    const { status } = await sink(rawBody, signature);
    return { ...meta, status };
  }
}

function project(s: FakeSubscription): ProviderSubscription {
  return {
    id: s.id,
    customerId: s.customerId,
    status: s.status,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    currentPeriodEnd: s.currentPeriodEnd === null ? null : new Date(s.currentPeriodEnd),
    created: new Date(s.created),
  };
}

export function createFakeProvider(opts: FakeOptions): FakeBillingProvider {
  return new FakeBillingProvider(opts);
}

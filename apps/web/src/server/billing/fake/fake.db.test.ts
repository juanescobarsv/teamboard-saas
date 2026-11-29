import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import Stripe from "stripe";
import { Conflict } from "@teamboard/shared/errors";
import { FAKE_SEQUENCE_NAMES, HANDLED_EVENT_TYPES } from "@teamboard/shared/billing";
import { getDb } from "@/db/client";
import { dbAvailable } from "@/test/db-harness";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { createFakeProvider, type WebhookSink } from "./index";
import { FakeStore } from "./store";

describe.skipIf(!dbAvailable)("fake billing provider", () => {
  let w: World;
  const secret = `whsec_${randomBytes(18).toString("hex")}`;
  const fetchSpy = vi.fn();
  let clock = Date.now();
  const now = () => (clock += 1_000);

  beforeAll(async () => {
    w = await buildWorld();
    vi.stubGlobal("fetch", fetchSpy);
  }, 120_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    await w.close();
  });
  afterEach(() => fetchSpy.mockClear());

  const deliveries: { raw: string; sig: string }[] = [];
  const sink: WebhookSink = async (raw, sig) => {
    deliveries.push({ raw, sig });
    return { status: 200 };
  };
  const make = (withSink = true) =>
    createFakeProvider({ db: getDb(), secret, sink: withSink ? sink : undefined, now });

  it("two instances share one state, and a checkout creates a subscription", async () => {
    const one = make();
    const two = make();
    const { id: customerId } = await one.createCustomer({ organizationId: w.a.id, name: "A" });
    const session = await one.createCheckoutSession({
      customerId,
      organizationId: w.a.id,
      successUrl: "/billing",
      cancelUrl: "/billing",
    });
    expect((await two.retrieveCheckoutSession(session.id))?.status).toBe("open");

    const { events } = await one.completeCheckout(session.id);
    expect(events.map((e) => e.type)).toEqual([
      "checkout.session.completed",
      "customer.subscription.created",
      "invoice.paid",
    ]);
    const done = await two.retrieveCheckoutSession(session.id);
    expect(done?.status).toBe("complete");
    const sub = await two.retrieveSubscription(done!.subscriptionId!);
    expect(sub).toMatchObject({ customerId, status: "active", cancelAtPeriodEnd: false });
    expect(await two.retrieveSubscription("sub_missing")).toBeNull();
  });

  it("cancel and resume toggle cancel_at_period_end and emit an update each", async () => {
    const p = make();
    const { id: customerId } = await p.createCustomer({ organizationId: w.a.id });
    const s = await p.createCheckoutSession({
      customerId,
      organizationId: w.a.id,
      successUrl: "/",
      cancelUrl: "/",
    });
    await p.completeCheckout(s.id);
    const subId = (await p.retrieveCheckoutSession(s.id))!.subscriptionId!;
    const before = deliveries.length;
    expect((await p.cancelSubscription(subId)).cancelAtPeriodEnd).toBe(true);
    expect((await p.resumeSubscription(subId)).cancelAtPeriodEnd).toBe(false);
    const types = deliveries.slice(before).map((d) => JSON.parse(d.raw).type);
    expect(types).toEqual(["customer.subscription.updated", "customer.subscription.updated"]);
  });

  it("rejects a second live subscription for one customer with Conflict", async () => {
    const p = make();
    const { id: customerId } = await p.createCustomer({ organizationId: w.a.id });
    const open = () =>
      p.createCheckoutSession({
        customerId,
        organizationId: w.a.id,
        successUrl: "/",
        cancelUrl: "/",
      });
    const first = await open();
    const second = await open(); // opened before the first completed
    await p.completeCheckout(first.id);
    await expect(open()).rejects.toBeInstanceOf(Conflict);
    await expect(p.completeCheckout(second.id)).rejects.toBeInstanceOf(Conflict);
    await expect(p.replaySequence("upgrade", { customerId })).rejects.toBeInstanceOf(Conflict);
    // Once the subscription ends the customer can subscribe again.
    const subId = (await p.retrieveCheckoutSession(first.id))!.subscriptionId!;
    await p.deleteSubscription(subId);
    await expect(open()).resolves.toBeDefined();
  });

  it("makes no network call and signs with a header Stripe's own verifier accepts", async () => {
    deliveries.length = 0;
    const p = make();
    for (const name of FAKE_SEQUENCE_NAMES) {
      const { id } = await p.createCustomer({ organizationId: w.a.id });
      if (name === "upgrade") await p.replaySequence(name, { customerId: id });
      else {
        const s = await p.createCheckoutSession({
          customerId: id,
          organizationId: w.a.id,
          successUrl: "/",
          cancelUrl: "/",
        });
        await p.completeCheckout(s.id);
        await p.replaySequence(name, { customerId: id });
      }
    }
    expect(fetchSpy).toHaveBeenCalledTimes(0);
    expect(deliveries.length).toBeGreaterThan(0);
    const seen = new Set<string>();
    for (const d of deliveries) {
      const event = Stripe.webhooks.constructEvent(d.raw, d.sig, secret, 300);
      seen.add(event.type);
    }
    // All six handled types are produced by the control surface.
    expect([...seen].sort()).toEqual([...HANDLED_EVENT_TYPES].sort());
  });

  it("redeliver keeps the event ID and uses a fresh timestamp", async () => {
    deliveries.length = 0;
    const p = make();
    const { id: customerId } = await p.createCustomer({ organizationId: w.a.id });
    const s = await p.createCheckoutSession({
      customerId,
      organizationId: w.a.id,
      successUrl: "/",
      cancelUrl: "/",
    });
    const { events } = await p.completeCheckout(s.id);
    const first = deliveries[0]!;
    const delivery = await p.redeliver(events[0]!.id);
    const again = deliveries.at(-1)!;
    expect(delivery.status).toBe(200);
    expect(JSON.parse(again.raw).id).toBe(JSON.parse(first.raw).id);
    expect(again.raw).toBe(first.raw);
    const t = (h: string) => Number(/t=(\d+)/.exec(h)![1]);
    expect(t(again.sig)).toBeGreaterThan(t(first.sig));
    await expect(p.redeliver("evt_unknown")).rejects.toMatchObject({ code: "not_found" });
  });

  it("without a sink events are stored and not delivered", async () => {
    deliveries.length = 0;
    const p = make(false);
    const { id: customerId } = await p.createCustomer({ organizationId: w.a.id });
    const s = await p.createCheckoutSession({
      customerId,
      organizationId: w.a.id,
      successUrl: "/",
      cancelUrl: "/",
    });
    const { events, deliveries: d } = await p.completeCheckout(s.id);
    expect(d).toEqual([]);
    expect(deliveries).toEqual([]);
    expect(await new FakeStore(getDb()).get("event", events[0]!.id)).not.toBeNull();
  });
});

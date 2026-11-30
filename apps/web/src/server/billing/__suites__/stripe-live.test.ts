import { randomBytes } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Stripe from "stripe";
import { HANDLED_EVENT_TYPES } from "@teamboard/shared/billing";
import { Conflict } from "@teamboard/shared/errors";
import { canAdd, PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { dbAvailable } from "@/test/db-harness";
import { billingWebhook } from "@/server/endpoints/billing-webhook";
import { settleBackground } from "../jobs";
import { setBillingProvider } from "../index";
import { drainBillingJobs, referencesOf } from "../processor";
import { signPayload } from "../signing";
import { createStripeProvider, type StripeBillingProvider } from "../stripe";
import { customerIdOf, handleWebhookRequest } from "../webhook";
import { createSuite, noSchedule, type Suite } from "./support";

/**
 * The billing contract against real Stripe Test Mode (docs/billing.md). Skipped unless
 * `STRIPE_LIVE=1` and a test key, webhook secret and price are present; `pnpm test:stripe-live`
 * sets all of that up. Webhooks reach a local server on the app's route path through
 * `stripe listen`, are verified with the SDK on the raw body and processed by the real pipeline.
 */
const KEY = process.env.STRIPE_SECRET_KEY ?? "";
const WHSEC = process.env.STRIPE_WEBHOOK_SECRET ?? "";
const PRICE = process.env.STRIPE_PRICE_PRO ?? "";
const live =
  process.env.STRIPE_LIVE === "1" &&
  /^(sk|rk)_test_/.test(KEY) &&
  WHSEC.startsWith("whsec_") &&
  PRICE.startsWith("price_") &&
  dbAvailable;

const ROUTE = "/api/webhooks/billing";
const WAIT_MS = 60_000;

type Delivery = { id: string; type: string; raw: string; sig: string; status: number };

describe.skipIf(!live)("Stripe Test Mode: billing contract and webhook pipeline", () => {
  const stripe = new Stripe(KEY || ["sk", "test", "skipped"].join("_"));
  let s: Suite;
  let provider: StripeBillingProvider;
  let server: Server;
  let listener: ChildProcess;
  const deliveries: Delivery[] = [];
  const customers: string[] = [];
  const sessions: string[] = [];

  const cust = { a: "", b: "" };
  let subB = "";
  let subA = "";

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function until<T>(what: string, probe: () => T | undefined | Promise<T | undefined>) {
    const end = Date.now() + WAIT_MS;
    for (;;) {
      const v = await probe();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await sleep(500);
    }
  }
  const eventsFor = (customerId: string) =>
    deliveries.filter((d) => customerIdOf(JSON.parse(d.raw)) === customerId);
  const data = (d: Delivery) =>
    (JSON.parse(d.raw) as { data: { object: Record<string, unknown> } }).data.object;
  const drain = async () => {
    await settleBackground();
    await drainBillingJobs(provider);
  };
  const audit = (organizationId: string) =>
    s.scalar(
      sql`select count(*)::int as n from audit_events where action = 'billing.synced' and organization_id = ${organizationId}`,
    );
  /** Free to Pro changes: the plan-limit lift. Cancel and resume keep Pro and do not count. */
  const proTransitions = (organizationId: string) =>
    s.scalar(
      sql`select count(*)::int as n from audit_events where action = 'billing.synced' and organization_id = ${organizationId} and summary->'to'->>'plan' = 'pro' and coalesce(summary->'from'->>'plan', 'free') = 'free'`,
    );

  async function newPaidSubscription(customerId: string, organizationId: string) {
    const pm = await stripe.paymentMethods.attach("pm_card_visa", { customer: customerId });
    await stripe.customers.update(customerId, {
      invoice_settings: { default_payment_method: pm.id },
    });
    const sub = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: PRICE }],
      metadata: { organizationId },
    });
    return sub.id;
  }

  beforeAll(async () => {
    s = await createSuite();
    provider = createStripeProvider({
      STRIPE_SECRET_KEY: KEY,
      STRIPE_WEBHOOK_SECRET: WHSEC,
      STRIPE_PRICE_PRO: PRICE,
    });
    setBillingProvider(provider);

    for (const [key, org] of [
      ["a", s.w.a],
      ["b", s.w.b],
    ] as const) {
      const c = await provider.createCustomer({
        organizationId: org.id,
        name: `teamboard live test ${randomBytes(3).toString("hex")}`,
      });
      await stripe.customers.update(c.id, { metadata: { organizationId: org.id, live_test: "1" } });
      customers.push(c.id);
      cust[key] = c.id;
      await s.owner.execute(
        sql`update billing_customers set provider = 'stripe', customer_id = ${c.id} where organization_id = ${org.id}`,
      );
      await s.owner.execute(
        sql`update subscriptions set provider = 'stripe' where organization_id = ${org.id}`,
      );
    }

    // The same bytes and header Stripe sent, answered by the app's own route handler.
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", async () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const sig = String(req.headers["stripe-signature"] ?? "");
        const response =
          req.url === ROUTE
            ? await billingWebhook.handler(
                new Request(`http://localhost${ROUTE}`, {
                  method: "POST",
                  body: raw,
                  headers: { "stripe-signature": sig },
                }),
              )
            : new Response(null, { status: 404 });
        const parsed = JSON.parse(raw || "{}") as { id?: string; type?: string };
        if (req.url === ROUTE && parsed.id) {
          deliveries.push({
            id: parsed.id,
            type: parsed.type ?? "",
            raw,
            sig,
            status: response.status,
          });
        }
        res.statusCode = response.status;
        res.end(await response.text());
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;

    listener = spawn(
      "stripe",
      [
        "listen",
        "--forward-to",
        `http://127.0.0.1:${port}${ROUTE}`,
        "--events",
        HANDLED_EVENT_TYPES.join(","),
      ],
      { env: { ...process.env, STRIPE_API_KEY: KEY }, stdio: ["ignore", "pipe", "pipe"] },
    );
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("stripe listen did not become ready")),
        30_000,
      );
      const onData = (b: Buffer) => {
        if (b.toString().includes("Ready!")) {
          clearTimeout(timer);
          resolve();
        }
      };
      listener.stdout?.on("data", onData);
      listener.stderr?.on("data", onData);
      listener.on("exit", () => reject(new Error("stripe listen exited")));
    });
  }, 120_000);

  afterAll(async () => {
    listener?.kill("SIGTERM");
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
    for (const id of sessions) await stripe.checkout.sessions.expire(id).catch(() => undefined);
    // Deleting a customer cancels its subscriptions.
    for (const id of customers) await stripe.customers.del(id).catch(() => undefined);
    await settleBackground();
    if (s) await s.close();
    setBillingProvider();
  }, 120_000);

  describe("provider contract", () => {
    it("creates a checkout session that is open, hosted and idempotent within a minute", async () => {
      const input = {
        customerId: cust.a,
        organizationId: s.w.a.id,
        successUrl: "http://localhost:3000/billing?ok=1",
        cancelUrl: "http://localhost:3000/billing",
      };
      const first = await provider.createCheckoutSession(input);
      sessions.push(first.id);
      expect(first).toMatchObject({ customerId: cust.a, status: "open", subscriptionId: null });
      expect(first.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
      const second = await provider.createCheckoutSession(input);
      expect(second.id).toBe(first.id);
      expect(await provider.retrieveCheckoutSession(first.id)).toMatchObject({
        id: first.id,
        status: "open",
      });
    });

    it("returns null for objects Stripe does not have", async () => {
      expect(await provider.retrieveCheckoutSession("cs_test_doesnotexist")).toBeNull();
      expect(await provider.retrieveSubscription("sub_doesnotexist")).toBeNull();
    });

    it("signs with the secret the CLI uses (official verification on the raw body)", () => {
      expect(provider.webhookSecret()).toBe(WHSEC);
    });
  });

  describe("subscription lifecycle through real webhooks", () => {
    it("a paid subscription lifts the plan limit exactly once", async () => {
      subB = await newPaidSubscription(cust.b, s.w.b.id);
      const projected = await provider.retrieveSubscription(subB);
      expect(projected).toMatchObject({
        id: subB,
        customerId: cust.b,
        status: "active",
        cancelAtPeriodEnd: false,
      });
      expect(projected!.currentPeriodEnd!.getTime()).toBeGreaterThan(Date.now());

      await until("created and invoice.paid for B", () => {
        const types = eventsFor(cust.b).map((d) => d.type);
        return types.includes("customer.subscription.created") && types.includes("invoice.paid");
      });
      await drain();

      const row = (await s.subscriptionRow(s.w.b.id))!;
      expect(row).toMatchObject({ subscription_id: subB, status: "active", plan: "pro" });
      expect(PLAN_LIMITS.free.boards).toBeLessThan(PLAN_LIMITS.pro.boards);
      expect(canAdd("pro", "boards", PLAN_LIMITS.free.boards)).toBe(true);
      expect(canAdd("free", "boards", PLAN_LIMITS.free.boards)).toBe(false);
      expect(await proTransitions(s.w.b.id)).toBe(1);
      expect(eventsFor(cust.b).every((d) => d.status === 200)).toBe(true);
    });

    it("refuses a second checkout while a subscription is live", async () => {
      await expect(
        provider.createCheckoutSession({
          customerId: cust.b,
          organizationId: s.w.b.id,
          successUrl: "http://localhost:3000/billing",
          cancelUrl: "http://localhost:3000/billing",
        }),
      ).rejects.toBeInstanceOf(Conflict);
    });

    it("cancel and resume at period end reach the row through webhooks", async () => {
      const canceled = await provider.cancelSubscription(subB);
      expect(canceled.cancelAtPeriodEnd).toBe(true);
      await until("updated event with cancel_at_period_end", () =>
        eventsFor(cust.b).find(
          (d) =>
            d.type === "customer.subscription.updated" && data(d).cancel_at_period_end === true,
        ),
      );
      await drain();
      expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({
        plan: "pro",
        status: "active",
        cancel_at_period_end: true,
      });

      const resumed = await provider.resumeSubscription(subB);
      expect(resumed.cancelAtPeriodEnd).toBe(false);
      await until("updated event after resume", () =>
        eventsFor(cust.b).find(
          (d) =>
            d.type === "customer.subscription.updated" &&
            data(d).cancel_at_period_end === false &&
            eventsFor(cust.b).filter((x) => data(x).cancel_at_period_end === true).length > 0,
        ),
      );
      await drain();
      expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({
        plan: "pro",
        cancel_at_period_end: false,
      });
      expect(await proTransitions(s.w.b.id)).toBe(1);
    });
  });

  describe("real payloads against the pipeline", () => {
    it("every delivery verifies with the official SDK and carries the references we read", () => {
      const all = eventsFor(cust.b);
      expect(all.length).toBeGreaterThanOrEqual(4);
      for (const d of all) {
        const event = Stripe.webhooks.constructEvent(d.raw, d.sig, WHSEC);
        expect(event.id).toBe(d.id);
        expect(customerIdOf(event)).toBe(cust.b);
        expect(referencesOf(event)).not.toBeNull();
      }
    });

    it("replayed deliveries are duplicates and change nothing", async () => {
      const all = eventsFor(cust.b);
      const before = await s.snapshot();
      for (const d of all) {
        const res = await handleWebhookRequest(d.raw, d.sig, {
          provider,
          schedule: noSchedule,
          log: () => undefined,
        });
        expect(res).toMatchObject({ status: 200, outcome: "duplicate" });
      }
      await drain();
      const after = await s.snapshot();
      expect(after.events).toBe(before.events);
      expect(after.jobs).toBe(before.jobs);
      expect(after.audit).toBe(before.audit);
      expect(after.subscriptions).toEqual(before.subscriptions);
    });

    it("tampered body, wrong secret and missing header are rejected and persist nothing", async () => {
      const d = eventsFor(cust.b)[0]!;
      const before = await s.snapshot();
      const bad: [string, string | null][] = [
        [`${d.raw} `, d.sig],
        [d.raw.replace(d.id, `${d.id}x`), d.sig],
        [d.raw, signPayload(d.raw, ["whsec", randomBytes(16).toString("hex")].join("_"))],
        [d.raw, null],
      ];
      for (const [raw, sig] of bad) {
        const res = await handleWebhookRequest(raw, sig, {
          provider,
          schedule: noSchedule,
          log: () => undefined,
        });
        expect(res).toMatchObject({ status: 400, outcome: "invalid" });
      }
      expect(await s.snapshot()).toEqual(before);
    });

    it("events delivered newest first still end in the provider's state, with one lift", async () => {
      subA = await newPaidSubscription(cust.a, s.w.a.id);
      await provider.cancelSubscription(subA);
      await until("A created, invoice.paid and cancel update", () => {
        const e = eventsFor(cust.a);
        return (
          e.some((d) => d.type === "customer.subscription.created") &&
          e.some((d) => d.type === "invoice.paid") &&
          e.some(
            (d) =>
              d.type === "customer.subscription.updated" && data(d).cancel_at_period_end === true,
          )
        );
      });
      await drain();
      const settled = (await s.subscriptionRow(s.w.a.id))!;
      expect(settled).toMatchObject({ plan: "pro", cancel_at_period_end: true });

      // Wipe what the pipeline wrote for A, then feed the same signed events in reverse.
      const events = [...eventsFor(cust.a)].reverse();
      await s.owner.execute(sql`delete from jobs where organization_id = ${s.w.a.id}`);
      await s.owner.execute(sql`delete from webhook_events where organization_id = ${s.w.a.id}`);
      await s.owner.execute(
        sql`delete from audit_events where action = 'billing.synced' and organization_id = ${s.w.a.id}`,
      );
      await s.owner.execute(
        sql`update subscriptions set subscription_id = null, status = 'active', plan = 'free', cancel_at_period_end = false, current_period_end = null, last_event_id = null where organization_id = ${s.w.a.id}`,
      );
      for (const d of events) {
        const res = await handleWebhookRequest(d.raw, d.sig, {
          provider,
          schedule: noSchedule,
          log: () => undefined,
        });
        expect(res).toMatchObject({ status: 200, outcome: "received" });
        await drainBillingJobs(provider);
      }
      const row = (await s.subscriptionRow(s.w.a.id))!;
      expect(row).toMatchObject({
        subscription_id: subA,
        plan: "pro",
        status: "active",
        cancel_at_period_end: true,
      });
      expect(row.current_period_end).toBe(settled.current_period_end);
      expect(await proTransitions(s.w.a.id)).toBe(1);
      expect(await audit(s.w.a.id)).toBe(1);
    });

    it("an event for another organization's customer never moves this organization", async () => {
      const foreign = eventsFor(cust.a)[0]!;
      const bRow = await s.subscriptionRow(s.w.b.id);
      const res = await handleWebhookRequest(foreign.raw, foreign.sig, {
        provider,
        schedule: noSchedule,
        log: () => undefined,
      });
      expect(res.status).toBe(200);
      await drain();
      expect(await s.subscriptionRow(s.w.b.id)).toEqual(bRow);
    });
  });

  describe("end of the subscription", () => {
    it("deleting the subscription at Stripe drops the plan to free exactly once", async () => {
      await stripe.subscriptions.cancel(subB);
      await until("deleted event for B", () =>
        eventsFor(cust.b).find((d) => d.type === "customer.subscription.deleted"),
      );
      await drain();
      expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({
        subscription_id: subB,
        status: "canceled",
        plan: "free",
      });
      const del = eventsFor(cust.b).find((d) => d.type === "customer.subscription.deleted")!;
      const again = await handleWebhookRequest(del.raw, del.sig, {
        provider,
        schedule: noSchedule,
        log: () => undefined,
      });
      expect(again.outcome).toBe("duplicate");
      expect(await proTransitions(s.w.b.id)).toBe(1);
    });
  });
});

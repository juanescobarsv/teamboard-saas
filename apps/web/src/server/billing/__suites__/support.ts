import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { HANDLED_EVENT_TYPES } from "@teamboard/shared/billing";
import { getDb } from "@/db/client";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { billingWebhook } from "@/server/endpoints/billing-webhook";
import { createFakeProvider, FAKE_PERIOD_MS, type FakeBillingProvider } from "../fake";
import { FakeStore } from "../fake/store";
import { setBillingProvider } from "../index";
import { signPayload } from "../signing";
import { handleWebhookRequest, type WebhookDeps, type WebhookResponse } from "../webhook";

/** Shared pieces of the webhook suites (idempotency, ordering, tamper, latency). */

export const noSchedule = () => undefined;

export const LifecycleFixture = z.object({
  name: z.string(),
  steps: z.array(z.enum(["checkout", "cancel_at_period_end", "payment_failed", "delete"])).min(1),
  events: z.array(z.enum(HANDLED_EVENT_TYPES)).min(1),
  final: z.object({
    status: z.string(),
    plan: z.enum(["free", "pro"]),
    cancelAtPeriodEnd: z.boolean(),
  }),
  shuffles: z.object({ firstSeed: z.number().int(), count: z.number().int().min(20) }),
});
export type Lifecycle = z.infer<typeof LifecycleFixture>;

/** The recorded provider sequence in `apps/web/fixtures/billing/sequences`. */
export function loadSequence(name: string): Lifecycle {
  const url = new URL(`../../../../fixtures/billing/sequences/${name}.json`, import.meta.url);
  return LifecycleFixture.parse(JSON.parse(readFileSync(fileURLToPath(url), "utf8")));
}

/** Small seeded generator (mulberry32): the same seed always gives the same shuffle. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `a, b, c` as bound parameters, for `in (...)`. */
export const inList = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );

/** The `id` of a raw event body. */
export const eventIdOf = (raw: string): string => (JSON.parse(raw) as { id: string }).id;

export const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
};

export type SubscriptionRowView = {
  subscription_id: string | null;
  status: string;
  plan: string;
  cancel_at_period_end: boolean;
  /** A timestamp string (raw SQL results are not converted to `Date`). */
  current_period_end: string | null;
  last_event_id: string | null;
};

export type Captured = { id: string; type: string; raw: string; step: number };

export type Suite = Awaited<ReturnType<typeof createSuite>>;

/** Two organizations, their fake customers, and helpers that read state with the owner role. */
export async function createSuite() {
  const w: World = await buildWorld();
  const secret = () => process.env.BILLING_FAKE_WEBHOOK_SECRET!;
  const store = new FakeStore(getDb());
  for (const o of [w.a, w.b]) {
    await store.put("customer", o.customer.id, {
      id: o.customer.id,
      organizationId: o.id,
      name: o.name,
    });
  }
  const owner = w.db.owner.db;
  const scalar = async (query: ReturnType<typeof sql>) =>
    Number((await owner.execute(query)).rows[0]?.n);
  const rows = async <T>(query: ReturnType<typeof sql>) => (await owner.execute(query)).rows as T[];

  /** Every row the pipeline can write, so "nothing persisted" is one equality. */
  const snapshot = async () => ({
    events: await scalar(sql`select count(*)::int as n from webhook_events`),
    jobs: await scalar(sql`select count(*)::int as n from jobs`),
    audit: await scalar(sql`select count(*)::int as n from audit_events`),
    subscriptions: await rows(
      sql`select to_jsonb(s) as row from subscriptions s order by organization_id`,
    ),
  });

  const subscriptionRow = async (organizationId: string) =>
    (
      await rows<SubscriptionRowView>(
        sql`select subscription_id, status, plan, cancel_at_period_end, current_period_end, last_event_id from subscriptions where organization_id = ${organizationId}`,
      )
    )[0];

  const clearLiveSubscriptions = (...customerIds: string[]) =>
    owner.execute(
      sql`delete from fake_billing_objects where kind = 'subscription' and data->>'customerId' in (${inList(customerIds)})`,
    );

  /** Fresh organizations and queue, and no live provider subscriptions. */
  const reset = async () => {
    await w.reset();
    await owner.execute(sql`delete from jobs`);
    await clearLiveSubscriptions(w.a.customer.id, w.b.customer.id);
  };

  /** A minimal valid delivery for a customer: the raw body and a header signed just now. */
  const signedEvent = (
    type: string,
    customerId: string,
    id = `evt_suite_${randomBytes(6).toString("hex")}`,
  ) => {
    const raw = JSON.stringify({
      id,
      object: "event",
      type,
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: "obj_suite", customer: customerId } },
    });
    return { id, type, raw, sig: signPayload(raw, secret(), Date.now()) };
  };

  /** The fake provider whose control surface the suites drive; deliveries are captured, not sent. */
  const plainFake = (now?: () => number): FakeBillingProvider =>
    createFakeProvider({ db: getDb(), secret: secret(), now });

  /** Posts through the route handler: the same bytes and header a provider would send. */
  const post = (raw: string, signature: string | null) =>
    billingWebhook.handler(
      new Request("http://localhost:3000/api/webhooks/billing", {
        method: "POST",
        body: raw,
        headers: signature === null ? {} : { "stripe-signature": signature },
      }),
    );

  const deliver = (
    raw: string,
    signature: string | null,
    provider: FakeBillingProvider,
    deps: WebhookDeps = {},
  ): Promise<WebhookResponse> =>
    handleWebhookRequest(raw, signature, {
      provider,
      schedule: noSchedule,
      log: () => undefined,
      ...deps,
    });

  return {
    w,
    secret,
    store,
    owner,
    scalar,
    rows,
    snapshot,
    subscriptionRow,
    clearLiveSubscriptions,
    reset,
    signedEvent,
    plainFake,
    post,
    deliver,
    install: (provider?: FakeBillingProvider) => setBillingProvider(provider),
    close: async () => {
      setBillingProvider();
      await w.close();
    },
  };
}

/** The instant the recorded provider runs at, so every run of a sequence yields the same rows. */
export const SEQUENCE_NOW = Math.floor(Date.now() / 1000) * 1000;
/** Where the fake puts `currentPeriodEnd` for a subscription started at `SEQUENCE_NOW`. */
export const SEQUENCE_END = SEQUENCE_NOW + FAKE_PERIOD_MS;

/**
 * Plays a provider sequence step by step. `advance()` makes the provider do the next step (its
 * state really changes) and returns the events that step emitted, which the caller delivers
 * whenever it likes.
 */
export function startSequence(s: Suite, sequence: Lifecycle, customerId: string) {
  const captured: Captured[] = [];
  let step = 0;
  let subscriptionId: string | null = null;
  const fake = createFakeProvider({
    db: getDb(),
    secret: s.secret(),
    now: () => SEQUENCE_NOW,
    sink: async (raw) => {
      const event = JSON.parse(raw) as { id: string; type: string };
      captured.push({ id: event.id, type: event.type, raw, step });
      return { status: 200 };
    },
  });

  const need = () => {
    if (!subscriptionId) throw new Error("the sequence has no subscription yet");
    return subscriptionId;
  };

  return {
    fake,
    captured,
    get subscriptionId() {
      return subscriptionId;
    },
    get stepsDone() {
      return step;
    },
    get finished() {
      return step >= sequence.steps.length;
    },
    async advance(): Promise<Captured[]> {
      const op = sequence.steps[step];
      if (!op) throw new Error("the sequence is finished");
      const from = captured.length;
      switch (op) {
        case "checkout": {
          const session = await fake.createCheckoutSession({
            customerId,
            organizationId: "suite",
            successUrl: "/billing",
            cancelUrl: "/billing",
          });
          await fake.completeCheckout(session.id);
          subscriptionId = (await fake.retrieveCheckoutSession(session.id))!.subscriptionId;
          break;
        }
        case "cancel_at_period_end":
          await fake.cancelSubscription(need());
          break;
        case "payment_failed":
          await fake.failPayment(need());
          break;
        case "delete":
          await fake.deleteSubscription(need());
          break;
      }
      step += 1;
      return captured.slice(from);
    },
  };
}

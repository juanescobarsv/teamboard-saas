import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_SEQUENCE_NAMES } from "@teamboard/shared/billing";
import { getDb } from "@/db/client";
import { dbAvailable } from "@/test/db-harness";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { billingWebhook } from "@/server/endpoints/billing-webhook";
import { buildEvent, subscriptionObject } from "./fake/events";
import { createFakeProvider, type FakeBillingProvider } from "./fake";
import { FakeStore, type FakeSubscription } from "./fake/store";
import { BACKOFF_MS, claimDueJobs, runDueJobs, settleBackground } from "./jobs";
import { setBillingProvider } from "./index";
import { drainBillingJobs, pickCurrent } from "./processor";
import { planFromSubscription } from "@teamboard/shared/billing";
import type { ProviderSubscription } from "./provider";
import { signPayload } from "./signing";
import { handleWebhookRequest } from "./webhook";

const noSchedule = () => undefined;

describe("pickCurrent", () => {
  const sub = (id: string, status: ProviderSubscription["status"], t: number) =>
    ({
      id,
      customerId: "c",
      status,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: null,
      created: new Date(t),
    }) satisfies ProviderSubscription;

  it("prefers a live subscription, then the newest, in any input order", () => {
    const a = sub("a", "active", 1);
    const b = sub("b", "active", 2);
    const dead = sub("z", "canceled", 3);
    for (const input of [
      [a, b, dead],
      [dead, b, a],
      [b, dead, a],
    ]) {
      expect(pickCurrent(input)?.id).toBe("b");
    }
    expect(pickCurrent([dead, sub("y", "canceled", 1)])?.id).toBe("z");
    expect(pickCurrent([])).toBeNull();
  });
});

describe.skipIf(!dbAvailable)("webhook pipeline", () => {
  let w: World;
  const secret = () => process.env.BILLING_FAKE_WEBHOOK_SECRET!;
  let clock = Date.now();
  const now = () => (clock += 1_000);
  const logs: Record<string, string>[] = [];
  let fake: FakeBillingProvider;
  let subA: string;

  const scalar = async (query: ReturnType<typeof sql>) =>
    Number((await w.db.owner.db.execute(query)).rows[0]?.n);
  const jobCount = () => scalar(sql`select count(*)::int as n from jobs`);
  const counts = async (orgId: string) => {
    const c = await w.counts(orgId);
    return { events: c.webhook_events!, audit: c.audit_events! };
  };
  const subscriptionOf = async (orgId: string) =>
    (
      await w.db.owner.db.execute(
        sql`select subscription_id, status, plan, cancel_at_period_end, last_event_id from subscriptions where organization_id = ${orgId}`,
      )
    ).rows[0] as
      | {
          subscription_id: string | null;
          status: string;
          plan: string;
          cancel_at_period_end: boolean;
          last_event_id: string | null;
        }
      | undefined;

  const signed = (
    type: string,
    customer: string,
    id = `evt_t_${randomBytes(6).toString("hex")}`,
  ) => {
    const raw = JSON.stringify({
      id,
      object: "event",
      type,
      created: Math.floor(clock / 1000),
      data: { object: { id: "obj_1", customer } },
    });
    return { id, raw, sig: signPayload(raw, secret(), Date.now()) };
  };

  beforeAll(async () => {
    w = await buildWorld();
    const store = new FakeStore(getDb());
    for (const o of [w.a, w.b]) {
      await store.put("customer", o.customer.id, {
        id: o.customer.id,
        organizationId: o.id,
        name: o.name,
      });
    }
  }, 120_000);
  afterAll(async () => {
    setBillingProvider();
    await w.close();
  });

  beforeEach(async () => {
    await w.reset();
    await w.db.owner.db.execute(sql`delete from jobs`);
    logs.length = 0;
    fake = createFakeProvider({
      db: getDb(),
      secret: secret(),
      now,
      sink: (raw, sig) =>
        handleWebhookRequest(raw, sig, {
          provider: fake,
          schedule: noSchedule,
          log: (l) => logs.push(l),
        }),
    });
    setBillingProvider(fake);
    // Organization a is on a fake subscription that the seed row does not know yet.
    const store = new FakeStore(getDb());
    subA = `sub_a_${randomBytes(5).toString("hex")}`;
    await store.put("subscription", subA, {
      id: subA,
      customerId: w.a.customer.id,
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: Date.now() + 86_400_000,
      created: Date.now() - 1_000_000,
    } satisfies FakeSubscription);
  });
  afterEach(async () => {
    await settleBackground();
  });

  describe("verification", () => {
    it.each([
      ["missing header", (e: ReturnType<typeof signed>) => [e.raw, null] as const],
      ["tampered body", (e: ReturnType<typeof signed>) => [`${e.raw} `, e.sig] as const],
      [
        "wrong secret",
        (e: ReturnType<typeof signed>) =>
          [e.raw, signPayload(e.raw, randomBytes(18).toString("hex"))] as const,
      ],
      [
        "timestamp outside 300 s",
        (e: ReturnType<typeof signed>) =>
          [e.raw, signPayload(e.raw, secret(), Date.now() - 301_000)] as const,
      ],
    ])(
      "%s: 400 and nothing persisted",
      async (_name, mutate) => {
        const e = signed("customer.subscription.updated", w.a.customer.id);
        const before = { ...(await counts(w.a.id)), jobs: await jobCount() };
        const [raw, sig] = mutate(e);
        const res = await handleWebhookRequest(raw, sig, { provider: fake, log: () => undefined });
        expect(res).toEqual({ status: 400, outcome: "invalid" });
        expect({ ...(await counts(w.a.id)), jobs: await jobCount() }).toEqual(before);
      },
      15_000,
    );

    it("accepts a timestamp inside the tolerance", async () => {
      const e = signed("customer.subscription.updated", w.a.customer.id);
      const sig = signPayload(e.raw, secret(), Date.now() - 200_000);
      const res = await handleWebhookRequest(e.raw, sig, { provider: fake, schedule: noSchedule });
      expect(res.status).toBe(200);
    });
  });

  describe("persist and acknowledge", () => {
    it("stores a new event and one job; a duplicate only raises delivery_count", async () => {
      const e = signed("customer.subscription.updated", w.a.customer.id);
      const before = await counts(w.a.id);
      const jobs0 = await jobCount();
      const first = await handleWebhookRequest(e.raw, e.sig, {
        provider: fake,
        schedule: noSchedule,
      });
      expect(first).toMatchObject({ status: 200, outcome: "received", eventId: e.id });
      for (let i = 0; i < 2; i++) {
        const again = await handleWebhookRequest(e.raw, e.sig, {
          provider: fake,
          schedule: noSchedule,
        });
        expect(again).toMatchObject({ status: 200, outcome: "duplicate" });
      }
      expect((await counts(w.a.id)).events).toBe(before.events + 1);
      expect(await jobCount()).toBe(jobs0 + 1);
      const row = (
        await w.db.owner.db.execute(
          sql`select delivery_count, status, organization_id, payload from webhook_events where id = ${e.id}`,
        )
      ).rows[0] as {
        delivery_count: number;
        status: string;
        organization_id: string;
        payload: { id: string };
      };
      expect(row).toMatchObject({ delivery_count: 3, status: "received", organization_id: w.a.id });
      expect(row.payload.id).toBe(e.id);
    });

    it("acknowledges unhandled types and unknown customers with 200 and persists nothing", async () => {
      const before = { ...(await counts(w.a.id)), jobs: await jobCount() };
      const unhandled = signed("customer.updated", w.a.customer.id);
      const unknown = signed("customer.subscription.updated", "cus_nobody_knows");
      const a = await handleWebhookRequest(unhandled.raw, unhandled.sig, { provider: fake });
      const b = await handleWebhookRequest(unknown.raw, unknown.sig, {
        provider: fake,
        log: (l) => logs.push(l),
      });
      expect(a).toMatchObject({ status: 200, outcome: "ignored" });
      expect(b).toMatchObject({ status: 200, outcome: "unroutable" });
      expect({ ...(await counts(w.a.id)), jobs: await jobCount() }).toEqual(before);
    });

    it("never logs the payload", async () => {
      const e = signed("customer.subscription.updated", w.a.customer.id);
      await handleWebhookRequest(e.raw, e.sig, {
        provider: fake,
        schedule: noSchedule,
        log: (l) => logs.push(l),
      });
      expect(JSON.stringify(logs)).not.toContain(w.a.customer.id);
      expect(logs).toEqual([{ outcome: "received", type: "customer.subscription.updated" }]);
    });

    it("schedules processing after the acknowledgement", async () => {
      const e = signed("customer.subscription.updated", w.a.customer.id);
      const schedule = vi.fn();
      await handleWebhookRequest(e.raw, e.sig, { provider: fake, schedule });
      expect(schedule).toHaveBeenCalledTimes(1);
    });
  });

  describe("route", () => {
    const post = (raw: string, sig: string | null) =>
      billingWebhook.handler(
        new Request("http://localhost:3000/api/webhooks/billing", {
          method: "POST",
          body: raw,
          headers: sig ? { "stripe-signature": sig } : {},
        }),
      );

    it("reads the raw body: 200 for a valid event, 400 for a re-serialized one", async () => {
      const e = signed("customer.subscription.updated", w.a.customer.id);
      expect((await post(e.raw, e.sig)).status).toBe(200);
      const reordered = JSON.stringify(JSON.parse(e.raw), null, 2);
      expect((await post(reordered, e.sig)).status).toBe(400);
      expect((await post(e.raw, null)).status).toBe(400);
    });

    it("runs the same pipeline end to end through the default scheduler", async () => {
      // No injected scheduler: the route's drain starts in the background and updates the state.
      setBillingProvider(createFakeProvider({ db: getDb(), secret: secret(), now }));
      const e = signed("customer.subscription.updated", w.a.customer.id);
      expect((await post(e.raw, e.sig)).status).toBe(200);
      await settleBackground();
      const ev = (
        await w.db.owner.db.execute(sql`select status from webhook_events where id = ${e.id}`)
      ).rows[0] as { status: string };
      expect(ev.status).toBe("processed");
    });
  });

  describe("processor (ADR-017)", () => {
    it("syncs the subscription from provider state and writes one audit row", async () => {
      const ev = buildEvent(
        "customer.subscription.created",
        subscriptionObject({
          id: subA,
          customerId: w.a.customer.id,
          status: "canceled", // the payload lies; only the re-fetch counts
          cancelAtPeriodEnd: true,
          currentPeriodEnd: null,
          created: 0,
        }),
        clock,
      );
      const raw = JSON.stringify(ev);
      const auditBefore = (await counts(w.a.id)).audit;
      await handleWebhookRequest(raw, signPayload(raw, secret(), Date.now()), {
        provider: fake,
        schedule: noSchedule,
      });
      const run = await drainBillingJobs(fake);
      expect(run).toEqual({ claimed: 1, done: 1, failed: 0 });

      expect(await subscriptionOf(w.a.id)).toMatchObject({
        subscription_id: subA,
        status: "active",
        plan: "pro",
        cancel_at_period_end: false,
        last_event_id: ev.id,
      });
      expect((await counts(w.a.id)).audit).toBe(auditBefore + 1);
      const audit = (
        await w.db.owner.db.execute(
          sql`select actor_type, actor_id, target_id, summary from audit_events where action = 'billing.synced' and target_id = ${subA}`,
        )
      ).rows[0] as {
        actor_type: string;
        actor_id: string | null;
        target_id: string;
        summary: { to: { plan: string } };
      };
      expect(audit).toMatchObject({ actor_type: "system", actor_id: null });
      expect(audit.summary.to.plan).toBe("pro");
      const eventRow = (
        await w.db.owner.db.execute(
          sql`select status, processed_at from webhook_events where id = ${ev.id}`,
        )
      ).rows[0] as { status: string; processed_at: string | null };
      expect(eventRow.status).toBe("processed");
      expect(eventRow.processed_at).not.toBeNull();
      const job = (
        await w.db.owner.db.execute(sql`select status from jobs where ref_id = ${ev.id}`)
      ).rows[0] as { status: string };
      expect(job.status).toBe("done");
    });

    it("writes no audit row and no change when the state is the same", async () => {
      const withSub = (id: string) => {
        const ev = buildEvent(
          "customer.subscription.updated",
          subscriptionObject({
            id: subA,
            customerId: w.a.customer.id,
            status: "active",
            cancelAtPeriodEnd: false,
            currentPeriodEnd: null,
            created: 0,
          }),
          clock,
        );
        ev.id = id;
        const raw = JSON.stringify(ev);
        return { raw, sig: signPayload(raw, secret(), Date.now()) };
      };
      const first = withSub("evt_same_1");
      const second = withSub("evt_same_2");
      const auditBefore = (await counts(w.a.id)).audit;
      for (const e of [first, second]) {
        await handleWebhookRequest(e.raw, e.sig, { provider: fake, schedule: noSchedule });
        await drainBillingJobs(fake);
      }
      expect((await counts(w.a.id)).audit).toBe(auditBefore + 1);
      expect((await subscriptionOf(w.a.id))?.last_event_id).toBe("evt_same_1");
      const both = await scalar(
        sql`select count(*)::int as n from webhook_events where id in ('evt_same_1','evt_same_2') and status = 'processed'`,
      );
      expect(both).toBe(2);
    });

    it("an event for organization a's customer never changes organization b", async () => {
      const bBefore = {
        sub: await subscriptionOf(w.b.id),
        counts: await counts(w.b.id),
      };
      // Provider objects of b's customer exist too; a's event may not touch them.
      const store = new FakeStore(getDb());
      const subB = `sub_b_${randomBytes(5).toString("hex")}`;
      await store.put("subscription", subB, {
        id: subB,
        customerId: w.b.customer.id,
        status: "active",
        cancelAtPeriodEnd: false,
        currentPeriodEnd: null,
        created: Date.now(),
      } satisfies FakeSubscription);
      // a's customer, but the payload names b's subscription.
      const ev = buildEvent(
        "customer.subscription.updated",
        subscriptionObject({
          id: subB,
          customerId: w.a.customer.id,
          status: "active",
          cancelAtPeriodEnd: false,
          currentPeriodEnd: null,
          created: 0,
        }),
        clock,
      );
      const raw = JSON.stringify(ev);
      await handleWebhookRequest(raw, signPayload(raw, secret(), Date.now()), {
        provider: fake,
        schedule: noSchedule,
      });
      await drainBillingJobs(fake);
      expect(await subscriptionOf(w.b.id)).toEqual(bBefore.sub);
      expect(await counts(w.b.id)).toEqual(bBefore.counts);
      // a's row did not adopt b's subscription either.
      expect((await subscriptionOf(w.a.id))?.subscription_id).toBeNull();
    });

    it("ends in the same state for different delivery orders", async () => {
      const outcomes = new Set<string>();
      for (let run = 0; run < 6; run++) {
        await w.reset();
        await w.db.owner.db.execute(sql`delete from jobs`);
        const store = new FakeStore(getDb());
        const sinkless = createFakeProvider({ db: getDb(), secret: secret(), now });
        await store.put("subscription", subA, {
          id: subA,
          customerId: w.a.customer.id,
          status: "active",
          cancelAtPeriodEnd: false,
          currentPeriodEnd: Date.now() + 86_400_000,
          created: Date.now() - 1_000_000,
        } satisfies FakeSubscription);
        const failure = await sinkless.failPayment(subA);
        const recovery = await sinkless.recoverPayment(subA);
        await sinkless.cancelSubscription(subA);
        const events = [...failure.events, ...recovery.events];
        // Deterministic shuffles, rotated and reversed.
        const order = run % 2 ? [...events].reverse() : [...events];
        order.push(...order.splice(0, run % events.length));
        for (const ev of order) {
          const raw = JSON.stringify(ev);
          await handleWebhookRequest(raw, signPayload(raw, secret(), Date.now()), {
            provider: sinkless,
            schedule: noSchedule,
          });
          await drainBillingJobs(sinkless);
        }
        const s = await subscriptionOf(w.a.id);
        outcomes.add(`${s?.subscription_id}|${s?.status}|${s?.plan}|${s?.cancel_at_period_end}`);
      }
      expect(outcomes.size).toBe(1);
      expect([...outcomes][0]).toBe(`${subA}|active|pro|true`);
    }, 60_000);

    /** Plan the provider implies for a customer: its live fake subscription, or free. */
    const clearLiveSubscriptions = (customerId: string) =>
      w.db.owner.db.execute(
        sql`delete from fake_billing_objects where kind = 'subscription' and data->>'customerId' = ${customerId}`,
      );

    const providerPlan = async (customerId: string) => {
      const all = await new FakeStore(getDb()).listByKind<FakeSubscription>("subscription");
      const live = all.filter((s) => s.customerId === customerId && s.status !== "canceled");
      expect(live.length).toBeLessThanOrEqual(1);
      return live[0] ? planFromSubscription(live[0].status) : "free";
    };

    it("every fake sequence reaches a plan that matches the provider", async () => {
      // Organization b's customer starts with no live subscription.
      const customerId = w.b.customer.id;
      await clearLiveSubscriptions(customerId);
      expect(await providerPlan(customerId)).toBe("free");
      const order = ["upgrade", ...FAKE_SEQUENCE_NAMES.filter((n) => n !== "upgrade")] as const;
      for (const name of order) {
        const out = await fake.replaySequence(name, { customerId });
        expect(out.deliveries.every((d) => d.status === 200)).toBe(true);
        await drainBillingJobs(fake);
        expect((await subscriptionOf(w.b.id))?.plan).toBe(await providerPlan(customerId));
      }
      // Cancellation ran last: nothing live remains, so the organization is free again.
      expect((await subscriptionOf(w.b.id))?.plan).toBe("free");
    }, 60_000);

    it("matches the provider for shuffled delivery orders of a whole lifecycle", async () => {
      for (let run = 0; run < 4; run++) {
        await w.reset();
        await w.db.owner.db.execute(sql`delete from jobs`);
        const customerId = w.b.customer.id;
        await clearLiveSubscriptions(customerId);
        const sinkless = createFakeProvider({ db: getDb(), secret: secret(), now });
        const events = [];
        for (const name of ["upgrade", "payment_failure_recovery", "cancellation"] as const) {
          events.push(...(await sinkless.replaySequence(name, { customerId })).events);
        }
        const order = run % 2 ? [...events].reverse() : [...events];
        order.push(...order.splice(0, run));
        for (const ev of order) {
          const raw = JSON.stringify(ev);
          await handleWebhookRequest(raw, signPayload(raw, secret(), Date.now()), {
            provider: sinkless,
            schedule: noSchedule,
          });
          await drainBillingJobs(sinkless);
          expect((await subscriptionOf(w.b.id))?.plan).toBeDefined();
        }
        expect((await subscriptionOf(w.b.id))?.plan).toBe(await providerPlan(customerId));
      }
    }, 60_000);
  });

  describe("failure, retry and the runner", () => {
    const failing = (): FakeBillingProvider => {
      const p = createFakeProvider({ db: getDb(), secret: secret(), now });
      p.retrieveSubscription = async () => {
        throw new Error("provider down");
      };
      return p;
    };

    const persist = async () => {
      const ev = buildEvent(
        "customer.subscription.updated",
        subscriptionObject({
          id: subA,
          customerId: w.a.customer.id,
          status: "active",
          cancelAtPeriodEnd: false,
          currentPeriodEnd: null,
          created: 0,
        }),
        clock,
      );
      const raw = JSON.stringify(ev);
      await handleWebhookRequest(raw, signPayload(raw, secret(), Date.now()), {
        provider: fake,
        schedule: noSchedule,
      });
      return ev.id;
    };

    it("rolls back, records attempts and the last error, then retries with backoff", async () => {
      const id = await persist();
      const auditBefore = (await counts(w.a.id)).audit;
      let at = new Date();
      const first = await drainBillingJobs(failing(), () => at);
      expect(first).toEqual({ claimed: 1, done: 0, failed: 1 });
      expect(await subscriptionOf(w.a.id)).toMatchObject({ subscription_id: null });
      expect((await counts(w.a.id)).audit).toBe(auditBefore);
      const ev = (
        await w.db.owner.db.execute(
          sql`select status, attempts, last_error from webhook_events where id = ${id}`,
        )
      ).rows[0] as { status: string; attempts: number; last_error: string };
      // Retries remain: the row stays `received` (the status check has no "retrying").
      expect(ev).toMatchObject({ status: "received", attempts: 1 });
      expect(ev.last_error).toContain("provider down");

      // Not due yet: nothing is claimed.
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 0, done: 0, failed: 0 });
      // After the first backoff it runs again and succeeds.
      at = new Date(at.getTime() + BACKOFF_MS[0] + 1_000);
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 1, done: 1, failed: 0 });
      expect((await subscriptionOf(w.a.id))?.subscription_id).toBe(subA);
      const after = (
        await w.db.owner.db.execute(
          sql`select status, last_error from webhook_events where id = ${id}`,
        )
      ).rows[0] as { status: string; last_error: string | null };
      expect(after).toMatchObject({ status: "processed", last_error: null });
    });

    it("gives up after 5 attempts", async () => {
      const id = await persist();
      let at = new Date();
      for (let i = 0; i < 5; i++) {
        await drainBillingJobs(failing(), () => at);
        at = new Date(at.getTime() + 2 * 3_600_000);
      }
      const job = (
        await w.db.owner.db.execute(sql`select status, attempts from jobs where ref_id = ${id}`)
      ).rows[0] as { status: string; attempts: number };
      expect(job).toEqual({ status: "failed", attempts: 5 });
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 0, done: 0, failed: 0 });
      const ev = (
        await w.db.owner.db.execute(
          sql`select status, attempts from webhook_events where id = ${id}`,
        )
      ).rows[0] as { status: string; attempts: number };
      expect(ev).toEqual({ status: "failed", attempts: 5 });
    });

    /** Persists one event and lets every attempt fail; returns the event and a time after them all. */
    const exhaust = async () => {
      const e = signed("customer.subscription.updated", w.a.customer.id);
      const body = JSON.parse(e.raw) as { data: { object: { id: string } } };
      body.data.object.id = subA;
      const raw = JSON.stringify(body);
      const deliver = () =>
        handleWebhookRequest(raw, signPayload(raw, secret(), Date.now()), {
          provider: fake,
          schedule: noSchedule,
        });
      await deliver();
      let at = new Date();
      for (let i = 0; i < 5; i++) {
        await drainBillingJobs(failing(), () => at);
        at = new Date(at.getTime() + 2 * 3_600_000);
      }
      return { id: e.id, deliver, at };
    };
    const statusOf = async (id: string) =>
      (
        await w.db.owner.db.execute(
          sql`select e.status as event, j.status as job, j.attempts from webhook_events e join jobs j on j.ref_id = e.id where e.id = ${id}`,
        )
      ).rows[0];

    it("a new delivery of an event that ran out of attempts processes it", async () => {
      const { id, deliver, at } = await exhaust();
      expect(await statusOf(id)).toEqual({ event: "failed", job: "failed", attempts: 5 });
      expect(await deliver()).toMatchObject({ status: 200, outcome: "duplicate" });
      expect(await statusOf(id)).toEqual({ event: "received", job: "queued", attempts: 0 });
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 1, done: 1, failed: 0 });
      expect(await statusOf(id)).toMatchObject({ event: "processed", job: "done" });
      expect(await subscriptionOf(w.a.id)).toMatchObject({ subscription_id: subA, plan: "pro" });
    });

    it("a repeat delivery does not requeue a job that is done or still retrying", async () => {
      const { id, deliver, at } = await exhaust();
      await deliver();
      await drainBillingJobs(failing(), () => at);
      const retrying = await statusOf(id);
      expect(retrying).toEqual({ event: "received", job: "queued", attempts: 1 });
      await deliver();
      expect(await statusOf(id)).toEqual(retrying);
      await drainBillingJobs(fake, () => new Date(at.getTime() + 3_600_000));
      await deliver();
      expect(await statusOf(id)).toMatchObject({ event: "processed", job: "done" });
    });

    it("a stale lock reclaimed at max attempts fails the job and the event row", async () => {
      const id = await persist();
      const at = new Date();
      await w.db.owner.db.execute(
        sql`update jobs set status = 'running', attempts = max_attempts, locked_at = ${new Date(at.getTime() - 121_000).toISOString()}::timestamptz where ref_id = ${id}`,
      );
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 0, done: 0, failed: 0 });
      const job = (await w.db.owner.db.execute(sql`select status from jobs where ref_id = ${id}`))
        .rows[0] as { status: string };
      expect(job.status).toBe("failed");
      const ev = (
        await w.db.owner.db.execute(
          sql`select status, attempts, last_error from webhook_events where id = ${id}`,
        )
      ).rows[0] as { status: string; attempts: number; last_error: string };
      expect(ev).toMatchObject({
        status: "failed",
        attempts: 5,
        last_error: expect.stringContaining("lock expired"),
      });
    });

    it("claimDueJobs with no kinds returns nothing without querying", async () => {
      expect(await claimDueJobs([], new Date(), 10)).toEqual([]);
    });

    it("reclaims locks older than 2 minutes and leaves fresh ones alone", async () => {
      const id = await persist();
      const at = new Date();
      await w.db.owner.db.execute(
        sql`update jobs set status = 'running', attempts = 1, locked_at = ${new Date(at.getTime() - 60_000).toISOString()}::timestamptz where ref_id = ${id}`,
      );
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 0, done: 0, failed: 0 });
      await w.db.owner.db.execute(
        sql`update jobs set locked_at = ${new Date(at.getTime() - 121_000).toISOString()}::timestamptz where ref_id = ${id}`,
      );
      expect(await drainBillingJobs(fake, () => at)).toEqual({ claimed: 1, done: 1, failed: 0 });
    });

    it("claims each job once across concurrent runners (SKIP LOCKED)", async () => {
      const ids = [await persist()];
      for (let i = 0; i < 7; i++) {
        const e = signed("customer.subscription.updated", w.a.customer.id);
        await handleWebhookRequest(e.raw, e.sig, { provider: fake, schedule: noSchedule });
        ids.push(e.id);
      }
      const seen: string[] = [];
      const handler = {
        run: async (job: { refId: string }) => {
          seen.push(job.refId);
          await new Promise((r) => setTimeout(r, 20));
          await getDb().execute(sql`update jobs set status = 'done' where ref_id = ${job.refId}`);
        },
        onFailure: async () => undefined,
      };
      await Promise.all(
        [1, 2, 3].map(() => runDueJobs({ "billing.webhook": handler as never }, { batch: 3 })),
      );
      expect([...seen].sort()).toEqual([...ids].sort());
    });
  });

  it("keeps the tenant policy on webhook_events for the app role", async () => {
    const rows = await getDb().execute(sql`select count(*)::int as n from webhook_events`);
    expect(Number((rows.rows[0] as { n: number }).n)).toBe(0); // no tenant set: RLS hides all rows
  });
});

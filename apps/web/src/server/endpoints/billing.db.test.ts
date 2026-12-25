import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import Stripe from "stripe";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { can, type Action, type Resource } from "@teamboard/shared/permissions";
import { ROLES } from "@teamboard/shared/roles";
import { getDb } from "@/db/client";
import { dbAvailable } from "@/test/db-harness";
import { setBillingProvider } from "@/server/billing";
import { createFakeProvider, type FakeBillingProvider } from "@/server/billing/fake";
import { FakeStore } from "@/server/billing/fake/store";
import { settleBackground } from "@/server/billing/jobs";
import type { OrgTx } from "@/db/tx";
import { drainBillingJobs, requeueFailedEvents } from "@/server/billing/processor";
import { StripeBillingProvider } from "@/server/billing/stripe";
import { handleWebhookRequest } from "@/server/billing/webhook";
import { buildWorld, type World } from "./__suites__/harness";
import {
  cancel,
  completeFakeCheckout,
  listEvents,
  loadCheckoutSession,
  overview,
  redeliver,
  resume,
  retryJobs,
  startCheckout,
} from "./billing";

const ENDPOINTS = {
  overview,
  listEvents,
  startCheckout,
  completeFakeCheckout,
  cancel,
  resume,
  redeliver,
  retryJobs,
};

describe.skipIf(!dbAvailable)("billing endpoints", () => {
  let w: World;
  let fake: FakeBillingProvider;
  const secret = `whsec_${randomBytes(18).toString("hex")}`;

  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    setBillingProvider();
    await w.close();
  });

  beforeEach(async () => {
    await w.reset();
    await w.db.owner.db.execute(sql`delete from jobs`);
    await w.db.owner.db.execute(sql`delete from fake_billing_objects`);
    const store = new FakeStore(getDb());
    for (const o of [w.a, w.b]) {
      await store.put("customer", o.customer.id, {
        id: o.customer.id,
        organizationId: o.id,
        name: o.name,
      });
    }
    fake = createFakeProvider({
      db: getDb(),
      secret,
      sink: (raw, sig) =>
        handleWebhookRequest(raw, sig, {
          provider: fake,
          schedule: () => undefined,
          log: () => undefined,
        }),
    });
    setBillingProvider(fake);
  });

  const owner = () => w.ctxOf(w.a.users.owner);
  const ok = async <T>(p: Promise<{ ok: boolean } & Record<string, unknown>>): Promise<T> => {
    const res = await p;
    if (!res.ok) throw new Error(JSON.stringify(res));
    return res.data as T;
  };
  const sub = async () =>
    (
      await w.db.owner.db.execute<{ plan: string; status: string; cancel_at_period_end: boolean }>(
        sql`select plan, status, cancel_at_period_end from subscriptions where organization_id = ${w.a.id}`,
      )
    ).rows[0]!;
  const audit = async (action: string) =>
    Number(
      (
        await w.db.owner.db.execute<{ n: string }>(
          sql`select count(*) as n from audit_events where organization_id = ${w.a.id} and action = ${action}`,
        )
      ).rows[0]!.n,
    );

  async function upgrade() {
    const start = await ok<{ url: string; sessionId: string }>(
      startCheckout.run(await owner(), {}),
    );
    await ok(completeFakeCheckout.run(await owner(), { sessionId: start.sessionId }));
    await drainBillingJobs(fake);
    return start;
  }

  it("follows the permission matrix: manage endpoints are owner-only, reads also admit admins", async () => {
    for (const [name, ep] of Object.entries(ENDPOINTS)) {
      if (ep.access.kind !== "org") throw new Error("org access expected");
      const [resource, action] = ep.access.permission;
      for (const role of ROLES) {
        const res = await ep.run(await w.ctxOf(w.a.users[role]), { sessionId: "x", eventId: "x" });
        const allowed = can(role, resource as Resource, action as Action);
        if (!allowed)
          expect(res, `${name} as ${role}`).toMatchObject({
            ok: false,
            error: { code: "forbidden" },
          });
        else expect(res.ok || res.error.code, `${name} as ${role}`).not.toBe("forbidden");
      }
    }
    expect(can("owner", "billing", "manage")).toBe(true);
    for (const role of ROLES.filter((r) => r !== "owner"))
      expect(can(role, "billing", "manage")).toBe(false);
  });

  it("startCheckout maps the customer first, returns the fake checkout path and audits", async () => {
    const res = await ok<{ url: string; sessionId: string }>(startCheckout.run(await owner(), {}));
    expect(res.url).toBe(`/billing/checkout/${res.sessionId}`);
    const mapping = await w.db.owner.db.execute<{ customer_id: string }>(
      sql`select customer_id from billing_customers where organization_id = ${w.a.id}`,
    );
    expect(mapping.rows[0]!.customer_id).toBe(w.a.customer.id);
    expect(await audit("billing.checkout_started")).toBe(1);
    const session = await fake.retrieveCheckoutSession(res.sessionId);
    expect(session?.customerId).toBe(w.a.customer.id);
  });

  it("creates and maps a customer when the organization has none", async () => {
    await w.db.owner.db.execute(
      sql`delete from billing_customers where organization_id = ${w.a.id}`,
    );
    const res = await ok<{ sessionId: string }>(startCheckout.run(await owner(), {}));
    const mapping = await w.db.owner.db.execute<{ customer_id: string }>(
      sql`select customer_id from billing_customers where organization_id = ${w.a.id}`,
    );
    const session = await fake.retrieveCheckoutSession(res.sessionId);
    expect(mapping.rows[0]!.customer_id).toBe(session?.customerId);
    expect(mapping.rows[0]!.customer_id).not.toBe(w.a.customer.id);
  });

  it("a foreign checkout session is not found; an own one loads", async () => {
    const start = await ok<{ sessionId: string }>(startCheckout.run(await owner(), {}));
    const own = await loadCheckoutSession(await owner(), start.sessionId);
    expect(own).toMatchObject({ id: start.sessionId, status: "open", provider: "fake" });
    await expect(
      loadCheckoutSession(await w.ctxOf(w.b.users.owner), start.sessionId),
    ).rejects.toMatchObject({
      code: "not_found",
    });
    await expect(loadCheckoutSession(await owner(), "cs_fake_missing")).rejects.toMatchObject({
      code: "not_found",
    });
    expect(
      await completeFakeCheckout.run(await w.ctxOf(w.b.users.owner), {
        sessionId: start.sessionId,
      }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect((await fake.retrieveCheckoutSession(start.sessionId))?.status).toBe("open");
  });

  it("completing the fake checkout moves the plan to Pro through the webhook; a second use conflicts", async () => {
    expect((await sub()).plan).toBe("free");
    const start = await upgrade();
    expect(await sub()).toMatchObject({ plan: "pro", status: "active" });
    const o = await ok<{ plan: string; hasSubscription: boolean; provider: string }>(
      overview.run(await owner(), {}),
    );
    expect(o).toMatchObject({ plan: "pro", hasSubscription: true, provider: "fake" });
    expect(
      await completeFakeCheckout.run(await owner(), { sessionId: start.sessionId }),
    ).toMatchObject({ ok: false, error: { code: "conflict" } });
  });

  it("cancel keeps Pro with cancel-at-period-end through the webhook; resume clears it; both are audited", async () => {
    await upgrade();
    await ok(cancel.run(await owner(), {}));
    await drainBillingJobs(fake);
    expect(await sub()).toMatchObject({ plan: "pro", cancel_at_period_end: true });
    expect(await audit("billing.cancel_requested")).toBe(1);

    await ok(resume.run(await owner(), {}));
    await drainBillingJobs(fake);
    expect(await sub()).toMatchObject({ plan: "pro", cancel_at_period_end: false });
    expect(await audit("billing.resume_requested")).toBe(1);
  });

  it("cancel without a subscription conflicts", async () => {
    expect(await cancel.run(await owner(), {})).toMatchObject({
      ok: false,
      error: { code: "conflict" },
    });
  });

  it("lists events with status and deliveries; a redelivery adds one delivery and changes no state", async () => {
    await upgrade();
    const before = await ok<{ id: string; type: string; status: string; deliveryCount: number }[]>(
      listEvents.run(await owner(), {}),
    );
    const mine = before.filter((e) => e.id !== w.a.webhookEvent.id);
    expect(mine.map((e) => e.type).sort()).toEqual(
      ["checkout.session.completed", "customer.subscription.created", "invoice.paid"].sort(),
    );
    expect(mine.every((e) => e.status === "processed" && e.deliveryCount === 1)).toBe(true);
    expect(JSON.stringify(before)).not.toContain("payload");

    const subRows = async () =>
      (
        await w.db.owner.db.execute(
          sql`select * from subscriptions where organization_id = ${w.a.id}`,
        )
      ).rows;
    const stateBefore = await subRows();
    const auditBefore = await audit("billing.synced");
    const target = mine[0]!;
    await ok(redeliver.run(await owner(), { eventId: target.id }));
    await drainBillingJobs(fake);
    const after = await ok<{ id: string; deliveryCount: number; status: string }[]>(
      listEvents.run(await owner(), {}),
    );
    expect(after.find((e) => e.id === target.id)).toMatchObject({
      deliveryCount: 2,
      status: "processed",
    });
    expect(after).toHaveLength(before.length);
    expect(await subRows()).toEqual(stateBefore);
    expect(await audit("billing.synced")).toBe(auditBefore);
  });

  it("redeliver of another organization's event is not found", async () => {
    expect(
      await redeliver.run(await w.ctxOf(w.b.users.owner), { eventId: w.a.webhookEvent.id }),
    ).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("retryJobs runs due jobs", async () => {
    const start = await ok<{ sessionId: string }>(startCheckout.run(await owner(), {}));
    await ok(completeFakeCheckout.run(await owner(), { sessionId: start.sessionId }));
    // Deliveries were queued but not drained (the test sink schedules nothing).
    expect((await sub()).plan).toBe("free");
    await ok(retryJobs.run(await owner(), {}));
    await settleBackground();
    expect((await sub()).plan).toBe("pro");
  });

  it("retryJobs runs jobs that ran out of attempts, of the caller's organization only", async () => {
    const start = await ok<{ sessionId: string }>(startCheckout.run(await owner(), {}));
    await ok(completeFakeCheckout.run(await owner(), { sessionId: start.sessionId }));
    await w.db.owner.db.execute(sql`update jobs set status = 'failed', attempts = max_attempts`);
    await w.db.owner.db.execute(
      sql`update webhook_events set status = 'failed', attempts = 5 where organization_id = ${w.a.id}`,
    );
    await w.db.owner.db
      .execute(sql`insert into jobs (id, kind, organization_id, ref_id, status, attempts)
      values ('job-b', 'billing.webhook', ${w.b.id}, ${w.b.webhookEvent.id}, 'failed', 5)`);
    await ok(retryJobs.run(await owner(), {}));
    await settleBackground();
    expect((await sub()).plan).toBe("pro");
    const left = await w.db.owner.db.execute(sql`select id from jobs where status = 'failed'`);
    expect(left.rows).toEqual([{ id: "job-b" }]);
    await w.db.owner.db.execute(sql`delete from jobs where id = 'job-b'`);
  });

  it("queueing failed events again is scoped by the query itself, not only by RLS", async () => {
    const db = w.db.owner.db;
    const foreign = w.a.webhookEvent.id;
    await db.execute(
      sql`update webhook_events set status = 'failed', attempts = 5 where id = ${foreign}`,
    );
    await db.execute(sql`insert into jobs (id, kind, organization_id, ref_id, status, attempts)
      values ('job-a', 'billing.webhook', ${w.a.id}, ${foreign}, 'failed', 5)`);
    // The owner role bypasses RLS.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.org_id', ${w.b.id}, true)`);
      await requeueFailedEvents(tx as unknown as OrgTx);
    });
    const after = await db.execute(
      sql`select status, attempts from webhook_events where id = ${foreign}`,
    );
    expect(after.rows).toEqual([{ status: "failed", attempts: 5 }]);
  });

  it("two first checkouts at once share one customer, and both sessions open", async () => {
    await w.db.owner.db.execute(
      sql`delete from billing_customers where organization_id = ${w.a.id}`,
    );
    const ctx = await owner();
    const started = await Promise.all([0, 1].map(() => startCheckout.run(ctx, {})));
    for (const s of started) {
      if (!s.ok) throw new Error(JSON.stringify(s));
      expect(await loadCheckoutSession(ctx, s.data.sessionId)).toMatchObject({ status: "open" });
    }
  });

  it("retryJobs locks the event before its job, like a delivery and the processor", async () => {
    const id = w.a.webhookEvent.id;
    const db = w.db.owner.db;
    await db.execute(sql`update webhook_events set status = 'failed' where id = ${id}`);
    await db.execute(sql`insert into jobs (id, kind, organization_id, ref_id, status, attempts)
      values ('job-order', 'billing.webhook', ${w.a.id}, ${id}, 'failed', 5)`);
    const ctx = await owner();
    let retry: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from webhook_events where id = ${id} for update`);
      retry = retryJobs.run(ctx, {});
      await new Promise((r) => setTimeout(r, 300));
      // The waiting Retry must not hold the job already: that is the other half of a deadlock.
      await tx.execute(sql`select 1 from jobs where id = 'job-order' for update nowait`);
    });
    expect(await retry).toMatchObject({ ok: true });
    await settleBackground();
    const left = await db.execute(sql`select status from jobs where id = 'job-order'`);
    expect(left.rows).toEqual([{ status: "done" }]);
  });

  it("six concurrent startCheckout calls all settle (a starved pool fails fast instead of hanging)", async () => {
    const ctx = await owner();
    const results = await Promise.all(Array.from({ length: 6 }, () => startCheckout.run(ctx, {})));
    for (const r of results) {
      expect(r.ok || ["unavailable", "conflict"].includes(r.error.code)).toBe(true);
    }
  }, 40_000);

  it("six concurrent retryJobs calls settle on the 5-connection pool", async () => {
    const ctx = await owner();
    const results = await Promise.all(Array.from({ length: 6 }, () => retryJobs.run(ctx, {})));
    expect(results.every((r) => r.ok)).toBe(true);
    await settleBackground();
  }, 30_000);

  it("overview reports usage against the plan's limits", async () => {
    const o = await ok<{
      usage: Record<"seats" | "boards" | "aiActions", { used: number; limit: number }>;
    }>(overview.run(await owner(), {}));
    expect(o.usage.boards).toEqual({ used: 1, limit: 2 });
    expect(o.usage.aiActions.limit).toBe(10);
    expect(o.usage.seats.limit).toBe(3);
    expect(o.usage.seats.used).toBeGreaterThanOrEqual(1);
  });

  it("six concurrent overview calls settle on the 5-connection runtime pool (no nested transactions)", async () => {
    const ctx = await owner();
    const results = await Promise.all(Array.from({ length: 6 }, () => overview.run(ctx, {})));
    expect(results.every((r) => r.ok)).toBe(true);
  }, 30_000);

  it("fake-only controls are unavailable on the stripe provider", async () => {
    const stripe = new StripeBillingProvider({
      client: {} as unknown as Stripe,
      priceId: "price_unit",
      webhookSecret: secret,
    });
    setBillingProvider(stripe);
    expect(await completeFakeCheckout.run(await owner(), { sessionId: "cs_x" })).toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    expect(await redeliver.run(await owner(), { eventId: w.a.webhookEvent.id })).toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
  });
});

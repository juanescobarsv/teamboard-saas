import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbAvailable } from "@/test/db-harness";
import { buildEvent, invoiceObject, subscriptionObject } from "../fake/events";
import type { FakeSubscription } from "../fake/store";
import { settleBackground } from "../jobs";
import { signPayload } from "../signing";
import { createSuite, eventIdOf, inList, percentile, type Suite } from "./support";

/**
 * T30 criterion 5: acknowledge latency over 100 signed deliveries. Targets: p95 at most 200 ms,
 * and at most 600 ms as the CI bound in docs/plan.md. The assertion here is the looser 1.5 s the
 * handoff requires of wall-clock asserts (shared CI runners are noisy); the measured numbers are
 * printed on every run, and the run's p95 is what gets reported against the 200 ms target.
 */
describe.skipIf(!dbAvailable)("webhook acknowledge latency", () => {
  const DELIVERIES = 100;
  const ASSERT_BOUND_MS = 1_500;
  let s: Suite;

  beforeAll(async () => {
    s = await createSuite();
  }, 120_000);
  afterAll(() => s.close());
  beforeEach(() => s.reset());
  afterEach(() => settleBackground());

  /** 100 distinct, signed, ready-to-send events for organization b's customer. */
  async function prepare() {
    const customerId = s.w.b.customer.id;
    const sub: FakeSubscription = {
      id: `sub_lat_${randomBytes(6).toString("hex")}`,
      customerId,
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: Date.now() + 86_400_000,
      created: Date.now() - 1_000_000,
    };
    await s.store.put("subscription", sub.id, sub);
    const makers = [
      () => buildEvent("customer.subscription.updated", subscriptionObject(sub), Date.now()),
      () => buildEvent("customer.subscription.created", subscriptionObject(sub), Date.now()),
      () => buildEvent("invoice.paid", invoiceObject(sub, true), Date.now()),
      () => buildEvent("invoice.payment_failed", invoiceObject(sub, false), Date.now()),
    ];
    return Array.from({ length: DELIVERIES }, (_, i) => {
      const raw = JSON.stringify(makers[i % makers.length]!());
      return { raw, sig: signPayload(raw, s.secret(), Date.now()) };
    });
  }

  const summarize = (label: string, ms: number[]) => {
    const stats = {
      label,
      n: ms.length,
      p50_ms: Math.round(percentile(ms, 50) * 10) / 10,
      p95_ms: Math.round(percentile(ms, 95) * 10) / 10,
      max_ms: Math.round(Math.max(...ms) * 10) / 10,
      target_p95_ms: 200,
      ci_bound_p95_ms: 600,
    };
    // One line for the PR and the build log; not an assertion.
    console.info(`webhook-ack-latency ${JSON.stringify(stats)}`);
    return stats;
  };

  it("acknowledges 100 signed deliveries through the route, processing after the response", async () => {
    s.install(s.plainFake());
    const batch = await prepare();
    const ms: number[] = [];
    for (const d of batch) {
      const t0 = performance.now();
      const res = await s.post(d.raw, d.sig);
      ms.push(performance.now() - t0);
      expect(res.status).toBe(200);
    }
    const stats = summarize("route, default scheduler", ms);
    expect(stats.p95_ms).toBeLessThan(ASSERT_BOUND_MS);

    // Every delivery was persisted and, once the background drains finish, processed.
    await settleBackground();
    const ids = batch.map((d) => eventIdOf(d.raw));
    const stored = await s.rows<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from webhook_events where id in (${inList(ids)}) group by status`,
    );
    expect(stored).toEqual([{ status: "processed", n: DELIVERIES }]);
  }, 120_000);

  it("measures the acknowledge path alone (persist and 200, no processing)", async () => {
    const fake = s.plainFake();
    s.install(fake);
    const batch = await prepare();
    const ms: number[] = [];
    for (const d of batch) {
      const t0 = performance.now();
      const res = await s.deliver(d.raw, d.sig, fake);
      ms.push(performance.now() - t0);
      expect(res.outcome).toBe("received");
    }
    const stats = summarize("direct call, no processing", ms);
    expect(stats.p95_ms).toBeLessThan(ASSERT_BOUND_MS);
    // Nothing was processed: the acknowledgement does not wait for, or do, the work.
    expect(
      await s.scalar(
        sql`select count(*)::int as n from webhook_events where status = 'processed' and id in (${inList(batch.map((d) => eventIdOf(d.raw)))})`,
      ),
    ).toBe(0);
  }, 120_000);

  it("does not wait for a slow processor: the response is sent before the scheduled task finishes", async () => {
    const fake = s.plainFake();
    const batch = await prepare();
    let started = false;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const res = await s.deliver(batch[0]!.raw, batch[0]!.sig, fake, {
      schedule: (task) => {
        started = true;
        void gate.then(task);
      },
    });
    expect(res.status).toBe(200);
    expect(started).toBe(true);
    release();
    await settleBackground();
  });
});

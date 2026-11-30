import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dbAvailable } from "@/test/db-harness";
import { drainBillingJobs } from "../processor";
import { signPayload } from "../signing";
import {
  createSuite,
  SEQUENCE_END,
  loadSequence,
  noSchedule,
  seededRandom,
  startSequence,
  type Captured,
  type Suite,
} from "./support";

/**
 * T30 criterion 2: the subscription lifecycle delivered in seeded shuffles ends in the same
 * `subscriptions` row and plan every time, including when the provider has moved on before a late
 * delivery. The processor re-fetches provider state instead of trusting the payload, so the order
 * of deliveries must not matter.
 */
describe.skipIf(!dbAvailable)("webhook ordering", () => {
  const sequence = loadSequence("lifecycle");
  let s: Suite;

  beforeAll(async () => {
    s = await createSuite();
  }, 120_000);
  afterAll(() => s.close());
  beforeEach(() => s.reset());

  type RunReport = {
    seed: number;
    mode: "late" | "interleaved";
    order: string[];
    /** Deliveries made after the provider had already done a later step. */
    lateDeliveries: number;
    drainEach: boolean;
    row: Record<string, unknown>;
  };

  /** One seeded run: the provider advances and events are delivered in an order the seed picks. */
  async function runShuffle(seed: number): Promise<RunReport> {
    await s.reset();
    const rng = seededRandom(seed);
    const mode = seed % 3 === 0 ? "late" : "interleaved";
    const drainEach = seed % 2 === 1;
    const run = startSequence(s, sequence, s.w.b.customer.id);
    const pending: Captured[] = [];
    const order: string[] = [];
    let lateDeliveries = 0;
    const deliverOne = async () => {
      const [event] = pending.splice(Math.floor(rng() * pending.length), 1);
      const e = event!;
      order.push(`${e.step}:${e.type}`);
      if (e.step < run.stepsDone - 1) lateDeliveries += 1;
      const res = await s.deliver(e.raw, signPayload(e.raw, s.secret(), Date.now()), run.fake);
      expect(res.status).toBe(200);
      if (drainEach) await drainBillingJobs(run.fake);
    };

    while (!run.finished || pending.length > 0) {
      const mayAdvance = !run.finished;
      // "late": the provider finishes everything first, so every delivery is a late one.
      const advance = mayAdvance && (mode === "late" || pending.length === 0 || rng() < 0.5);
      if (advance) pending.push(...(await run.advance()));
      else await deliverOne();
    }
    await drainBillingJobs(run.fake);

    const row = (await s.subscriptionRow(s.w.b.id))!;
    return {
      seed,
      mode,
      order,
      lateDeliveries,
      drainEach,
      row: {
        // The provider's subscription ID differs per run; everything else must not.
        subscription:
          row.subscription_id === run.subscriptionId ? "<the subscription>" : row.subscription_id,
        status: row.status,
        plan: row.plan,
        cancelAtPeriodEnd: row.cancel_at_period_end,
        currentPeriodEnd: row.current_period_end
          ? new Date(row.current_period_end).toISOString()
          : null,
      },
    };
  }

  it("pins the provider sequence the shuffles are built from", async () => {
    const run = startSequence(s, sequence, s.w.b.customer.id);
    while (!run.finished) await run.advance();
    expect(run.captured.map((e) => e.type)).toEqual(sequence.events);
    expect(new Set(run.captured.map((e) => e.id)).size).toBe(sequence.events.length);
  });

  it("delivered in order, the lifecycle ends canceled and free", async () => {
    const run = startSequence(s, sequence, s.w.b.customer.id);
    while (!run.finished) {
      for (const e of await run.advance()) {
        await s.deliver(e.raw, signPayload(e.raw, s.secret()), run.fake);
        await drainBillingJobs(run.fake);
      }
    }
    expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({
      subscription_id: run.subscriptionId,
      status: sequence.final.status,
      plan: sequence.final.plan,
      cancel_at_period_end: sequence.final.cancelAtPeriodEnd,
    });
  });

  it(`reaches one final row and plan in ${sequence.shuffles.count} seeded shuffles`, async () => {
    const reports: RunReport[] = [];
    for (let i = 0; i < sequence.shuffles.count; i++) {
      reports.push(await runShuffle(sequence.shuffles.firstSeed + i));
    }

    const expected = {
      subscription: "<the subscription>",
      status: sequence.final.status,
      plan: sequence.final.plan,
      cancelAtPeriodEnd: sequence.final.cancelAtPeriodEnd,
      currentPeriodEnd: new Date(SEQUENCE_END).toISOString(),
    };
    for (const r of reports) {
      expect(r.row, `seed ${r.seed} (${r.mode}): ${r.order.join(" > ")}`).toEqual(expected);
    }
    const finals = new Set(reports.map((r) => JSON.stringify(r.row)));
    expect(finals.size).toBe(1);

    // The shuffles must actually differ, and some must deliver after the provider moved on.
    expect(new Set(reports.map((r) => r.order.join(","))).size).toBeGreaterThanOrEqual(20);
    expect(reports.some((r) => r.lateDeliveries > 0)).toBe(true);
    expect(reports.filter((r) => r.mode === "late").every((r) => r.lateDeliveries > 0)).toBe(true);
    expect(reports.some((r) => r.drainEach)).toBe(true);
    expect(reports.some((r) => !r.drainEach)).toBe(true);
  }, 120_000);

  it("leaves every event processed, one job each, and organization a untouched", async () => {
    const before = await s.subscriptionRow(s.w.a.id);
    const aCounts = await s.w.counts(s.w.a.id);
    const report = await runShuffle(sequence.shuffles.firstSeed + 100);
    expect(report.row).toMatchObject({ status: sequence.final.status });

    const states = await s.rows<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from webhook_events where organization_id = ${s.w.b.id} and id <> ${s.w.b.webhookEvent.id} group by status`,
    );
    expect(states).toEqual([{ status: "processed", n: sequence.events.length }]);
    const jobs = await s.rows<{ status: string; n: number }>(
      sql`select status, count(*)::int as n from jobs group by status`,
    );
    expect(jobs).toEqual([{ status: "done", n: sequence.events.length }]);
    expect(await s.subscriptionRow(s.w.a.id)).toEqual(before);
    expect(await s.w.counts(s.w.a.id)).toEqual(aCounts);
  });

  it("a late delivery of an early event does not undo the provider's final state", async () => {
    const run = startSequence(s, sequence, s.w.b.customer.id);
    const early = await run.advance(); // checkout: three events
    while (!run.finished) await run.advance();
    // Only the last event arrives first, then a checkout event shows up long after.
    const deleted = run.captured.at(-1)!;
    await s.deliver(deleted.raw, signPayload(deleted.raw, s.secret()), run.fake);
    await drainBillingJobs(run.fake);
    const settled = await s.subscriptionRow(s.w.b.id);
    expect(settled).toMatchObject({ status: "canceled", plan: "free" });
    for (const e of early) {
      await s.deliver(e.raw, signPayload(e.raw, s.secret()), run.fake, { schedule: noSchedule });
    }
    await drainBillingJobs(run.fake);
    expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({ status: "canceled", plan: "free" });
  });
});

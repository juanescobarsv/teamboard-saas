import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { HANDLED_EVENT_TYPES } from "@teamboard/shared/billing";
import { dbAvailable } from "@/test/db-harness";
import { BACKOFF_MS, settleBackground } from "../jobs";
import { BILLING_JOB_KIND, drainBillingJobs, processWebhookEvent } from "../processor";
import { signPayload } from "../signing";
import {
  createSuite,
  inList,
  loadSequence,
  startSequence,
  type Captured,
  type Suite,
} from "./support";

/**
 * T30 criteria 1 and 4: every handled event type delivered more than once leaves one job, one
 * processed transition and at most one audit row; parallel deliveries of one event leave one row;
 * and a processor crash after the state write rolls back, so the retry applies the change once.
 */
describe.skipIf(!dbAvailable)("webhook idempotency", () => {
  const sequence = loadSequence("lifecycle");
  let s: Suite;

  beforeAll(async () => {
    s = await createSuite();
  }, 120_000);
  afterAll(() => s.close());
  beforeEach(() => s.reset());
  afterEach(() => settleBackground());

  /** The provider has run `steps` of the sequence; returns its events. */
  async function played(steps: number) {
    const run = startSequence(s, sequence, s.w.b.customer.id);
    for (let i = 0; i < steps; i++) await run.advance();
    return run;
  }

  const eventRow = async (id: string) =>
    (
      await s.rows<{
        status: string;
        delivery_count: number;
        attempts: number;
        processed_at: string | null;
        last_error: string | null;
      }>(
        sql`select status, delivery_count, attempts, processed_at, last_error from webhook_events where id = ${id}`,
      )
    )[0];
  const jobsFor = (id: string) =>
    s.rows<{ status: string; attempts: number }>(
      sql`select status, attempts from jobs where ref_id = ${id}`,
    );
  const auditCount = () =>
    s.scalar(sql`select count(*)::int as n from audit_events where action = 'billing.synced'`);

  const redeliver = (e: Captured, run: Awaited<ReturnType<typeof played>>) =>
    s.deliver(e.raw, signPayload(e.raw, s.secret()), run.fake);

  describe.each(HANDLED_EVENT_TYPES)("%s delivered 3 times", (type) => {
    it("leaves one event row, one job, one processed transition and at most one audit row", async () => {
      const run = await played(sequence.steps.length);
      const event = run.captured.find((e) => e.type === type)!;
      expect(event, `the sequence emits ${type}`).toBeDefined();
      const auditBefore = await auditCount();

      const outcomes: string[] = [];
      let processedAt: string | null = null;
      for (let i = 0; i < 3; i++) {
        const res = await redeliver(event, run);
        expect(res.status).toBe(200);
        outcomes.push(res.outcome);
        await drainBillingJobs(run.fake);
        if (i === 0) processedAt = (await eventRow(event.id))!.processed_at;
      }

      expect(outcomes).toEqual(["received", "duplicate", "duplicate"]);
      expect(
        await s.scalar(sql`select count(*)::int as n from webhook_events where id = ${event.id}`),
      ).toBe(1);
      expect(await jobsFor(event.id)).toEqual([{ status: "done", attempts: 1 }]);
      const row = (await eventRow(event.id))!;
      expect(row).toMatchObject({ status: "processed", delivery_count: 3, last_error: null });
      // The later deliveries never reprocessed it.
      expect(processedAt).not.toBeNull();
      expect(row.processed_at).toBe(processedAt);
      expect((await auditCount()) - auditBefore).toBeLessThanOrEqual(1);
    });
  });

  it("delivering the whole sequence twice writes one audit row per state change at most", async () => {
    const run = await played(sequence.steps.length);
    const auditBefore = await auditCount();
    for (let pass = 0; pass < 2; pass++) {
      for (const e of run.captured) await redeliver(e, run);
      await drainBillingJobs(run.fake);
    }
    const ids = run.captured.map((e) => e.id);
    expect(
      await s.scalar(
        sql`select count(*)::int as n from webhook_events where id in (${inList(ids)})`,
      ),
    ).toBe(ids.length);
    expect(await s.scalar(sql`select count(*)::int as n from jobs where status = 'done'`)).toBe(
      ids.length,
    );
    // Every event re-fetches the same final state, so only the first one changes the row.
    expect((await auditCount()) - auditBefore).toBe(1);
  });

  it("10 parallel deliveries of one event leave one row, one job and one transition", async () => {
    const run = await played(2);
    const event = run.captured.find((e) => e.type === "customer.subscription.created")!;
    const auditBefore = await auditCount();

    // The default scheduler: every delivery starts its own drain, so the drains race as well.
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        s.deliver(event.raw, signPayload(event.raw, s.secret()), run.fake, {
          schedule: undefined,
        }),
      ),
    );
    await settleBackground();

    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.outcome === "received")).toHaveLength(1);
    expect(results.filter((r) => r.outcome === "duplicate")).toHaveLength(9);
    expect(
      await s.scalar(sql`select count(*)::int as n from webhook_events where id = ${event.id}`),
    ).toBe(1);
    expect(await jobsFor(event.id)).toEqual([{ status: "done", attempts: 1 }]);
    expect(await eventRow(event.id)).toMatchObject({ status: "processed", delivery_count: 10 });
    expect((await auditCount()) - auditBefore).toBe(1);
    expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({
      subscription_id: run.subscriptionId,
      status: "active",
      plan: "pro",
    });
  });

  it("two runners handed the same job (a reclaimed lock) apply the change once", async () => {
    const run = await played(2);
    const event = run.captured.find((e) => e.type === "customer.subscription.created")!;
    await redeliver(event, run);
    const [job] = await s.rows<{ id: string; organization_id: string }>(
      sql`select id, organization_id from jobs where ref_id = ${event.id}`,
    );
    const claimed = {
      id: job!.id,
      kind: BILLING_JOB_KIND,
      organizationId: job!.organization_id,
      refId: event.id,
      attempts: 1,
      maxAttempts: 5,
    };
    const auditBefore = await auditCount();

    const results = await Promise.allSettled([
      processWebhookEvent(claimed, run.fake),
      processWebhookEvent(claimed, run.fake),
    ]);

    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect((await auditCount()) - auditBefore).toBe(1);
    expect(await jobsFor(event.id)).toEqual([{ status: "done", attempts: 0 }]);
    expect(await eventRow(event.id)).toMatchObject({ status: "processed" });
  });

  it("a burst of parallel deliveries for one organization is all processed", async () => {
    // Each delivery schedules its own drain, and the provider is slow, so many drains overlap:
    // more than the pool's 5 connections. They used to fill the pool while waiting for the
    // organization's lock, leaving the drain that held it without a connection for its re-fetch.
    const run = await played(sequence.steps.length);
    const refetch = run.fake.retrieveSubscription.bind(run.fake);
    run.fake.retrieveSubscription = async (id) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return refetch(id);
    };
    const burst = run.captured.concat(run.captured);
    const results: Awaited<ReturnType<typeof s.deliver>>[] = [];
    for (const e of burst) {
      results.push(
        await s.deliver(e.raw, signPayload(e.raw, s.secret()), run.fake, { schedule: undefined }),
      );
    }
    await settleBackground();
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await s.scalar(sql`select count(*)::int as n from jobs where status <> 'done'`)).toBe(0);
    expect(
      await s.scalar(
        sql`select count(*)::int as n from webhook_events where status <> 'processed' and id in (${inList(run.captured.map((e) => e.id))})`,
      ),
    ).toBe(0);
  });

  describe("a processor crash after the state write", () => {
    // Each trigger fails one statement of the processing transaction that runs after the
    // `subscriptions` write: the audit row, marking the event processed, marking the job done.
    const crashPoints = [
      ["audit row", "audit_events", "insert", ""],
      ["event marked processed", "webhook_events", "update", "when (new.status = 'processed')"],
      ["job marked done", "jobs", "update", "when (new.status = 'done')"],
    ] as const;

    const arm = async (table: string, op: string, when: string) => {
      await s.owner.execute(
        sql.raw(`
        create or replace function suite_crash() returns trigger language plpgsql as
        $$ begin raise exception 'simulated crash'; end $$`),
      );
      await s.owner.execute(
        sql.raw(
          `create trigger suite_crash before ${op} on ${table} for each row ${when} execute function suite_crash()`,
        ),
      );
    };
    const disarm = async (table: string) => {
      await s.owner.execute(sql.raw(`drop trigger if exists suite_crash on ${table}`));
      await s.owner.execute(sql.raw("drop function if exists suite_crash()"));
    };

    it.each(crashPoints)(
      "rolls back at the %s and the retry applies the change once",
      async (_name, table, op, when) => {
        const run = await played(1);
        const event = run.captured.find((e) => e.type === "customer.subscription.created")!;
        await redeliver(event, run);

        const before = await s.snapshot();
        const subscriptionBefore = await s.subscriptionRow(s.w.b.id);
        let at = new Date();

        await arm(table, op, when);
        try {
          const crashed = await drainBillingJobs(run.fake, () => at);
          expect(crashed).toEqual({ claimed: 1, done: 0, failed: 1 });
        } finally {
          await disarm(table);
        }

        // Nothing of the attempt survives, apart from the attempt count on the event and job rows.
        const after = await s.snapshot();
        expect(after.audit).toBe(before.audit);
        expect(after.subscriptions).toEqual(before.subscriptions);
        expect(await s.subscriptionRow(s.w.b.id)).toEqual(subscriptionBefore);
        expect(await eventRow(event.id)).toMatchObject({
          status: "received",
          attempts: 1,
          processed_at: null,
        });
        // The error is recorded (clipped); the driver wraps the cause, so only its size is pinned.
        const lastError = (await eventRow(event.id))!.last_error;
        expect(lastError).toMatch(/\S/);
        expect(lastError!.length).toBeLessThanOrEqual(300);
        expect(await jobsFor(event.id)).toEqual([{ status: "queued", attempts: 1 }]);

        // Still inside the backoff: nothing runs. After it, the retry applies the change.
        expect(await drainBillingJobs(run.fake, () => at)).toEqual({
          claimed: 0,
          done: 0,
          failed: 0,
        });
        at = new Date(at.getTime() + BACKOFF_MS[0] + 1_000);
        expect(await drainBillingJobs(run.fake, () => at)).toEqual({
          claimed: 1,
          done: 1,
          failed: 0,
        });

        expect(await s.subscriptionRow(s.w.b.id)).toMatchObject({
          subscription_id: run.subscriptionId,
          status: "active",
          plan: "pro",
          last_event_id: event.id,
        });
        expect((await s.snapshot()).audit).toBe(before.audit + 1);
        expect(await eventRow(event.id)).toMatchObject({ status: "processed", last_error: null });
        expect(await jobsFor(event.id)).toEqual([{ status: "done", attempts: 2 }]);

        // A redelivery after the retry changes nothing more.
        const settled = await s.snapshot();
        await redeliver(event, run);
        await drainBillingJobs(run.fake, () => at);
        const final = await s.snapshot();
        expect(final.audit).toBe(settled.audit);
        expect(final.subscriptions).toEqual(settled.subscriptions);
      },
    );
  });
});

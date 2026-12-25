import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { after } from "next/server";
import { withSystemTx, type OrgTx, type Tx } from "@/db/tx";
import { jobs } from "@/db/schema/system";

/** Backoff after attempt 1..5 (architecture 3c): 5 s, 30 s, 2 min, 10 min, 1 h. */
export const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 3_600_000] as const;
export const STALE_LOCK_MS = 2 * 60_000;

export type ClaimedJob = {
  id: string;
  kind: string;
  organizationId: string | null;
  refId: string;
  /** Includes this attempt. */
  attempts: number;
  maxAttempts: number;
};

export type JobHandler = {
  run(job: ClaimedJob): Promise<void>;
  /** Called after a failed attempt, once the job row has been rescheduled or failed. */
  onFailure(job: ClaimedJob, error: unknown, terminal: boolean): Promise<void>;
};

/** Delay before the next attempt, after `attempts` attempts have failed. */
export function backoffMs(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts, 1), BACKOFF_MS.length) - 1]!;
}

/** Queues a job once per (kind, ref). Same transaction as the change that needs it. */
export async function enqueueJob(
  tx: Tx,
  job: { kind: string; organizationId: string; refId: string },
): Promise<void> {
  await tx
    .insert(jobs)
    .values({ id: randomUUID(), ...job })
    .onConflictDoNothing({ target: [jobs.kind, jobs.refId] });
}

/**
 * Queues again, with a fresh set of attempts, the caller's organization's jobs that ran out of them
 * (one job when `refId` is given). Returns the refs of the requeued jobs.
 */
export async function requeueFailedJobs(
  tx: OrgTx,
  kind: string,
  refId?: string,
): Promise<string[]> {
  const res = await tx.execute<{ ref_id: string }>(sql`
    update jobs set status = 'queued', attempts = 0, locked_at = null, run_after = now()
    where kind = ${kind} and organization_id = app_org() and status = 'failed'
      ${refId === undefined ? sql`` : sql`and ref_id = ${refId}`}
    returning ref_id`);
  return res.rows.map((r) => r.ref_id);
}

/** Marks a job done; the processor calls it inside its own transaction. */
export async function markJobDone(tx: Tx, id: string): Promise<void> {
  await tx.execute(sql`update jobs set status = 'done', locked_at = null where id = ${id}`);
}

/**
 * Locks held longer than 2 minutes belong to a crashed runner: requeue them (or fail at max).
 * Returns the jobs that ran out of attempts so the caller can mark their owners failed too.
 */
export async function reclaimStaleJobs(
  now: Date,
): Promise<{ reclaimed: number; exhausted: ClaimedJob[] }> {
  const cutoff = new Date(now.getTime() - STALE_LOCK_MS);
  return withSystemTx(async (tx) => {
    const res = await tx.execute(sql`
      update jobs set
        status = case when attempts >= max_attempts then 'failed' else 'queued' end,
        locked_at = null,
        last_error = coalesce(last_error, 'lock expired')
      where status = 'running' and locked_at < ${cutoff.toISOString()}::timestamptz
      returning id, kind, organization_id, ref_id, attempts, max_attempts, status
    `);
    const rows = res.rows as Record<string, unknown>[];
    return {
      reclaimed: res.rowCount ?? 0,
      exhausted: rows.filter((r) => r.status === "failed").map(toClaimed),
    };
  });
}

function toClaimed(r: Record<string, unknown>): ClaimedJob {
  return {
    id: r.id as string,
    kind: r.kind as string,
    organizationId: (r.organization_id as string | null) ?? null,
    refId: r.ref_id as string,
    attempts: r.attempts as number,
    maxAttempts: r.max_attempts as number,
  };
}

/** Claims due jobs in one statement: FOR UPDATE SKIP LOCKED, so concurrent runners never overlap. */
export async function claimDueJobs(
  kinds: readonly string[],
  now: Date,
  limit: number,
): Promise<ClaimedJob[]> {
  if (kinds.length === 0) return [];
  return withSystemTx(async (tx) => {
    const res = await tx.execute(sql`
      update jobs set status = 'running', locked_at = ${now.toISOString()}::timestamptz,
                      attempts = attempts + 1
      where id in (
        select id from jobs
        where status = 'queued' and run_after <= ${now.toISOString()}::timestamptz
          and kind in (${sql.join(
            kinds.map((k) => sql`${k}`),
            sql`, `,
          )})
        order by run_after, id
        limit ${limit}
        for update skip locked
      )
      returning id, kind, organization_id, ref_id, attempts, max_attempts
    `);
    return (res.rows as Record<string, unknown>[]).map(toClaimed);
  });
}

/** Reschedules with backoff, or fails the job at its last attempt. Returns whether it is terminal. */
async function failJob(job: ClaimedJob, error: unknown, now: Date): Promise<boolean> {
  const terminal = job.attempts >= job.maxAttempts;
  const runAfter = new Date(now.getTime() + backoffMs(job.attempts));
  const message = describeError(error);
  await withSystemTx(async (tx) => {
    await tx.execute(sql`
      update jobs set
        status = ${terminal ? "failed" : "queued"},
        locked_at = null,
        last_error = ${message},
        run_after = ${runAfter.toISOString()}::timestamptz
      where id = ${job.id}
    `);
  });
  return terminal;
}

/** Error class and a clipped message; never a stack, and handlers never put payloads in errors. */
export function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : "Error";
  const message = error instanceof Error ? error.message : String(error);
  return `${name}: ${message}`.slice(0, 300);
}

export type RunResult = { claimed: number; done: number; failed: number };

/** Claims and runs due jobs of the registered kinds, a batch at a time, until none are due. */
export async function runDueJobs(
  handlers: Record<string, JobHandler>,
  opts: { now?: () => Date; batch?: number; maxBatches?: number } = {},
): Promise<RunResult> {
  const now = opts.now ?? (() => new Date());
  const result: RunResult = { claimed: 0, done: 0, failed: 0 };
  const stale = await reclaimStaleJobs(now());
  for (const job of stale.exhausted) {
    const lockExpired = new Error("lock expired");
    await handlers[job.kind]?.onFailure(job, lockExpired, true).catch(() => undefined);
  }
  for (let i = 0; i < (opts.maxBatches ?? 10); i++) {
    const batch = await claimDueJobs(Object.keys(handlers), now(), opts.batch ?? 20);
    if (batch.length === 0) break;
    result.claimed += batch.length;
    for (const job of batch) {
      const handler = handlers[job.kind]!;
      try {
        await handler.run(job);
        result.done += 1;
      } catch (error) {
        result.failed += 1;
        const terminal = await failJob(job, error, now());
        await handler.onFailure(job, error, terminal).catch(() => undefined);
      }
    }
  }
  return result;
}

const inFlight = new Set<Promise<unknown>>();

/**
 * Runs `task` after the response through Next's `after()`. Outside a request scope (the fake
 * delivering in a script, tests) `after()` throws, and the task is simply started in the background.
 * Failures are swallowed here: the job row and the event row carry the error.
 */
export function scheduleBackground(task: () => Promise<unknown>): void {
  const run = (): Promise<unknown> => {
    const p = task().catch(() => undefined);
    inFlight.add(p);
    void p.finally(() => inFlight.delete(p));
    return p;
  };
  try {
    after(run);
  } catch {
    void run();
  }
}

/** Test hook: resolves when every background task started so far has finished. */
export async function settleBackground(): Promise<void> {
  while (inFlight.size > 0) await Promise.all([...inFlight]);
}

import { sql } from "drizzle-orm";
import { RateLimited } from "@teamboard/shared/errors";
import { getDb, type Db } from "@/db/client";

let hasPruned = false;

/** Deletes counters whose window ended long ago; every window in use is far shorter than an hour. */
export async function pruneRateLimits(db: Db): Promise<void> {
  // Rows that a request holds are skipped, so pruning never waits for one or deadlocks with one.
  await db.execute(sql`
    delete from rate_limits where key in (
      select key from rate_limits where window_start < now() - interval '1 hour'
      for update skip locked)`);
}

/** Now and then, and once per instance. On its own connection, so no request waits for it. */
async function pruneSometimes(): Promise<void> {
  if (hasPruned && Math.random() >= 0.01) return;
  hasPruned = true;
  try {
    await pruneRateLimits(getDb());
  } catch {
    // The rows stay until the next attempt.
  }
}

/**
 * Fixed-window counter in Postgres (`rate_limits`, one atomic upsert shared by every instance).
 * Call number `limit + 1` inside the window throws `RateLimited`. By default it runs on its own
 * connection, so a rolled-back request still counts. A caller may pass its own `tx` (as
 * `members.invite` does): the counter then commits or rolls back with that transaction, so only
 * requests that commit count.
 */
export async function rateLimit(
  key: string,
  limit: number,
  windowSeconds: number,
  db: Db = getDb(),
): Promise<void> {
  void pruneSometimes();
  const expired = sql`rate_limits.window_start <= now() - make_interval(secs => ${windowSeconds})`;
  const res = await db.execute<{ count: number }>(sql`
    insert into rate_limits (key, window_start, count) values (${key}, now(), 1)
    on conflict (key) do update set
      window_start = case when ${expired} then now() else rate_limits.window_start end,
      count = case when ${expired} then 1 else rate_limits.count + 1 end
    returning count`);
  if (Number(res.rows[0]?.count) > limit)
    throw new RateLimited("Too many requests. Wait a few minutes and try again.");
}

import { sql } from "drizzle-orm";
import { Unavailable } from "@teamboard/shared/errors";
import type { AiBucket, AiProviderId } from "@teamboard/shared/ai";
import { createDb, type Db, type DbHandle } from "@/db/client";
import { getAppDatabaseUrl } from "@/lib/env";
import type { OrgTx } from "@/db/tx";
import { isLockedDemoOrg } from "@/server/kit/demo-guard";
import { consumeAiAction, PlanLimitReached, refundAiAction } from "@/server/kit/limits";
import { isLiveProvider } from "./provider";

export const DEFAULT_DAILY_LIMITS: Record<AiBucket, number> = { app: 200, eval: 600 };

/** The daily live-call allowance of a bucket is used up. Code `unavailable`, with a reason. */
export class DailyGuardExhausted extends Unavailable {
  constructor(
    readonly bucket: AiBucket,
    readonly limit: number,
  ) {
    super(`daily live AI call limit reached (${bucket}: ${limit})`);
    this.name = "DailyGuardExhausted";
  }
}

let guardHandle: DbHandle | undefined;

/**
 * The daily guard's own small pool. `authorizeAiCall` runs inside a `withOrgTx`, which
 * holds one client of the runtime pool; taking the guard's client from that same pool could
 * deadlock under load. The connection timeout means a wait can never be infinite.
 */
function guardPool(): Db {
  guardHandle ??= createDb(getAppDatabaseUrl(), { max: 2, connectionTimeoutMillis: 10_000 });
  return guardHandle.db;
}

/** Closes the guard pool (test teardown). */
export async function closeGuardDb(): Promise<void> {
  const h = guardHandle;
  guardHandle = undefined;
  await h?.pool.end();
}

/**
 * Counts one live call in `llm_daily_usage` (UTC day, one atomic upsert guarded by the limit)
 * and returns the new count. Own connection, not the caller's transaction: the counter is
 * global, so it must not hold a row lock for the length of a request.
 */
export async function consumeDailyGuard(
  bucket: AiBucket,
  limit: number,
  db: Db = guardPool(),
): Promise<number> {
  const res = await db.execute<{ count: number }>(sql`
    insert into llm_daily_usage (day, bucket, count)
    values ((now() at time zone 'utc')::date, ${bucket}, 1)
    on conflict (day, bucket)
    do update set count = llm_daily_usage.count + 1 where llm_daily_usage.count < ${limit}
    returning count`);
  const row = res.rows[0];
  if (!row) throw new DailyGuardExhausted(bucket, limit);
  return Number(row.count);
}

/** Live calls counted in a bucket today (UTC), without consuming one. */
export async function dailyGuardUsed(bucket: AiBucket, db: Db = guardPool()): Promise<number> {
  const res = await db.execute<{ count: number }>(sql`
    select count from llm_daily_usage
    where day = (now() at time zone 'utc')::date and bucket = ${bucket}`);
  return Number(res.rows[0]?.count ?? 0);
}

export type AuthorizeOptions = {
  provider: AiProviderId | { id: AiProviderId };
  /** Daily-guard bucket for live providers; evals pass `eval`. Default `app`. */
  bucket?: AiBucket;
  /** Override the daily limits (defaults come from `DAILY_LLM_CALL_LIMIT` and `EVAL_DAILY_LLM_CALL_LIMIT`). */
  limits?: Partial<Record<AiBucket, number>>;
  /** Connection for the daily guard (tests). */
  guardDb?: Db;
};

export type AiAuthorization = {
  /** Monthly AI actions used after this call. */
  monthlyUsed: number;
  /** Daily live calls used after this call; null for replay and fake. */
  dailyUsed: number | null;
  /** First day of the month the action was counted in; null when a replay was served uncounted. */
  chargedPeriod: string | null;
};

function dailyLimit(bucket: AiBucket, limits: AuthorizeOptions["limits"]): number {
  const explicit = limits?.[bucket];
  if (explicit !== undefined) return explicit;
  const raw = Number(
    process.env[bucket === "app" ? "DAILY_LLM_CALL_LIMIT" : "EVAL_DAILY_LLM_CALL_LIMIT"],
  );
  return Number.isInteger(raw) && raw > 0 ? raw : DEFAULT_DAILY_LIMITS[bucket];
}

/**
 * On the shared demo organizations a used-up quota does not refuse recorded answers: they cost
 * nothing, and one visitor could otherwise turn them off for everybody until the next month.
 */
async function chargeMonthly(
  tx: OrgTx,
  provider: AiProviderId,
): Promise<Pick<AiAuthorization, "monthlyUsed" | "chargedPeriod">> {
  try {
    const monthlyUsed = await consumeAiAction(tx);
    // `now()` is the start of the transaction, so this is the month `consumeAiAction` used.
    const res = await tx.execute<{ period: string }>(
      sql`select date_trunc('month', now() at time zone 'utc')::date::text as period`,
    );
    return { monthlyUsed, chargedPeriod: res.rows[0]!.period };
  } catch (err) {
    if (!(err instanceof PlanLimitReached) || provider !== "replay") throw err;
    const res = await tx.execute<{ id: string }>(sql`select app_org() as id`);
    if (!isLockedDemoOrg(res.rows[0]?.id ?? "")) throw err;
    return { monthlyUsed: err.current, chargedPeriod: null };
  }
}

/**
 * Gate in front of every provider call. Consumes one monthly AI action atomically (replay
 * included; throws `PlanLimitReached`, code `limit_reached`), then, for live providers only, one
 * daily-guard unit (throws `DailyGuardExhausted`, code `unavailable`). Both steps run in a
 * savepoint, so a refusal by either one leaves no quota consumed even if the caller catches
 * the error and commits.
 */
export async function authorizeAiCall(tx: OrgTx, opts: AuthorizeOptions): Promise<AiAuthorization> {
  const id = typeof opts.provider === "string" ? opts.provider : opts.provider.id;
  const bucket = opts.bucket ?? "app";
  return tx.transaction(async (sp) => {
    const monthly = await chargeMonthly(sp as OrgTx, id);
    const dailyUsed = isLiveProvider(id)
      ? await consumeDailyGuard(bucket, dailyLimit(bucket, opts.limits), opts.guardDb)
      : null;
    return { ...monthly, dailyUsed };
  });
}

/**
 * Undoes the monthly charge of a call that produced nothing. The daily guard is not refunded: an
 * attempted live call counts against the cost guard.
 */
export async function refundAiCall(tx: OrgTx, auth: AiAuthorization): Promise<void> {
  if (auth.chargedPeriod !== null) await refundAiAction(tx, auth.chargedPeriod);
}

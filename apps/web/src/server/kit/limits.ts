import { sql } from "drizzle-orm";
import { LimitReached, NotFound } from "@teamboard/shared/errors";
import {
  PLAN_LIMITS,
  PlanSchema,
  canAdd,
  type LimitKey,
  type Plan,
} from "@teamboard/shared/plan-limits";
import type { OrgTx } from "@/db/tx";

export class PlanLimitReached extends LimitReached {
  constructor(
    readonly plan: Plan,
    readonly key: LimitKey,
    readonly limit: number,
    readonly current: number,
  ) {
    super(`${key} limit reached on the ${plan} plan (${current}/${limit})`);
  }
}

/** Locks the organization's subscription row and returns its plan. Serializes concurrent adds. */
async function lockPlan(tx: OrgTx): Promise<Plan> {
  const res = await tx.execute<{ plan: string }>(
    sql`select plan from subscriptions where organization_id = app_org() for update`,
  );
  const row = res.rows[0];
  if (!row) throw new NotFound("subscription not found");
  return PlanSchema.parse(row.plan);
}

/**
 * Throws `PlanLimitReached` (code `limit_reached`) when one more `key` does not fit the plan.
 * Takes a row lock on `subscriptions` first; `count` is a function so it is evaluated after
 * the lock, so two racing creators cannot both see room for the last slot.
 */
export async function assertWithinLimit(
  tx: OrgTx,
  key: LimitKey,
  count: () => Promise<number>,
): Promise<void> {
  const plan = await lockPlan(tx);
  const current = await count();
  if (!canAdd(plan, key, current)) {
    throw new PlanLimitReached(plan, key, PLAN_LIMITS[plan][key], current);
  }
}

const AI_LIMIT = sql`case (select plan from subscriptions where organization_id = app_org())
  when 'pro' then ${PLAN_LIMITS.pro.aiActionsPerMonth}::int
  else ${PLAN_LIMITS.free.aiActionsPerMonth}::int end`;

/**
 * Counts one AI action against the monthly quota in a single statement (upsert guarded by the
 * plan's limit) and returns the new count. Throws `PlanLimitReached` when the quota is used up.
 */
export async function consumeAiAction(tx: OrgTx): Promise<number> {
  const res = await tx.execute<{ count: number }>(sql`
    insert into usage_counters (organization_id, metric, period_start, count)
    select app_org(), 'ai_actions', date_trunc('month', now() at time zone 'utc')::date, 1
    where exists (select 1 from subscriptions where organization_id = app_org())
    on conflict (organization_id, metric, period_start)
    do update set count = usage_counters.count + 1 where usage_counters.count < ${AI_LIMIT}
    returning count`);
  const row = res.rows[0];
  if (row) return Number(row.count);
  const plan = await lockPlan(tx);
  const limit = PLAN_LIMITS[plan].aiActionsPerMonth;
  throw new PlanLimitReached(plan, "aiActionsPerMonth", limit, limit);
}

/** Gives one AI action back to the month (`YYYY-MM-DD` of its first day) it was counted in. */
export async function refundAiAction(tx: OrgTx, periodStart: string): Promise<void> {
  await tx.execute(sql`
    update usage_counters set count = count - 1
    where organization_id = app_org() and metric = 'ai_actions'
      and period_start = ${periodStart}::date and count > 0`);
}

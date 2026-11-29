import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { billingCustomers, subscriptions, usageCounters } from "../schema";
import { SEED_ORGS, type SeedOrgKey } from "@/lib/seed-manifest";

const DAY_MS = 86_400_000;

export type BillingSeedRows = {
  billingCustomers: (typeof billingCustomers.$inferInsert)[];
  subscriptions: (typeof subscriptions.$inferInsert)[];
  usageCounters: (typeof usageCounters.$inferInsert)[];
};

/** First day of the UTC month of `ref`, as a `date` string (the `usage_counters` period key). */
export function monthStart(ref: Date): string {
  return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/**
 * Billing stub: writes only our own tables (customer link, subscription row, usage counters). T15
 * extends it so the fake provider's remote objects (`fake_billing_objects`) agree with these rows.
 * Globex Studio sits at its free-plan AI limit; Acme Robotics is on Pro with headroom.
 */
export function buildBillingRows(
  ref: Date,
  aiActionsUsed: Record<SeedOrgKey, number>,
): BillingSeedRows {
  const period = monthStart(ref);
  const keys = Object.keys(SEED_ORGS) as SeedOrgKey[];
  return {
    billingCustomers: keys.map((k) => ({
      organizationId: SEED_ORGS[k].id,
      provider: "fake",
      customerId: `cus_seed_${k}`,
    })),
    subscriptions: keys.map((k) => ({
      organizationId: SEED_ORGS[k].id,
      provider: "fake",
      subscriptionId: SEED_ORGS[k].plan === "pro" ? `sub_seed_${k}` : null,
      status: "active",
      plan: SEED_ORGS[k].plan,
      cancelAtPeriodEnd: false,
      currentPeriodEnd: SEED_ORGS[k].plan === "pro" ? new Date(ref.getTime() + 21 * DAY_MS) : null,
      lastEventId: null,
      updatedAt: new Date(ref.getTime() - 9 * DAY_MS),
    })),
    usageCounters: keys.map((k) => ({
      organizationId: SEED_ORGS[k].id,
      metric: "ai_actions",
      periodStart: period,
      count: aiActionsUsed[k],
    })),
  };
}

/** Globex's AI usage equals the free plan's monthly allowance. */
export const GLOBEX_AI_USED = PLAN_LIMITS.free.aiActionsPerMonth;

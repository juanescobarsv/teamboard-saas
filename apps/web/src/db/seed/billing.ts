import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { billingCustomers, fakeBillingObjects, subscriptions, usageCounters } from "../schema";
import { SEED_ORGS, type SeedOrgKey } from "@/lib/seed-manifest";

const DAY_MS = 86_400_000;

export type BillingSeedRows = {
  billingCustomers: (typeof billingCustomers.$inferInsert)[];
  subscriptions: (typeof subscriptions.$inferInsert)[];
  usageCounters: (typeof usageCounters.$inferInsert)[];
  /** The fake provider's remote objects, matching the two tables above. */
  fakeBillingObjects: (typeof fakeBillingObjects.$inferInsert)[];
};

/** First day of the UTC month of `ref`, as a `date` string (the `usage_counters` period key). */
export function monthStart(ref: Date): string {
  return new Date(Date.UTC(ref.getUTCFullYear(), ref.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

/**
 * Billing rows: our own tables (customer link, subscription row, usage counters) plus the fake
 * provider's remote objects (`fake_billing_objects`), which agree with them: customer
 * `cus_seed_<org>` for both organizations and Acme's active subscription `sub_seed_acme`, so cancel
 * and resume work on seeded data.
 * Globex Studio sits at its free-plan AI limit; Acme Robotics is on Pro with headroom.
 */
export function buildBillingRows(
  ref: Date,
  aiActionsUsed: Record<SeedOrgKey, number>,
): BillingSeedRows {
  const period = monthStart(ref);
  const keys = Object.keys(SEED_ORGS) as SeedOrgKey[];
  const fake: BillingSeedRows["fakeBillingObjects"] = [];
  for (const k of keys) {
    const org = SEED_ORGS[k];
    fake.push({
      id: `cus_seed_${k}`,
      kind: "customer",
      data: { id: `cus_seed_${k}`, organizationId: org.id, name: org.name },
      createdAt: new Date(ref.getTime() - 40 * DAY_MS),
      updatedAt: new Date(ref.getTime() - 40 * DAY_MS),
    });
    if (org.plan === "pro") {
      const created = ref.getTime() - 30 * DAY_MS;
      fake.push({
        id: `sub_seed_${k}`,
        kind: "subscription",
        data: {
          id: `sub_seed_${k}`,
          customerId: `cus_seed_${k}`,
          status: "active",
          cancelAtPeriodEnd: false,
          currentPeriodEnd: ref.getTime() + 21 * DAY_MS,
          created,
        },
        createdAt: new Date(created),
        updatedAt: new Date(created),
      });
    }
  }
  return {
    fakeBillingObjects: fake,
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

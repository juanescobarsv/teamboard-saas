import { z } from "zod";

/** Subscription plans (PRD A7, illustrative numbers). Limits are enforced server-side in Stage B. */
export const PlanSchema = z.enum(["free", "pro"]);
export type Plan = z.infer<typeof PlanSchema>;

export const PLAN_LIMITS = {
  free: { seats: 3, boards: 2, aiActionsPerMonth: 10 },
  pro: { seats: 25, boards: 20, aiActionsPerMonth: 500 },
} as const satisfies Record<Plan, { seats: number; boards: number; aiActionsPerMonth: number }>;

export type LimitKey = keyof (typeof PLAN_LIMITS)["free"];

/** True when one more unit of `key` fits within the plan. `current` must be a non-negative integer. */
export function canAdd(plan: Plan, key: LimitKey, current: number): boolean {
  if (!Number.isInteger(current) || current < 0) {
    throw new RangeError(`current must be a non-negative integer, got ${current}`);
  }
  return current < PLAN_LIMITS[plan][key];
}

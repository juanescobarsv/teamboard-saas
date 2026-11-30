import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { usageCounters } from "@/db/schema/tenant";
import { defineQuery } from "@/server/kit/endpoint";
import { organizationPlan } from "@/server/repo/boards";

/**
 * `ai.usage`: AI actions used this UTC month and the plan allowance, for the summary page's meter.
 * Unlike `billing.overview` (owner and admin), any role that may use AI can read its own meter.
 */
export const usage = defineQuery({
  id: "ai.usage",
  access: { kind: "org", permission: ["ai", "use"] },
  input: z.object({}),
  handler: async (ctx, tx) => {
    const plan = await organizationPlan(tx, ctx.organizationId);
    const [row] = await tx
      .select({ n: usageCounters.count })
      .from(usageCounters)
      .where(
        and(
          eq(usageCounters.organizationId, ctx.organizationId),
          eq(usageCounters.metric, "ai_actions"),
          eq(usageCounters.periodStart, sql`date_trunc('month', now() at time zone 'utc')::date`),
        ),
      );
    return { used: row?.n ?? 0, limit: PLAN_LIMITS[plan].aiActionsPerMonth };
  },
});

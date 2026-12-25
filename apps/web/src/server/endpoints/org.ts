import { z } from "zod";
import { eq } from "drizzle-orm";
import { Conflict, NotFound } from "@teamboard/shared/errors";
import { PlanSchema } from "@teamboard/shared/plan-limits";
import { subscriptions } from "@/db/schema/tenant";
import {
  createOrganizationWithOwner,
  deleteOrganization,
  getOrganization,
  listMemberships,
  lockOrganization,
  membershipRole,
  setActiveOrganization,
} from "@/server/auth/organizations";
import { writeAudit } from "@/server/kit/audit";
import { assertDemoOrgUnlocked, assertNotSharedDemoUser } from "@/server/kit/demo-guard";
import { defineAction, defineQuery } from "@/server/kit/endpoint";
import { enterOrg, systemOrgContext } from "@/server/kit/system-context";
import { limitWrites } from "@/server/kit/write-limits";
import { hasRenewingSubscription } from "@/server/repo/billing";

const Empty = z.object({});

export const current = defineQuery({
  id: "org.current",
  access: { kind: "org", permission: ["organization", "read"] },
  input: Empty,
  handler: async (ctx, tx) => {
    const org = await getOrganization(tx, ctx.organizationId);
    if (!org) throw new NotFound();
    const [sub] = await tx
      .select({ plan: subscriptions.plan })
      .from(subscriptions)
      .where(eq(subscriptions.organizationId, ctx.organizationId));
    return {
      id: org.id,
      name: org.name,
      role: ctx.role,
      plan: PlanSchema.parse(sub?.plan ?? "free"),
    };
  },
});

export const listMine = defineQuery({
  id: "org.listMine",
  access: { kind: "user" },
  input: Empty,
  handler: (ctx, tx) => listMemberships(tx, ctx.userId),
});

/** Organization, owner membership, Free subscription and audit row in one transaction. */
export const create = defineAction({
  id: "org.create",
  access: { kind: "user" },
  input: z.object({ name: z.string().trim().min(1).max(80) }),
  handler: async (ctx, tx, input, meta) => {
    assertNotSharedDemoUser(ctx.userId);
    await limitWrites("org", ctx, meta, tx);
    const org = await createOrganizationWithOwner(tx, { userId: ctx.userId, name: input.name });
    const orgTx = await enterOrg(tx, systemOrgContext(org.id, { userId: ctx.userId }));
    await orgTx.insert(subscriptions).values({
      organizationId: org.id,
      provider: "none",
      status: "active",
      plan: "free",
    });
    await writeAudit(orgTx, {
      actorId: ctx.userId,
      action: "org.create",
      targetType: "organization",
      targetId: org.id,
      summary: { name: org.name },
      requestId: meta.requestId,
    });
    await setActiveOrganization(tx, ctx, org.id);
    return org;
  },
});

export const setActive = defineAction({
  id: "org.setActive",
  access: { kind: "user" },
  input: z.object({ organizationId: z.string().min(1) }),
  handler: async (ctx, tx, input) => {
    if (!(await membershipRole(tx, ctx.userId, input.organizationId))) throw new NotFound();
    await setActiveOrganization(tx, ctx, input.organizationId);
    return { organizationId: input.organizationId };
  },
});

/**
 * Owner only. Tenant rows (and the audit trail with them) cascade from the organization. Refused
 * while a subscription renews: without the customer mapping nothing here could cancel it later.
 */
export const remove = defineAction({
  id: "org.delete",
  access: { kind: "org", permission: ["organization", "delete"] },
  input: Empty,
  handler: async (ctx, tx) => {
    assertDemoOrgUnlocked(ctx.organizationId);
    // Organization first, subscription second: the order `members.invite` takes them in.
    await lockOrganization(tx, ctx.organizationId);
    if (await hasRenewingSubscription(tx)) throw new Conflict("cancel the subscription first");
    await deleteOrganization(tx, ctx.organizationId);
    return { deleted: true as const };
  },
});

import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { BetterAuthPlugin } from "better-auth";
import { z } from "zod";
import {
  DEMO_USERS_BY_ORG,
  SEED_MEMBERSHIPS,
  SEED_ORGS,
  SEED_USERS,
  type SeedOrgKey,
} from "@/lib/seed-manifest";

export const DEMO_SIGN_IN_PATH = "/demo/sign-in";

const Body = z.object({
  email: z.string().min(1).max(254),
  /** Seeded organization to make active; defaults to the user's first seeded membership. */
  organization: z.enum(["acme", "globex"]).optional(),
});

/** Seeded users offered as one-click buttons: one per role and organization. */
export function demoAccounts() {
  return (Object.keys(DEMO_USERS_BY_ORG) as SeedOrgKey[]).flatMap((org) =>
    Object.entries(DEMO_USERS_BY_ORG[org]).map(([role, key]) => ({
      org,
      orgName: SEED_ORGS[org].name,
      role,
      name: SEED_USERS[key].name,
      email: SEED_USERS[key].email,
    })),
  );
}

const notFound = () => new APIError("NOT_FOUND", { message: "not_found" });

/**
 * One-click sign-in as a seeded user (ADR-014, PRD A6). Registered only when `DEMO_MODE` is on;
 * with the flag off the endpoint does not exist. Only emails in the seed manifest are accepted,
 * everything else is a 404, and the path is rate limited like sign-in (see `createAuth`).
 */
export function demoSignIn() {
  return {
    id: "demo-sign-in",
    endpoints: {
      demoSignIn: createAuthEndpoint(DEMO_SIGN_IN_PATH, { method: "POST" }, async (ctx) => {
        const parsed = Body.safeParse(ctx.body);
        if (!parsed.success) throw new APIError("BAD_REQUEST", { message: "invalid_input" });
        const email = parsed.data.email.trim().toLowerCase();
        const seedKey = (Object.keys(SEED_USERS) as (keyof typeof SEED_USERS)[]).find(
          (k) => SEED_USERS[k].email.toLowerCase() === email,
        );
        if (!seedKey) throw notFound();
        const found = await ctx.context.internalAdapter.findUserByEmail(email);
        if (!found) throw notFound();

        const membership = SEED_MEMBERSHIPS.find(
          (m) =>
            m.user === seedKey &&
            (parsed.data.organization ? m.org === parsed.data.organization : true),
        );
        if (!membership) throw notFound();

        const session = await ctx.context.internalAdapter.createSession(found.user.id, false, {
          activeOrganizationId: SEED_ORGS[membership.org].id,
        });
        if (!session) throw new APIError("INTERNAL_SERVER_ERROR", { message: "unavailable" });
        await setSessionCookie(ctx, { session, user: found.user });
        return ctx.json({ ok: true, organization: membership.org });
      }),
    },
  } satisfies BetterAuthPlugin;
}

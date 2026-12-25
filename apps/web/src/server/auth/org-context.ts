import type { Role } from "@teamboard/shared/roles";
import { getDb, type Db } from "@/db/client";
import { getAuth, type Auth } from "./auth";
import { findMembership } from "./membership";

declare const orgContextBrand: unique symbol;

/**
 * Tenant context of one request. Branded: the only constructors are `resolveOrgContext`
 * (session plus a fresh membership row) and `unsafeMintOrgContext` (used by `systemOrgContext`
 * in `server/kit/system-context`, import-restricted).
 */
export type OrgContext = {
  readonly organizationId: string;
  readonly userId: string;
  readonly role: Role;
  readonly [orgContextBrand]: true;
};

/** Session-only context for endpoints with `access.kind = "user"`. */
export type UserContext = {
  readonly userId: string;
  readonly sessionId: string;
  readonly email: string;
  readonly activeOrganizationId: string | null;
};

/**
 * Runtime side of the brand: every context minted here is remembered, so `endpoint.run` can tell a
 * real context from a plain object a client deserialized into a server action.
 */
const mintedOrg = new WeakSet<object>();
const mintedUser = new WeakSet<object>();

export const isMintedOrgContext = (x: unknown): x is OrgContext =>
  typeof x === "object" && x !== null && mintedOrg.has(x);
export const isMintedUserContext = (x: unknown): x is UserContext =>
  typeof x === "object" && x !== null && mintedUser.has(x);

function mintUserContext(input: UserContext): UserContext {
  const ctx = Object.freeze({ ...input });
  mintedUser.add(ctx);
  return ctx;
}

/** Mints an `OrgContext` without a session. Import-restricted; only `systemOrgContext` may use it. */
export function unsafeMintOrgContext(input: {
  organizationId: string;
  userId: string;
  role: Role;
}): OrgContext {
  const ctx = Object.freeze({ ...input }) as unknown as OrgContext;
  mintedOrg.add(ctx);
  return ctx;
}

async function requestHeaders(): Promise<Headers> {
  const { headers } = await import("next/headers");
  return headers();
}

/** The signed-in user, or null. */
export async function resolveUserContextWith(
  auth: Auth,
  headers: Headers,
): Promise<UserContext | null> {
  const session = await auth.api.getSession({ headers });
  if (!session) return null;
  return mintUserContext({
    userId: session.user.id,
    sessionId: session.session.id,
    email: session.user.email,
    activeOrganizationId: session.session.activeOrganizationId ?? null,
  });
}

export type SessionContexts = { user: UserContext | null; org: OrgContext | null };

/**
 * One session lookup yielding both the user (null = unauthenticated) and the org context (null
 * when there is no active organization or the user is no longer a member). The role is read fresh
 * on every call.
 */
export async function resolveSessionContextsWith(
  auth: Auth,
  db: Db,
  headers: Headers,
): Promise<SessionContexts> {
  const user = await resolveUserContextWith(auth, headers);
  if (!user?.activeOrganizationId) return { user, org: null };
  const membership = await findMembership(db, user.userId, user.activeOrganizationId);
  if (!membership) return { user, org: null };
  return {
    user,
    org: unsafeMintOrgContext({
      organizationId: user.activeOrganizationId,
      userId: user.userId,
      role: membership.role,
    }),
  };
}

export async function resolveOrgContextWith(
  auth: Auth,
  db: Db,
  headers: Headers,
): Promise<OrgContext | null> {
  return (await resolveSessionContextsWith(auth, db, headers)).org;
}

export async function resolveSessionContexts(headers?: Headers): Promise<SessionContexts> {
  return resolveSessionContextsWith(getAuth(), getDb(), headers ?? (await requestHeaders()));
}

export async function resolveUserContext(headers?: Headers): Promise<UserContext | null> {
  return resolveUserContextWith(getAuth(), headers ?? (await requestHeaders()));
}

export async function resolveOrgContext(headers?: Headers): Promise<OrgContext | null> {
  return resolveOrgContextWith(getAuth(), getDb(), headers ?? (await requestHeaders()));
}

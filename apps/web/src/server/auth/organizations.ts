import { randomBytes, randomUUID } from "node:crypto";
import { and, count, eq, gt, sql } from "drizzle-orm";
import { ROLES, type Role } from "@teamboard/shared/roles";
import type { Tx } from "@/db/tx";
import { invitation, member, organization, session, user } from "@/db/schema/auth";

/**
 * The only code outside Better Auth that touches the organization, member and session tables
 * (import boundary: `@/db/schema/auth` is limited to `server/auth`). Endpoints call these inside
 * their own transaction so organization changes commit together with audit and billing rows.
 */

const toRole = (value: string): Role | null => {
  const role = value.split(",")[0]?.trim() as Role;
  return ROLES.includes(role) ? role : null;
};

export type OrgSummary = { id: string; name: string; slug: string; role: Role };

export async function getOrganization(
  tx: Tx,
  organizationId: string,
): Promise<{ id: string; name: string; slug: string } | null> {
  const [row] = await tx
    .select({ id: organization.id, name: organization.name, slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  return row ?? null;
}

export async function listMemberships(tx: Tx, userId: string): Promise<OrgSummary[]> {
  const rows = await tx
    .select({
      id: organization.id,
      name: organization.name,
      slug: organization.slug,
      role: member.role,
    })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(eq(member.userId, userId))
    .orderBy(organization.name, organization.id);
  return rows.flatMap((r) => {
    const role = toRole(r.role);
    return role ? [{ id: r.id, name: r.name, slug: r.slug, role }] : [];
  });
}

export async function membershipRole(
  tx: Tx,
  userId: string,
  organizationId: string,
): Promise<Role | null> {
  const [row] = await tx
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    .limit(1);
  return row ? toRole(row.role) : null;
}

const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "org";

/** Inserts the organization and its owner membership. The slug gets a random suffix (unique). */
export async function createOrganizationWithOwner(
  tx: Tx,
  input: { userId: string; name: string },
): Promise<{ id: string; name: string; slug: string }> {
  const id = randomUUID();
  const slug = `${slugify(input.name)}-${randomBytes(3).toString("hex")}`;
  await tx.insert(organization).values({ id, name: input.name, slug });
  await tx
    .insert(member)
    .values({ id: randomUUID(), organizationId: id, userId: input.userId, role: "owner" });
  return { id, name: input.name, slug };
}

/**
 * Points the calling session at `organizationId` (null clears it). The user's other sessions keep
 * theirs: on the public demo they belong to other visitors.
 */
export async function setActiveOrganization(
  tx: Tx,
  caller: { userId: string; sessionId: string },
  organizationId: string | null,
): Promise<void> {
  await tx
    .update(session)
    .set({ activeOrganizationId: organizationId })
    .where(and(eq(session.id, caller.sessionId), eq(session.userId, caller.userId)));
}

/** Deletes the organization; tenant tables, members and invitations cascade. */
export async function deleteOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx
    .update(session)
    .set({ activeOrganizationId: null })
    .where(eq(session.activeOrganizationId, organizationId));
  await tx.delete(organization).where(eq(organization.id, organizationId));
}

// ---------------------------------------------------------------------------------------------
// Members and invitations (T12). Auth tables carry no RLS, so every query here filters by
// `organizationId` explicitly; callers pass the organization of their `OrgContext`.
// ---------------------------------------------------------------------------------------------

export type MemberRow = {
  userId: string;
  name: string;
  email: string;
  role: Role;
  joinedAt: Date;
};

export type InvitationRow = {
  id: string;
  organizationId: string;
  email: string;
  role: Role;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  inviterId: string;
};

/**
 * Serializes membership changes of one organization (invites, role changes, removals, accepts).
 * `no key update`, not `update`: every insert that references the organization takes a key-share
 * lock on this row, and a full lock would block a task write that already holds the board lock a
 * member removal needs next, a deadlock.
 */
export async function lockOrganization(tx: Tx, organizationId: string): Promise<boolean> {
  const res = await tx.execute(
    sql`select id from organization where id = ${organizationId} for no key update`,
  );
  return res.rows.length > 0;
}

export async function listMembers(tx: Tx, organizationId: string): Promise<MemberRow[]> {
  const rows = await tx
    .select({
      userId: user.id,
      name: user.name,
      email: user.email,
      role: member.role,
      joinedAt: member.createdAt,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(eq(member.organizationId, organizationId))
    .orderBy(member.createdAt, user.id);
  return rows.flatMap((r) => {
    const role = toRole(r.role);
    return role ? [{ ...r, role }] : [];
  });
}

export async function countMembers(tx: Tx, organizationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(member)
    .where(eq(member.organizationId, organizationId));
  return row?.n ?? 0;
}

export async function countOwners(tx: Tx, organizationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.role, "owner")));
  return row?.n ?? 0;
}

const pendingUnexpired = (organizationId: string) =>
  and(
    eq(invitation.organizationId, organizationId),
    eq(invitation.status, "pending"),
    gt(invitation.expiresAt, sql`now()`),
  );

/** Seats in use: members plus pending, unexpired invitations. */
export async function countSeats(tx: Tx, organizationId: string): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(invitation)
    .where(pendingUnexpired(organizationId));
  return (await countMembers(tx, organizationId)) + (row?.n ?? 0);
}

const toInvitation = (r: typeof invitation.$inferSelect): InvitationRow | null => {
  const role = toRole(r.role ?? "");
  return role ? { ...r, role } : null;
};

export async function listPendingInvitations(
  tx: Tx,
  organizationId: string,
): Promise<InvitationRow[]> {
  const rows = await tx
    .select()
    .from(invitation)
    .where(pendingUnexpired(organizationId))
    .orderBy(invitation.createdAt, invitation.id);
  return rows.flatMap((r) => toInvitation(r) ?? []);
}

export async function hasPendingInvitationFor(
  tx: Tx,
  organizationId: string,
  email: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: invitation.id })
    .from(invitation)
    .where(and(pendingUnexpired(organizationId), eq(sql`lower(${invitation.email})`, email)))
    .limit(1);
  return Boolean(row);
}

export async function isMemberEmail(
  tx: Tx,
  organizationId: string,
  email: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, organizationId), eq(sql`lower(${user.email})`, email)))
    .limit(1);
  return Boolean(row);
}

export async function createInvitation(
  tx: Tx,
  input: { organizationId: string; inviterId: string; email: string; role: Role; ttlHours: number },
): Promise<{ id: string; expiresAt: Date }> {
  const id = randomUUID();
  const expiresAt = new Date(Date.now() + input.ttlHours * 3600_000);
  await tx.insert(invitation).values({
    id,
    organizationId: input.organizationId,
    email: input.email,
    role: input.role,
    status: "pending",
    expiresAt,
    inviterId: input.inviterId,
  });
  return { id, expiresAt };
}

/** Reads one invitation; `lock` takes a row lock so concurrent accepts and revokes serialize. */
export async function findInvitation(
  tx: Tx,
  invitationId: string,
  opts: { organizationId?: string; lock?: boolean } = {},
): Promise<InvitationRow | null> {
  const where = opts.organizationId
    ? and(eq(invitation.id, invitationId), eq(invitation.organizationId, opts.organizationId))
    : eq(invitation.id, invitationId);
  const q = tx.select().from(invitation).where(where).limit(1);
  const [row] = opts.lock ? await q.for("update") : await q;
  return row ? toInvitation(row) : null;
}

export const isInvitationOpen = (inv: InvitationRow, now = new Date()): boolean =>
  inv.status === "pending" && inv.expiresAt.getTime() > now.getTime();

export async function setInvitationStatus(
  tx: Tx,
  invitationId: string,
  status: "accepted" | "revoked",
): Promise<void> {
  await tx.update(invitation).set({ status }).where(eq(invitation.id, invitationId));
}

export async function addMember(
  tx: Tx,
  input: { organizationId: string; userId: string; role: Role },
): Promise<void> {
  await tx.insert(member).values({ id: randomUUID(), ...input });
}

export async function findMember(
  tx: Tx,
  organizationId: string,
  userId: string,
): Promise<{ id: string; role: Role } | null> {
  const [row] = await tx
    .select({ id: member.id, role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1);
  const role = row ? toRole(row.role) : null;
  return row && role ? { id: row.id, role } : null;
}

export async function setMemberRole(
  tx: Tx,
  organizationId: string,
  userId: string,
  role: Role,
): Promise<void> {
  await tx
    .update(member)
    .set({ role })
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
}

/** Deletes the membership and points the user's sessions away from this organization. */
export async function deleteMember(tx: Tx, organizationId: string, userId: string): Promise<void> {
  await tx
    .delete(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)));
  await tx
    .update(session)
    .set({ activeOrganizationId: null })
    .where(and(eq(session.userId, userId), eq(session.activeOrganizationId, organizationId)));
}

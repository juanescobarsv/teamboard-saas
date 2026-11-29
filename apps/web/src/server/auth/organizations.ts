import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { ROLES, type Role } from "@teamboard/shared/roles";
import type { Tx } from "@/db/tx";
import { member, organization, session } from "@/db/schema/auth";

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

/** Points the user's sessions at `organizationId` (null clears it). */
export async function setActiveOrganization(
  tx: Tx,
  userId: string,
  organizationId: string | null,
): Promise<void> {
  await tx
    .update(session)
    .set({ activeOrganizationId: organizationId })
    .where(eq(session.userId, userId));
}

/** Deletes the organization; tenant tables, members and invitations cascade. */
export async function deleteOrganization(tx: Tx, organizationId: string): Promise<void> {
  await tx
    .update(session)
    .set({ activeOrganizationId: null })
    .where(eq(session.activeOrganizationId, organizationId));
  await tx.delete(organization).where(eq(organization.id, organizationId));
}

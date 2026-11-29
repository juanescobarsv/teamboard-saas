import { and, eq } from "drizzle-orm";
import { ROLES, type Role } from "@teamboard/shared/roles";
import type { Db } from "@/db/client";
import { member } from "@/db/schema/auth";

/** Fresh read of the caller's membership; role is never cached across requests. */
export async function findMembership(
  db: Db,
  userId: string,
  organizationId: string,
): Promise<{ memberId: string; role: Role } | null> {
  const [row] = await db
    .select({ memberId: member.id, role: member.role })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    .limit(1);
  if (!row) return null;
  // Better Auth stores roles as text (possibly comma separated); an unknown role grants nothing.
  const role = row.role.split(",")[0]?.trim() as Role;
  return ROLES.includes(role) ? { memberId: row.memberId, role } : null;
}

import { sql } from "drizzle-orm";
import type { Role } from "@teamboard/shared/roles";
import type { OrgTx, Tx } from "@/db/tx";
import { unsafeMintOrgContext, type OrgContext } from "@/server/auth/org-context";

/**
 * An `OrgContext` for a system actor (webhook processor, org creation, seed) that has no session.
 * Import-restricted by ESLint (architecture section 5); everything else uses `resolveOrgContext`.
 */
export function systemOrgContext(
  organizationId: string,
  opts: { userId?: string; role?: Role } = {},
): OrgContext {
  return unsafeMintOrgContext({
    organizationId,
    userId: opts.userId ?? "system",
    role: opts.role ?? "owner",
  });
}

/**
 * Scopes a transaction that started without a tenant (a `user` or system endpoint) to `ctx`'s
 * organization, so RLS applies and `OrgTx`-only helpers accept it. Takes the branded context.
 */
export async function enterOrg(tx: Tx, ctx: OrgContext): Promise<OrgTx> {
  await tx.execute(
    sql`select set_config('app.org_id', ${ctx.organizationId}, true), set_config('app.user_id', ${ctx.userId}, true)`,
  );
  return tx as OrgTx;
}

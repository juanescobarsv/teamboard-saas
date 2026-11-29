import { sql } from "drizzle-orm";
import type { Db } from "./client";

export type RoleFacts = {
  rolname: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  isOwner: boolean;
};

/** Reads the connected role's attributes and whether it owns the migrations-created tables. */
export async function readRoleFacts(db: Db): Promise<RoleFacts> {
  const res = await db.execute<{
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    is_owner: boolean;
  }>(sql`
    select r.rolname, r.rolsuper, r.rolbypassrls,
      coalesce((select bool_or(pg_has_role(current_user, c.relowner, 'USAGE')) from pg_class c
                join pg_namespace n on n.oid = c.relnamespace
                where n.nspname = 'public' and c.relkind = 'r'), false) as is_owner
    from pg_roles r where r.rolname = current_user`);
  const row = res.rows[0];
  if (!row) throw new Error("could not read current role");
  return {
    rolname: row.rolname,
    rolsuper: row.rolsuper,
    rolbypassrls: row.rolbypassrls,
    isOwner: row.is_owner,
  };
}

/** Throws unless the connection is a plain role that Postgres RLS applies to. */
export async function assertAppRole(db: Db): Promise<RoleFacts> {
  const facts = await readRoleFacts(db);
  if (facts.rolsuper || facts.rolbypassrls || facts.isOwner || facts.rolname !== "teamboard_app") {
    throw new Error(
      `RLS would not apply: connected as "${facts.rolname}" (superuser=${facts.rolsuper}, bypassrls=${facts.rolbypassrls}, owner=${facts.isOwner}); use DATABASE_URL_APP`,
    );
  }
  return facts;
}

-- App role: created NOLOGIN here; `pnpm db:setup-roles` adds LOGIN and the password (never in SQL).
-- Never owner, superuser, BYPASSRLS or CREATEROLE (ADR-015).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'teamboard_app') THEN
    CREATE ROLE teamboard_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB;
  END IF;
END
$$;
--> statement-breakpoint
-- The tenant of the current transaction; no or empty setting means NULL, which matches no row.
CREATE OR REPLACE FUNCTION app_org() RETURNS text
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.org_id', true), '') $$;

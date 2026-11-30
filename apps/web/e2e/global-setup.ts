import { execFileSync } from "node:child_process";
import { Pool } from "pg";
import { E2E_DATABASE, E2E_REFERENCE_DATE, e2eDatabaseUrls } from "./env";

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Recreates the dedicated e2e database, then migrates, sets roles and seeds it with the pinned
 * reference date, using the same package scripts a developer runs. Runs after the web server
 * started (which connects lazily) and before any test.
 */
export default async function globalSetup(): Promise<void> {
  const urls = e2eDatabaseUrls();
  const admin = new Pool({ connectionString: urls.admin, max: 1 });
  try {
    await admin.query(`drop database if exists ${ident(E2E_DATABASE)} with (force)`);
    await admin.query(`create database ${ident(E2E_DATABASE)}`);
  } finally {
    await admin.end();
  }
  const env = {
    ...process.env,
    DATABASE_URL: urls.owner,
    DATABASE_URL_APP: urls.app,
    SEED_REFERENCE_DATE: E2E_REFERENCE_DATE,
    SEED_ALLOW_REMOTE: "false",
  };
  for (const script of ["db:migrate", "db:setup-roles", "db:seed"]) {
    execFileSync("pnpm", ["run", script], { env, stdio: "pipe" });
  }
}

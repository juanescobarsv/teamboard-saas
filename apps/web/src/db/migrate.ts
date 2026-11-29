import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";

export const MIGRATIONS_FOLDER = fileURLToPath(new URL("../../drizzle", import.meta.url));
export const APP_ROLE = "teamboard_app";

/** Applies pending migrations with the drizzle-orm migrator over an owner connection string. */
export async function runMigrations(url: string): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_FOLDER });
  } finally {
    await pool.end();
  }
}

/** User and decoded password of a postgres URL; throws when there is no password. */
export function credentialsFromUrl(url: string): { user: string; password: string } {
  const u = new URL(url);
  const password = decodeURIComponent(u.password);
  if (!password) throw new Error("connection URL has no password");
  return { user: decodeURIComponent(u.username), password };
}

/** Gives `teamboard_app` LOGIN with the password from `DATABASE_URL_APP` (created NOLOGIN by 0000). */
export async function setupRoles(ownerUrl: string, appUrl: string): Promise<void> {
  const { user, password } = credentialsFromUrl(appUrl);
  if (user !== APP_ROLE) {
    throw new Error(`DATABASE_URL_APP must connect as ${APP_ROLE}, got ${user}`);
  }
  const pool = new Pool({ connectionString: ownerUrl, max: 1 });
  try {
    const { rows } = await pool.query<{ stmt: string }>(
      `select format('alter role %I login password %L', $1::text, $2::text) as stmt`,
      [APP_ROLE, password],
    );
    await pool.query(rows[0]!.stmt);
  } finally {
    await pool.end();
  }
}

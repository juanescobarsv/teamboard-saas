import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getAppDatabaseUrl } from "@/lib/env";
import { assertAppRole } from "./assert-app-role";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type DbHandle = { db: Db; pool: Pool };

/** Builds a pool plus Drizzle handle for a connection string. Pool size is injectable for tests. */
export function createDb(
  url: string,
  opts: { max?: number; connectionTimeoutMillis?: number } = {},
): DbHandle {
  const pool = new Pool({
    connectionString: url,
    max: opts.max ?? 5,
    connectionTimeoutMillis: opts.connectionTimeoutMillis,
  });
  // An idle client the server terminates (restart, failover, DROP DATABASE ... FORCE) emits 'error'
  // on the pool; unhandled it crashes the process. Expected shutdowns (57P01/57P02/57P03) are
  // dropped, anything else is logged; the pool discards the dead client either way.
  pool.on("error", (err: Error & { code?: string }) => {
    if (err.code && ["57P01", "57P02", "57P03"].includes(err.code)) return;
    console.error("[db] idle client error:", err.message);
  });
  return { db: drizzle(pool, { schema }), pool };
}

/**
 * How long a request waits for a pooled connection before failing (`unavailable`). Without a bound a
 * handler that holds a transaction while another connection is needed (a provider call) can starve
 * the whole pool and hang every request.
 */
export const RUNTIME_POOL_WAIT_MS = 5_000;

let handle: DbHandle | undefined;

/** The runtime handle: node-postgres as the non-owner app role (`DATABASE_URL_APP`), built lazily. */
export function getDbHandle(): DbHandle {
  handle ??= createDb(getAppDatabaseUrl(), { connectionTimeoutMillis: RUNTIME_POOL_WAIT_MS });
  return handle;
}

export function getDb(): Db {
  return getDbHandle().db;
}

let roleCheck: Promise<unknown> | undefined;

/**
 * Refuses to serve unless the runtime handle is the non-owner app role (ADR-015): RLS is ENABLE,
 * not FORCE, so a mis-set `DATABASE_URL_APP` would otherwise bypass every tenant policy.
 * Memoized; a rejection clears the memo so the next call re-checks.
 */
export function ensureAppRole(): Promise<unknown> {
  roleCheck ??= assertAppRole(getDb()).catch((err: unknown) => {
    roleCheck = undefined;
    throw err;
  });
  return roleCheck;
}

export async function closeDb(): Promise<void> {
  const h = handle;
  handle = undefined;
  roleCheck = undefined;
  await h?.pool.end();
}

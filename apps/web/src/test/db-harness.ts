import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { createDb, type DbHandle } from "@/db/client";
import { APP_ROLE, runMigrations, setupRoles } from "@/db/migrate";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/** Throws unless the URL points at this machine (ADR-028: never the Neon URL from `.env`). */
export function assertLocalDatabaseUrl(url: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("DATABASE_URL_TEST is not a valid URL");
  }
  // pg lets these query params override the URL host, so the hostname check alone is bypassable.
  for (const param of ["host", "hostaddr"]) {
    if (parsed.searchParams.has(param)) {
      throw new Error(
        `Refusing to run tests against non-local host: DATABASE_URL_TEST carries a "${param}" query parameter`,
      );
    }
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to run tests against non-local host "${parsed.hostname}"; DATABASE_URL_TEST must be localhost`,
    );
  }
  return parsed;
}

/**
 * Per-run random password of the test `teamboard_app` role. Generated in global setup (the main
 * process) and inherited by workers through the environment; never a committed literal.
 */
export function testAppPassword(): string {
  process.env.TB_APP_PASSWORD ??= randomBytes(18).toString("hex");
  return process.env.TB_APP_PASSWORD;
}

export function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export function appUrlFor(testUrl: string, database: string): string {
  const u = new URL(withDatabase(testUrl, database));
  u.username = APP_ROLE;
  u.password = testAppPassword();
  return u.toString();
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Global setup: builds the migrated template database once; returns its name. */
export async function buildTemplate(testUrl: string): Promise<string> {
  assertLocalDatabaseUrl(testUrl);
  const name = `tb_template_${process.pid}_${Date.now()}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  try {
    await admin.query(`create database ${ident(name)}`);
  } finally {
    await admin.end();
  }
  const templateUrl = withDatabase(testUrl, name);
  await runMigrations(templateUrl);
  await setupRoles(templateUrl, appUrlFor(testUrl, name));
  return name;
}

export async function dropDatabase(testUrl: string, name: string): Promise<void> {
  assertLocalDatabaseUrl(testUrl);
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  try {
    await admin.query(`drop database if exists ${ident(name)} with (force)`);
  } finally {
    await admin.end();
  }
}

export type TestDatabase = {
  name: string;
  ownerUrl: string;
  appUrl: string;
  /** Owner-role handle (bypasses RLS); for setup and for asserting what the app role cannot see. */
  owner: DbHandle;
  /** `teamboard_app` handle; RLS applies. */
  app: DbHandle;
  /** A new app-role handle, for tests that need their own pool size. */
  appWith(opts: { max: number }): DbHandle;
  close(): Promise<void>;
};

/** One database per Vitest worker (file), cloned from the migrated template. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const testUrl = process.env.DATABASE_URL_TEST;
  const template = process.env.TB_TEMPLATE_DB;
  if (!testUrl || !template) {
    throw new Error(
      "DATABASE_URL_TEST is not set; start Postgres (docker compose up -d --wait db)",
    );
  }
  assertLocalDatabaseUrl(testUrl);
  const name = `tb_test_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const admin = new Pool({ connectionString: testUrl, max: 1 });
  try {
    await admin.query(`create database ${ident(name)} template ${ident(template)}`);
  } finally {
    await admin.end();
  }
  const ownerUrl = withDatabase(testUrl, name);
  const appUrl = appUrlFor(testUrl, name);
  const handles: DbHandle[] = [];
  const make = (url: string, max?: number) => {
    const h = createDb(url, { max });
    handles.push(h);
    return h;
  };
  return {
    name,
    ownerUrl,
    appUrl,
    owner: make(ownerUrl, 3),
    app: make(appUrl, 10),
    appWith: ({ max }) => make(appUrl, max),
    close: async () => {
      await Promise.allSettled(handles.map((h) => h.pool.end()));
      await dropDatabase(testUrl, name);
    },
  };
}

/** True when integration tests can run; they skip locally without Postgres and fail in CI. */
export const dbAvailable = Boolean(process.env.DATABASE_URL_TEST) || Boolean(process.env.CI);

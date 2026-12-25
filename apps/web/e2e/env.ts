import { randomBytes } from "node:crypto";

// Playwright loads this file as CommonJS, so it imports nothing from `src` that uses import.meta.
const APP_ROLE = "teamboard_app";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function assertLocalDatabaseUrl(url: string): void {
  const u = new URL(url);
  if (
    u.searchParams.has("host") ||
    u.searchParams.has("hostaddr") ||
    !LOCAL_HOSTS.has(u.hostname)
  ) {
    throw new Error("e2e refuses a non-local database: DATABASE_URL_TEST must be localhost");
  }
}

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export const E2E_PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_ORIGIN = `http://127.0.0.1:${E2E_PORT}`;
export const E2E_DATABASE = "teamboard_e2e";
/** Pinned so the seeded dates (and anything derived from them) are identical on every run. */
export const E2E_REFERENCE_DATE = "2026-11-29";

/** Per-run secrets, built at runtime and shared with workers through the environment. */
function runSecret(name: string, bytes: number): string {
  process.env[name] ??= randomBytes(bytes).toString("hex");
  return process.env[name]!;
}

export function e2eDatabaseUrls() {
  const testUrl = process.env.DATABASE_URL_TEST;
  if (!testUrl) throw new Error("DATABASE_URL_TEST is required for e2e (a local Postgres)");
  assertLocalDatabaseUrl(testUrl);
  const owner = withDatabase(testUrl, E2E_DATABASE);
  const app = new URL(owner);
  app.username = APP_ROLE;
  app.password = runSecret("E2E_APP_PASSWORD", 18);
  return { admin: testUrl, owner, app: app.toString() };
}

/**
 * Environment of the server under test: a production build on the dedicated e2e database,
 * demo sign-in on, replay AI, fake billing, raised auth rate limits. The database URLs come from
 * `DATABASE_URL_TEST` only; the owner URL is blanked so a root `.env` can never leak in.
 */
export function serverEnv(): Record<string, string> {
  const urls = e2eDatabaseUrls();
  return {
    NODE_ENV: "production",
    DATABASE_URL: "",
    DATABASE_URL_TEST: "",
    DATABASE_URL_APP: urls.app,
    BETTER_AUTH_SECRET: runSecret("E2E_AUTH_SECRET", 24),
    BETTER_AUTH_URL: E2E_ORIGIN,
    BILLING_FAKE_WEBHOOK_SECRET: runSecret("E2E_WEBHOOK_SECRET", 24),
    DEMO_MODE: "true",
    AI_PROVIDER: "replay",
    BILLING_PROVIDER: "fake",
    AUTH_RATE_LIMIT_SIGN_IN_MAX: "1000",
    INVITE_RATE_LIMIT_MAX: "1000",
    ORG_CREATE_RATE_LIMIT_MAX: "1000",
    BOARD_CREATE_RATE_LIMIT_MAX: "1000",
    TASK_CREATE_RATE_LIMIT_MAX: "1000",
    TASK_EDIT_RATE_LIMIT_MAX: "1000",
    AI_RATE_LIMIT_MAX: "1000",
    SEED_REFERENCE_DATE: E2E_REFERENCE_DATE,
  };
}

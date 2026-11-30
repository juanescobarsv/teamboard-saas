import { defineConfig, devices } from "@playwright/test";
import { E2E_ORIGIN, E2E_PORT, serverEnv } from "./e2e/env";

/**
 * e2e runs against a production build (`pnpm build` first) on a dedicated local database that
 * `e2e/global-setup.ts` recreates from `DATABASE_URL_TEST`. The server is started before global
 * setup and connects lazily, so readiness is probed on a page that needs no database.
 */
export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // `@perf` specs (realtime latency over 200 mutations) are opt-in: `pnpm test:e2e:perf`.
  grepInvert: process.env.E2E_PERF ? undefined : /@perf/,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: E2E_ORIGIN, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `pnpm start --port ${E2E_PORT} --hostname 127.0.0.1`,
    url: `${E2E_ORIGIN}/sign-up`,
    // Never reuse a server that may point at another database or run with other flags.
    reuseExistingServer: false,
    env: serverEnv(),
    timeout: 120_000,
  },
});

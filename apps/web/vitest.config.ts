import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const alias = { "@": fileURLToPath(new URL("./src", import.meta.url)) };

const floor = { lines: 80, statements: 80, functions: 80, branches: 80 };
// The database suites run only with `DATABASE_URL_TEST` (always set in CI). Without it the
// repository and handler code is mostly unexecuted, so the floors would fail for the wrong reason.
const thresholds = process.env.DATABASE_URL_TEST
  ? {
      // Tenant-scoped repository, over the directory: what remains uncovered there are
      // defensive `?? 0` and string-timestamp fallbacks that a real driver never produces.
      "src/server/repo/**": floor,
      ...Object.fromEntries(
        [
          "src/server/kit/limits.ts", // plan limit enforcement
          "src/server/billing/webhook.ts", // webhook handler (signature, dedupe, ack)
          "src/server/endpoints/billing-webhook.ts",
          "src/server/ai/citations.ts", // AI output validators
          "src/server/ai/nl-create.ts",
          "src/server/ai/record.ts",
        ].map((glob) => [glob, { ...floor, perFile: true }]),
      ),
    }
  : undefined;

export default defineConfig({
  plugins: [react()],
  resolve: { alias },
  test: {
    coverage: {
      provider: "v8",
      include: ["src/lib/**", "src/server/**", "src/db/**"],
      exclude: ["**/*.test.ts", "drizzle/**"],
      thresholds,
    },
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          environment: "node",
          include: ["src/{lib,server,db,test}/**/*.test.ts"],
          globalSetup: ["./src/test/global-setup.ts"],
          testTimeout: 30_000,
          // Suites write in bulk as one user; `write-limits.db.test.ts` sets its own limits. The
          // endpoints validate the whole environment, so the fake billing secret must be present.
          env: {
            BILLING_FAKE_WEBHOOK_SECRET: "b".repeat(32),
            BETTER_AUTH_SECRET: "a".repeat(32),
            ORG_CREATE_RATE_LIMIT_MAX: "1000",
            BOARD_CREATE_RATE_LIMIT_MAX: "1000",
            TASK_CREATE_RATE_LIMIT_MAX: "1000",
            TASK_EDIT_RATE_LIMIT_MAX: "1000",
            AI_RATE_LIMIT_MAX: "1000",
          },
          hookTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: "jsdom",
          environment: "jsdom",
          include: ["src/**/*.test.tsx"],
          setupFiles: ["./vitest.setup.ts"],
        },
      },
      "./evals/vitest.config.ts",
    ],
  },
});

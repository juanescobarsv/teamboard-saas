import { fileURLToPath } from "node:url";
import { defineProject } from "vitest/config";

/** Eval dataset and runner tests (no database); a project of the app's `pnpm test`. */
export default defineProject({
  resolve: { alias: { "@": fileURLToPath(new URL("../src", import.meta.url)) } },
  test: {
    name: "evals",
    environment: "node",
    root: fileURLToPath(new URL(".", import.meta.url)),
    include: ["**/*.test.ts"],
    testTimeout: 30_000,
  },
});

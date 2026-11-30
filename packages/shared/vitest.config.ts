import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/index.ts"],
      thresholds: {
        lines: 80,
        statements: 80,
        functions: 80,
        branches: 80,
        // Core logic named in the plan (H6): each file must clear the floor on its own.
        ...Object.fromEntries(
          [
            "src/permissions.ts",
            "src/plan-limits.ts",
            "src/board/ordering.ts",
            "src/board/reducer.ts",
            "src/ai.ts",
          ].map((glob) => [
            glob,
            { lines: 80, statements: 80, functions: 80, branches: 80, perFile: true },
          ]),
        ),
      },
    },
  },
});

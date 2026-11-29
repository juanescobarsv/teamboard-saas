import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createAuth } from "@/server/auth/auth";
import * as authSchema from "../schema/auth";

/**
 * ADR-030: `schema/auth.ts` is hand-written (the Better Auth CLI is not installable), so this
 * guards it against drift from what Better Auth expects for the `createAuth` options.
 */
describe("schema/auth.ts matches Better Auth's expected tables", () => {
  type Expected = Record<string, { required: boolean }>;

  async function expectedTables(): Promise<Record<string, Expected>> {
    // The adapter only wraps the handle; nothing connects while the context is built.
    const auth = createAuth({} as never, "drift-guard-secret".padEnd(40, "x"));
    const ctx = await auth.$context;
    const out: Record<string, Expected> = {};
    for (const table of Object.values(ctx.tables)) {
      if (table.disableMigrations) continue;
      const fields: Expected = out[table.modelName] ?? {};
      for (const [key, field] of Object.entries(table.fields)) {
        fields[field.fieldName ?? key] = { required: field.required !== false };
      }
      out[table.modelName] = fields;
    }
    return out;
  }

  const actualTables = () => {
    const out: Record<string, Record<string, { notNull: boolean }>> = {};
    for (const value of Object.values(authSchema)) {
      if (typeof value !== "object" || value === null || !("getSQL" in value)) continue;
      let cfg;
      try {
        cfg = getTableConfig(value as PgTable);
      } catch {
        continue;
      }
      out[cfg.name] = Object.fromEntries(
        cfg.columns.filter((c) => c.name !== "id").map((c) => [c.name, { notNull: c.notNull }]),
      );
    }
    return out;
  };

  const snake = (s: string) => s.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`);

  it("has the same tables and columns", async () => {
    const expected = await expectedTables();
    const actual = actualTables();
    const norm = (t: Record<string, Expected>) =>
      Object.fromEntries(
        Object.entries(t).map(([name, cols]) => [
          snake(name),
          Object.keys(cols)
            .filter((c) => c !== "id")
            .map(snake)
            .sort(),
        ]),
      );
    const actualCols = Object.fromEntries(
      Object.entries(actual).map(([n, cols]) => [n, Object.keys(cols).sort()]),
    );
    expect(Object.keys(actualCols).length).toBeGreaterThanOrEqual(8);
    expect(actualCols).toEqual(norm(expected));
  });

  it("is NOT NULL for every required field", async () => {
    const expected = await expectedTables();
    const actual = actualTables();
    for (const [model, cols] of Object.entries(expected)) {
      for (const [col, { required }] of Object.entries(cols)) {
        if (col === "id" || !required) continue;
        expect(actual[snake(model)]?.[snake(col)]?.notNull, `${model}.${col}`).toBe(true);
      }
    }
  });
});

import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { closeDb } from "@/db/client";
import { currentTx } from "@/db/tx";
import { organization } from "@/db/schema/auth";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { unsafeMintOrgContext } from "@/server/auth/org-context";
import { defineAction } from "./endpoint";

describe.skipIf(!dbAvailable)("endpoint handler runs inside withOrgTx (real Postgres)", () => {
  let t: TestDatabase;
  const previous = process.env.DATABASE_URL_APP;
  beforeAll(async () => {
    t = await createTestDatabase();
    process.env.DATABASE_URL_APP = t.appUrl;
  });
  afterAll(async () => {
    await closeDb();
    process.env.DATABASE_URL_APP = previous;
    await t.close();
  });

  const ctx = unsafeMintOrgContext({ organizationId: "org-x", userId: "user-x", role: "owner" });

  it("sets the transaction-local context and commits on success", async () => {
    const slug = randomUUID();
    const ep = defineAction({
      id: "db.commit",
      access: { kind: "org", permission: ["board", "create"] },
      input: z.object({}),
      handler: async (_c, tx) => {
        expect(tx).toBe(currentTx());
        await tx.insert(organization).values({ id: slug, name: "n", slug });
        const r = await tx.execute<{ org: string; usr: string }>(
          sql`select app_org() as org, current_setting('app.user_id', true) as usr`,
        );
        return r.rows[0];
      },
    });
    expect(await ep.run(ctx, {})).toEqual({ ok: true, data: { org: "org-x", usr: "user-x" } });
    expect((await t.owner.db.select().from(organization)).some((o) => o.id === slug)).toBe(true);
  });

  it("rolls back when the handler throws", async () => {
    const slug = randomUUID();
    const ep = defineAction({
      id: "db.rollback",
      access: { kind: "org", permission: ["board", "create"] },
      input: z.object({}),
      handler: async (_c, tx) => {
        await tx.insert(organization).values({ id: slug, name: "n", slug });
        throw new Error("boom");
      },
    });
    expect(await ep.run(ctx, {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect((await t.owner.db.select().from(organization)).some((o) => o.id === slug)).toBe(false);
  });

  it("does not run afterCommit hooks when the handler registers one then throws", async () => {
    const slug = randomUUID();
    let ran = false;
    const ep = defineAction({
      id: "db.rollback-hook",
      access: { kind: "org", permission: ["board", "create"] },
      input: z.object({}),
      handler: async (_c, tx, _i, meta) => {
        await tx.insert(organization).values({ id: slug, name: "n", slug });
        meta.afterCommit(() => {
          ran = true;
        });
        throw new Error("boom");
      },
    });
    expect(await ep.run(ctx, {})).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(ran).toBe(false);
    expect((await t.owner.db.select().from(organization)).some((o) => o.id === slug)).toBe(false);
  });
});

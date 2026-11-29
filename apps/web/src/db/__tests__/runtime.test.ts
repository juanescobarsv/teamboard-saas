import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { assertAppRole } from "../assert-app-role";
import { closeDb, createDb } from "../client";
import { createTxRunner, currentTx, withOrgTx, withSystemTx } from "../tx";
import { unsafeMintOrgContext } from "@/server/auth/org-context";

describe.skipIf(!dbAvailable)("database runtime", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await closeDb();
    await t.close();
  });

  it("teamboard_app can log in and is not super, bypassrls or createrole", async () => {
    const { rows } = await t.owner.pool.query(
      "select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname = 'teamboard_app'",
    );
    expect(rows[0]).toEqual({
      rolcanlogin: true,
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
    });
    const who = await t.app.pool.query("select current_user as u");
    expect(who.rows[0].u).toBe("teamboard_app");
  });

  it("withOrgTx sets app_org() and the next transaction on the same connection sees NULL", async () => {
    const one = t.appWith({ max: 1 });
    const { withOrgTx, withSystemTx } = createTxRunner(() => one.db);
    const read = (tx: { execute: typeof one.db.execute }) =>
      tx.execute<{ org: string | null }>(sql`select app_org() as org`).then((r) => r.rows[0]!.org);

    expect(await withOrgTx({ organizationId: "org-a" }, read)).toBe("org-a");
    expect(await withSystemTx(read)).toBeNull();
    expect(await withOrgTx({ organizationId: "org-b" }, read)).toBe("org-b");
    expect(await withSystemTx(read)).toBeNull();
    expect(one.pool.totalCount).toBe(1);
  });

  it("exposes the transaction through AsyncLocalStorage and refuses use outside one", async () => {
    const { withOrgTx } = createTxRunner(() => t.app.db);
    expect(() => currentTx()).toThrow(/outside/);
    await withOrgTx({ organizationId: "org-a" }, async (tx) => {
      await Promise.resolve();
      expect(currentTx()).toBe(tx);
    });
  });

  it("rejects an empty organization id", async () => {
    const { withOrgTx } = createTxRunner(() => t.app.db);
    await expect(withOrgTx({ organizationId: "" }, async () => 1)).rejects.toThrow();
  });

  it("assertAppRole accepts the app role and throws for the owner (superuser)", async () => {
    await expect(assertAppRole(t.app.db)).resolves.toMatchObject({ rolname: "teamboard_app" });
    await expect(assertAppRole(t.owner.db)).rejects.toThrow(/RLS would not apply/);
  });

  it("the default runner refuses the owner URL and accepts the app URL", async () => {
    const previous = process.env.DATABASE_URL_APP;
    try {
      await closeDb();
      process.env.DATABASE_URL_APP = t.ownerUrl;
      await expect(withSystemTx(async () => 1)).rejects.toThrow(/RLS would not apply/);
      const ctx = unsafeMintOrgContext({ organizationId: "org-a", userId: "u", role: "owner" });
      await expect(withOrgTx(ctx, async () => 1)).rejects.toThrow(/RLS would not apply/);

      // The failed check is not memoized: a corrected URL works after closeDb().
      await closeDb();
      process.env.DATABASE_URL_APP = t.appUrl;
      await expect(withSystemTx(async () => 1)).resolves.toBe(1);
    } finally {
      await closeDb();
      if (previous === undefined) delete process.env.DATABASE_URL_APP;
      else process.env.DATABASE_URL_APP = previous;
    }
  });

  describe("assertAppRole rejects non-superuser roles that RLS would not bind", () => {
    const suffix = () => randomUUID().replace(/-/g, "").slice(0, 10);

    /** Runs `fn` on a one-connection owner pool after `set role`; always restores and drops the role. */
    async function asRole(
      role: string,
      create: string,
      fn: (db: ReturnType<typeof createDb>["db"], owner: TestDatabase["owner"]) => Promise<void>,
    ) {
      const one = createDb(t.ownerUrl, { max: 1 });
      try {
        await one.pool.query(create);
        await one.pool.query(`set role "${role}"`);
        await fn(one.db, one);
      } finally {
        await one.pool.query("reset role").catch(() => undefined);
        await one.pool.query(`reassign owned by "${role}" to current_user`).catch(() => undefined);
        await one.pool.query(`drop owned by "${role}"`).catch(() => undefined);
        await one.pool.query(`drop role if exists "${role}"`);
        await one.pool.end();
      }
    }

    it("a BYPASSRLS role that is not a superuser", async () => {
      const role = `tb_bypass_${suffix()}`;
      await asRole(role, `create role "${role}" nosuperuser bypassrls nologin`, async (db) => {
        await expect(assertAppRole(db)).rejects.toThrow(/bypassrls=true/);
      });
    });

    it("a non-superuser role that owns a public table", async () => {
      const role = `tb_owner_${suffix()}`;
      await asRole(
        role,
        `create role "${role}" nosuperuser nobypassrls nologin;
         alter table jobs owner to "${role}"`,
        async (db) => {
          await expect(assertAppRole(db)).rejects.toThrow(/owner=true/);
        },
      );
    });

    it("a role that only inherits ownership through membership", async () => {
      const parent = `tb_parent_${suffix()}`;
      const child = `tb_child_${suffix()}`;
      const one = createDb(t.ownerUrl, { max: 1 });
      try {
        await one.pool.query(`create role "${parent}" nosuperuser nobypassrls nologin`);
        await one.pool.query(
          `create role "${child}" nosuperuser nobypassrls nologin in role "${parent}"`,
        );
        await one.pool.query(`alter table jobs owner to "${parent}"`);
        await one.pool.query(`set role "${child}"`);
        await expect(assertAppRole(one.db)).rejects.toThrow(/owner=true/);
      } finally {
        await one.pool.query("reset role").catch(() => undefined);
        await one.pool
          .query(`reassign owned by "${parent}" to current_user`)
          .catch(() => undefined);
        await one.pool.query(`drop role if exists "${child}"`);
        await one.pool.query(`drop role if exists "${parent}"`);
        await one.pool.end();
      }
    });
  });

  it("GET /api/health is 200 for the app role and 503 for the owner", async () => {
    const original = process.env.DATABASE_URL_APP;
    try {
      process.env.DATABASE_URL_APP = t.appUrl;
      await closeDb();
      const req = () => new Request("http://localhost:3000/api/health");
      // Re-evaluating the route registers its endpoint again; start from an empty registry.
      const fresh = async () => {
        vi.resetModules();
        (await import("@/server/kit/registry")).resetRegistry();
        return import("@/app/api/health/route");
      };
      let route = await fresh();
      let res = await route.GET(req());
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ db: "ok", rls: "enforced" });

      process.env.DATABASE_URL_APP = t.ownerUrl;
      await (await import("../client")).closeDb();
      route = await fresh();
      res = await route.GET(req());
      expect(res.status).toBe(503);
      await (await import("../client")).closeDb();
    } finally {
      if (original === undefined) delete process.env.DATABASE_URL_APP;
      else process.env.DATABASE_URL_APP = original;
    }
  });
});

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { AUTH_TABLES, SYSTEM_TABLES, TENANT_TABLES } from "../schema";

describe("table classes (static)", () => {
  it("lists are disjoint", () => {
    const all = [...TENANT_TABLES, ...AUTH_TABLES, ...SYSTEM_TABLES];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe.skipIf(!dbAvailable)("catalog", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
  });
  afterAll(async () => {
    await t.close();
  });

  const q = async <R extends object>(text: string, params: unknown[] = []) =>
    (await t.owner.pool.query<R>(text, params)).rows;

  it("every public table is in exactly one class", async () => {
    const rows = await q<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    const actual = rows.map((r) => r.tablename).sort();
    const expected = [...TENANT_TABLES, ...AUTH_TABLES, ...SYSTEM_TABLES].sort();
    expect(actual).toEqual(expected);
  });

  it.each([...TENANT_TABLES])(
    "%s: organization_id NOT NULL, RLS on, one all-command policy on app_org(), not owned by the app role",
    async (table) => {
      const [col] = await q<{ is_nullable: string }>(
        `select is_nullable from information_schema.columns
         where table_schema = 'public' and table_name = $1 and column_name = 'organization_id'`,
        [table],
      );
      expect(col?.is_nullable).toBe("NO");

      const [cls] = await q<{ relrowsecurity: boolean; owner: string }>(
        `select c.relrowsecurity, pg_get_userbyid(c.relowner) as owner
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = $1`,
        [table],
      );
      expect(cls?.relrowsecurity).toBe(true);
      expect(cls?.owner).not.toBe("teamboard_app");

      const policies = await q<{ cmd: string; qual: string; with_check: string }>(
        `select cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = $1`,
        [table],
      );
      expect(policies).toHaveLength(1);
      expect(policies[0]?.cmd).toBe("ALL");
      expect(policies[0]?.qual).toContain("app_org()");
      expect(policies[0]?.with_check).toContain("app_org()");
    },
  );

  it("auth and system tables carry no policies", async () => {
    const rows = await q<{ tablename: string }>(
      "select tablename from pg_policies where schemaname = 'public' and tablename <> all($1)",
      [[...TENANT_TABLES]],
    );
    expect(rows).toEqual([]);
  });

  it("the app role has no TRUNCATE on any table and no USAGE on the drizzle schema", async () => {
    const tables = await q<{ tablename: string }>(
      "select tablename from pg_tables where schemaname = 'public'",
    );
    expect(tables.length).toBeGreaterThan(0);
    for (const { tablename } of tables) {
      const [r] = await q<{ trunc: boolean }>(
        "select has_table_privilege('teamboard_app', format('public.%I', $1::text), 'TRUNCATE') as trunc",
        [tablename],
      );
      expect(r?.trunc, tablename).toBe(false);
    }
    const [s] = await q<{ drizzle: boolean; pub_create: boolean }>(
      `select has_schema_privilege('teamboard_app', 'drizzle', 'USAGE') as drizzle,
              has_schema_privilege('teamboard_app', 'public', 'CREATE') as pub_create`,
    );
    expect(s).toEqual({ drizzle: false, pub_create: false });
  });

  it("the app role owns no objects and has no role memberships", async () => {
    const owned = await q<{ what: string }>(
      `select 'class:' || relname as what from pg_class where relowner = 'teamboard_app'::regrole
       union all select 'proc:' || proname from pg_proc where proowner = 'teamboard_app'::regrole
       union all select 'type:' || typname from pg_type where typowner = 'teamboard_app'::regrole
       union all select 'namespace:' || nspname from pg_namespace where nspowner = 'teamboard_app'::regrole`,
    );
    expect(owned).toEqual([]);
    const memberships = await q(
      "select 1 from pg_auth_members where member = 'teamboard_app'::regrole",
    );
    expect(memberships).toEqual([]);
  });

  it("a task's column must belong to the task's own board", async () => {
    await t.owner.pool.query("insert into organization (id, name, slug) values ('fk','FK','fk')");
    await t.owner.pool.query(
      `insert into boards (id, organization_id, name, created_by) values ('b1','fk','B1','u'), ('b2','fk','B2','u')`,
    );
    await t.owner.pool.query(
      `insert into board_columns (id, organization_id, board_id, name, position)
       values ('fkc1','fk','b1','C1','a0'), ('fkc2','fk','b2','C2','a0')`,
    );
    const insert = (id: string, column: string) =>
      t.owner.pool.query(
        `insert into tasks (id, organization_id, board_id, column_id, number, title, position, created_by)
         values ($1, 'fk', 'b1', $2, $3, 'T', 'a0', 'u')`,
        [id, column, Number(id.slice(1))],
      );
    await expect(insert("t1", "fkc2")).rejects.toThrow(/tasks_column_fk/);
    await expect(insert("t2", "fkc1")).resolves.toBeDefined();
    // Moving the task to a column of the other board is rejected as well.
    await expect(
      t.owner.pool.query("update tasks set column_id = 'fkc2' where id = 't2'"),
    ).rejects.toThrow(/tasks_column_fk/);
  });

  it('position columns are COLLATE "C": order is bytewise', async () => {
    await t.owner.pool.query("insert into organization (id, name, slug) values ('o','O','o')");
    await t.owner.pool.query(
      "insert into boards (id, organization_id, name, created_by) values ('b','o','B','u')",
    );
    const positions = ["a", "B", "a0", "Zz", "b", "a1"];
    for (const [i, p] of positions.entries()) {
      await t.owner.pool.query(
        "insert into board_columns (id, organization_id, board_id, name, position) values ($1,'o','b','n',$2)",
        [`c${i}`, p],
      );
    }
    const rows = await q<{ position: string }>(
      "select position from board_columns where board_id = 'b' order by position",
    );
    expect(rows.map((r) => r.position)).toEqual([...positions].sort());
    const [coll] = await q<{ collation_name: string }>(
      `select collation_name from information_schema.columns
       where table_name = 'tasks' and column_name = 'position'`,
    );
    expect(coll?.collation_name).toBe("C");
  });
});

import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { TENANT_TABLES } from "../schema";

type Table = (typeof TENANT_TABLES)[number];
type Stmt = [text: string, params: unknown[]];

/** Row factories: one INSERT per tenant table for organization `o`; `n` makes keys unique. */
const factories: Record<Table, (o: string, n: number) => Stmt> = {
  boards: (o, n) => [
    "insert into boards (id, organization_id, name, created_by) values ($1,$2,'B','u')",
    [`board-${o}-${n}`, o],
  ],
  board_columns: (o, n) => [
    "insert into board_columns (id, organization_id, board_id, name, position) values ($1,$2,$3,'C','a0')",
    [`col-${o}-${n}`, o, `board-${o}-0`],
  ],
  tasks: (o, n) => [
    `insert into tasks (id, organization_id, board_id, column_id, number, title, position, created_by)
     values ($1,$2,$3,$4,$5,'T','a0','u')`,
    [`task-${o}-${n}`, o, `board-${o}-0`, `col-${o}-0`, n + 1],
  ],
  board_events: (o, n) => [
    "insert into board_events (id, organization_id, board_id, seq, type, payload) values ($1,$2,$3,$4,'x','{}')",
    [`ev-${o}-${n}`, o, `board-${o}-0`, n + 1],
  ],
  audit_events: (o, n) => [
    `insert into audit_events (id, organization_id, actor_type, action, target_type, summary)
     values ($1,$2,'user','a','t','{}')`,
    [`au-${o}-${n}`, o],
  ],
  email_outbox: (o, n) => [
    "insert into email_outbox (id, organization_id, kind, to_email, payload) values ($1,$2,'k','e@x.test','{}')",
    [`em-${o}-${n}`, o],
  ],
  billing_customers: (o, n) => [
    "insert into billing_customers (organization_id, provider, customer_id) values ($1,'fake',$2)",
    [o, `cus-${o}-${n}`],
  ],
  subscriptions: (o) => [
    "insert into subscriptions (organization_id, provider, status) values ($1,'fake','active')",
    [o],
  ],
  usage_counters: (o, n) => [
    "insert into usage_counters (organization_id, metric, period_start) values ($1,$2,'2026-01-01')",
    [o, `m${n}`],
  ],
  webhook_events: (o, n) => [
    "insert into webhook_events (id, organization_id, provider, type, payload) values ($1,$2,'fake','t','{}')",
    [`wh-${o}-${n}`, o],
  ],
  ai_calls: (o, n) => [
    "insert into ai_calls (id, organization_id, feature, provider, status) values ($1,$2,'f','p','ok')",
    [`ai-${o}-${n}`, o],
  ],
};

/** Insertion order respects composite foreign keys. */
const SEED_ORDER: Table[] = [
  "boards",
  "board_columns",
  ...TENANT_TABLES.filter((t) => t !== "boards" && t !== "board_columns"),
];

const A = "org-a";
const B = "org-b";

describe("factories", () => {
  it("cover exactly TENANT_TABLES", () => {
    expect(Object.keys(factories).sort()).toEqual([...TENANT_TABLES].sort());
  });
});

describe.skipIf(!dbAvailable)("RLS isolation as teamboard_app", () => {
  let t: TestDatabase;

  /** Runs `fn` in a rolled-back transaction as the app role with `app.org_id` = org (or unset). */
  async function asApp<T>(org: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await t.app.pool.connect();
    try {
      await c.query("begin");
      if (org !== null) await c.query("select set_config('app.org_id', $1, true)", [org]);
      return await fn(c);
    } finally {
      await c.query("rollback");
      c.release();
    }
  }
  const attempt = (c: PoolClient, text: string, params: unknown[] = []) =>
    c.query("savepoint s").then(() =>
      c.query(text, params).then(
        (r) => ({ ok: true as const, rowCount: r.rowCount ?? 0 }),
        async (e: Error) => {
          await c.query("rollback to savepoint s");
          return { ok: false as const, message: e.message };
        },
      ),
    );

  beforeAll(async () => {
    t = await createTestDatabase();
    for (const org of [A, B]) {
      await t.owner.pool.query("insert into organization (id, name, slug) values ($1,$1,$1)", [
        org,
      ]);
      for (const table of SEED_ORDER) {
        const [text, params] = factories[table](org, 0);
        await t.owner.pool.query(text, params);
      }
    }
  });
  afterAll(async () => {
    await t.close();
  });

  describe.each([
    ["no context", null],
    ["another organization's context", B],
  ] as const)("%s", (_label, ctxOrg) => {
    it.each([...TENANT_TABLES])(
      "%s: select 0 rows of org A, insert rejected, update and delete affect 0",
      async (table) => {
        await asApp(ctxOrg, async (c) => {
          const sel = await c.query(
            `select count(*)::int as n from ${table} where organization_id = $1`,
            [A],
          );
          expect(sel.rows[0].n).toBe(0);
          if (ctxOrg === null) {
            const all = await c.query(`select count(*)::int as n from ${table}`);
            expect(all.rows[0].n).toBe(0);
          }

          const [text, params] = factories[table](A, 7);
          const ins = await attempt(c, text, params);
          expect(ins).toMatchObject({ ok: false });
          expect(ins.ok === false && ins.message).toMatch(/row-level security/);

          // Append-only logs may refuse UPDATE/DELETE outright (no privilege); otherwise 0 rows.
          for (const stmt of [
            `update ${table} set organization_id = organization_id where organization_id = $1`,
            `delete from ${table} where organization_id = $1`,
          ]) {
            const r = await attempt(c, stmt, [A]);
            if (r.ok) expect(r.rowCount).toBe(0);
            else expect(r.message).toMatch(/permission denied/);
          }
        });
      },
    );
  });

  it.each([...TENANT_TABLES])(
    "%s: the right context sees its own row and writes new ones",
    async (table) => {
      await asApp(A, async (c) => {
        const sel = await c.query(`select count(*)::int as n from ${table}`);
        expect(sel.rows[0].n).toBe(1);
        const [text, params] = factories[table](A, 9);
        if (table === "billing_customers" || table === "subscriptions") return; // one row per org
        expect((await c.query(text, params)).rowCount).toBe(1);
      });
    },
  );

  it.each(["audit_events", "board_events"] as const)(
    "%s: UPDATE, DELETE and TRUNCATE are denied even with the right context",
    async (table) => {
      await asApp(A, async (c) => {
        for (const stmt of [
          `update ${table} set organization_id = organization_id`,
          `delete from ${table}`,
          `truncate ${table}`,
        ]) {
          const r = await attempt(c, stmt);
          expect(r).toMatchObject({ ok: false });
          expect(r.ok === false && r.message).toMatch(/permission denied/);
        }
        const [text, params] = factories[table](A, 3);
        expect((await attempt(c, text, params)).ok).toBe(true);
      });
    },
  );

  it("a task cannot reference another organization's board, even as the owner role", async () => {
    await expect(
      t.owner.pool.query(
        `insert into tasks (id, organization_id, board_id, column_id, number, title, position, created_by)
         values ('x', $1, $2, $3, 99, 'T', 'a0', 'u')`,
        [A, `board-${B}-0`, `col-${A}-0`],
      ),
    ).rejects.toThrow(/foreign key/);
    await expect(
      t.owner.pool.query(
        `insert into tasks (id, organization_id, board_id, column_id, number, title, position, created_by)
         values ('y', $1, $2, $3, 99, 'T', 'a0', 'u')`,
        [A, `board-${A}-0`, `col-${B}-0`],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  describe("app_resolve_billing_org", () => {
    it("resolves a known customer with no context set; null for unknown", async () => {
      await asApp(null, async (c) => {
        const hit = await c.query("select app_resolve_billing_org('fake', $1) as org", [
          `cus-${A}-0`,
        ]);
        expect(hit.rows[0].org).toBe(A);
        const miss = await c.query("select app_resolve_billing_org('fake', 'nope') as org");
        expect(miss.rows[0].org).toBeNull();
        // The direct read is still blocked by RLS.
        expect((await c.query("select count(*)::int as n from billing_customers")).rows[0].n).toBe(
          0,
        );
      });
    });

    it("is executable by teamboard_app only (no PUBLIC grant)", async () => {
      const { rows } = await t.owner.pool.query<{ acl: string; secdef: boolean }>(
        "select proacl::text as acl, prosecdef as secdef from pg_proc where proname = 'app_resolve_billing_org'",
      );
      expect(rows[0]?.secdef).toBe(true);
      expect(rows[0]?.acl).toContain("teamboard_app=X");
      expect(rows[0]?.acl).not.toMatch(/[{,]=X/);
    });
  });
});

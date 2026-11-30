import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, getDb } from "@/db/client";
import { dbAvailable } from "@/test/db-harness";
import type { Endpoint } from "@/server/kit/endpoint";
import { listEndpoints } from "@/server/kit/registry";
import { loadCases, printSummary } from "./cases";
import { buildWorld, type World } from "./harness";

// The owner pass runs the same pipeline on the owner role (RLS bypassed), so the endpoint's own
// scoping is proven without the database layer. The runtime refuses a non-app role, so that guard
// is switched off for this pass only.
const guard = vi.hoisted(() => ({ enforce: true }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return {
    ...actual,
    ensureAppRole: () => (guard.enforce ? actual.ensureAppRole() : Promise.resolve(null)),
  };
});

import.meta.glob(["../*.ts", "!../*.test.ts"], { eager: true });
const cases = loadCases();
const endpoints = () =>
  (listEndpoints() as unknown as Endpoint<unknown>[]).filter(
    (e) => cases.get(e.id)?.isolation !== "public",
  );

const emptyish = (data: unknown) =>
  data === null ||
  data === false ||
  data === undefined ||
  (Array.isArray(data) && data.length === 0);

const table = new Map<string, Record<string, string>>();

describe.skipIf(!dbAvailable)(
  "tenant isolation: organization b's owner with organization a's IDs",
  () => {
    let w: World;
    beforeAll(async () => {
      w = await buildWorld();
    }, 120_000);
    afterAll(async () => {
      await w.close();
      printSummary(
        "isolation: endpoint x layer",
        ["endpoint", "app role (RLS + filter)", "owner role (filter only)"],
        [...table.entries()].map(([id, r]) => [id, r.app ?? "-", r.owner ?? "-"]),
      );
    });
    afterEach(async () => {
      await w.reset();
    });

    for (const layer of ["app", "owner"] as const) {
      describe(`as the ${layer} role`, () => {
        beforeAll(async () => {
          guard.enforce = layer === "app";
          process.env.DATABASE_URL_APP = layer === "app" ? w.db.appUrl : w.db.ownerUrl;
          await closeDb();
        });

        it("is connected as the intended role", async () => {
          const res = await getDb().execute<{ u: string }>(sql`select current_user as u`);
          const expected =
            layer === "app" ? new URL(w.db.appUrl).username : new URL(w.db.ownerUrl).username;
          expect(res.rows[0]?.u).toBe(decodeURIComponent(expected));
        });

        it("has a case for every non-public endpoint", () => {
          for (const e of endpoints()) expect(cases.has(e.id), e.id).toBe(true);
        });

        it.each(endpoints().map((e) => e.id))("%s", async (id) => {
          const ep = endpoints().find((e) => e.id === id)!;
          const c = cases.get(id)!;
          const user = w.b.users.owner;
          const before = await w.counts(w.a.id);
          const caller = ep.access.kind === "org" ? await w.ctxOf(user) : await w.userCtxOf(user);
          const res = await ep.run(caller, c.input(w));

          if (c.isolation === "not_found") {
            expect(res).toMatchObject({ ok: false, error: { code: "not_found" } });
          } else if (c.isolation === "own_only") {
            const allowed = !res.ok && (c.alsoAllow ?? []).includes(res.error.code);
            expect(res.ok || allowed, JSON.stringify(res)).toBe(true);
          } else if (c.isolation === "empty") {
            expect(res.ok && emptyish(res.data), JSON.stringify(res)).toBe(true);
          }
          const text = JSON.stringify(res);
          for (const foreign of w.a.ids) expect(text, `leaks ${foreign}`).not.toContain(foreign);
          expect(await w.counts(w.a.id)).toEqual(before);
          table.set(id, { ...table.get(id), [layer]: c.isolation });
        });
      });
    }
  },
);

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { can, type Action, type Resource } from "@teamboard/shared/permissions";
import { ROLES } from "@teamboard/shared/roles";
import { dbAvailable } from "@/test/db-harness";
import type { Endpoint } from "@/server/kit/endpoint";
import { listEndpoints } from "@/server/kit/registry";
import { loadCases, printSummary } from "./cases";
import { buildWorld, type World } from "./harness";

import.meta.glob(["../*.ts", "!../*.test.ts"], { eager: true });
const cases = loadCases();
const all = () => listEndpoints() as unknown as Endpoint<unknown>[];
const orgEndpoints = () => all().filter((e) => e.access.kind === "org");

const table = new Map<string, Record<string, string>>();
const note = (id: string, column: string, value: string) =>
  table.set(id, { ...table.get(id), [column]: value });

describe.skipIf(!dbAvailable)("permissions: 4 roles x every org endpoint", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await w.close();
    printSummary(
      "permissions: endpoint x check (allow/deny from can(); anon = unauthenticated)",
      ["endpoint", "access", ...ROLES, "anon"],
      all().map((e) => {
        const r = table.get(e.id) ?? {};
        const access = e.access.kind === "org" ? e.access.permission.join(".") : `${e.access.kind}`;
        return [e.id, access, ...ROLES.map((role) => r[role] ?? "-"), r.anon ?? "-"];
      }),
    );
  });
  afterEach(async () => {
    await w.reset(); // a permitted call may have mutated or deleted organization a
  });

  it.each(orgEndpoints().map((e) => e.id))("%s", async (id) => {
    const ep = orgEndpoints().find((e) => e.id === id)!;
    if (ep.access.kind !== "org") throw new Error("unreachable");
    const [resource, action] = ep.access.permission;
    const c = cases.get(id);
    expect(c, `no case for ${id}`).toBeDefined();
    for (const role of ROLES) {
      const res = await ep.run(await w.ctxOf(w.a.users[role]), c!.input(w));
      const allowed = can(role, resource as Resource, action as Action);
      if (allowed) {
        expect(res.ok || res.error.code, `${role} should pass the matrix`).not.toBe("forbidden");
        expect(res.ok || res.error.code).not.toBe("unauthenticated");
      } else {
        expect(res, `${role} should be forbidden`).toMatchObject({
          ok: false,
          error: { code: "forbidden" },
        });
      }
      note(id, role, allowed ? "allow" : "deny");
      await w.reset();
    }
  });

  it.each(
    all()
      .filter((e) => e.access.kind !== "public")
      .map((e) => e.id),
  )("%s rejects a caller without a session", async (id) => {
    const ep = all().find((e) => e.id === id)!;
    const res = await ep.run(null, cases.get(id)!.input(w));
    expect(res).toMatchObject({ ok: false, error: { code: "unauthenticated" } });
    note(id, "anon", "401");
  });

  it.each(
    all()
      .filter((e) => e.access.kind === "public")
      .map((e) => e.id),
  )("%s (public) passes its route checks", async (id) => {
    const c = cases.get(id);
    expect(c?.check, `public endpoint ${id} needs a check`).toBeTypeOf("function");
    await c!.check!(w);
    note(id, "anon", "public");
  });
});

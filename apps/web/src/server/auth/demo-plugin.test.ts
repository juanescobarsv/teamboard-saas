import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seed } from "@/db/seed";
import {
  DEMO_USERS_BY_ORG,
  MULTI_ORG_USER,
  SEED_ORGS,
  SEED_USERS,
} from "@/lib/seed-manifest";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { createAuth } from "./auth";
import { demoAccounts } from "./demo-plugin";
import { allowlistedHandler } from "./http-allowlist";
import { resolveSessionContextsWith } from "./org-context";
import { txBoundDb } from "./tx-adapter";

const BASE = "http://localhost:3000";
const secret = () => randomBytes(24).toString("hex");
const post = (body: unknown, ip = "198.51.100.1") =>
  new Request(`${BASE}/api/auth/demo/sign-in`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });

describe("demoAccounts", () => {
  it("offers one account per role and organization of the seed manifest", () => {
    const expected = Object.values(DEMO_USERS_BY_ORG).reduce(
      (n, roles) => n + Object.keys(roles).length,
      0,
    );
    const accounts = demoAccounts();
    expect(accounts).toHaveLength(expected);
    expect(new Set(accounts.map((a) => `${a.org}:${a.role}`)).size).toBe(expected);
  });
});

describe.skipIf(!dbAvailable)("demo sign-in plugin", () => {
  let t: TestDatabase;
  beforeAll(async () => {
    t = await createTestDatabase();
    await seed(t.owner.db, {
      referenceDate: new Date("2026-11-29T12:00:00Z"),
      rngSeed: 1,
    });
  }, 60_000);
  afterAll(async () => {
    await t.close();
  });

  const build = (demoMode: boolean, signInMax = 50) => {
    const auth = createAuth(txBoundDb(t.app.db), secret(), {
      baseURL: BASE,
      demoMode,
      signInMax,
    });
    return { auth, handler: allowlistedHandler((r) => auth.handler(r), { demo: demoMode }) };
  };

  it("flag off: the endpoint is not registered and not allowlisted (404)", async () => {
    const { auth, handler } = build(false);
    expect((await handler(post({ email: SEED_USERS.avery.email }))).status).toBe(404);
    // Even bypassing the allowlist, the plugin is not there.
    expect((await auth.handler(post({ email: SEED_USERS.avery.email }))).status).toBe(404);
  });

  it("flag on: signs in a seeded user with the chosen organization active", async () => {
    const { auth, handler } = build(true);
    const res = await handler(
      post({ email: SEED_USERS[MULTI_ORG_USER].email, organization: "globex" }),
    );
    expect(res.status).toBe(200);
    const cookie = res.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const ctx = await resolveSessionContextsWith(auth, t.app.db, new Headers({ cookie }));
    expect(ctx.user?.email).toBe(SEED_USERS[MULTI_ORG_USER].email);
    expect(ctx.org).toMatchObject({ organizationId: SEED_ORGS.globex.id, role: "member" });
  });

  it("flag on: an email outside the seed manifest, or an organization the user is not in, is 404", async () => {
    const { handler } = build(true);
    expect((await handler(post({ email: "stranger@example.com" }))).status).toBe(404);
    expect(
      (await handler(post({ email: SEED_USERS.avery.email, organization: "globex" }))).status,
    ).toBe(404);
    expect((await handler(post({}))).status).toBe(400);
  });

  it("flag on: is rate limited", async () => {
    const { handler } = build(true, 2);
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) {
      statuses.push((await handler(post({ email: "stranger@example.com" }, ip))).status);
    }
    expect(statuses).toEqual([404, 404, 429]);
  });
});

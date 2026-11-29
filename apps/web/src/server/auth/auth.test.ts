import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { RESOURCES, actionsOf, can } from "@teamboard/shared/permissions";
import { ROLES } from "@teamboard/shared/roles";
import { member, invitation } from "@/db/schema/auth";
import { createTxRunner } from "@/db/tx";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { INVITATION_EXPIRES_IN_SECONDS, createAuth } from "./auth";
import { roles } from "./access-control";
import { AUTH_HTTP_ALLOWLIST, allowlistedHandler } from "./http-allowlist";
import { resolveOrgContextWith, resolveSessionContextsWith } from "./org-context";
import { txBoundDb } from "./tx-adapter";

const BASE = "http://localhost:3000";
const secret = () => randomBytes(24).toString("hex");

describe("Better Auth roles are built from the shared matrix", () => {
  it("role permission equals can() for every statement, role and action", () => {
    let cells = 0;
    for (const role of ROLES) {
      for (const resource of RESOURCES) {
        for (const action of actionsOf(resource)) {
          const res = roles[role].authorize({ [resource]: [action] } as never);
          expect(res.success, `${role} ${resource}.${action}`).toBe(
            can(role, resource, action as never),
          );
          cells++;
        }
      }
    }
    expect(cells).toBe(ROLES.length * RESOURCES.flatMap((r) => actionsOf(r)).length);
  });
});

describe("http allowlist (no database)", () => {
  it("lists only sign-up, sign-in, sign-out and get-session", () => {
    expect([...AUTH_HTTP_ALLOWLIST].sort()).toEqual(
      ["GET /get-session", "POST /sign-in/email", "POST /sign-out", "POST /sign-up/email"].sort(),
    );
  });

  it("every other path of Better Auth, including the organization plugin's, is 404; allowed ones pass through", async () => {
    const auth = createAuth({} as never, secret(), { baseURL: BASE });
    const inner = vi.fn(async () => new Response("inner", { status: 200 }));
    const handler = allowlistedHandler(inner);
    type Ep = { path?: string; options?: { method?: string | string[] } };
    const endpoints = (Object.values(auth.api) as Ep[]).filter(
      (e): e is Required<Pick<Ep, "path">> & Ep => !!e.path,
    );
    const paths = endpoints.map((e) => e.path);
    // The plugin's own endpoint list is part of what is enumerated.
    const ctx = await auth.$context;
    const orgPlugin = (ctx.options.plugins as { id: string; endpoints: Record<string, Ep> }[]).find(
      (p) => p.id === "organization",
    )!;
    const pluginPaths = Object.values(orgPlugin.endpoints).flatMap((e) => (e.path ? [e.path] : []));
    expect(pluginPaths.length).toBeGreaterThan(15);
    for (const p of pluginPaths) expect(paths).toContain(p);

    let blocked = 0;
    for (const e of endpoints) {
      const methods = ([] as string[]).concat(e.options?.method ?? ["GET", "POST"]);
      for (const m of methods) {
        const method = m === "*" ? "POST" : m;
        const allowed = AUTH_HTTP_ALLOWLIST.has(`${method} ${e.path}`);
        inner.mockClear();
        const res = await handler(new Request(`${BASE}/api/auth${e.path}`, { method }));
        if (allowed) {
          expect(res.status).toBe(200);
        } else {
          expect(res.status, `${method} ${e.path}`).toBe(404);
          expect(inner).not.toHaveBeenCalled();
          blocked++;
        }
      }
    }
    expect(blocked).toBeGreaterThan(30);
    // Wrong method on an allowed path, trailing slash and unknown paths.
    expect(
      (await handler(new Request(`${BASE}/api/auth/sign-in/email`, { method: "GET" }))).status,
    ).toBe(404);
    expect(
      (await handler(new Request(`${BASE}/api/auth/organization/create`, { method: "POST" })))
        .status,
    ).toBe(404);
    expect((await handler(new Request(`${BASE}/api/auth/get-session/`))).status).toBe(200);
    expect((await handler(new Request(`${BASE}/api/auth/nope`))).status).toBe(404);
  });
});

describe.skipIf(!dbAvailable)("auth against Postgres", () => {
  let t: TestDatabase;
  let auth: ReturnType<typeof createAuth>;
  const runner = () => createTxRunner(() => t.app.db);
  const password = randomBytes(12).toString("hex");

  beforeAll(async () => {
    t = await createTestDatabase();
    auth = createAuth(txBoundDb(t.app.db), secret(), { baseURL: BASE, signInMax: 3 });
  });
  afterAll(async () => {
    await t.close();
  });

  async function signUp(label: string) {
    const email = `${label}-${randomBytes(4).toString("hex")}@example.test`;
    const { headers, response } = await auth.api.signUpEmail({
      body: { name: label, email, password },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    return { email, userId: response.user.id, headers: new Headers({ cookie }) };
  }

  async function ownerWithOrg(label: string) {
    const u = await signUp(label);
    const org = await auth.api.createOrganization({
      body: { name: label, slug: `${label}-${randomBytes(4).toString("hex")}` },
      headers: u.headers,
    });
    return { ...u, orgId: org!.id };
  }

  it("signs up with email and password without verification and reads the session", async () => {
    const u = await signUp("plain");
    const session = await auth.api.getSession({ headers: u.headers });
    expect(session?.user.id).toBe(u.userId);
  });

  describe("transaction-bound adapter (ADR-014)", () => {
    it("createInvitation inside withOrgTx is absent after a throw and present after a return", async () => {
      const o = await ownerWithOrg("txorg");
      const email = `invitee-${randomBytes(4).toString("hex")}@example.test`;
      const ctx = { organizationId: o.orgId, userId: o.userId };
      const count = async () =>
        (await t.owner.db.select().from(invitation).where(eq(invitation.email, email))).length;

      await expect(
        runner().withOrgTx(ctx, async () => {
          await auth.api.createInvitation({
            body: { email, role: "member", organizationId: o.orgId },
            headers: o.headers,
          });
          throw new Error("boom");
        }),
      ).rejects.toThrow("boom");
      expect(await count()).toBe(0);

      await runner().withOrgTx(ctx, async () => {
        await auth.api.createInvitation({
          body: { email, role: "member", organizationId: o.orgId },
          headers: o.headers,
        });
      });
      const [row] = await t.owner.db.select().from(invitation).where(eq(invitation.email, email));
      expect(row).toBeDefined();
      // 48 h expiry
      const ttl = (row!.expiresAt.getTime() - row!.createdAt.getTime()) / 1000;
      expect(Math.abs(ttl - INVITATION_EXPIRES_IN_SECONDS)).toBeLessThan(60);
    });
  });

  describe("resolveOrgContext", () => {
    it("returns the context for a member with an active organization", async () => {
      const o = await ownerWithOrg("ctx");
      const ctx = await resolveOrgContextWith(auth, t.app.db, o.headers);
      expect(ctx).toMatchObject({ organizationId: o.orgId, userId: o.userId, role: "owner" });
    });

    it("is null with no session, no active organization, or no membership", async () => {
      expect(await resolveOrgContextWith(auth, t.app.db, new Headers())).toBeNull();
      const u = await signUp("noorg");
      expect(await resolveOrgContextWith(auth, t.app.db, u.headers)).toBeNull();

      const o = await ownerWithOrg("gone");
      await t.owner.db.delete(member).where(eq(member.userId, o.userId));
      expect(await resolveOrgContextWith(auth, t.app.db, o.headers)).toBeNull();
    });

    it("session contexts: a user with no active organization is { user, org: null }", async () => {
      const u = await signUp("sessonly");
      const res = await resolveSessionContextsWith(auth, t.app.db, u.headers);
      expect(res.user).not.toBeNull();
      expect(res.user?.userId).toBe(u.userId);
      expect(res.org).toBeNull();
      expect(await resolveSessionContextsWith(auth, t.app.db, new Headers())).toEqual({
        user: null,
        org: null,
      });
    });

    it("sees a role change on the next call", async () => {
      const o = await ownerWithOrg("role");
      expect((await resolveOrgContextWith(auth, t.app.db, o.headers))?.role).toBe("owner");
      await t.owner.db.update(member).set({ role: "viewer" }).where(eq(member.userId, o.userId));
      expect((await resolveOrgContextWith(auth, t.app.db, o.headers))?.role).toBe("viewer");
    });
  });

  describe("rate limit", () => {
    it("answers 429 on request N+1 to sign-in (database storage)", async () => {
      const handler = allowlistedHandler((req) => auth.handler(req));
      const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
      const attempt = () =>
        handler(
          new Request(`${BASE}/api/auth/sign-in/email`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": ip },
            body: JSON.stringify({ email: "nobody@example.test", password }),
          }),
        );
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await attempt()).status);
      expect(statuses.slice(0, 3).every((s) => s !== 429)).toBe(true);
      expect(statuses[3]).toBe(429);
      const { rows } = await t.owner.pool.query("select count from rate_limit");
      expect(rows.length).toBeGreaterThan(0);
    });
  });
});

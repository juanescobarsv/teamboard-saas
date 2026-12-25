import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { closeDb } from "@/db/client";
import { seed, seedDigest } from "@/db/seed";
import { resetEnvCache } from "@/lib/env";
import { SEED_ORGS, SEED_USERS } from "@/lib/seed-manifest";
import {
  resolveUserContextWith,
  unsafeMintOrgContext,
  type OrgContext,
} from "@/server/auth/org-context";
import { createAuth } from "@/server/auth/auth";
import { archive, create as createBoard, rename } from "@/server/endpoints/boards";
import {
  acceptInvitation,
  changeRole,
  invite,
  leave,
  removeMember,
  revokeInvitation,
} from "@/server/endpoints/members";
import { withOrgTx } from "@/db/tx";
import { authorizeAiCall, closeGuardDb } from "@/server/ai/budget";
import { create as createOrg, remove } from "@/server/endpoints/org";
import { createTestDatabase, dbAvailable, type TestDatabase } from "@/test/db-harness";
import { DEMO_LOCKED_MESSAGE, DEMO_USER_LOCKED_MESSAGE } from "./demo-guard";

/** Anyone can be the seeded owner on the public demo, so these calls must change nothing there. */
describe.skipIf(!dbAvailable)("demo guard (real Postgres, canonical seed)", () => {
  let db: TestDatabase;
  let owner: OrgContext;
  const board = "seed-board-acme-q4-launch";

  const useDemoMode = (on: boolean) => {
    vi.stubEnv("DEMO_MODE", on ? "true" : "false");
    resetEnvCache();
  };

  beforeAll(async () => {
    db = await createTestDatabase();
    vi.stubEnv("DATABASE_URL_APP", db.appUrl);
    vi.stubEnv("BETTER_AUTH_SECRET", "a".repeat(32));
    vi.stubEnv("BILLING_FAKE_WEBHOOK_SECRET", "b".repeat(32));
    await closeDb();
  }, 120_000);
  beforeEach(async () => {
    await seed(db.owner.db, { referenceDate: new Date("2026-12-15T12:00:00Z"), rngSeed: 20261129 });
    owner = unsafeMintOrgContext({
      organizationId: SEED_ORGS.acme.id,
      userId: SEED_USERS.avery.id,
      role: "owner",
    });
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    resetEnvCache();
    await closeDb();
    await closeGuardDb();
    await db.close();
  });

  const attempts: [string, () => Promise<{ ok: boolean }>][] = [
    ["org.delete", () => remove.run(owner, {})],
    ["members.remove", () => removeMember.run(owner, { userId: SEED_USERS.casey.id })],
    [
      "members.changeRole",
      () => changeRole.run(owner, { userId: SEED_USERS.casey.id, role: "owner" }),
    ],
    ["members.leave", () => leave.run(owner, {})],
    ["members.invite", () => invite.run(owner, { email: "new@example.com", role: "member" })],
    ["invitations.revoke", () => revokeInvitation.run(owner, { invitationId: "any" })],
    ["boards.rename", () => rename.run(owner, { boardId: board, name: "Defaced" })],
    ["boards.archive", () => archive.run(owner, { boardId: board })],
  ];

  it("refuses every destructive call by a seeded owner and leaves the seed byte-identical", async () => {
    useDemoMode(true);
    const before = await seedDigest(db.owner.db);
    for (const [name, call] of attempts) {
      expect(await call(), name).toMatchObject({
        ok: false,
        error: { code: "forbidden", message: DEMO_LOCKED_MESSAGE },
      });
    }
    expect(await seedDigest(db.owner.db)).toBe(before);
  });

  it("refuses an invitation to a seeded organization that was created before the lock", async () => {
    const email = "outsider@example.com";
    const auth = createAuth(db.owner.db, "a".repeat(32), { baseURL: "http://localhost:3000" });
    const { headers } = await auth.api.signUpEmail({
      body: { name: "Outsider", email, password: crypto.randomUUID() },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const outsider = await resolveUserContextWith(auth, new Headers({ cookie }));
    await db.owner.db.execute(sql`
      insert into invitation (id, organization_id, email, role, status, expires_at, inviter_id)
      values ('pre-lock', ${SEED_ORGS.acme.id}, ${email}, 'owner', 'pending', now() + interval '1 day', ${SEED_USERS.avery.id})`);
    const joined = () =>
      db.owner.db.execute(
        sql`select 1 from member m join "user" u on u.id = m.user_id where u.email = ${email}`,
      );

    useDemoMode(true);
    expect(await acceptInvitation.run(outsider, { invitationId: "pre-lock" })).toMatchObject({
      ok: false,
      error: { code: "forbidden", message: DEMO_LOCKED_MESSAGE },
    });
    expect((await joined()).rows).toHaveLength(0);

    // The invitation itself was valid: only the lock stopped it.
    useDemoMode(false);
    expect(await acceptInvitation.run(outsider, { invitationId: "pre-lock" })).toMatchObject({
      ok: true,
    });
    expect((await joined()).rows).toHaveLength(1);
  });

  it("keeps a seeded user out of organizations that visitors create", async () => {
    const auth = createAuth(db.owner.db, "a".repeat(32), {
      baseURL: "http://localhost:3000",
      demoMode: true,
    });
    const { headers } = await auth.handler(
      new Request("http://localhost:3000/api/auth/demo/sign-in", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({ email: SEED_USERS.casey.email }),
      }),
    );
    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const casey = await resolveUserContextWith(auth, new Headers({ cookie }));
    await db.owner.db.execute(
      sql`insert into organization (id, name, slug) values ('visitor-org', 'Visitor', 'visitor')`,
    );
    await db.owner.db.execute(sql`
      insert into invitation (id, organization_id, email, role, status, expires_at, inviter_id)
      values ('to-seeded', 'visitor-org', ${SEED_USERS.casey.email}, 'member', 'pending', now() + interval '1 day', ${SEED_USERS.avery.id})`);
    const memberships = async () =>
      (
        await db.owner.db.execute(
          sql`select organization_id from member where user_id = ${SEED_USERS.casey.id}`,
        )
      ).rows;
    const locked = { ok: false, error: { code: "forbidden", message: DEMO_USER_LOCKED_MESSAGE } };

    useDemoMode(true);
    expect(await createOrg.run(casey, { name: "Renamed demo" })).toMatchObject(locked);
    expect(await acceptInvitation.run(casey, { invitationId: "to-seeded" })).toMatchObject(locked);
    expect(await memberships()).toEqual([{ organization_id: SEED_ORGS.acme.id }]);

    // With the demo off a seeded user is an ordinary user.
    useDemoMode(false);
    expect(await acceptInvitation.run(casey, { invitationId: "to-seeded" })).toMatchObject({
      ok: true,
    });
  });

  it("keeps recorded answers available when the shared monthly quota is used up, but not live calls", async () => {
    const limit = PLAN_LIMITS[SEED_ORGS.acme.plan].aiActionsPerMonth;
    await db.owner.db.execute(
      sql`delete from usage_counters where organization_id = ${SEED_ORGS.acme.id}`,
    );
    await db.owner.db.execute(sql`
      insert into usage_counters (organization_id, metric, period_start, count)
      values (${SEED_ORGS.acme.id}, 'ai_actions', date_trunc('month', now() at time zone 'utc')::date, ${limit - 1})`);
    const call = (provider: "replay" | "claude-cli") =>
      withOrgTx(owner, (tx) => authorizeAiCall(tx, { provider }));

    useDemoMode(true);
    expect(await call("replay")).toMatchObject({ monthlyUsed: limit });
    expect(await call("replay")).toMatchObject({ monthlyUsed: limit });
    await expect(call("claude-cli")).rejects.toMatchObject({ code: "limit_reached" });
    useDemoMode(false);
    await expect(call("replay")).rejects.toMatchObject({ code: "limit_reached" });
  });

  it("leaves a board that a visitor created editable", async () => {
    useDemoMode(true);
    const made = await createBoard.run(owner, { name: "Visitor board" });
    if (!made.ok) throw new Error(made.error.message);
    expect(await archive.run(owner, { boardId: made.data.id })).toMatchObject({ ok: true });
  });

  it("does nothing with DEMO_MODE off: the owner can delete the organization", async () => {
    useDemoMode(false);
    await db.owner.db.execute(
      sql`update subscriptions set cancel_at_period_end = true where organization_id = ${owner.organizationId}`,
    );
    expect(await remove.run(owner, {})).toEqual({ ok: true, data: { deleted: true } });
  });
});

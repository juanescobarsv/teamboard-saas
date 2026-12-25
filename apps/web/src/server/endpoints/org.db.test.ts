import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { dbAvailable } from "@/test/db-harness";
import { buildWorld, type World } from "./__suites__/harness";
import { create, current, listMine, remove, setActive } from "./org";
import { invite } from "./members";

describe.skipIf(!dbAvailable)("organization endpoints", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await w.close();
  });

  it("org.current returns name, role and plan for every role", async () => {
    for (const role of ROLES) {
      const res = await current.run(await w.ctxOf(w.a.users[role]), {});
      expect(res).toEqual({
        ok: true,
        data: { id: w.a.id, name: w.a.name, role, plan: "free" },
      });
    }
  });

  it("org.create writes organization, owner membership, Free subscription, audit and active org together", async () => {
    const user = w.b.users.admin;
    const res = await create.run(await w.userCtxOf(user), { name: "  Acme Robotics  " });
    if (!res.ok) throw new Error(res.error.message);
    expect(res.data.name).toBe("Acme Robotics");
    const counts = await w.counts(res.data.id);
    expect(counts).toMatchObject({ member: 1, subscriptions: 1, audit_events: 1 });

    const sub = await w.db.owner.db.execute<{ plan: string; status: string }>(
      sql`select plan, status from subscriptions where organization_id = ${res.data.id}`,
    );
    expect(sub.rows[0]).toMatchObject({ plan: "free", status: "active" });

    const mine = await listMine.run(await w.userCtxOf(user), {});
    expect(mine).toMatchObject({ ok: true });
    if (!mine.ok) return;
    expect(mine.data.map((o) => [o.id, o.role]).sort()).toEqual(
      [
        [w.b.id, "admin"],
        [res.data.id, "owner"],
      ].sort(),
    );
    expect((await w.userCtxOf(user)).activeOrganizationId).toBe(res.data.id);
    // The new owner role resolves through the real session.
    const ctx = await w.ctxOf(user);
    expect(ctx).toMatchObject({ organizationId: res.data.id, role: "owner" });
  });

  it("org.create validates the name", async () => {
    const ctx = await w.userCtxOf(w.a.users.owner);
    for (const name of ["", "   ", "x".repeat(81)]) {
      expect(await create.run(ctx, { name })).toMatchObject({
        ok: false,
        error: { code: "invalid_input" },
      });
    }
  });

  it("org.setActive switches to an organization the user is in and 404s for any other", async () => {
    await w.reset();
    const user = w.a.users.member;
    expect(await setActive.run(await w.userCtxOf(user), { organizationId: w.b.id })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect((await w.userCtxOf(user)).activeOrganizationId).toBe(w.a.id);
    expect(await setActive.run(await w.userCtxOf(user), { organizationId: w.a.id })).toEqual({
      ok: true,
      data: { organizationId: w.a.id },
    });
    expect(await setActive.run(await w.userCtxOf(user), { organizationId: "nope" })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("org.setActive and org.create move only the calling session, not the user's other sessions", async () => {
    await w.reset();
    const user = w.a.users.member;
    await w.db.owner.db.execute(sql`
      insert into session (id, token, user_id, expires_at, active_organization_id, updated_at)
      values ('other-session', 'other-token', ${user.id}, now() + interval '1 day', ${w.a.id}, now())`);
    const other = async () =>
      (
        await w.db.owner.db.execute<{ org: string }>(
          sql`select active_organization_id as org from session where id = 'other-session'`,
        )
      ).rows[0]!.org;
    const made = await create.run(await w.userCtxOf(user), { name: "Second" });
    if (!made.ok) throw new Error(made.error.message);
    expect((await w.userCtxOf(user)).activeOrganizationId).toBe(made.data.id);
    expect(await other()).toBe(w.a.id);
    await w.db.owner.db.execute(
      sql`update session set active_organization_id = null where id = 'other-session'`,
    );
    expect(await setActive.run(await w.userCtxOf(user), { organizationId: w.a.id })).toMatchObject({
      ok: true,
    });
    expect((await w.userCtxOf(user)).activeOrganizationId).toBe(w.a.id);
    expect(await other()).toBeNull();
  });

  it("org.delete is owner only and cascades every tenant row, leaving other organizations alone", async () => {
    await w.reset();
    const bBefore = await w.counts(w.b.id);
    for (const role of ["admin", "member", "viewer"] as const) {
      const res = await remove.run(await w.ctxOf(w.a.users[role]), {});
      expect(res).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    expect(Object.values(await w.counts(w.a.id)).every((n) => n > 0)).toBe(true);

    const res = await remove.run(await w.ctxOf(w.a.users.owner), {});
    expect(res).toEqual({ ok: true, data: { deleted: true } });
    expect(Object.values(await w.counts(w.a.id)).every((n) => n === 0)).toBe(true);
    expect(await w.counts(w.b.id)).toEqual(bBefore);
    // Sessions of the deleted organization no longer resolve an organization context.
    await expect(w.ctxOf(w.a.users.owner)).rejects.toThrow(/no organization context/);
  });

  it("org.delete refuses while a subscription renews, and works once it is set to end", async () => {
    await w.reset();
    const ctx = await w.ctxOf(w.a.users.owner);
    const set = (status: string, plan: "pro" | "free", ends: boolean) =>
      w.db.owner.db.execute(sql`update subscriptions
        set subscription_id = 'sub_1', status = ${status}, plan = ${plan}, cancel_at_period_end = ${ends}
        where organization_id = ${w.a.id}`);
    for (const status of ["active", "past_due"]) {
      await set(status, "pro", false);
      expect(await remove.run(ctx, {})).toMatchObject({ ok: false, error: { code: "conflict" } });
    }
    expect((await w.counts(w.a.id)).subscriptions).toBe(1);
    await set("active", "pro", true);
    expect(await remove.run(ctx, {})).toMatchObject({ ok: true });
    await w.reset();
    await set("canceled", "free", false);
    expect(await remove.run(await w.ctxOf(w.a.users.owner), {})).toMatchObject({ ok: true });
  });

  it("org.delete and an owner invitation at the same time do not deadlock, 20 rounds", async () => {
    for (let round = 0; round < 20; round++) {
      await w.reset();
      await w.db.owner.db.execute(sql`delete from rate_limits`);
      await w.db.owner.db.execute(
        sql`update subscriptions set plan = 'pro' where organization_id = ${w.a.id}`,
      );
      const ctx = await w.ctxOf(w.a.users.owner);
      const [invited, deleted] = await Promise.all([
        invite.run(ctx, { email: `race-${round}@example.test`, role: "owner" }),
        remove.run(ctx, {}),
      ]);
      expect(deleted, `round ${round}`).toEqual({ ok: true, data: { deleted: true } });
      // The invitation commits first, or finds no organization.
      expect(invited.ok ? "ok" : invited.error.code, `round ${round}`).toMatch(/^(ok|not_found)$/);
    }
  }, 60_000);
});

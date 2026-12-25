import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { getEnv, resetEnvCache } from "@/lib/env";
import { dbAvailable } from "@/test/db-harness";
import { raceN } from "@/test/race";
import { invitation, member } from "@/db/schema/auth";
import { tasks } from "@/db/schema/tenant";
import type { Result } from "@teamboard/shared/errors";
import { SyncEngine } from "@teamboard/shared/board";
import { snapshotToState } from "@/components/board/board-store";
import { withOrgTx } from "@/db/tx";
import { toBoardEvent } from "@/lib/realtime-client";
import { readEventsAfter } from "@/server/repo/events";
import { buildWorld, type World, type WorldUser } from "./__suites__/harness";
import { snapshot, update } from "./tasks";
import {
  INVITATION_TTL_HOURS,
  acceptInvitation,
  changeRole,
  getInvitation,
  invite,
  leave,
  list,
  listInvitations,
  removeMember,
  revokeInvitation,
} from "./members";

const code = (r: Result<unknown>) => (r.ok ? "ok" : r.error.code);
const TIMEOUT = 60_000;

describe.skipIf(!dbAvailable)("members and invitations", () => {
  let w: World;
  const owner = () => w.a.users.owner;
  const as = async (u: WorldUser) => w.ctxOf(u);
  const emailFor = () => `new-${randomUUID().slice(0, 8)}@example.test`;
  const setPlan = (plan: "free" | "pro") =>
    w.db.owner.db.execute(
      sql`update subscriptions set plan = ${plan} where organization_id = ${w.a.id}`,
    );
  const inviteAs = async (u: WorldUser, email: string, role = "member") =>
    invite.run(await as(u), { email, role });
  const auditActions = async (orgId: string) =>
    (
      await w.db.owner.db.execute<{ action: string }>(
        sql`select action from audit_events where organization_id = ${orgId} order by created_at`,
      )
    ).rows.map((r) => r.action);

  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    await w.close();
  });
  beforeEach(async () => {
    await setPlan("pro");
    await w.db.owner.db.execute(sql`delete from rate_limits where key like 'invite:%'`);
  });
  afterEach(async () => {
    await w.reset();
  });

  it(
    "invite writes invitation (48 h), outbox row and audit row, and returns the copy link",
    async () => {
      const before = await w.counts(w.a.id);
      const email = emailFor().toUpperCase();
      const res = await inviteAs(owner(), email, "viewer");
      if (!res.ok) throw new Error(res.error.message);
      expect(res.data.link).toBe(`/accept-invite/${res.data.invitationId}`);
      const hours = (Date.parse(res.data.expiresAt) - Date.now()) / 3600_000;
      expect(hours).toBeGreaterThan(INVITATION_TTL_HOURS - 0.1);
      expect(hours).toBeLessThanOrEqual(INVITATION_TTL_HOURS);

      const after = await w.counts(w.a.id);
      expect(after.invitation).toBe(before.invitation! + 1);
      expect(after.email_outbox).toBe(before.email_outbox! + 1);
      expect(after.audit_events).toBe(before.audit_events! + 1);
      const [inv] = await w.db.owner.db
        .select()
        .from(invitation)
        .where(eq(invitation.id, res.data.invitationId));
      expect(inv).toMatchObject({ email: email.toLowerCase(), role: "viewer", status: "pending" });
      const outbox = await w.db.owner.db.execute<{ sent_at: string | null; kind: string }>(
        sql`select kind, sent_at from email_outbox where invitation_id = ${res.data.invitationId}`,
      );
      expect(outbox.rows).toEqual([{ kind: "invitation", sent_at: null }]);
      expect(await auditActions(w.a.id)).toContain("invitation.created");
    },
    TIMEOUT,
  );

  it(
    "invite rejects duplicates, members, owner grants by admins and bad input",
    async () => {
      const email = emailFor();
      expect(code(await inviteAs(owner(), email))).toBe("ok");
      expect(code(await inviteAs(owner(), email))).toBe("conflict");
      expect(code(await inviteAs(owner(), w.a.users.member.email))).toBe("conflict");
      expect(code(await inviteAs(w.a.users.admin, emailFor(), "owner"))).toBe("forbidden");
      expect(code(await inviteAs(owner(), emailFor(), "owner"))).toBe("ok");
      expect(code(await inviteAs(owner(), "not-an-email"))).toBe("invalid_input");
    },
    TIMEOUT,
  );

  it(
    "owner-role invitation ids are hidden from admins (no invitation takeover)",
    async () => {
      const res = await inviteAs(owner(), emailFor(), "owner");
      if (!res.ok) throw new Error("invite failed");
      const ids = async (u: WorldUser) => {
        const r = await listInvitations.run(await as(u), {});
        return r.ok ? r.data.map((i) => i.id) : [];
      };
      expect(await ids(owner())).toContain(res.data.invitationId);
      expect(await ids(w.a.users.admin)).not.toContain(res.data.invitationId);
    },
    TIMEOUT,
  );

  it(
    "lists members and pending invitations; revoked and expired ones drop out",
    async () => {
      const members = await list.run(await as(w.a.users.viewer), {});
      expect(members.ok && members.data.map((m) => m.userId).sort()).toEqual(
        Object.values(w.a.users)
          .map((u) => u.id)
          .sort(),
      );
      const res = await inviteAs(owner(), emailFor());
      if (!res.ok) throw new Error("invite failed");
      const ctx = await as(owner());
      let pending = await listInvitations.run(ctx, {});
      expect(pending.ok && pending.data.map((i) => i.id)).toContain(res.data.invitationId);
      expect(code(await revokeInvitation.run(ctx, { invitationId: res.data.invitationId }))).toBe(
        "ok",
      );
      await w.db.owner.db
        .update(invitation)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(invitation.id, w.a.invitation.id));
      pending = await listInvitations.run(ctx, {});
      expect(pending.ok && pending.data).toEqual([]);
      expect(await auditActions(w.a.id)).toContain("invitation.revoked");
    },
    TIMEOUT,
  );

  describe("seat limit", () => {
    it(
      "20 concurrent invites one below the limit: exactly 1 succeeds, 19 are limit_reached",
      async () => {
        await setPlan("free"); // 3 seats
        await w.db.owner.db
          .delete(member)
          .where(
            and(
              eq(member.organizationId, w.a.id),
              inArray(member.userId, [w.a.users.member.id, w.a.users.viewer.id]),
            ),
          );
        await w.db.owner.db.delete(invitation).where(eq(invitation.organizationId, w.a.id));
        const ctx = await as(owner()); // 1 member (owner) + admin = 2 of 3 seats
        const results = await raceN(20, (i) =>
          invite.run(ctx, { email: `race-${i}-${randomUUID().slice(0, 6)}@example.test` }),
        );
        const codes = results.map((r) => (r.status === "fulfilled" ? code(r.value) : "threw"));
        expect(codes.filter((c) => c === "ok")).toHaveLength(1);
        expect(codes.filter((c) => c === "limit_reached")).toHaveLength(19);
        const counts = await w.counts(w.a.id);
        expect(counts.member! + counts.invitation!).toBe(3);
      },
      TIMEOUT,
    );

    it(
      "expired and revoked invitations do not count as seats",
      async () => {
        await setPlan("free");
        await w.db.owner.db
          .delete(member)
          .where(
            and(
              eq(member.organizationId, w.a.id),
              inArray(member.userId, [w.a.users.member.id, w.a.users.viewer.id]),
            ),
          );
        // Seeded invitation + owner + admin = 3 of 3.
        expect(code(await inviteAs(owner(), emailFor()))).toBe("limit_reached");
        await w.db.owner.db
          .update(invitation)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(invitation.id, w.a.invitation.id));
        expect(code(await inviteAs(owner(), emailFor()))).toBe("ok");
        const res = await inviteAs(owner(), emailFor()); // full again
        expect(code(res)).toBe("limit_reached");
      },
      TIMEOUT,
    );
  });

  describe("rate limit", () => {
    it(
      "the 11th invite in the window is rate_limited",
      async () => {
        await w.db.owner.db.execute(sql`delete from rate_limits where key like 'invite:%'`);
        const ctx = await as(owner());
        const previous = process.env.INVITE_RATE_LIMIT_MAX;
        process.env.INVITE_RATE_LIMIT_MAX = "4";
        resetEnvCache();
        try {
          const max = getEnv().INVITE_RATE_LIMIT_MAX;
          expect(max).toBe(4);
          // Pro has 25 seats: 4 members + 1 seeded invite + 4 more fits.
          for (let i = 0; i < max; i++) {
            expect(code(await invite.run(ctx, { email: emailFor() })), `invite ${i + 1}`).toBe(
              "ok",
            );
          }
          expect(code(await invite.run(ctx, { email: emailFor() }))).toBe("rate_limited");
          expect(code(await invite.run(ctx, { email: emailFor() }))).toBe("rate_limited");
        } finally {
          if (previous === undefined) delete process.env.INVITE_RATE_LIMIT_MAX;
          else process.env.INVITE_RATE_LIMIT_MAX = previous;
          resetEnvCache();
        }
      },
      TIMEOUT,
    );
  });

  describe("accept", () => {
    const invitee = () => w.b.users.member;
    const invited = async (role = "member") => {
      const res = await inviteAs(owner(), invitee().email, role);
      if (!res.ok) throw new Error(res.error.message);
      return res.data.invitationId;
    };

    it(
      "adds the member with the invited role, audits it and activates the organization",
      async () => {
        const invitationId = await invited("admin");
        const ctx = await w.userCtxOf(invitee());
        const view = await getInvitation.run(ctx, { invitationId });
        expect(view).toMatchObject({
          ok: true,
          data: { organizationName: w.a.name, role: "admin", status: "pending" },
        });
        const res = await acceptInvitation.run(ctx, { invitationId });
        expect(res).toEqual({ ok: true, data: { organizationId: w.a.id, role: "admin" } });
        const [row] = await w.db.owner.db
          .select()
          .from(member)
          .where(and(eq(member.organizationId, w.a.id), eq(member.userId, invitee().id)));
        expect(row?.role).toBe("admin");
        expect(await auditActions(w.a.id)).toContain("invitation.accepted");
        expect((await w.userCtxOf(invitee())).activeOrganizationId).toBe(w.a.id);
        expect(code(await acceptInvitation.run(ctx, { invitationId }))).toBe("conflict");
      },
      TIMEOUT,
    );

    it(
      "a session with another email gets not_found, for get and accept",
      async () => {
        const invitationId = await invited();
        const other = await w.userCtxOf(w.b.users.viewer);
        expect(code(await getInvitation.run(other, { invitationId }))).toBe("not_found");
        expect(code(await acceptInvitation.run(other, { invitationId }))).toBe("not_found");
        const unknown = { invitationId: randomUUID() };
        expect(code(await acceptInvitation.run(other, unknown))).toBe("not_found");
        const count = await w.counts(w.a.id);
        expect(count.member).toBe(4);
      },
      TIMEOUT,
    );

    it(
      "expired and revoked invitations cannot be accepted",
      async () => {
        const ctx = await w.userCtxOf(invitee());
        const expiredId = await invited();
        await w.db.owner.db
          .update(invitation)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(invitation.id, expiredId));
        const view = await getInvitation.run(ctx, { invitationId: expiredId });
        expect(view.ok && view.data.status).toBe("expired");
        expect(code(await acceptInvitation.run(ctx, { invitationId: expiredId }))).toBe("conflict");

        const revokedId = await invited();
        expect(
          code(await revokeInvitation.run(await as(owner()), { invitationId: revokedId })),
        ).toBe("ok");
        expect(code(await acceptInvitation.run(ctx, { invitationId: revokedId }))).toBe("conflict");
        expect((await w.counts(w.a.id)).member).toBe(4);
      },
      TIMEOUT,
    );

    it(
      "only an owner can revoke an owner invitation",
      async () => {
        const invitationId = await invited("owner");
        expect(code(await revokeInvitation.run(await as(w.a.users.admin), { invitationId }))).toBe(
          "forbidden",
        );
        expect(code(await revokeInvitation.run(await as(owner()), { invitationId }))).toBe("ok");
        const foreign = { invitationId: w.b.invitation.id };
        expect(code(await revokeInvitation.run(await as(owner()), foreign))).toBe("not_found");
      },
      TIMEOUT,
    );
  });

  describe("last owner", () => {
    const makeOwner = async (u: WorldUser) => {
      await w.db.owner.db
        .update(member)
        .set({ role: "owner" })
        .where(and(eq(member.organizationId, w.a.id), eq(member.userId, u.id)));
    };

    it(
      "cannot be demoted, removed or leave",
      async () => {
        const ctx = await as(owner());
        expect(code(await changeRole.run(ctx, { userId: owner().id, role: "admin" }))).toBe(
          "conflict",
        );
        expect(code(await leave.run(ctx, {}))).toBe("conflict");
        expect(code(await removeMember.run(ctx, { userId: owner().id }))).toBe("invalid_input");
        // An admin cannot remove the owner at all.
        expect(
          code(await removeMember.run(await as(w.a.users.admin), { userId: owner().id })),
        ).toBe("forbidden");
        const rows = await w.db.owner.db
          .select()
          .from(member)
          .where(and(eq(member.organizationId, w.a.id), eq(member.role, "owner")));
        expect(rows).toHaveLength(1);
      },
      TIMEOUT,
    );

    it(
      "two concurrent demotions of the last two owners leave at least one owner",
      async () => {
        const second = w.a.users.admin;
        await makeOwner(second);
        const [c1, c2] = [await as(owner()), await as(second)];
        for (let round = 0; round < 3; round++) {
          const results = await Promise.all([
            changeRole.run(c1, { userId: second.id, role: "member" }),
            changeRole.run(c2, { userId: owner().id, role: "member" }),
          ]);
          const owners = await w.db.owner.db
            .select()
            .from(member)
            .where(and(eq(member.organizationId, w.a.id), eq(member.role, "owner")));
          expect(owners.length, JSON.stringify(results)).toBeGreaterThanOrEqual(1);
          expect(results.filter((r) => r.ok)).toHaveLength(1);
          await w.reset();
          await setPlan("pro");
          await makeOwner(second);
        }
      },
      TIMEOUT,
    );

    it(
      "concurrent leave of the last two owners keeps one",
      async () => {
        const second = w.a.users.admin;
        await makeOwner(second);
        const results = await Promise.all([
          leave.run(await as(owner()), {}),
          leave.run(await as(second), {}),
        ]);
        expect(results.filter((r) => r.ok)).toHaveLength(1);
        expect(results.map(code)).toContain("conflict");
      },
      TIMEOUT,
    );

    it(
      "only an owner can grant or revoke owner; an admin cannot remove an owner",
      async () => {
        const admin = await as(w.a.users.admin);
        const grant = { userId: w.a.users.member.id, role: "owner" as const };
        expect(code(await changeRole.run(admin, grant))).toBe("forbidden");
        expect(code(await changeRole.run(await as(owner()), grant))).toBe("ok");
        // Now two owners: an admin still cannot touch one.
        expect(code(await changeRole.run(admin, { userId: owner().id, role: "member" }))).toBe(
          "forbidden",
        );
        expect(code(await removeMember.run(admin, { userId: w.a.users.member.id }))).toBe(
          "forbidden",
        );
        expect(
          code(
            await changeRole.run(await as(owner()), { userId: w.a.users.member.id, role: "admin" }),
          ),
        ).toBe("ok");
        expect(await auditActions(w.a.id)).toContain("member.role_changed");
      },
      TIMEOUT,
    );

    it(
      "a demoted caller loses the power within the same lock window",
      async () => {
        const second = w.a.users.admin;
        await makeOwner(second);
        const stale = await as(second); // context says owner
        await w.db.owner.db
          .update(member)
          .set({ role: "member" })
          .where(and(eq(member.organizationId, w.a.id), eq(member.userId, second.id)));
        const res = await changeRole.run(stale, { userId: w.a.users.viewer.id, role: "admin" });
        expect(code(res)).toBe("forbidden");
      },
      TIMEOUT,
    );
  });

  describe("remove and leave", () => {
    it(
      "removing a member unassigns their tasks in the same transaction and audits it",
      async () => {
        const target = w.a.users.member;
        await w.db.owner.db
          .update(tasks)
          .set({ assigneeId: target.id })
          .where(eq(tasks.organizationId, w.a.id));
        const res = await removeMember.run(await as(owner()), { userId: target.id });
        expect(res).toEqual({ ok: true, data: { userId: target.id, removed: true } });
        const rows = await w.db.owner.db
          .select({ assigneeId: tasks.assigneeId })
          .from(tasks)
          .where(eq(tasks.organizationId, w.a.id));
        expect(rows.every((r) => r.assigneeId === null)).toBe(true);
        expect((await w.counts(w.a.id)).member).toBe(3);
        expect(await auditActions(w.a.id)).toContain("member.removed");
        // Removed user has no organization context any more.
        await expect(w.ctxOf(target)).rejects.toThrow();
      },
      TIMEOUT,
    );

    it.each(["remove", "leave"] as const)(
      "%s: a client that applies the board events ends with the server's tasks",
      async (how) => {
        const target = w.a.users.member;
        const caller = await as(owner());
        await w.db.owner.db
          .update(tasks)
          .set({ assigneeId: target.id })
          .where(eq(tasks.organizationId, w.a.id));
        const load = async () => {
          const res = await snapshot.run(caller, { boardId: w.a.board.id });
          if (!res.ok) throw new Error(res.error.message);
          return res.data;
        };
        const engine = new SyncEngine(snapshotToState(await load()));
        const before = engine.seq;
        const res =
          how === "remove"
            ? await removeMember.run(caller, { userId: target.id })
            : await leave.run(await as(target), {});
        expect(code(res)).toBe("ok");

        const log = await withOrgTx(caller, (tx) =>
          readEventsAfter(tx, w.a.id, w.a.board.id, before, 100),
        );
        expect(log.map((e) => e.type)).toEqual(["task.updated", "task.updated"]);
        expect(log.every((e) => e.actorId === (how === "remove" ? caller.userId : target.id))).toBe(
          true,
        );
        engine.catchUp(log.map((e) => toBoardEvent(e)!));
        const after = snapshotToState(await load());
        expect(engine.getConfirmed()).toEqual(after);
        expect(Object.values(after.tasks).map((t) => [t.assigneeId, t.version])).toEqual([
          [null, 2],
          [null, 2],
        ]);
      },
      TIMEOUT,
    );

    it(
      "removing a member while tasks on the same board are edited: both finish, 20 rounds",
      async () => {
        const target = w.a.users.member;
        for (let round = 0; round < 20; round++) {
          await w.reset();
          await w.db.owner.db
            .update(tasks)
            .set({ assigneeId: target.id })
            .where(eq(tasks.id, w.a.tasks[0]!.id));
          const caller = await as(owner());
          const editor = await as(w.a.users.admin);
          const [removed, edited] = await Promise.all([
            removeMember.run(caller, { userId: target.id }),
            update.run(editor, {
              boardId: w.a.board.id,
              taskId: w.a.tasks[1]!.id,
              mutationId: randomUUID(),
              expectedVersion: 1,
              title: `Round ${round}`,
            }),
          ]);
          expect([code(removed), code(edited)], `round ${round}`).toEqual(["ok", "ok"]);
        }
      },
      TIMEOUT,
    );

    it.each(["remove", "leave"] as const)(
      "%s: a task being assigned to the member at that moment does not stay theirs",
      async (how) => {
        const target = w.a.users.member;
        const caller = await as(owner());
        const leaver = await as(target);
        const editor = await as(w.a.users.admin);
        let assigning: Promise<Result<unknown>> | undefined;
        let going: Promise<Result<unknown>> | undefined;
        await w.db.owner.db.transaction(async (hold) => {
          // Stops the assignment at its write, after its membership check.
          await hold.execute(sql`select 1 from tasks where id = ${w.a.tasks[1]!.id} for update`);
          assigning = update.run(editor, {
            boardId: w.a.board.id,
            taskId: w.a.tasks[1]!.id,
            mutationId: randomUUID(),
            expectedVersion: 1,
            assigneeId: target.id,
          });
          await new Promise((r) => setTimeout(r, 500));
          going =
            how === "remove"
              ? removeMember.run(caller, { userId: target.id })
              : leave.run(leaver, {});
          await new Promise((r) => setTimeout(r, 500));
        });
        expect([code(await assigning!), code(await going!)]).toEqual(["ok", "ok"]);
        const left = await w.db.owner.db
          .select({ id: tasks.id })
          .from(tasks)
          .where(eq(tasks.assigneeId, target.id));
        expect(left).toEqual([]);
      },
      TIMEOUT,
    );

    it(
      "a member leaves, tasks are unassigned and the audit row is written; foreign IDs are not_found",
      async () => {
        const me = w.a.users.member;
        await w.db.owner.db
          .update(tasks)
          .set({ assigneeId: me.id })
          .where(eq(tasks.organizationId, w.a.id));
        expect(code(await leave.run(await as(me), {}))).toBe("ok");
        const rows = await w.db.owner.db
          .select({ assigneeId: tasks.assigneeId })
          .from(tasks)
          .where(eq(tasks.organizationId, w.a.id));
        expect(rows.every((r) => r.assigneeId === null)).toBe(true);
        expect(await auditActions(w.a.id)).toContain("member.left");
        const foreign = { userId: w.b.users.member.id };
        expect(code(await removeMember.run(await as(owner()), foreign))).toBe("not_found");
        expect(code(await changeRole.run(await as(owner()), { ...foreign, role: "viewer" }))).toBe(
          "not_found",
        );
      },
      TIMEOUT,
    );
  });
});

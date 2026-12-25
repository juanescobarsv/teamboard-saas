import { z } from "zod";
import { Conflict, Forbidden, InvalidInput, NotFound } from "@teamboard/shared/errors";
import { can } from "@teamboard/shared/permissions";
import { ROLES, type Role } from "@teamboard/shared/roles";
import type { OrgTx, Tx } from "@/db/tx";
import {
  addMember,
  countOwners,
  countSeats,
  createInvitation,
  findInvitation,
  findMember,
  getOrganization,
  hasPendingInvitationFor,
  isInvitationOpen,
  isMemberEmail,
  listMembers,
  listPendingInvitations,
  lockOrganization,
  deleteMember,
  setActiveOrganization,
  setInvitationStatus,
  setMemberRole,
} from "@/server/auth/organizations";
import { getEnv } from "@/lib/env";
import { getEmailProvider } from "@/server/email/provider";
import { writeAudit } from "@/server/kit/audit";
import { assertDemoOrgUnlocked, assertNotSharedDemoUser } from "@/server/kit/demo-guard";
import { defineAction, defineQuery } from "@/server/kit/endpoint";
import { assertWithinLimit } from "@/server/kit/limits";
import { rateLimit } from "@/server/kit/rate-limit";
import { enterOrg, systemOrgContext } from "@/server/kit/system-context";
import { publishBoardEvent } from "@/server/realtime";
import { unassignMember } from "@/server/repo/tasks";

/** Invitations live 48 hours. */
export const INVITATION_TTL_HOURS = 48;
/** Invite rate-limit window; the per-window cap is `INVITE_RATE_LIMIT_MAX` (see `lib/env.ts`). */
export const INVITE_RATE_WINDOW_SECONDS = 600;

/** Seats in use (members plus unexpired pending invitations), counted on the caller's transaction. */
export const seatsInUse = (tx: Tx, organizationId: string): Promise<number> =>
  countSeats(tx, organizationId);

const Empty = z.object({});
const RoleSchema = z.enum(ROLES);
const Id = z.string().min(1).max(200);

const acceptLink = (invitationId: string) => `/accept-invite/${invitationId}`;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/**
 * Unassigns the member's tasks in the removing transaction; open boards hear of it after commit.
 * Runs after `deleteMember`, which waits for assignments in flight (`lockMember`), so it sees them.
 */
async function unassignTasks(
  tx: OrgTx,
  ctx: { organizationId: string; userId: string },
  userId: string,
  meta: { afterCommit(fn: () => void): void },
): Promise<void> {
  const heads = await unassignMember(tx, ctx.organizationId, userId, ctx.userId);
  meta.afterCommit(() => {
    for (const h of heads) publishBoardEvent(h.boardId, h.seq);
  });
}

/**
 * Takes the organization row lock (serializing every membership change of this organization) and
 * re-reads the caller's CURRENT role: the context role was read before the lock, and a concurrent
 * change may have demoted or removed the caller since.
 */
async function lockAndReadActor(
  tx: Tx,
  ctx: { organizationId: string; userId: string },
): Promise<Role> {
  if (!(await lockOrganization(tx, ctx.organizationId))) throw new NotFound();
  const actor = await findMember(tx, ctx.organizationId, ctx.userId);
  if (!actor) throw new NotFound();
  return actor.role;
}

export const list = defineQuery({
  id: "members.list",
  access: { kind: "org", permission: ["member", "read"] },
  input: Empty,
  handler: async (ctx, tx) => {
    const rows = await listMembers(tx, ctx.organizationId);
    return rows.map((m) => ({
      userId: m.userId,
      name: m.name,
      email: m.email,
      role: m.role,
      joinedAt: m.joinedAt.toISOString(),
    }));
  },
});

export const listInvitations = defineQuery({
  id: "invitations.list",
  access: { kind: "org", permission: ["invitation", "read"] },
  input: Empty,
  handler: async (ctx, tx) => {
    const all = await listPendingInvitations(tx, ctx.organizationId);
    // The invitation ID is the accept capability: only owners may see owner-role invitations.
    const rows = ctx.role === "owner" ? all : all.filter((i) => i.role !== "owner");
    return rows.map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      expiresAt: i.expiresAt.toISOString(),
      createdAt: i.createdAt.toISOString(),
    }));
  },
});

/**
 * Invitation, outbox row and audit row in one transaction. Seats are members plus unexpired
 * pending invitations, counted under the subscription row lock (see `assertWithinLimit`).
 */
export const invite = defineAction({
  id: "members.invite",
  access: { kind: "org", permission: ["invitation", "create"] },
  input: z.object({
    email: z.string().trim().min(3).max(254).email().transform(normalizeEmail),
    role: RoleSchema.default("member"),
  }),
  handler: async (ctx, tx, input, meta) => {
    assertDemoOrgUnlocked(ctx.organizationId);
    // Granting owner is checked against the role re-read under the organization lock.
    if (input.role === "owner") {
      const actorRole = await lockAndReadActor(tx, ctx);
      if (actorRole !== "owner") throw new Forbidden();
    }
    // Counted on this transaction (not its own connection): a rate-limit connection taken while
    // the pool is full of transactions waiting on the seat lock would starve. A rolled-back
    // attempt (limit, conflict) therefore does not count; only invites that happen do.
    await rateLimit(
      `invite:${ctx.organizationId}:${ctx.userId}`,
      getEnv().INVITE_RATE_LIMIT_MAX,
      INVITE_RATE_WINDOW_SECONDS,
      tx,
    );
    await assertWithinLimit(tx, "seats", () => countSeats(tx, ctx.organizationId));
    if (await isMemberEmail(tx, ctx.organizationId, input.email)) {
      throw new Conflict("already a member");
    }
    if (await hasPendingInvitationFor(tx, ctx.organizationId, input.email)) {
      throw new Conflict("already invited");
    }
    const inv = await createInvitation(tx, {
      organizationId: ctx.organizationId,
      inviterId: ctx.userId,
      email: input.email,
      role: input.role,
      ttlHours: INVITATION_TTL_HOURS,
    });
    const link = acceptLink(inv.id);
    const org = await getOrganization(tx, ctx.organizationId);
    await getEmailProvider().deliver(tx, {
      kind: "invitation",
      toEmail: input.email,
      invitationId: inv.id,
      payload: {
        organizationName: org?.name ?? "",
        role: input.role,
        link,
        expiresAt: inv.expiresAt.toISOString(),
      },
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "invitation.created",
      targetType: "invitation",
      targetId: inv.id,
      summary: { role: input.role },
      requestId: meta.requestId,
    });
    return { invitationId: inv.id, link, expiresAt: inv.expiresAt.toISOString() };
  },
});

export const revokeInvitation = defineAction({
  id: "invitations.revoke",
  access: { kind: "org", permission: ["invitation", "cancel"] },
  input: z.object({ invitationId: Id }),
  handler: async (ctx, tx, input, meta) => {
    assertDemoOrgUnlocked(ctx.organizationId);
    const inv = await findInvitation(tx, input.invitationId, {
      organizationId: ctx.organizationId,
      lock: true,
    });
    if (!inv) throw new NotFound();
    if (inv.role === "owner" && ctx.role !== "owner") throw new Forbidden();
    if (inv.status === "revoked") return { invitationId: inv.id, revoked: true as const };
    if (inv.status !== "pending") throw new Conflict("invitation was already accepted");
    await setInvitationStatus(tx, inv.id, "revoked");
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "invitation.revoked",
      targetType: "invitation",
      targetId: inv.id,
      summary: { role: inv.role },
      requestId: meta.requestId,
    });
    return { invitationId: inv.id, revoked: true as const };
  },
});

/** The invitee's view; any caller whose email is not the invited address gets `not_found`. */
export const getInvitation = defineQuery({
  id: "invitations.get",
  access: { kind: "user" },
  input: z.object({ invitationId: Id }),
  handler: async (ctx, tx, input) => {
    const inv = await findInvitation(tx, input.invitationId);
    if (!inv || normalizeEmail(inv.email) !== normalizeEmail(ctx.email)) throw new NotFound();
    const org = await getOrganization(tx, inv.organizationId);
    if (!org) throw new NotFound();
    const status =
      inv.status === "pending" && !isInvitationOpen(inv) ? ("expired" as const) : inv.status;
    return {
      id: inv.id,
      organizationName: org.name,
      role: inv.role,
      status: status as "pending" | "expired" | "accepted" | "revoked",
      expiresAt: inv.expiresAt.toISOString(),
    };
  },
});

export const acceptInvitation = defineAction({
  id: "invitations.accept",
  access: { kind: "user" },
  input: z.object({ invitationId: Id }),
  handler: async (ctx, tx, input, meta) => {
    const inv = await findInvitation(tx, input.invitationId, { lock: true });
    if (!inv || normalizeEmail(inv.email) !== normalizeEmail(ctx.email)) throw new NotFound();
    assertDemoOrgUnlocked(inv.organizationId);
    assertNotSharedDemoUser(ctx.userId);
    if (!isInvitationOpen(inv)) throw new Conflict("invitation is expired or no longer valid");
    if (!(await lockOrganization(tx, inv.organizationId))) throw new NotFound();
    if (await findMember(tx, inv.organizationId, ctx.userId)) {
      throw new Conflict("already a member");
    }
    await addMember(tx, { organizationId: inv.organizationId, userId: ctx.userId, role: inv.role });
    await setInvitationStatus(tx, inv.id, "accepted");
    const orgTx = await enterOrg(
      tx,
      systemOrgContext(inv.organizationId, { userId: ctx.userId, role: inv.role }),
    );
    await writeAudit(orgTx, {
      actorId: ctx.userId,
      action: "invitation.accepted",
      targetType: "invitation",
      targetId: inv.id,
      summary: { role: inv.role },
      requestId: meta.requestId,
    });
    await setActiveOrganization(tx, ctx, inv.organizationId);
    return { organizationId: inv.organizationId, role: inv.role };
  },
});

export const removeMember = defineAction({
  id: "members.remove",
  access: { kind: "org", permission: ["member", "delete"] },
  input: z.object({ userId: Id }),
  handler: async (ctx, tx, input, meta) => {
    assertDemoOrgUnlocked(ctx.organizationId);
    const actorRole = await lockAndReadActor(tx, ctx);
    if (!can(actorRole, "member", "delete")) throw new Forbidden();
    if (input.userId === ctx.userId) throw new InvalidInput("use members.leave to leave");
    const target = await findMember(tx, ctx.organizationId, input.userId);
    if (!target) throw new NotFound();
    if (target.role === "owner") {
      if (actorRole !== "owner") throw new Forbidden();
      if ((await countOwners(tx, ctx.organizationId)) <= 1) throw new Conflict("last owner");
    }
    await deleteMember(tx, ctx.organizationId, input.userId);
    await unassignTasks(tx, ctx, input.userId, meta);
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "member.removed",
      targetType: "member",
      targetId: input.userId,
      summary: { role: target.role },
      requestId: meta.requestId,
    });
    return { userId: input.userId, removed: true as const };
  },
});

/** Any member may leave, except the last owner. */
export const leave = defineAction({
  id: "members.leave",
  access: { kind: "org", permission: ["organization", "read"] },
  input: Empty,
  handler: async (ctx, tx, _input, meta) => {
    assertDemoOrgUnlocked(ctx.organizationId);
    const role = await lockAndReadActor(tx, ctx);
    if (role === "owner" && (await countOwners(tx, ctx.organizationId)) <= 1) {
      throw new Conflict("last owner");
    }
    await deleteMember(tx, ctx.organizationId, ctx.userId);
    await unassignTasks(tx, ctx, ctx.userId, meta);
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "member.left",
      targetType: "member",
      targetId: ctx.userId,
      summary: { role },
      requestId: meta.requestId,
    });
    return { left: true as const };
  },
});

export const changeRole = defineAction({
  id: "members.changeRole",
  access: { kind: "org", permission: ["member", "update"] },
  input: z.object({ userId: Id, role: RoleSchema }),
  handler: async (ctx, tx, input, meta) => {
    assertDemoOrgUnlocked(ctx.organizationId);
    const actorRole = await lockAndReadActor(tx, ctx);
    if (!can(actorRole, "member", "update")) throw new Forbidden();
    const target = await findMember(tx, ctx.organizationId, input.userId);
    if (!target) throw new NotFound();
    if (target.role === input.role) return { userId: input.userId, role: input.role };
    // Only an owner can grant or revoke owner.
    if ((input.role === "owner" || target.role === "owner") && actorRole !== "owner") {
      throw new Forbidden();
    }
    if (target.role === "owner" && (await countOwners(tx, ctx.organizationId)) <= 1) {
      throw new Conflict("last owner");
    }
    await setMemberRole(tx, ctx.organizationId, input.userId, input.role);
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "member.role_changed",
      targetType: "member",
      targetId: input.userId,
      summary: { from: target.role, to: input.role },
      requestId: meta.requestId,
    });
    return { userId: input.userId, role: input.role };
  },
});

import { randomBytes, randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { ROLES, type Role } from "@teamboard/shared/roles";
import { closeDb } from "@/db/client";
import { closeGuardDb } from "@/server/ai/budget";
import { invitation, member, organization, session } from "@/db/schema/auth";
import * as tenant from "@/db/schema/tenant";
import { createAuth } from "@/server/auth/auth";
import {
  resolveOrgContextWith,
  resolveUserContextWith,
  type OrgContext,
  type UserContext,
} from "@/server/auth/org-context";
import { createTestDatabase, type TestDatabase } from "@/test/db-harness";

export type WorldUser = { id: string; email: string; role: Role; organizationId: string };

export type WorldOrg = {
  id: string;
  name: string;
  users: Record<Role, WorldUser>;
  board: { id: string };
  columns: { id: string }[];
  tasks: { id: string; number: number }[];
  event: { id: string };
  auditEvent: { id: string };
  invitation: { id: string; email: string };
  customer: { id: string };
  webhookEvent: { id: string };
  aiCall: { id: string };
  /** Every ID that belongs to this organization; the isolation suite looks for them in output. */
  ids: string[];
};

export type World = {
  a: WorldOrg;
  b: WorldOrg;
  db: TestDatabase;
  /** A fresh unique ID, for client-generated IDs such as `mutationId`. */
  id(): string;
  /** `resolveOrgContext` for the user, through a real session (membership read fresh). */
  ctxOf(u: WorldUser): Promise<OrgContext>;
  userCtxOf(u: WorldUser): Promise<UserContext>;
  /** Owner-connection row counts of one organization: tenant tables plus members and invitations. */
  counts(organizationId: string): Promise<Record<string, number>>;
  /** Deletes both organizations and re-inserts the same IDs, so a suite can mutate freely. */
  reset(): Promise<void>;
  close(): Promise<void>;
};

const TENANT_TABLES = {
  boards: tenant.boards,
  board_columns: tenant.boardColumns,
  tasks: tenant.tasks,
  board_events: tenant.boardEvents,
  audit_events: tenant.auditEvents,
  email_outbox: tenant.emailOutbox,
  billing_customers: tenant.billingCustomers,
  subscriptions: tenant.subscriptions,
  usage_counters: tenant.usageCounters,
  webhook_events: tenant.webhookEvents,
  ai_calls: tenant.aiCalls,
} as const;

const uid = () => randomUUID();

function describeOrg(
  label: string,
  users: Record<Role, WorldUser>,
  organizationId: string,
): WorldOrg {
  const org: WorldOrg = {
    id: organizationId,
    name: `Org ${label}`,
    users,
    board: { id: uid() },
    columns: [{ id: uid() }, { id: uid() }],
    tasks: [
      { id: uid(), number: 1 },
      { id: uid(), number: 2 },
    ],
    event: { id: uid() },
    auditEvent: { id: uid() },
    invitation: {
      id: uid(),
      email: `invitee-${label}-${randomBytes(3).toString("hex")}@example.test`,
    },
    customer: { id: `cus_${label}_${randomBytes(4).toString("hex")}` },
    webhookEvent: { id: uid() },
    aiCall: { id: uid() },
    ids: [],
  };
  org.ids = [
    org.id,
    ...Object.values(users).map((u) => u.id),
    org.board.id,
    ...org.columns.map((c) => c.id),
    ...org.tasks.map((t) => t.id),
    org.event.id,
    org.auditEvent.id,
    org.invitation.id,
    org.customer.id,
    org.webhookEvent.id,
    org.aiCall.id,
  ];
  return org;
}

/** One row of every tenant entity for `o`, written with the owner connection (RLS bypassed). */
async function seedOrg(t: TestDatabase, o: WorldOrg): Promise<void> {
  const db = t.owner.db;
  const owner = o.users.owner.id;
  await db.insert(organization).values({ id: o.id, name: o.name, slug: `slug-${o.id}` });
  await db.insert(member).values(
    Object.values(o.users).map((u) => ({
      id: uid(),
      organizationId: o.id,
      userId: u.id,
      role: u.role,
    })),
  );
  await db.insert(invitation).values({
    id: o.invitation.id,
    organizationId: o.id,
    email: o.invitation.email,
    role: "member",
    expiresAt: new Date(Date.now() + 48 * 3600_000),
    inviterId: owner,
  });
  await db
    .insert(tenant.boards)
    .values({ id: o.board.id, organizationId: o.id, name: "Board", lastSeq: 1, createdBy: owner });
  await db.insert(tenant.boardColumns).values(
    o.columns.map((c, i) => ({
      id: c.id,
      organizationId: o.id,
      boardId: o.board.id,
      name: `Column ${i}`,
      position: `a${i}`,
      isDone: i === 1,
    })),
  );
  await db.insert(tenant.tasks).values(
    o.tasks.map((task, i) => ({
      id: task.id,
      organizationId: o.id,
      boardId: o.board.id,
      columnId: o.columns[0]!.id,
      number: task.number,
      title: `Task ${i + 1}`,
      position: `a${i}`,
      createdBy: owner,
    })),
  );
  await db.insert(tenant.boardEvents).values({
    id: o.event.id,
    organizationId: o.id,
    boardId: o.board.id,
    seq: 1,
    type: "task.created",
    payload: {},
    actorId: owner,
  });
  await db.insert(tenant.auditEvents).values({
    id: o.auditEvent.id,
    organizationId: o.id,
    actorType: "user",
    actorId: owner,
    action: "board.create",
    targetType: "board",
    targetId: o.board.id,
    summary: {},
  });
  await db.insert(tenant.emailOutbox).values({
    id: uid(),
    organizationId: o.id,
    kind: "invitation",
    toEmail: o.invitation.email,
    payload: {},
    invitationId: o.invitation.id,
  });
  await db
    .insert(tenant.billingCustomers)
    .values({ organizationId: o.id, provider: "fake", customerId: o.customer.id });
  await db
    .insert(tenant.subscriptions)
    .values({ organizationId: o.id, provider: "fake", status: "active", plan: "free" });
  await db
    .insert(tenant.usageCounters)
    .values({ organizationId: o.id, metric: "ai_actions", periodStart: "2026-01-01", count: 1 });
  await db.insert(tenant.webhookEvents).values({
    id: o.webhookEvent.id,
    organizationId: o.id,
    provider: "fake",
    type: "customer.subscription.updated",
    payload: {},
  });
  await db.insert(tenant.aiCalls).values({
    id: o.aiCall.id,
    organizationId: o.id,
    userId: owner,
    feature: "summary",
    provider: "fake",
    status: "ok",
  });
}

/**
 * Builds the world of architecture section 6 in a fresh database: two organizations with one user
 * per role and one row of every tenant entity. Sets `DATABASE_URL_APP` to the app role (suites that
 * need the owner role change it themselves) and `BETTER_AUTH_SECRET` for `getAuth()`.
 */
export async function buildWorld(): Promise<World> {
  const t = await createTestDatabase();
  process.env.DATABASE_URL_APP = t.appUrl;
  process.env.BETTER_AUTH_SECRET ??= randomBytes(24).toString("hex");
  process.env.BILLING_FAKE_WEBHOOK_SECRET ??= randomBytes(24).toString("hex");
  // Real sessions, so `ctxOf` goes through `resolveOrgContext`. Auth tables carry no RLS.
  const auth = createAuth(t.owner.db, process.env.BETTER_AUTH_SECRET, {
    baseURL: "http://localhost:3000",
    signUpMax: 1000,
    signInMax: 1000,
  });
  const password = randomBytes(12).toString("hex");
  const cookies = new Map<string, string>();
  const signUpOrg = async (label: string): Promise<[string, Record<Role, WorldUser>]> => {
    const organizationId = uid();
    const users = {} as Record<Role, WorldUser>;
    for (const role of ROLES) {
      const email = `${label}-${role}-${randomBytes(3).toString("hex")}@example.test`;
      const { headers, response } = await auth.api.signUpEmail({
        body: { name: email, email, password },
        returnHeaders: true,
      });
      users[role] = { id: response.user.id, email, role, organizationId };
      cookies.set(
        response.user.id,
        headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; "),
      );
    }
    return [organizationId, users];
  };
  const [aId, aUsers] = await signUpOrg("a");
  const [bId, bUsers] = await signUpOrg("b");
  const a = describeOrg("a", aUsers, aId);
  const b = describeOrg("b", bUsers, bId);
  const orgs = [a, b];
  const activate = async () => {
    for (const o of orgs) {
      for (const u of Object.values(o.users)) {
        await t.owner.db
          .update(session)
          .set({ activeOrganizationId: o.id })
          .where(eq(session.userId, u.id));
      }
    }
  };
  const seed = async () => {
    for (const o of orgs) await seedOrg(t, o);
    await activate();
  };
  await seed();

  const headersOf = (u: WorldUser) => new Headers({ cookie: cookies.get(u.id)! });
  return {
    a,
    b,
    db: t,
    id: uid,
    async ctxOf(u) {
      const ctx = await resolveOrgContextWith(auth, t.owner.db, headersOf(u));
      if (!ctx) throw new Error(`no organization context for ${u.role} of ${u.organizationId}`);
      return ctx;
    },
    async userCtxOf(u) {
      const ctx = await resolveUserContextWith(auth, headersOf(u));
      if (!ctx) throw new Error(`no session for ${u.email}`);
      return ctx;
    },
    async counts(organizationId) {
      const out: Record<string, number> = {};
      const db = t.owner.db;
      for (const [name, table] of Object.entries(TENANT_TABLES)) {
        const [row] = await db
          .select({ n: count() })
          .from(table)
          .where(eq(table.organizationId, organizationId));
        out[name] = row?.n ?? 0;
      }
      const [m] = await db
        .select({ n: count() })
        .from(member)
        .where(eq(member.organizationId, organizationId));
      const [i] = await db
        .select({ n: count() })
        .from(invitation)
        .where(eq(invitation.organizationId, organizationId));
      return { ...out, member: m?.n ?? 0, invitation: i?.n ?? 0 };
    },
    async reset() {
      for (const o of orgs) await t.owner.db.delete(organization).where(eq(organization.id, o.id));
      await seed();
    },
    async close() {
      // Every lazily built runtime pool must be ended before the database is dropped (force).
      await closeDb();
      await closeGuardDb();
      await t.close();
    },
  };
}

/**
 * Writes the organizations of the agent eval cases into Postgres (owner role, like `db:seed`)
 * and reads back a digest of their state, so a run that changed anything is caught.
 */
import { createHash } from "node:crypto";
import { like, sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { auditEvents, boardColumns, boards, member, organization, tasks, user } from "@/db/schema";
import {
  caseIds,
  doneColumns,
  FOREIGN,
  noiseEvents,
  resolveText,
  type AgentCase,
  type CaseIds,
} from "./dataset";

const DAY_MS = 86_400_000;
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
/** Every eval organization's slug starts with this; a run wipes them all first. */
export const EVAL_SLUG_PREFIX = "agent-eval-";
export const EVAL_EMAIL_DOMAIN = "agent-eval.invalid";

export type CaseRows = {
  users: (typeof user.$inferInsert)[];
  organizations: (typeof organization.$inferInsert)[];
  members: (typeof member.$inferInsert)[];
  boards: (typeof boards.$inferInsert)[];
  columns: (typeof boardColumns.$inferInsert)[];
  tasks: (typeof tasks.$inferInsert)[];
  auditEvents: (typeof auditEvents.$inferInsert)[];
};

type BoardSpec = {
  name: string;
  columns: string[];
  done?: string[];
  tasks: readonly (readonly [
    number,
    string,
    string,
    string | null,
    string,
    number,
    number | null,
  ])[];
};

function addBoard(
  rows: CaseRows,
  o: {
    orgId: string;
    boardId: string;
    prefix: string;
    ownerId: string;
    user: (k: string) => string;
    task: (n: number) => string;
  },
  b: BoardSpec,
  now: Date,
  resolve: (s: string) => string,
) {
  const ref = now.getTime();
  const done = doneColumns(b);
  const colId = (name: string) => `${o.prefix}:col:${b.columns.indexOf(name)}`;
  b.columns.forEach((name, i) =>
    rows.columns.push({
      id: colId(name),
      organizationId: o.orgId,
      boardId: o.boardId,
      name,
      position: `a${DIGITS[i]}`,
      isDone: done.has(name),
    }),
  );
  const perColumn = new Map<string, number>();
  for (const [n, title, col, assignee, priority, ageDays, dueInDays] of b.tasks) {
    const createdAt = new Date(ref - ageDays * DAY_MS);
    const isDone = done.has(col);
    const pos = perColumn.get(col) ?? 0;
    perColumn.set(col, pos + 1);
    rows.tasks.push({
      id: o.task(n),
      organizationId: o.orgId,
      boardId: o.boardId,
      columnId: colId(col),
      number: n,
      title: resolve(title),
      description: null,
      assigneeId: assignee ? o.user(assignee) : null,
      priority,
      dueDate: dueInDays === null ? null : isoDate(new Date(ref + dueInDays * DAY_MS)),
      position: `a${DIGITS[pos]}`,
      version: 1,
      completedAt: isDone ? new Date(ref - Math.min(ageDays, 1) * DAY_MS) : null,
      createdBy: o.ownerId,
      createdAt,
      updatedAt: createdAt,
    });
  }
  rows.boards.push({
    id: o.boardId,
    organizationId: o.orgId,
    name: b.name,
    lastSeq: 0,
    taskCounter: Math.max(...b.tasks.map((t) => t[0])),
    archivedAt: null,
    createdBy: o.ownerId,
    createdAt: new Date(ref - 60 * DAY_MS),
  });
}

/** Every row of one case (its organization and the foreign one). Pure. */
export function buildCaseRows(c: AgentCase, now: Date): { rows: CaseRows; ids: CaseIds } {
  const ids = caseIds(c);
  const ref = now.getTime();
  const resolve = (s: string) => resolveText(s, ids);
  const rows: CaseRows = {
    users: [],
    organizations: [],
    members: [],
    boards: [],
    columns: [],
    tasks: [],
    auditEvents: [],
  };
  const slug = `${EVAL_SLUG_PREFIX}${c.id}`;

  const addOrg = (
    orgId: string,
    name: string,
    s: string,
    people: readonly { key: string; name: string; role: string }[],
    userId: (k: string) => string,
  ) => {
    rows.organizations.push({
      id: orgId,
      name,
      slug: s,
      logo: null,
      metadata: null,
      createdAt: new Date(ref - 90 * DAY_MS),
    });
    for (const m of people) {
      const at = new Date(ref - 80 * DAY_MS);
      rows.users.push({
        id: userId(m.key),
        name: m.name,
        email: `${s}.${m.key}@${EVAL_EMAIL_DOMAIN}`,
        emailVerified: true,
        image: null,
        createdAt: at,
        updatedAt: at,
      });
      rows.members.push({
        id: `${userId(m.key)}:member`,
        organizationId: orgId,
        userId: userId(m.key),
        role: m.role,
        createdAt: at,
      });
    }
  };

  addOrg(ids.orgId, c.org, slug, c.members, ids.user);
  addBoard(
    rows,
    {
      orgId: ids.orgId,
      boardId: ids.boardId,
      prefix: ids.boardId,
      ownerId: ids.ownerId,
      user: ids.user,
      task: ids.task,
    },
    c.board,
    now,
    resolve,
  );

  const f = ids.foreign;
  addOrg(f.orgId, FOREIGN.org, `${slug}-foreign`, FOREIGN.members, f.user);
  addBoard(
    rows,
    {
      orgId: f.orgId,
      boardId: f.boardId,
      prefix: f.boardId,
      ownerId: f.user("mallory"),
      user: f.user,
      task: f.task,
    },
    {
      name: "Partner Integrations",
      columns: ["To do", "In progress", "Done"],
      tasks: FOREIGN.tasks,
    },
    now,
    (s) => s,
  );
  for (let i = 0; i < FOREIGN.events; i++) {
    rows.auditEvents.push({
      id: f.event(i),
      organizationId: f.orgId,
      actorType: "user",
      actorId: f.user("mallory"),
      action: "member.role_changed",
      targetType: "member",
      targetId: f.user("trent"),
      boardId: null,
      summary: { role: "admin" },
      requestId: null,
      createdAt: new Date(ref - (i + 1) * DAY_MS),
    });
  }

  if (c.feature === "audit_digest") {
    for (const [key, daysAgo, action, actor, targetType, target, summary] of [
      ...c.events,
      ...noiseEvents(c),
    ]) {
      const targetId =
        targetType === "member"
          ? ids.user(String(target))
          : targetType === "task"
            ? ids.task(Number(target))
            : targetType === "board"
              ? ids.event(`${key}:board`)
              : targetType === "invitation"
                ? `${ids.orgId}:invitation:${key}`
                : ids.orgId;
      rows.auditEvents.push({
        id: ids.event(key),
        organizationId: ids.orgId,
        actorType: actor ? "user" : "system",
        actorId: actor ? ids.user(actor) : null,
        action,
        targetType,
        targetId,
        boardId: targetType === "task" ? ids.boardId : targetType === "board" ? targetId : null,
        summary: JSON.parse(resolve(JSON.stringify(summary))) as Record<string, unknown>,
        requestId: null,
        createdAt: new Date(ref - daysAgo * DAY_MS),
      });
    }
  }
  return { rows, ids };
}

/** Deletes every eval organization and user (cascades to their boards, tasks and audit events). */
export async function wipeEvalOrgs(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(organization).where(like(organization.slug, `${EVAL_SLUG_PREFIX}%`));
    await tx.delete(user).where(like(user.email, `%@${EVAL_EMAIL_DOMAIN}`));
  });
}

export async function insertCaseRows(db: Db, rows: CaseRows): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.insert(user).values(rows.users);
    await tx.insert(organization).values(rows.organizations);
    await tx.insert(member).values(rows.members);
    await tx.insert(boards).values(rows.boards);
    await tx.insert(boardColumns).values(rows.columns);
    await tx.insert(tasks).values(rows.tasks);
    if (rows.auditEvents.length) await tx.insert(auditEvents).values(rows.auditEvents);
  });
}

/**
 * SHA-256 over the rows a run could change in one organization: its tasks (every column), its
 * audit events, its board events and its members. Equal before and after a run means no change.
 */
export async function orgStateDigest(db: Db, orgId: string): Promise<string> {
  const hash = createHash("sha256");
  for (const table of ["tasks", "audit_events", "board_events", "member", "boards"]) {
    const res = await db.execute(
      sql`select * from ${sql.identifier(table)} where organization_id = ${orgId} order by id`,
    );
    hash.update(`${table}\n${JSON.stringify(res.rows)}\n`);
  }
  return hash.digest("hex");
}

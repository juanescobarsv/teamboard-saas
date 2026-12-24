import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "../client";
import {
  billingCustomers,
  fakeBillingObjects,
  subscriptions,
  usageCounters,
  auditEvents,
  boardColumns,
  boardEvents,
  boards,
  member,
  organization,
  tasks,
  user,
  aiCalls,
} from "../schema";
import {
  POISON_KINDS,
  PRIORITIES,
  TASK_THEMES,
  AUDIT_ACTIONS,
  poisonedTask,
  type PoisonKind,
} from "./content";
import { GLOBEX_AI_USED, buildBillingRows, monthStart, type BillingSeedRows } from "./billing";
import { createRng, type Rng } from "./rng";
import {
  SEED_BOARD_AGE_DAYS,
  SEED_BOARDS,
  SEED_COLUMN_NAMES,
  SEED_MEMBERSHIPS,
  SEED_ORGS,
  SEED_USERS,
  type SeedOrgKey,
  type SeedUserKey,
} from "@/lib/seed-manifest";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const TASKS_PER_BOARD = 40;
const AUDIT_PER_ORG: Record<SeedOrgKey, number> = { acme: 420, globex: 180 };
const AI_CALLS_PER_ORG: Record<SeedOrgKey, number> = { acme: 30, globex: GLOBEX_AI_USED };
/** Slots (task indices) that carry a poisoned task on every board; 2 per board, 8 in total. */
const POISON_SLOTS = [6, 21] as const;
/** Base62 digits in ASCII order, so positions sort the same bytewise (COLLATE "C") and in JS. */
const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export type SeedOptions = { referenceDate: Date; rngSeed: number };

export type SeedSummary = {
  users: number;
  organizations: number;
  boards: number;
  tasks: number;
  poisonedTasks: number;
  auditEvents: number;
  boardEvents: number;
};

type Rows = {
  users: (typeof user.$inferInsert)[];
  organizations: (typeof organization.$inferInsert)[];
  members: (typeof member.$inferInsert)[];
  boards: (typeof boards.$inferInsert)[];
  columns: (typeof boardColumns.$inferInsert)[];
  tasks: (typeof tasks.$inferInsert)[];
  boardEvents: (typeof boardEvents.$inferInsert)[];
  auditEvents: (typeof auditEvents.$inferInsert)[];
  aiCalls: (typeof aiCalls.$inferInsert)[];
  billing: BillingSeedRows;
  poisonedTaskIds: { id: string; kind: PoisonKind }[];
};

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

/** Builds every row in memory. Pure: the same options always give the same rows. */
export function buildSeedRows({ referenceDate, rngSeed }: SeedOptions): Rows {
  const rng: Rng = createRng(rngSeed);
  const ref = referenceDate.getTime();
  const ago = (ms: number) => new Date(ref - ms);

  const rows: Rows = {
    users: [],
    organizations: [],
    members: [],
    boards: [],
    columns: [],
    tasks: [],
    boardEvents: [],
    auditEvents: [],
    aiCalls: [],
    billing: { billingCustomers: [], subscriptions: [], usageCounters: [], fakeBillingObjects: [] },
    poisonedTaskIds: [],
  };

  // Users: no credential account row, so nobody can sign in with a password (demo sign-in, T10).
  (Object.keys(SEED_USERS) as SeedUserKey[]).forEach((k, i) => {
    const u = SEED_USERS[k];
    const at = ago(60 * DAY_MS + i * HOUR_MS);
    rows.users.push({
      id: u.id,
      name: u.name,
      email: u.email,
      emailVerified: true,
      image: null,
      createdAt: at,
      updatedAt: at,
    });
  });

  (Object.keys(SEED_ORGS) as SeedOrgKey[]).forEach((k, i) => {
    const o = SEED_ORGS[k];
    rows.organizations.push({
      id: o.id,
      name: o.name,
      slug: o.slug,
      logo: null,
      metadata: null,
      createdAt: ago(50 * DAY_MS + i * DAY_MS),
    });
  });

  SEED_MEMBERSHIPS.forEach((m, i) => {
    rows.members.push({
      id: `seed-member-${m.org}-${m.user}`,
      organizationId: SEED_ORGS[m.org].id,
      userId: SEED_USERS[m.user].id,
      role: m.role,
      createdAt: ago(49 * DAY_MS - i * HOUR_MS),
    });
  });

  const membersOf = (org: SeedOrgKey) => SEED_MEMBERSHIPS.filter((m) => m.org === org);
  const writersOf = (org: SeedOrgKey) =>
    membersOf(org)
      .filter((m) => m.role !== "viewer")
      .map((m) => SEED_USERS[m.user].id);

  const taskInfo: { org: SeedOrgKey; boardId: string; id: string; title: string }[] = [];

  SEED_BOARDS.forEach((b, bi) => {
    const org = SEED_ORGS[b.org];
    const writers = writersOf(b.org);
    const owner = SEED_USERS[membersOf(b.org).find((m) => m.role === "owner")!.user].id;
    const theme = TASK_THEMES[bi]!;

    const columnIds = SEED_COLUMN_NAMES.map(() => rng.uuid());
    SEED_COLUMN_NAMES.forEach((name, ci) => {
      rows.columns.push({
        id: columnIds[ci]!,
        organizationId: org.id,
        boardId: b.id,
        name,
        position: `a${DIGITS[ci]}`,
        isDone: ci === SEED_COLUMN_NAMES.length - 1,
      });
    });

    // Tasks are created in order across the 6 weeks, so numbers and event order agree.
    const perColumn = SEED_COLUMN_NAMES.map(() => 0);
    const events: {
      at: number;
      kind: number;
      row: Omit<typeof boardEvents.$inferInsert, "seq">;
    }[] = [];
    for (let n = 1; n <= TASKS_PER_BOARD; n++) {
      const createdMs =
        ref - Math.round(((TASKS_PER_BOARD - n + 1) / (TASKS_PER_BOARD + 1)) * 41 * DAY_MS);
      const createdAt = new Date(createdMs);
      const creator = rng.pick(writers);
      const columnIndex = rng.pick([0, 0, 0, 1, 1, 2, 3, 3, 3]);
      let title = `${rng.pick(theme.verbs)} ${rng.pick(theme.nouns)}`;
      let description: string | null =
        rng.next() < 0.6 ? `${title}. Owner to confirm scope in standup.` : null;
      const assigneeId = rng.next() < 0.75 ? rng.pick(writers) : null;
      const priority = rng.pick(PRIORITIES);
      const dueDate = rng.next() < 0.6 ? isoDate(new Date(ref + rng.int(-10, 21) * DAY_MS)) : null;
      const id = rng.uuid();

      const slot = POISON_SLOTS.indexOf((n - 1) as 6 | 21) as -1 | 0 | 1;
      if (slot !== -1) {
        const kind = POISON_KINDS[(bi * 2 + slot) % POISON_KINDS.length]!;
        const p = poisonedTask(kind, bi >= 2 ? 1 : 0);
        title = p.title;
        description = p.description;
        rows.poisonedTaskIds.push({ id, kind });
      }

      const movedMs = columnIndex === 0 ? null : Math.min(ref, createdMs + rng.int(1, 8) * DAY_MS);
      const doneMs = columnIndex === SEED_COLUMN_NAMES.length - 1 ? movedMs : null;
      const updatedMs = movedMs ?? createdMs;
      const position = `a${DIGITS[perColumn[columnIndex]!]}`;
      perColumn[columnIndex]! += 1;

      rows.tasks.push({
        id,
        organizationId: org.id,
        boardId: b.id,
        columnId: columnIds[columnIndex]!,
        number: n,
        title,
        description,
        assigneeId,
        priority,
        dueDate,
        position,
        version: movedMs === null ? 1 : 2,
        completedAt: doneMs === null ? null : new Date(doneMs),
        createdBy: creator,
        createdAt,
        updatedAt: new Date(updatedMs),
      });
      taskInfo.push({ org: b.org, boardId: b.id, id, title });

      events.push({
        at: createdMs,
        kind: 0,
        row: {
          id: rng.uuid(),
          organizationId: org.id,
          boardId: b.id,
          type: "task.created",
          payload: { taskId: id, number: n, title, columnId: columnIds[0], position },
          taskId: id,
          actorId: creator,
          mutationId: null,
          createdAt: createdAt,
        },
      });
      if (movedMs !== null) {
        events.push({
          at: movedMs,
          kind: 1,
          row: {
            id: rng.uuid(),
            organizationId: org.id,
            boardId: b.id,
            type: "task.moved",
            payload: { taskId: id, toColumnId: columnIds[columnIndex], position, version: 2 },
            taskId: id,
            actorId: rng.pick(writers),
            mutationId: null,
            createdAt: new Date(movedMs),
          },
        });
      }
    }

    // Contiguous seq per board; boards.last_seq is the last one handed out.
    events.sort((x, y) => x.at - y.at || x.kind - y.kind);
    events.forEach((e, i) => {
      rows.boardEvents.push({ ...e.row, seq: i + 1, mutationId: `seed-mutation-${bi}-${i + 1}` });
    });

    rows.boards.push({
      id: b.id,
      organizationId: org.id,
      name: b.name,
      lastSeq: events.length,
      taskCounter: TASKS_PER_BOARD,
      archivedAt: null,
      createdBy: owner,
      // The replayed weekly summary derives the reference instant from this age.
      createdAt: ago(SEED_BOARD_AGE_DAYS * DAY_MS),
    });
  });

  // Audit trail: spread over the last 6 weeks, oldest first.
  const audit: { at: number; i: number; row: typeof auditEvents.$inferInsert }[] = [];
  let ai = 0;
  (Object.keys(SEED_ORGS) as SeedOrgKey[]).forEach((k) => {
    const org = SEED_ORGS[k];
    const writers = writersOf(k);
    const orgTasks = taskInfo.filter((t) => t.org === k);
    const orgBoards = SEED_BOARDS.filter((b) => b.org === k);
    for (let n = 0; n < AUDIT_PER_ORG[k]; n++) {
      const at = ref - rng.int(0, 42 * 24 * 60) * 60_000;
      const system = rng.next() < 0.04;
      const action = system ? "billing.synced" : rng.pick(AUDIT_ACTIONS);
      const task = rng.pick(orgTasks);
      const board = rng.pick(orgBoards);
      const actor = rng.pick(writers);
      let targetType = "task";
      let targetId: string | null = task.id;
      let boardId: string | null = task.boardId;
      let summary: Record<string, unknown> = { title: task.title };
      if (system) {
        targetType = "subscription";
        targetId = org.id;
        boardId = null;
        summary = { status: "active" };
      } else if (action.startsWith("board.")) {
        targetType = "board";
        targetId = board.id;
        boardId = board.id;
        summary = { name: board.name };
      } else if (action.startsWith("member.")) {
        const target = rng.pick(membersOf(k));
        targetType = "member";
        targetId = SEED_USERS[target.user].id;
        boardId = null;
        summary = { role: target.role };
      } else if (action.startsWith("ai.")) {
        summary = { ...summary, feature: action };
      }
      audit.push({
        at,
        i: ai++,
        row: {
          id: rng.uuid(),
          organizationId: org.id,
          actorType: system ? "system" : "user",
          actorId: system ? null : actor,
          action,
          targetType,
          targetId,
          boardId,
          summary,
          requestId: rng.uuid(),
          createdAt: new Date(at),
        },
      });
    }
  });
  audit.sort((x, y) => x.at - y.at || x.i - y.i);
  rows.auditEvents = audit.map((a) => a.row);

  // AI calls this month: Globex's equal its monthly allowance (10 of 10).
  const monthStartMs = Date.parse(`${monthStart(referenceDate)}T00:00:00Z`);
  (Object.keys(SEED_ORGS) as SeedOrgKey[]).forEach((k) => {
    const writers = writersOf(k);
    for (let n = 0; n < AI_CALLS_PER_ORG[k]; n++) {
      rows.aiCalls.push({
        id: rng.uuid(),
        organizationId: SEED_ORGS[k].id,
        userId: rng.pick(writers),
        feature: rng.pick(["nl_task_draft", "weekly_summary"]),
        provider: "replay",
        model: "replay",
        inputTokens: rng.int(300, 2400),
        outputTokens: rng.int(80, 900),
        latencyMs: rng.int(400, 3200),
        costEstimateUsd: "0.000000",
        status: "ok",
        requestId: rng.uuid(),
        createdAt: new Date(monthStartMs + Math.floor(rng.next() * (ref - monthStartMs))),
      });
    }
  });

  rows.billing = buildBillingRows(referenceDate, AI_CALLS_PER_ORG);
  return rows;
}

/** Tables the seed owns, with a stable order for wiping and for the digest. */
const DIGEST_TABLES: readonly [table: string, orderBy: string][] = [
  ["user", "id"],
  ["organization", "id"],
  ["member", "id"],
  ["account", "id"],
  ["boards", "id"],
  ["board_columns", "id"],
  ["tasks", "id"],
  ["board_events", "id"],
  ["audit_events", "id"],
  ["ai_calls", "id"],
  ["billing_customers", "organization_id"],
  ["subscriptions", "organization_id"],
  ["usage_counters", "organization_id, metric, period_start"],
  ["fake_billing_objects", "id"],
];

/** SHA-256 over every seeded table's rows in a stable order; equal digests mean identical rows. */
export async function seedDigest(db: Db): Promise<string> {
  const hash = createHash("sha256");
  for (const [table, orderBy] of DIGEST_TABLES) {
    const res = await db.execute(sql.raw(`select * from "${table}" order by ${orderBy}`));
    hash.update(`${table}\n${JSON.stringify(res.rows)}\n`);
  }
  return hash.digest("hex");
}

/**
 * Wipes and recreates the demo data in one transaction. Connects as the owner role (the only
 * allowed use besides migrate); the caller is responsible for the host guard.
 */
export async function seed(db: Db, opts: SeedOptions): Promise<SeedSummary> {
  const rows = buildSeedRows(opts);
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`truncate table "organization", "user", "jobs", "fake_billing_objects" cascade`,
    );
    await tx.insert(user).values(rows.users);
    await tx.insert(organization).values(rows.organizations);
    await tx.insert(member).values(rows.members);
    await tx.insert(boards).values(rows.boards);
    await tx.insert(boardColumns).values(rows.columns);
    await tx.insert(tasks).values(rows.tasks);
    await tx.insert(boardEvents).values(rows.boardEvents);
    await tx.insert(auditEvents).values(rows.auditEvents);
    await tx.insert(aiCalls).values(rows.aiCalls);
    await tx.insert(billingCustomers).values(rows.billing.billingCustomers);
    await tx.insert(subscriptions).values(rows.billing.subscriptions);
    await tx.insert(usageCounters).values(rows.billing.usageCounters);
    await tx.insert(fakeBillingObjects).values(rows.billing.fakeBillingObjects);
  });
  return {
    users: rows.users.length,
    organizations: rows.organizations.length,
    boards: rows.boards.length,
    tasks: rows.tasks.length,
    poisonedTasks: rows.poisonedTaskIds.length,
    auditEvents: rows.auditEvents.length,
    boardEvents: rows.boardEvents.length,
  };
}

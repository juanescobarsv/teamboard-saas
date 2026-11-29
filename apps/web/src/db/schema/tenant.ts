import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgPolicy,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { organization } from "./auth";

/** `text` compared bytewise, so fractional-index positions sort the same in SQL and in JS. */
const positionText = customType<{ data: string }>({
  dataType: () => 'text collate "C"',
});

const orgId = () =>
  text("organization_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });
const ts = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = () => ts("created_at").notNull().defaultNow();

/** The single RLS policy every tenant table carries (ADR-015). */
const tenantPolicy = () =>
  pgPolicy("tenant_isolation", {
    as: "permissive",
    for: "all",
    using: sql`organization_id = app_org()`,
    withCheck: sql`organization_id = app_org()`,
  });

export const boards = pgTable(
  "boards",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    name: text("name").notNull(),
    lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
    taskCounter: integer("task_counter").notNull().default(0),
    archivedAt: ts("archived_at"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique("boards_org_id_unique").on(t.organizationId, t.id), tenantPolicy()],
).enableRLS();

export const boardColumns = pgTable(
  "board_columns",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    boardId: text("board_id").notNull(),
    name: text("name").notNull(),
    position: positionText("position").notNull(),
    isDone: boolean("is_done").notNull().default(false),
  },
  (t) => [
    unique("board_columns_org_id_unique").on(t.organizationId, t.id),
    unique("board_columns_org_board_id_unique").on(t.organizationId, t.boardId, t.id),
    foreignKey({
      columns: [t.organizationId, t.boardId],
      foreignColumns: [boards.organizationId, boards.id],
      name: "board_columns_board_fk",
    }).onDelete("cascade"),
    tenantPolicy(),
  ],
).enableRLS();

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    boardId: text("board_id").notNull(),
    columnId: text("column_id").notNull(),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    assigneeId: text("assignee_id"),
    priority: text("priority").notNull().default("medium"),
    dueDate: date("due_date"),
    position: positionText("position").notNull(),
    version: integer("version").notNull().default(1),
    completedAt: ts("completed_at"),
    createdBy: text("created_by").notNull(),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    unique("tasks_board_number_unique").on(t.boardId, t.number),
    index("tasks_board_column_position_idx").on(t.boardId, t.columnId, t.position),
    check("tasks_priority_check", sql`${t.priority} in ('low','medium','high','urgent')`),
    foreignKey({
      columns: [t.organizationId, t.boardId],
      foreignColumns: [boards.organizationId, boards.id],
      name: "tasks_board_fk",
    }).onDelete("cascade"),
    foreignKey({
      columns: [t.organizationId, t.boardId, t.columnId],
      foreignColumns: [boardColumns.organizationId, boardColumns.boardId, boardColumns.id],
      name: "tasks_column_fk",
    }),
    tenantPolicy(),
  ],
).enableRLS();

export const boardEvents = pgTable(
  "board_events",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    boardId: text("board_id").notNull(),
    seq: bigint("seq", { mode: "number" }).notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    taskId: text("task_id"),
    actorId: text("actor_id"),
    mutationId: text("mutation_id"),
    createdAt: createdAt(),
  },
  (t) => [
    unique("board_events_board_seq_unique").on(t.boardId, t.seq),
    unique("board_events_board_mutation_unique").on(t.boardId, t.mutationId),
    foreignKey({
      columns: [t.organizationId, t.boardId],
      foreignColumns: [boards.organizationId, boards.id],
      name: "board_events_board_fk",
    }).onDelete("cascade"),
    tenantPolicy(),
  ],
).enableRLS();

export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id"),
    boardId: text("board_id"),
    summary: jsonb("summary").notNull(),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("audit_events_org_created_idx").on(t.organizationId, t.createdAt.desc(), t.id),
    check("audit_events_actor_type_check", sql`${t.actorType} in ('user','system')`),
    tenantPolicy(),
  ],
).enableRLS();

export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    kind: text("kind").notNull(),
    toEmail: text("to_email").notNull(),
    payload: jsonb("payload").notNull(),
    invitationId: text("invitation_id"),
    createdAt: createdAt(),
    sentAt: ts("sent_at"),
  },
  () => [tenantPolicy()],
).enableRLS();

export const billingCustomers = pgTable(
  "billing_customers",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    customerId: text("customer_id").notNull(),
  },
  (t) => [
    unique("billing_customers_provider_customer_unique").on(t.provider, t.customerId),
    tenantPolicy(),
  ],
).enableRLS();

export const subscriptions = pgTable(
  "subscriptions",
  {
    organizationId: text("organization_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    subscriptionId: text("subscription_id"),
    status: text("status").notNull(),
    plan: text("plan").notNull().default("free"),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    currentPeriodEnd: ts("current_period_end"),
    lastEventId: text("last_event_id"),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("subscriptions_plan_check", sql`${t.plan} in ('free','pro')`), tenantPolicy()],
).enableRLS();

export const usageCounters = pgTable(
  "usage_counters",
  {
    organizationId: orgId(),
    metric: text("metric").notNull(),
    periodStart: date("period_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.metric, t.periodStart] }), tenantPolicy()],
).enableRLS();

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    provider: text("provider").notNull(),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("received"),
    attempts: integer("attempts").notNull().default(0),
    deliveryCount: integer("delivery_count").notNull().default(1),
    lastError: text("last_error"),
    receivedAt: ts("received_at").notNull().defaultNow(),
    processedAt: ts("processed_at"),
    lastDeliveryAt: ts("last_delivery_at").notNull().defaultNow(),
  },
  (t) => [
    check("webhook_events_status_check", sql`${t.status} in ('received','processed','failed')`),
    tenantPolicy(),
  ],
).enableRLS();

export const aiCalls = pgTable(
  "ai_calls",
  {
    id: text("id").primaryKey(),
    organizationId: orgId(),
    userId: text("user_id"),
    feature: text("feature").notNull(),
    provider: text("provider").notNull(),
    model: text("model"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    latencyMs: integer("latency_ms"),
    costEstimateUsd: numeric("cost_estimate_usd", { precision: 10, scale: 6 }),
    status: text("status").notNull(),
    requestId: text("request_id"),
    createdAt: createdAt(),
  },
  () => [tenantPolicy()],
).enableRLS();

/** Every table that carries `organization_id` and RLS; the catalog and isolation suites key on it. */
export const TENANT_TABLES = [
  "boards",
  "board_columns",
  "tasks",
  "board_events",
  "audit_events",
  "email_outbox",
  "billing_customers",
  "subscriptions",
  "usage_counters",
  "webhook_events",
  "ai_calls",
] as const;

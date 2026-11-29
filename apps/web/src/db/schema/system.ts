import { sql } from "drizzle-orm";
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });

// System tables: no organization policy. Importable only from server/billing,
// server/ai/budget.ts and server/kit/rate-limit.ts (enforced by an import-boundary rule later).

export const jobs = pgTable(
  "jobs",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    organizationId: text("organization_id"),
    refId: text("ref_id").notNull(),
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(5),
    runAfter: ts("run_after").notNull().defaultNow(),
    lockedAt: ts("locked_at"),
    lastError: text("last_error"),
  },
  (t) => [
    unique("jobs_kind_ref_unique").on(t.kind, t.refId),
    index("jobs_status_run_after_idx").on(t.status, t.runAfter),
    check("jobs_status_check", sql`${t.status} in ('queued','running','done','failed')`),
  ],
);

export const llmDailyUsage = pgTable(
  "llm_daily_usage",
  {
    day: date("day").notNull(),
    bucket: text("bucket").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.bucket] })],
);

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  windowStart: ts("window_start").notNull(),
  count: integer("count").notNull().default(0),
});

export const fakeBillingObjects = pgTable(
  "fake_billing_objects",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    data: jsonb("data").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [
    check(
      "fake_billing_objects_kind_check",
      sql`${t.kind} in ('customer','checkout_session','subscription','invoice','event')`,
    ),
  ],
);

export const AUTH_TABLES = [
  "user",
  "session",
  "account",
  "verification",
  "organization",
  "member",
  "invitation",
  "rate_limit",
] as const;

export const SYSTEM_TABLES = [
  "jobs",
  "llm_daily_usage",
  "rate_limits",
  "fake_billing_objects",
] as const;

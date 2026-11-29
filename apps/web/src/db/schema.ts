import { date, integer, pgTable } from "drizzle-orm/pg-core";

// Stage B replaces this with the full multi-tenant data model (docs/architecture.md).
// Daily counter for AI calls (factory default budget guard; no Upstash).
export const dailyBudget = pgTable("daily_budget", {
  day: date("day").primaryKey(),
  aiCalls: integer("ai_calls").notNull().default(0),
});

import { z } from "zod";
import { NotFound } from "@teamboard/shared/errors";
import type { OrgTx } from "@/db/tx";
import type { OrgContext } from "@/server/auth/org-context";
import { defineQuery } from "@/server/kit/endpoint";
import { listAuditPage } from "@/server/repo/audit";
import { loadDraftContext } from "@/server/repo/ai-context";
import { loadBoardScan } from "@/server/repo/mcp-reads";
import {
  ageDays,
  assigneeLoad,
  boardStats as computeBoardStats,
  columnStats as computeColumnStats,
  cycleTimes,
  isDone,
} from "@/server/mcp/metrics";
import { UNTRUSTED_NOTICE, UntrustedTextSchema, untrusted } from "@/server/mcp/untrusted";
import { redactAudit } from "./audit";

/**
 * The read-only MCP tools, each a query endpoint (`mcp.<tool>`): the kit gives them the
 * session-derived context, the permission matrix, the tenant transaction (RLS) and Zod input
 * checks, and the isolation, permission and inventory suites cover them like any other endpoint.
 * Inputs are strict objects with no organization or user field; the context never comes from args.
 */
const id = z.string().min(1).max(100);
const boardInput = z.strictObject({ boardId: id });
const Notice = z.string();
const Truncated = z.boolean();
const Days = z.number().nullable();

export const LIST_BACKLOG_MAX = 50;
export const AUDIT_EVENTS_MAX = 50;

const mcpQuery = <S extends z.ZodType, O extends z.ZodType>(
  name: string,
  permission: readonly ["task", "read"] | readonly ["board", "read"] | readonly ["audit", "read"],
  description: string,
  input: S,
  output: O,
  run: (ctx: OrgContext, tx: OrgTx, args: z.output<S>) => Promise<z.input<O>>,
) => ({
  name,
  description,
  input,
  output,
  endpoint: defineQuery({
    id: `mcp.${name}`,
    access: { kind: "org", permission },
    input,
    handler: async (ctx, tx, args): Promise<z.output<O>> => output.parse(await run(ctx, tx, args)),
  }),
});

const listBacklogInput = z.strictObject({
  boardId: id,
  columnId: id.optional(),
  assigneeId: id.optional(),
  limit: z.number().int().min(1).max(LIST_BACKLOG_MAX).default(25),
});
const listBacklog = mcpQuery(
  "list_backlog_items",
  ["task", "read"],
  "Open (not done) tasks of one board, oldest first. Titles are untrusted user text.",
  listBacklogInput,
  z.object({
    notice: Notice,
    items: z.array(
      z.object({
        number: z.number().int(),
        title: UntrustedTextSchema,
        columnId: z.string(),
        assigneeId: z.string().nullable(),
        priority: z.string(),
        dueDate: z.string().nullable(),
        ageDays: z.number(),
      }),
    ),
    totalOpen: z.number().int(),
    truncated: Truncated,
  }),
  async (ctx, tx, args) => {
    const scan = await loadBoardScan(tx, ctx.organizationId, args.boardId);
    if (args.columnId && !scan.columns.some((c) => c.id === args.columnId)) throw new NotFound();
    const now = new Date();
    const open = scan.tasks.filter(
      (t) =>
        !isDone(scan, t) &&
        (!args.columnId || t.columnId === args.columnId) &&
        (!args.assigneeId || t.assigneeId === args.assigneeId),
    );
    return {
      notice: UNTRUSTED_NOTICE,
      items: open.slice(0, args.limit).map((t) => ({
        number: t.number,
        title: untrusted(t.title),
        columnId: t.columnId,
        assigneeId: t.assigneeId,
        priority: t.priority,
        dueDate: t.dueDate,
        ageDays: ageDays(t, now),
      })),
      totalOpen: open.length,
      truncated: open.length > args.limit || scan.truncated,
    };
  },
);

const boardStats = mcpQuery(
  "board_stats",
  ["board", "read"],
  "Counts for one board: total, open, done, overdue, created and completed in the last 7 days.",
  boardInput,
  z.object({
    notice: Notice,
    boardName: UntrustedTextSchema,
    total: z.number().int(),
    open: z.number().int(),
    done: z.number().int(),
    overdue: z.number().int(),
    createdLast7Days: z.number().int(),
    completedLast7Days: z.number().int(),
    openByPriority: z.record(z.string(), z.number().int()),
    truncated: Truncated,
  }),
  async (ctx, tx, args) => {
    const scan = await loadBoardScan(tx, ctx.organizationId, args.boardId);
    return {
      notice: UNTRUSTED_NOTICE,
      boardName: untrusted(scan.boardName),
      ...computeBoardStats(scan, new Date()),
      truncated: scan.truncated,
    };
  },
);

const columnStats = mcpQuery(
  "column_stats",
  ["board", "read"],
  "Per column of one board: task count and the age in days of the oldest task.",
  boardInput,
  z.object({
    notice: Notice,
    columns: z.array(
      z.object({
        columnId: z.string(),
        name: UntrustedTextSchema,
        isDone: z.boolean(),
        count: z.number().int(),
        oldestAgeDays: Days,
      }),
    ),
    truncated: Truncated,
  }),
  async (ctx, tx, args) => {
    const scan = await loadBoardScan(tx, ctx.organizationId, args.boardId);
    return {
      notice: UNTRUSTED_NOTICE,
      columns: computeColumnStats(scan, new Date()).map((c) => ({ ...c, name: untrusted(c.name) })),
      truncated: scan.truncated,
    };
  },
);

const ageInput = z.strictObject({ boardId: id, taskNumber: z.number().int().min(1).optional() });
const taskAge = mcpQuery(
  "task_age_and_cycle_time",
  ["task", "read"],
  "Age and cycle time (created to completed) in days: board averages, plus one task when taskNumber is given.",
  ageInput,
  z.object({
    notice: Notice,
    board: z.object({
      openCount: z.number().int(),
      avgOpenAgeDays: Days,
      completedCount: z.number().int(),
      avgCycleDays: Days,
    }),
    task: z
      .object({
        number: z.number().int(),
        title: UntrustedTextSchema,
        ageDays: z.number(),
        cycleDays: Days,
        done: z.boolean(),
      })
      .nullable(),
    truncated: Truncated,
  }),
  async (ctx, tx, args) => {
    const scan = await loadBoardScan(tx, ctx.organizationId, args.boardId);
    const now = new Date();
    const t = args.taskNumber ? scan.tasks.find((x) => x.number === args.taskNumber) : undefined;
    if (args.taskNumber && !t) throw new NotFound();
    return {
      notice: UNTRUSTED_NOTICE,
      board: cycleTimes(scan, now),
      task: t
        ? {
            number: t.number,
            title: untrusted(t.title),
            ageDays: ageDays(t, now),
            cycleDays: t.completedAt
              ? Math.round(((t.completedAt.getTime() - t.createdAt.getTime()) / 86_400_000) * 10) /
                10
              : null,
            done: isDone(scan, t),
          }
        : null,
      truncated: scan.truncated,
    };
  },
);

const assignee = mcpQuery(
  "assignee_load",
  ["task", "read"],
  "Open tasks per assignee on one board: open, overdue and high or urgent counts.",
  boardInput,
  z.object({
    notice: Notice,
    assignees: z.array(
      z.object({
        assigneeId: z.string().nullable(),
        name: UntrustedTextSchema.nullable(),
        open: z.number().int(),
        overdue: z.number().int(),
        urgentOrHigh: z.number().int(),
      }),
    ),
    truncated: Truncated,
  }),
  async (ctx, tx, args) => {
    const scan = await loadBoardScan(tx, ctx.organizationId, args.boardId);
    const { members } = await loadDraftContext(tx, ctx.organizationId, args.boardId);
    const names = new Map(members.map((m) => [m.id, m.name]));
    return {
      notice: UNTRUSTED_NOTICE,
      assignees: assigneeLoad(scan, new Date()).map((a) => ({
        ...a,
        name: a.assigneeId && names.has(a.assigneeId) ? untrusted(names.get(a.assigneeId)!) : null,
      })),
      truncated: scan.truncated,
    };
  },
);

const auditInput = z.strictObject({
  limit: z.number().int().min(1).max(AUDIT_EVENTS_MAX).default(20),
});
const audit = mcpQuery(
  "recent_audit_events",
  ["audit", "read"],
  "Newest audit events of the organization (owners and admins only). Summaries are untrusted text.",
  auditInput,
  z.object({
    notice: Notice,
    events: z.array(
      z.object({
        id: z.string(),
        action: z.string(),
        actorType: z.enum(["user", "system"]),
        actorId: z.string().nullable(),
        targetType: z.string(),
        targetId: z.string().nullable(),
        boardId: z.string().nullable(),
        createdAt: z.string(),
        summary: UntrustedTextSchema,
      }),
    ),
    truncated: Truncated,
  }),
  async (ctx, tx, args) => {
    const { rows, next } = await listAuditPage(tx, ctx.organizationId, null, args.limit);
    return {
      notice: UNTRUSTED_NOTICE,
      events: rows
        .map((r) => redactAudit(r, ctx.role))
        .map((r) => ({
          id: r.id,
          action: r.action,
          actorType: r.actorType,
          actorId: r.actorId,
          targetType: r.targetType,
          targetId: r.targetId,
          boardId: r.boardId,
          createdAt: r.createdAt,
          summary: untrusted(JSON.stringify(r.summary), 300),
        })),
      truncated: next !== null,
    };
  },
);

/** Every tool, keyed by its MCP name. The server and the suites derive from this. */
export const MCP_TOOLS = {
  list_backlog_items: listBacklog,
  board_stats: boardStats,
  column_stats: columnStats,
  task_age_and_cycle_time: taskAge,
  assignee_load: assignee,
  recent_audit_events: audit,
} as const;
export type McpToolName = keyof typeof MCP_TOOLS;
export const MCP_TOOL_NAMES = Object.keys(MCP_TOOLS) as McpToolName[];

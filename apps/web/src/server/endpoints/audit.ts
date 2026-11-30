import { z } from "zod";
import { InvalidInput, NotFound } from "@teamboard/shared/errors";
import type { Role } from "@teamboard/shared/roles";
import { defineQuery } from "@/server/kit/endpoint";
import {
  listAuditPage,
  listBoardAudit,
  type AuditCursor,
  type AuditRow,
} from "@/server/repo/audit";
import { boardHead } from "@/server/repo/events";

export const AUDIT_PAGE_SIZE = 50;

const PG_TIMESTAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?([+-]\d{2}(:?\d{2})?)?$/;

export const encodeCursor = (c: AuditCursor): string =>
  Buffer.from(`${c.ts}|${c.id}`, "utf8").toString("base64url");

export function decodeCursor(raw: string): AuditCursor {
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const sep = text.indexOf("|");
  const ts = text.slice(0, sep);
  const id = text.slice(sep + 1);
  if (sep < 0 || !PG_TIMESTAMP.test(ts) || id.length === 0 || id.length > 100) {
    throw new InvalidInput("invalid cursor");
  }
  return { ts, id };
}

/**
 * An invitation ID is the accept capability, so only owners may see the ID of an owner-role
 * invitation (same rule as `invitations.list`). Any other reader of these rows applies it too.
 */
export function redactAudit(row: AuditRow, role: Role): AuditRow {
  if (row.action === "invitation.created" && row.summary.role === "owner" && role !== "owner") {
    return { ...row, targetId: null };
  }
  return row;
}

export const list = defineQuery({
  id: "audit.list",
  access: { kind: "org", permission: ["audit", "read"] },
  input: z.object({ cursor: z.string().min(1).max(300).optional() }),
  handler: async (ctx, tx, input) => {
    const after = input.cursor ? decodeCursor(input.cursor) : null;
    const { rows, next } = await listAuditPage(tx, ctx.organizationId, after, AUDIT_PAGE_SIZE);
    return {
      events: rows.map((r) => redactAudit(r, ctx.role)),
      nextCursor: next ? encodeCursor(next) : null,
    };
  },
});

export const boardActivity = defineQuery({
  id: "audit.boardActivity",
  access: { kind: "org", permission: ["board", "read"] },
  input: z.object({ boardId: z.string().min(1).max(100) }),
  handler: async (ctx, tx, input) => {
    if ((await boardHead(tx, ctx.organizationId, input.boardId)) === null) throw new NotFound();
    const rows = await listBoardAudit(tx, ctx.organizationId, input.boardId, AUDIT_PAGE_SIZE);
    return { events: rows.map((r) => redactAudit(r, ctx.role)) };
  },
});

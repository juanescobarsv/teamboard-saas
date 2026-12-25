import { z } from "zod";
import { keysBetween } from "@teamboard/shared/board";
import { PLAN_LIMITS } from "@teamboard/shared/plan-limits";
import { boardColumns, boards } from "@/db/schema/tenant";
import { writeAudit } from "@/server/kit/audit";
import { assertDemoBoardUnlocked } from "@/server/kit/demo-guard";
import { defineAction, defineQuery } from "@/server/kit/endpoint";
import { assertWithinLimit } from "@/server/kit/limits";
import { limitWrites } from "@/server/kit/write-limits";
import { publishBoardEvent } from "@/server/realtime";
import {
  archiveBoardRow,
  countActiveBoards,
  listActiveBoards,
  organizationPlan,
  setBoardName,
} from "@/server/repo/boards";
import { appendEvent, lockBoard } from "@/server/repo/tasks";

const Name = z.string().trim().min(1).max(80);
const BoardId = z.object({ boardId: z.string().min(1).max(100) });

export const DEFAULT_COLUMNS = ["Backlog", "In progress", "Review", "Done"] as const;

export const list = defineQuery({
  id: "boards.list",
  access: { kind: "org", permission: ["board", "read"] },
  input: z.object({}),
  handler: async (ctx, tx) => {
    const [items, used, plan] = await Promise.all([
      listActiveBoards(tx, ctx.organizationId),
      countActiveBoards(tx, ctx.organizationId),
      organizationPlan(tx, ctx.organizationId),
    ]);
    return { boards: items, usage: { used, limit: PLAN_LIMITS[plan].boards, plan } };
  },
});

/** The plan limit is checked in this transaction, under the subscription row lock. */
export const create = defineAction({
  id: "boards.create",
  access: { kind: "org", permission: ["board", "create"] },
  input: z.object({ name: Name }),
  handler: async (ctx, tx, input, meta) => {
    await limitWrites("board", ctx, meta, tx);
    await assertWithinLimit(tx, "boards", () => countActiveBoards(tx, ctx.organizationId));
    const boardId = crypto.randomUUID();
    await tx.insert(boards).values({
      id: boardId,
      organizationId: ctx.organizationId,
      name: input.name,
      createdBy: ctx.userId,
    });
    const positions = keysBetween(null, null, DEFAULT_COLUMNS.length);
    await tx.insert(boardColumns).values(
      DEFAULT_COLUMNS.map((name, i) => ({
        id: crypto.randomUUID(),
        organizationId: ctx.organizationId,
        boardId,
        name,
        position: positions[i]!,
        isDone: i === DEFAULT_COLUMNS.length - 1,
      })),
    );
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "board.created",
      targetType: "board",
      targetId: boardId,
      boardId,
      summary: { name: input.name },
      requestId: meta.requestId,
    });
    return { id: boardId, name: input.name };
  },
});

export const rename = defineAction({
  id: "boards.rename",
  access: { kind: "org", permission: ["board", "update"] },
  input: BoardId.extend({ name: Name }),
  handler: async (ctx, tx, input, meta) => {
    assertDemoBoardUnlocked(ctx.organizationId, input.boardId);
    const board = await lockBoard(tx, ctx.organizationId, input.boardId);
    await limitWrites("edit", ctx, meta, tx);
    const from = board.name;
    await setBoardName(tx, ctx.organizationId, board.id, input.name);
    const event = await appendEvent(tx, board, {
      organizationId: ctx.organizationId,
      actorId: ctx.userId,
      mutationId: null,
      taskId: null,
      type: "board.renamed",
      payload: { name: input.name },
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "board.renamed",
      targetType: "board",
      targetId: board.id,
      boardId: board.id,
      summary: { from, to: input.name },
      requestId: meta.requestId,
    });
    meta.afterCommit(() => publishBoardEvent(board.id, event.seq));
    return { id: board.id, name: input.name };
  },
});

/** Archived boards stop counting toward the limit; their rows stay. */
export const archive = defineAction({
  id: "boards.archive",
  access: { kind: "org", permission: ["board", "delete"] },
  input: BoardId,
  handler: async (ctx, tx, input, meta) => {
    assertDemoBoardUnlocked(ctx.organizationId, input.boardId);
    const board = await lockBoard(tx, ctx.organizationId, input.boardId);
    await archiveBoardRow(tx, ctx.organizationId, board.id);
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "board.archived",
      targetType: "board",
      targetId: board.id,
      boardId: board.id,
      summary: { name: board.name },
      requestId: meta.requestId,
    });
    return { id: board.id, archived: true as const };
  },
});

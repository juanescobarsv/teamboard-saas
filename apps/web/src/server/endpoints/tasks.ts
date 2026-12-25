import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { keyBetween, PRIORITIES, type BoardEvent, type BoardTask } from "@teamboard/shared/board";
import { Conflict, InvalidInput, NotFound, Stale } from "@teamboard/shared/errors";
import type { OrgTx } from "@/db/tx";
import { boardColumns, boards, tasks } from "@/db/schema/tenant";
import { writeAudit } from "@/server/kit/audit";
import { defineAction, defineQuery } from "@/server/kit/endpoint";
import { limitWrites } from "@/server/kit/write-limits";
import { publishBoardEvent } from "@/server/realtime";
import {
  appendEvent,
  columnPositions,
  findMutation,
  getColumn,
  getTask,
  lockBoard,
  lockMember,
  maxTaskNumber,
  setTaskCounter,
} from "@/server/repo/tasks";

const id = z.string().min(1).max(100);
// A replayed mutationId returns the stored event unchanged; the payload of the replay is not compared.
const mutationId = z.string().min(1).max(100);
const title = z.string().trim().min(1).max(200);
const description = z.string().max(5000).nullable();
const dueDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .nullable();

/** What every mutation returns: the events it wrote (or already had) and the task's new version. */
export type TaskMutation = {
  events: BoardEvent[];
  task: { id: string; version: number };
};

function fromEvent(event: BoardEvent, taskId: string | null): TaskMutation {
  const payload = event.payload as { taskId?: string; version?: number };
  return {
    events: [event],
    task: { id: taskId ?? payload.taskId ?? "", version: payload.version ?? 1 },
  };
}

/** Call before `lockBoard` (see `lockMember`). No assignee is always fine. */
async function lockAssignee(
  tx: OrgTx,
  organizationId: string,
  userId: string | null | undefined,
): Promise<boolean> {
  return !userId || (await lockMember(tx, organizationId, userId));
}

export const snapshot = defineQuery({
  id: "tasks.snapshot",
  access: { kind: "org", permission: ["task", "read"] },
  input: z.object({ boardId: id }),
  handler: async (ctx, tx, { boardId }) => {
    // A shared row lock keeps writers (who need it exclusively) out, so the board, its columns,
    // its tasks and `lastSeq` are one consistent read.
    const [board] = await tx
      .select({
        id: boards.id,
        name: boards.name,
        lastSeq: boards.lastSeq,
        archivedAt: boards.archivedAt,
      })
      .from(boards)
      .where(and(eq(boards.organizationId, ctx.organizationId), eq(boards.id, boardId)))
      .for("share");
    if (!board || board.archivedAt) throw new NotFound();
    const columns = await tx
      .select({
        id: boardColumns.id,
        name: boardColumns.name,
        position: boardColumns.position,
        isDone: boardColumns.isDone,
      })
      .from(boardColumns)
      .where(
        and(eq(boardColumns.organizationId, ctx.organizationId), eq(boardColumns.boardId, boardId)),
      )
      .orderBy(asc(boardColumns.position));
    const rows = await tx
      .select()
      .from(tasks)
      .where(and(eq(tasks.organizationId, ctx.organizationId), eq(tasks.boardId, boardId)))
      .orderBy(asc(tasks.columnId), asc(tasks.position), asc(tasks.id));
    const list: (BoardTask & { completedAt: string | null })[] = rows.map((t) => ({
      id: t.id,
      number: t.number,
      title: t.title,
      columnId: t.columnId,
      position: t.position,
      version: t.version,
      description: t.description,
      assigneeId: t.assigneeId,
      priority: t.priority as BoardTask["priority"],
      dueDate: t.dueDate,
      completedAt: t.completedAt ? t.completedAt.toISOString() : null,
    }));
    return {
      board: { id: board.id, name: board.name },
      columns,
      tasks: list,
      lastSeq: board.lastSeq,
    };
  },
});

export const create = defineAction({
  id: "tasks.create",
  access: { kind: "org", permission: ["task", "create"] },
  input: z.object({
    boardId: id,
    columnId: id,
    mutationId,
    title,
    description: description.optional(),
    assigneeId: id.nullable().optional(),
    priority: z.enum(PRIORITIES).optional(),
    dueDate: dueDate.optional(),
  }),
  handler: async (ctx, tx, input, meta): Promise<TaskMutation> => {
    const org = ctx.organizationId;
    const assignable = await lockAssignee(tx, org, input.assigneeId);
    const board = await lockBoard(tx, org, input.boardId);
    const prior = await findMutation(tx, org, board.id, input.mutationId);
    if (prior) return fromEvent(prior.event, prior.taskId);

    await limitWrites("task", ctx, meta, tx);
    await getColumn(tx, org, board.id, input.columnId);
    if (!assignable) throw new NotFound();

    const siblings = await columnPositions(tx, org, board.id, input.columnId);
    const position = keyBetween(siblings.at(-1)?.position ?? null, null);
    const number = Math.max(board.taskCounter, await maxTaskNumber(tx, org, board.id)) + 1;
    await setTaskCounter(tx, org, board.id, number);

    const taskId = crypto.randomUUID();
    const priority = input.priority ?? "medium";
    await tx.insert(tasks).values({
      id: taskId,
      organizationId: org,
      boardId: board.id,
      columnId: input.columnId,
      number,
      title: input.title,
      description: input.description ?? null,
      assigneeId: input.assigneeId ?? null,
      priority,
      dueDate: input.dueDate ?? null,
      position,
      createdBy: ctx.userId,
    });
    const event = await appendEvent(tx, board, {
      organizationId: org,
      actorId: ctx.userId,
      mutationId: input.mutationId,
      taskId,
      type: "task.created",
      payload: {
        taskId,
        number,
        title: input.title,
        columnId: input.columnId,
        position,
        description: input.description ?? null,
        assigneeId: input.assigneeId ?? null,
        priority,
        dueDate: input.dueDate ?? null,
      },
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: "task.created",
      targetType: "task",
      targetId: taskId,
      boardId: board.id,
      summary: { number, columnId: input.columnId },
      requestId: meta.requestId,
    });
    meta.afterCommit(() => publishBoardEvent(board.id, event.seq));
    return { events: [event], task: { id: taskId, version: 1 } };
  },
});

export const update = defineAction({
  id: "tasks.update",
  access: { kind: "org", permission: ["task", "update"] },
  input: z
    .object({
      boardId: id,
      taskId: id,
      mutationId,
      expectedVersion: z.number().int().positive(),
      title: title.optional(),
      description: description.optional(),
      assigneeId: id.nullable().optional(),
      priority: z.enum(PRIORITIES).optional(),
      dueDate: dueDate.optional(),
    })
    .refine(
      (v) =>
        v.title !== undefined ||
        v.description !== undefined ||
        v.assigneeId !== undefined ||
        v.priority !== undefined ||
        v.dueDate !== undefined,
      { message: "nothing to update" },
    ),
  handler: async (ctx, tx, input, meta): Promise<TaskMutation> => {
    const org = ctx.organizationId;
    const assignable = await lockAssignee(tx, org, input.assigneeId);
    const board = await lockBoard(tx, org, input.boardId);
    const prior = await findMutation(tx, org, board.id, input.mutationId);
    if (prior) return fromEvent(prior.event, prior.taskId);

    await limitWrites("edit", ctx, meta, tx);
    const task = await getTask(tx, org, board.id, input.taskId);
    if (task.version !== input.expectedVersion) throw new Stale();
    if (!assignable) throw new NotFound();

    const changes: Record<string, unknown> = {};
    if (input.title !== undefined) changes.title = input.title;
    if (input.description !== undefined) changes.description = input.description;
    if (input.assigneeId !== undefined) changes.assigneeId = input.assigneeId;
    if (input.priority !== undefined) changes.priority = input.priority;
    if (input.dueDate !== undefined) changes.dueDate = input.dueDate;

    const version = task.version + 1;
    await tx
      .update(tasks)
      .set({ ...changes, version, updatedAt: new Date() })
      .where(and(eq(tasks.organizationId, org), eq(tasks.id, task.id)));
    const event = await appendEvent(tx, board, {
      organizationId: org,
      actorId: ctx.userId,
      mutationId: input.mutationId,
      taskId: task.id,
      type: "task.updated",
      payload: { taskId: task.id, version, ...changes },
    });
    const keys = Object.keys(changes);
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: keys.length === 1 && keys[0] === "assigneeId" ? "task.assigned" : "task.updated",
      targetType: "task",
      targetId: task.id,
      boardId: board.id,
      summary: { number: task.number, fields: keys },
      requestId: meta.requestId,
    });
    meta.afterCommit(() => publishBoardEvent(board.id, event.seq));
    return { events: [event], task: { id: task.id, version } };
  },
});

export const move = defineAction({
  id: "tasks.move",
  access: { kind: "org", permission: ["task", "move"] },
  input: z.object({
    boardId: id,
    taskId: id,
    mutationId,
    expectedVersion: z.number().int().positive(),
    toColumnId: id,
    /** The task that will sit directly above / below the moved task in the target column. */
    afterId: id.nullable().optional(),
    beforeId: id.nullable().optional(),
  }),
  handler: async (ctx, tx, input, meta): Promise<TaskMutation> => {
    const org = ctx.organizationId;
    const board = await lockBoard(tx, org, input.boardId);
    const prior = await findMutation(tx, org, board.id, input.mutationId);
    if (prior) return fromEvent(prior.event, prior.taskId);

    await limitWrites("edit", ctx, meta, tx);
    const task = await getTask(tx, org, board.id, input.taskId);
    if (task.version !== input.expectedVersion) throw new Stale();
    const column = await getColumn(tx, org, board.id, input.toColumnId);

    const siblings = await columnPositions(tx, org, board.id, column.id, task.id);
    const indexOf = (taskId: string) => {
      const i = siblings.findIndex((s) => s.id === taskId);
      if (i < 0) throw new NotFound();
      return i;
    };
    if (input.afterId === task.id || input.beforeId === task.id) {
      throw new InvalidInput("a task cannot be its own neighbour");
    }
    const afterIdx = input.afterId ? indexOf(input.afterId) : null;
    const beforeIdx = input.beforeId ? indexOf(input.beforeId) : null;
    const at = (i: number) => siblings[i]!.position;
    if (afterIdx !== null && beforeIdx !== null && at(afterIdx) >= at(beforeIdx)) {
      throw new Conflict("the neighbours are no longer in this order");
    }
    // The caller's neighbours may no longer be adjacent (a concurrent move landed between them), so
    // the other end is always the current next position. The midpoint of the two given neighbours
    // would be the key that move already took.
    let lo: string | null;
    let hi: string | null;
    if (afterIdx !== null) {
      lo = at(afterIdx);
      hi = siblings.find((s) => s.position > lo!)?.position ?? null;
    } else if (beforeIdx !== null) {
      hi = at(beforeIdx);
      lo = siblings.findLast((s) => s.position < hi!)?.position ?? null;
    } else {
      lo = siblings.at(-1)?.position ?? null;
      hi = null;
    }
    const position = keyBetween(lo, hi);

    const version = task.version + 1;
    const now = new Date();
    await tx
      .update(tasks)
      .set({
        columnId: column.id,
        position,
        version,
        updatedAt: now,
        completedAt: column.isDone ? (task.completedAt ?? now) : null,
      })
      .where(and(eq(tasks.organizationId, org), eq(tasks.id, task.id)));
    const event = await appendEvent(tx, board, {
      organizationId: org,
      actorId: ctx.userId,
      mutationId: input.mutationId,
      taskId: task.id,
      type: "task.moved",
      payload: { taskId: task.id, toColumnId: column.id, position, version },
    });
    await writeAudit(tx, {
      actorId: ctx.userId,
      action: column.isDone && task.columnId !== column.id ? "task.completed" : "task.moved",
      targetType: "task",
      targetId: task.id,
      boardId: board.id,
      summary: { number: task.number, fromColumnId: task.columnId, toColumnId: column.id },
      requestId: meta.requestId,
    });
    meta.afterCommit(() => publishBoardEvent(board.id, event.seq));
    return { events: [event], task: { id: task.id, version } };
  },
});

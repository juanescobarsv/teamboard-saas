import { z } from "zod";

export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type Priority = (typeof PRIORITIES)[number];

const envelope = {
  /** Contiguous per-board sequence, starting at 1. */
  seq: z.number().int().positive(),
  /** Client-generated id of the mutation that caused the event (null for system writes). */
  mutationId: z.string().min(1).nullable(),
  actorId: z.string().min(1),
  /** ISO-8601 timestamp. */
  at: z.string().min(1),
};

const taskFields = {
  description: z.string().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueDate: z.string().nullable().optional(),
};

/** Payloads carry the resulting state, so applying them is an assignment, not a computation. */
export const TaskCreatedSchema = z.object({
  ...envelope,
  type: z.literal("task.created"),
  payload: z.object({
    taskId: z.string().min(1),
    number: z.number().int().positive(),
    title: z.string(),
    columnId: z.string().min(1),
    position: z.string().min(1),
    ...taskFields,
  }),
});

export const TaskUpdatedSchema = z.object({
  ...envelope,
  type: z.literal("task.updated"),
  payload: z.object({
    taskId: z.string().min(1),
    version: z.number().int().positive(),
    title: z.string().optional(),
    ...taskFields,
  }),
});

export const TaskMovedSchema = z.object({
  ...envelope,
  type: z.literal("task.moved"),
  payload: z.object({
    taskId: z.string().min(1),
    toColumnId: z.string().min(1),
    position: z.string().min(1),
    version: z.number().int().positive(),
  }),
});

export const BoardRenamedSchema = z.object({
  ...envelope,
  type: z.literal("board.renamed"),
  payload: z.object({ name: z.string().min(1) }),
});

export const BoardEventSchema = z.discriminatedUnion("type", [
  TaskCreatedSchema,
  TaskUpdatedSchema,
  TaskMovedSchema,
  BoardRenamedSchema,
]);

export type BoardEvent = z.infer<typeof BoardEventSchema>;
export type BoardEventType = BoardEvent["type"];

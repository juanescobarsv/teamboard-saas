import { defineCases } from "../__suites__/cases";

export default defineCases("tasks", {
  "tasks.snapshot": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
  "tasks.create": {
    input: (w) => ({
      boardId: w.a.board.id,
      columnId: w.a.columns[0]!.id,
      mutationId: w.id(),
      title: "Created by a suite",
    }),
    isolation: "not_found",
  },
  "tasks.update": {
    input: (w) => ({
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      title: "Updated by a suite",
    }),
    isolation: "not_found",
  },
  "tasks.move": {
    input: (w) => ({
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      mutationId: w.id(),
      expectedVersion: 1,
      toColumnId: w.a.columns[1]!.id,
    }),
    isolation: "not_found",
  },
});

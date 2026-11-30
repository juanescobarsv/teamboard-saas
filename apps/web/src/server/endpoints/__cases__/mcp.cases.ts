import { defineCases } from "../__suites__/cases";

const board = (w: { a: { board: { id: string } } }) => ({ boardId: w.a.board.id });

export default defineCases("mcp", {
  "mcp.list_backlog_items": { input: board, isolation: "not_found" },
  "mcp.board_stats": { input: board, isolation: "not_found" },
  "mcp.column_stats": { input: board, isolation: "not_found" },
  "mcp.task_age_and_cycle_time": { input: board, isolation: "not_found" },
  "mcp.assignee_load": { input: board, isolation: "not_found" },
  "mcp.recent_audit_events": { input: () => ({}), isolation: "own_only" },
});

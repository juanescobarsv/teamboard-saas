import { defineCases } from "../__suites__/cases";

export default defineCases("audit", {
  "audit.list": { input: () => ({}), isolation: "own_only" },
  "audit.boardActivity": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
});

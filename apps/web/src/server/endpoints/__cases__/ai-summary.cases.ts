import { defineCases } from "../__suites__/cases";

export default defineCases("ai-summary", {
  "ai.summary": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
});

import { defineCases } from "../__suites__/cases";

export default defineCases("ai-nl", {
  "ai.draftTask": {
    input: (w) => ({ boardId: w.a.board.id, sentence: "Review the onboarding copy tomorrow" }),
    isolation: "not_found",
  },
});

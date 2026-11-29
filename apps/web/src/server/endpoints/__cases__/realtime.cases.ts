import { defineCases } from "../__suites__/cases";

export default defineCases("realtime", {
  "realtime.events": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
});

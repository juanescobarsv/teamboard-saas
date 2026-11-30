import { defineCases } from "../__suites__/cases";

export default defineCases("boards", {
  "boards.list": { input: () => ({}), isolation: "own_only" },
  "boards.create": { input: () => ({ name: "Suite board" }), isolation: "own_only" },
  "boards.rename": {
    input: (w) => ({ boardId: w.a.board.id, name: "Renamed by a suite" }),
    isolation: "not_found",
  },
  "boards.archive": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
});

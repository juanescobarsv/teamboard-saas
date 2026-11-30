import { defineCases } from "../__suites__/cases";

export default defineCases("ai-usage", {
  "ai.usage": { input: () => ({}), isolation: "own_only" },
});

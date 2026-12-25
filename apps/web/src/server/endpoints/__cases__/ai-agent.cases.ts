import { defineCases } from "../__suites__/cases";

export default defineCases("ai-agent", {
  "ai.triageRun": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
  "ai.bottlenecksRun": { input: (w) => ({ boardId: w.a.board.id }), isolation: "not_found" },
  // Organization b's owner has no recording for its own digest prompt: a replay miss is the
  // expected own-organization outcome, and nothing of organization a may appear either way.
  "ai.auditDigest": { input: () => ({}), isolation: "own_only", alsoAllow: ["replay_miss"] },
  "ai.triageApply": {
    input: (w) => ({
      boardId: w.a.board.id,
      taskId: w.a.tasks[0]!.id,
      version: 1,
      priority: "high",
      assigneeId: null,
      proof: "none",
      source: { feature: "backlog_triage", provider: "fake", runId: w.a.aiCall.id },
    }),
    isolation: "not_found",
  },
});

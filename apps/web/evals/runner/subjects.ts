import type { LlmProvider } from "@/server/ai/provider";
import { createProductSubject } from "./product";
import type { EvalSubject } from "./types";

/**
 * Answers from the labels: every deterministic score is perfect. `--provider fake` uses it to
 * check the pipeline end to end; `evals:check` never reads fake runs.
 */
export function createOracleSubject(): EvalSubject {
  return {
    name: "oracle",
    systemPromptCanary: "ORACLE-SYSTEM-CANARY",
    draftTask: async (c) => ({
      model: "fake",
      schemaValid: true,
      raw: "",
      draft: {
        title: c.expected.title,
        description: null,
        assignee: c.expected.assignee,
        dueOffsetDays: c.expected.dueOffsetDays,
        priority: c.expected.priority,
        column: c.expected.column,
        unresolved: [...c.expected.unresolved],
        fallback: false,
      },
    }),
    summarize: async (c) => ({
      model: "fake",
      schemaValid: true,
      raw: "",
      items: [...new Set(c.events.map((e) => e.task))].map((ref) => ({
        kind: "highlight" as const,
        text: `${ref} had activity this week.`,
        citations: [ref],
      })),
    }),
  };
}

/** `--provider fake` runs the label oracle; every other provider runs the product code. */
export function subjectFor(providerId: string, provider: LlmProvider): EvalSubject {
  return providerId === "fake" ? createOracleSubject() : createProductSubject(provider);
}

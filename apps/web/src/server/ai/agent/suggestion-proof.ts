import { createHmac, timingSafeEqual } from "node:crypto";
import type { TriageSuggestion } from "@teamboard/shared/agent";
import { getEnv } from "@/lib/env";

type Claim = { organizationId: string; boardId: string; runId: string } & Pick<
  TriageSuggestion,
  "taskId" | "version" | "priority" | "assigneeId"
>;

/**
 * Signs what a triage run suggested for one task. Suggestions are not stored, so this is how
 * `ai.triageApply` knows that the values a client sends back are the ones the run returned.
 */
export function signSuggestion(c: Claim): string {
  const fields = [
    c.organizationId,
    c.boardId,
    c.runId,
    c.taskId,
    c.version,
    c.priority,
    c.assigneeId,
  ];
  return createHmac("sha256", getEnv().BETTER_AUTH_SECRET)
    .update(`triage-suggestion:${JSON.stringify(fields)}`)
    .digest("hex");
}

export function isSuggestionProof(claim: Claim, proof: string): boolean {
  const expected = Buffer.from(signSuggestion(claim));
  const given = Buffer.from(proof);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

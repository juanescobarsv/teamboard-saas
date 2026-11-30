import type { AgentFeature } from "@teamboard/shared/agent";
import {
  BOTTLENECK_SYSTEM,
  BOTTLENECK_USER,
  DIGEST_SYSTEM,
  DIGEST_USER,
  TRIAGE_SYSTEM,
  TRIAGE_USER,
} from "../prompts/agent";

export type AgentScope = { boardName: string } | { orgName: string };

/**
 * The prompt of a feature. It names the board or organization by display name and carries no
 * database ID, date or task text, so a replay key is stable across reseeds and days. The endpoint
 * and the recording script both call this, which keeps their replay keys identical.
 */
export function agentPrompt(
  feature: AgentFeature,
  scope: AgentScope,
): { system: string; user: string } {
  const board = "boardName" in scope ? scope.boardName : "";
  const org = "orgName" in scope ? scope.orgName : "";
  switch (feature) {
    case "backlog_triage":
      return { system: TRIAGE_SYSTEM, user: TRIAGE_USER(board) };
    case "sprint_bottlenecks":
      return { system: BOTTLENECK_SYSTEM, user: BOTTLENECK_USER(board) };
    case "audit_digest":
      return { system: DIGEST_SYSTEM, user: DIGEST_USER(org) };
  }
}

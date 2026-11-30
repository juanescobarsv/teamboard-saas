/**
 * Permission-matrix cells ("resource.action") that no endpoint uses yet. The inventory fails when
 * a cell has no endpoint and is not listed here, and fails again when a listed cell gains one, so
 * the task that adds an endpoint deletes its line. One cell per line keeps merges trivial.
 */
export const PENDING_CELLS: readonly string[] = [
  "organization.update", // no endpoint planned: only Better Auth's role table uses it
  "member.create", // no endpoint: members join through invitations (invitation.create)
  "task.delete", // no endpoint planned in T20 (no delete in the acceptance)
  "audit.read", // T18
  "billing.read", // T29
  "billing.manage", // T29
  "ai.use", // T24
];

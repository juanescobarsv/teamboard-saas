/**
 * Permission-matrix cells ("resource.action") that no endpoint uses yet. The inventory fails when
 * a cell has no endpoint and is not listed here, and fails again when a listed cell gains one, so
 * the task that adds an endpoint deletes its line. One cell per line keeps merges trivial.
 */
export const PENDING_CELLS: readonly string[] = [
  "organization.update", // no endpoint planned: only Better Auth's role table uses it
  "member.read", // T12
  "member.create", // T12
  "member.update", // T12
  "member.delete", // T12
  "invitation.read", // T12
  "invitation.create", // T12
  "invitation.cancel", // T12
  "board.read", // T13
  "board.create", // T13
  "board.update", // T13
  "board.delete", // T13
  "task.read", // T20
  "task.create", // T20
  "task.update", // T20
  "task.move", // T20
  "task.delete", // T20
  "audit.read", // T18
  "billing.read", // T29
  "billing.manage", // T29
  "ai.use", // T24
];

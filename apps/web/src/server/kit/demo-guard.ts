import { Forbidden } from "@teamboard/shared/errors";
import { getEnv } from "@/lib/env";
import { SEED_BOARDS, SEED_ORGS, SEED_USERS } from "@/lib/seed-manifest";

const SEED_ORG_IDS: ReadonlySet<string> = new Set(Object.values(SEED_ORGS).map((o) => o.id));
const SEED_USER_IDS: ReadonlySet<string> = new Set(Object.values(SEED_USERS).map((u) => u.id));
const SEED_BOARD_IDS: ReadonlySet<string> = new Set(SEED_BOARDS.map((b) => b.id));

export const DEMO_LOCKED_MESSAGE = "locked on the shared demo organizations";
export const DEMO_USER_LOCKED_MESSAGE =
  "locked for the shared demo users; sign up to try this with your own account";

/** With `DEMO_MODE` on, anyone can sign in as a seeded owner, so the seeded organizations are shared. */
export function isLockedDemoOrg(organizationId: string): boolean {
  return getEnv().DEMO_MODE && SEED_ORG_IDS.has(organizationId);
}

/**
 * First line of every handler that deletes a seeded organization or changes who belongs to it.
 * Organizations that visitors create themselves are not affected.
 */
export function assertDemoOrgUnlocked(organizationId: string): void {
  if (isLockedDemoOrg(organizationId)) throw new Forbidden(DEMO_LOCKED_MESSAGE);
}

/** Same rule for renaming or archiving a seeded board; boards created by visitors stay editable. */
export function assertDemoBoardUnlocked(organizationId: string, boardId: string): void {
  if (SEED_BOARD_IDS.has(boardId)) assertDemoOrgUnlocked(organizationId);
}

/** Every visitor signs in as the same seeded users, so those users may not join or create organizations. */
export function assertNotSharedDemoUser(userId: string): void {
  if (getEnv().DEMO_MODE && SEED_USER_IDS.has(userId))
    throw new Forbidden(DEMO_USER_LOCKED_MESSAGE);
}

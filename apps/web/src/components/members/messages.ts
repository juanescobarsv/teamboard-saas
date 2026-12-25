import type { Role } from "@teamboard/shared/roles";

export const ROLE_LABEL: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
  viewer: "Viewer",
};

const MESSAGES: Record<string, string> = {
  forbidden: "You do not have permission to do that.",
  not_found: "That item no longer exists. Reload the page.",
  conflict: "That change conflicts with the current state.",
  invalid_input: "Check the values and try again.",
  rate_limited: "Too many invitations. Wait a few minutes and try again.",
  limit_reached: "Your plan's seat limit is reached.",
};

export const messageFor = (code: string, fallback = "Something went wrong. Try again.") =>
  MESSAGES[code] ?? fallback;

/** Absolute-looking link path for an invitation; the invited address rides along only as a sign-up prefill hint. */
export function inviteLinkPath(invitationId: string, email?: string): string {
  const base = `/accept-invite/${invitationId}`;
  return email ? `${base}?email=${encodeURIComponent(email)}` : base;
}

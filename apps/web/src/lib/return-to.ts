/** Only invitation links may be used as a post-auth return target (no open redirects). */
const ACCEPT_PATH = /^\/accept-invite\/[A-Za-z0-9_-]{1,200}$/;

export const acceptInvitePath = (invitationId: string) => `/accept-invite/${invitationId}`;

/** Returns `raw` when it is an invitation path, otherwise null. */
export function safeReturnTo(raw: string | string[] | undefined): string | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return v && ACCEPT_PATH.test(v) ? v : null;
}

/** Query string that carries the return target and the invited address through sign-up and sign-in. */
export function authQuery(next: string | null, email?: string): string {
  if (!next) return "";
  const q = new URLSearchParams({ next });
  if (email) q.set("email", email);
  return `?${q.toString()}`;
}

/**
 * The Better Auth HTTP handler answers only these endpoints (ADR-014). Organization mutations go
 * through our own actions (seat limits, audit), so every organization plugin path is a 404 here.
 *
 * TODO(T10): ADR-014 allows demo sign-in when DEMO_MODE is on; extend this set conditionally
 * (off by default, with a test asserting it) when the demo sign-in path lands.
 */
export const AUTH_HTTP_ALLOWLIST: ReadonlySet<string> = new Set([
  "POST /sign-up/email",
  "POST /sign-in/email",
  "POST /sign-out",
  "GET /get-session",
]);

const BASE = "/api/auth";

/** Path relative to the Better Auth base path, without a trailing slash. */
export function authSubPath(url: string): string {
  const { pathname } = new URL(url);
  const rel = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return rel.length > 1 ? rel.replace(/\/+$/, "") : rel;
}

export function isAllowedAuthRequest(method: string, url: string): boolean {
  return AUTH_HTTP_ALLOWLIST.has(`${method.toUpperCase()} ${authSubPath(url)}`);
}

/** Wraps a Better Auth handler so that anything outside the allowlist is a plain 404. */
export function allowlistedHandler(handler: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    if (!isAllowedAuthRequest(req.method, req.url)) {
      return Response.json(
        { ok: false, error: { code: "not_found", message: "not_found" } },
        { status: 404 },
      );
    }
    return handler(req);
  };
}

/**
 * The Better Auth HTTP handler answers only these endpoints (ADR-014). Organization mutations go
 * through our own actions (seat limits, audit), so every organization plugin path is a 404 here.
 * The demo sign-in path (ADR-014) is added only when demo mode is on; see `DEMO_ALLOWLIST_ENTRY`.
 */
export const AUTH_HTTP_ALLOWLIST: ReadonlySet<string> = new Set([
  "POST /sign-up/email",
  "POST /sign-in/email",
  "POST /sign-out",
  "GET /get-session",
]);

/** Allowed in addition to the set above, only when `DEMO_MODE` is on. */
export const DEMO_ALLOWLIST_ENTRY = "POST /demo/sign-in";

const BASE = "/api/auth";

/** Path relative to the Better Auth base path, without a trailing slash. */
export function authSubPath(url: string): string {
  const { pathname } = new URL(url);
  const rel = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return rel.length > 1 ? rel.replace(/\/+$/, "") : rel;
}

export function isAllowedAuthRequest(method: string, url: string, demo = false): boolean {
  const key = `${method.toUpperCase()} ${authSubPath(url)}`;
  return AUTH_HTTP_ALLOWLIST.has(key) || (demo && key === DEMO_ALLOWLIST_ENTRY);
}

export type AllowlistOptions = { demo?: boolean | (() => boolean) };

/** Wraps a Better Auth handler so that anything outside the allowlist is a plain 404. */
export function allowlistedHandler(
  handler: (req: Request) => Promise<Response>,
  opts: AllowlistOptions = {},
) {
  return async (req: Request): Promise<Response> => {
    const demo = typeof opts.demo === "function" ? opts.demo() : (opts.demo ?? false);
    if (!isAllowedAuthRequest(req.method, req.url, demo)) {
      return Response.json(
        { ok: false, error: { code: "not_found", message: "not_found" } },
        { status: 404 },
      );
    }
    return handler(req);
  };
}

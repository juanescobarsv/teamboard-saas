import type { z } from "zod";
import { can, type Action, type Permission, type Resource } from "@teamboard/shared/permissions";
import { fail, ok, type ErrorCode, type Result } from "@teamboard/shared/errors";
import { withOrgTx, withSystemTx, type OrgTx, type Tx } from "@/db/tx";
import { logInvocation } from "@/lib/logger";
import {
  isMintedOrgContext,
  isMintedUserContext,
  resolveSessionContexts,
  type OrgContext,
  type UserContext,
} from "@/server/auth/org-context";
import { describeZodError, statusOf, toErrorOutcome } from "./errors";
import { register } from "./registry";
import { requestIdFrom } from "./request-id";

export type Access =
  // session + membership + matrix; runs in withOrgTx. With `tx: "own"` the handler gets no
  // transaction and opens short ones itself: for handlers that wait on something slow (a model).
  | { kind: "org"; permission: Permission; tx?: "own" }
  | { kind: "user" } // session only: create org, switch org, accept invitation; runs in withSystemTx
  | { kind: "public"; auth: "signature" | "none" }; // webhook, health, auth handler; no transaction

export type CtxOf<A extends Access> = A extends { kind: "org" }
  ? OrgContext
  : A extends { kind: "user" }
    ? UserContext
    : null;
export type TxOf<A extends Access> = A extends { kind: "public" } | { tx: "own" }
  ? null
  : A extends { kind: "org" }
    ? OrgTx
    : Tx;
export type AnyCtx = OrgContext | UserContext | null;

/** Passed to every handler as the fourth argument. */
export type HandlerMeta = {
  requestId: string;
  request?: Request;
  /** Runs `fn` after the handler's transaction commits (never on rollback). Errors are swallowed. */
  afterCommit(fn: () => void): void;
};

type BaseMeta = Omit<HandlerMeta, "afterCommit">;

export type Handler<A extends Access, S extends z.ZodType, O> = (
  ctx: CtxOf<A>,
  tx: TxOf<A>,
  input: z.output<S>,
  meta: HandlerMeta,
) => Promise<O>;

export interface Endpoint<O> {
  id: string; // "tasks.move"
  kind: "action" | "query" | "route";
  access: Access;
  /** Context from the session (cookies via next/headers). */
  action(raw: unknown): Promise<Result<O>>;
  /** The same pipeline with a supplied context (suites, jobs). `null` means unauthenticated. */
  run(ctx: AnyCtx, raw: unknown): Promise<Result<O>>;
}

export interface RouteEndpoint<O> extends Endpoint<O> {
  kind: "route";
  method: HttpMethod;
  /** Re-exported from `route.ts` as `GET`/`POST`/...; params come from the route segment. */
  handler(
    req: Request,
    routeCtx?: { params?: Promise<Record<string, string | string[]>> },
  ): Promise<Response>;
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type Definition<A extends Access, S extends z.ZodType, O> = {
  id: string;
  access: A;
  input: S;
  handler: Handler<A, S, O>;
};

type Resolved =
  { status: "ok"; ctx: AnyCtx } | { status: "unauthenticated" } | { status: "not_found" };

/** The pipeline, fixed order: context, Zod, permission matrix, transaction, handler. */
async function execute<A extends Access, S extends z.ZodType, O>(
  def: Definition<A, S, O>,
  resolve: () => Promise<Resolved>,
  raw: unknown,
  baseMeta: BaseMeta,
): Promise<Result<O>> {
  const hooks: Array<() => void> = [];
  const meta: HandlerMeta = { ...baseMeta, afterCommit: (fn) => void hooks.push(fn) };
  const started = performance.now();
  let ctx = null as AnyCtx;
  let result: Result<O>;
  let code: ErrorCode | "ok" = "ok";
  let errorName: string | undefined;
  try {
    result = await (async (): Promise<Result<O>> => {
      const resolved = await resolve();
      if (resolved.status !== "ok") return fail(resolved.status);
      ctx = resolved.ctx;
      const parsed = def.input.safeParse(raw);
      if (!parsed.success) return fail("invalid_input", describeZodError(parsed.error));
      const access = def.access;
      if (access.kind === "org") {
        const org = ctx as OrgContext;
        const [resource, action] = access.permission;
        if (!can(org.role, resource as Resource, action as Action)) return fail("forbidden");
        const run = (tx: OrgTx | null) =>
          def.handler(org as CtxOf<A>, tx as TxOf<A>, parsed.data, meta);
        const data = access.tx === "own" ? await run(null) : await withOrgTx(org, run);
        for (const hook of hooks) {
          try {
            hook();
          } catch {
            /* a failed hint must not fail a committed mutation */
          }
        }
        return ok(data);
      }
      if (access.kind === "user") {
        const data = await withSystemTx((tx) =>
          def.handler(ctx as CtxOf<A>, tx as TxOf<A>, parsed.data, meta),
        );
        return ok(data);
      }
      return ok(await def.handler(null as CtxOf<A>, null as TxOf<A>, parsed.data, meta));
    })();
    if (!result.ok) code = result.error.code;
  } catch (err) {
    const outcome = toErrorOutcome(err, meta.requestId);
    result = outcome.result;
    code = outcome.code;
    errorName = outcome.errorName;
  }
  logInvocation({
    requestId: meta.requestId,
    endpoint: def.id,
    organizationId: ctx && "organizationId" in ctx ? ctx.organizationId : null,
    userId: ctx && "userId" in ctx ? ctx.userId : null,
    outcome: code,
    durationMs: performance.now() - started,
    errorName,
  });
  return result;
}

function suppliedContext(access: Access, ctx: AnyCtx): Resolved {
  if (access.kind === "public") return { status: "ok", ctx: null };
  if (!ctx) return { status: "unauthenticated" };
  // Only contexts minted by org-context.ts count (module-private WeakSet); a plain object with the
  // right shape, e.g. deserialized from a client, is unauthenticated. A genuine context of the
  // wrong kind behaves like action(): an org endpoint with no organization is not_found; a user
  // endpoint given an org context is unauthenticated.
  if (access.kind === "org") {
    if (isMintedOrgContext(ctx)) return { status: "ok", ctx };
    return isMintedUserContext(ctx) ? { status: "not_found" } : { status: "unauthenticated" };
  }
  return isMintedUserContext(ctx) ? { status: "ok", ctx } : { status: "unauthenticated" };
}

async function sessionContext(access: Access, headers?: Headers): Promise<Resolved> {
  if (access.kind === "public") return { status: "ok", ctx: null };
  const { user, org } = await resolveSessionContexts(headers);
  if (!user) return { status: "unauthenticated" };
  if (access.kind === "user") return { status: "ok", ctx: user };
  return org ? { status: "ok", ctx: org } : { status: "not_found" };
}

function build<A extends Access, S extends z.ZodType, O>(
  kind: "action" | "query",
  def: Definition<A, S, O>,
): Endpoint<O> {
  return register({
    id: def.id,
    kind,
    access: def.access,
    action: (raw) =>
      execute(def, () => sessionContext(def.access), raw, { requestId: requestIdFrom(undefined) }),
    run: (ctx, raw) =>
      execute(def, async () => suppliedContext(def.access, ctx), raw, {
        requestId: requestIdFrom(undefined),
      }),
  });
}

/** A mutation; exported from `src/app/_actions/<group>.ts` as `export const x = endpoint.action`. */
export function defineAction<const A extends Access, S extends z.ZodType, O>(
  def: Definition<A, S, O>,
): Endpoint<O> {
  return build("action", def);
}

/** A read awaited from server components. */
export function defineQuery<const A extends Access, S extends z.ZodType, O>(
  def: Definition<A, S, O>,
): Endpoint<O> {
  return build("query", def);
}

/** Origins a browser may legitimately send for this request. */
function allowedOrigins(req: Request): Set<string> {
  const allowed = new Set<string>([new URL(req.url).origin]);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (host) {
    const proto =
      req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "");
    allowed.add(`${proto}://${host}`);
  }
  const configured = process.env.BETTER_AUTH_URL;
  if (configured) {
    try {
      allowed.add(new URL(configured).origin);
    } catch {
      /* ignore a malformed value; env validation reports it */
    }
  }
  return allowed;
}

/** A present, cross-origin `Origin` on a state-changing request. (Browsers always send it cross-site.) */
export function isCrossOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return false;
  return !allowedOrigins(req).has(origin);
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** A route handler; `route.ts` re-exports `endpoint.handler`. `params` validates the segment params. */
export function defineRoute<const A extends Access, S extends z.ZodType, O>(def: {
  id: string;
  method: HttpMethod;
  access: A;
  params: S;
  handler: Handler<A, S, O | Response>;
}): RouteEndpoint<O | Response> {
  const exemptFromOrigin = def.access.kind === "public" && def.access.auth === "signature";
  const asDef: Definition<A, S, O | Response> = {
    id: def.id,
    access: def.access,
    input: def.params,
    handler: def.handler,
  };

  const endpoint: RouteEndpoint<O | Response> = {
    id: def.id,
    kind: "route",
    method: def.method,
    access: def.access,
    action: (raw) =>
      execute(asDef, () => sessionContext(def.access), raw, {
        requestId: requestIdFrom(undefined),
      }),
    run: (ctx, raw) =>
      execute(asDef, async () => suppliedContext(def.access, ctx), raw, {
        requestId: requestIdFrom(undefined),
      }),
    async handler(req, routeCtx) {
      const requestId = requestIdFrom(req.headers);
      const respond = (result: Result<O | Response>): Response => {
        if (result.ok && result.data instanceof Response) {
          result.data.headers.set("x-request-id", requestId);
          return result.data;
        }
        const status = result.ok ? 200 : statusOf(result.error.code);
        return Response.json(result, { status, headers: { "x-request-id": requestId } });
      };

      if (!SAFE_METHODS.has(req.method) && !exemptFromOrigin && isCrossOrigin(req)) {
        const result = fail("forbidden", "cross-origin request rejected");
        logInvocation({
          requestId,
          endpoint: def.id,
          organizationId: null,
          userId: null,
          outcome: "forbidden",
          durationMs: 0,
        });
        return respond(result);
      }
      const params = routeCtx?.params ? await routeCtx.params : {};
      const result = await execute(asDef, () => sessionContext(def.access, req.headers), params, {
        requestId,
        request: req,
      });
      return respond(result);
    },
  };
  return register(endpoint);
}

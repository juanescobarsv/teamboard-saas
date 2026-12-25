import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  ERROR_CODES,
  HTTP_STATUS,
  Conflict,
  Forbidden,
  InvalidInput,
  LimitReached,
  NotFound,
  RateLimited,
  ReplayMiss,
  Stale,
  Unauthenticated,
  Unavailable,
  type ErrorCode,
} from "@teamboard/shared/errors";
import { can } from "@teamboard/shared/permissions";
import { ROLES, type Role } from "@teamboard/shared/roles";
import { setLogSink } from "@/lib/logger";
import type { OrgContext, UserContext } from "@/server/auth/org-context";

const trace: string[] = [];
const session: { user: UserContext | null; org: OrgContext | null } = { user: null, org: null };
const fakeTx = { fake: true };
const minted = vi.hoisted(() => ({ org: new WeakSet<object>(), user: new WeakSet<object>() }));

vi.mock("@/db/tx", () => ({
  withOrgTx: async (ctx: { organizationId: string }, fn: (tx: unknown) => Promise<unknown>) => {
    trace.push(`tx:org:${ctx.organizationId}`);
    return fn(fakeTx);
  },
  withSystemTx: async (fn: (tx: unknown) => Promise<unknown>) => {
    trace.push("tx:system");
    return fn(fakeTx);
  },
}));
vi.mock("@/server/auth/org-context", () => ({
  resolveSessionContexts: async () => session,
  isMintedOrgContext: (x: unknown) => typeof x === "object" && x !== null && minted.org.has(x),
  isMintedUserContext: (x: unknown) => typeof x === "object" && x !== null && minted.user.has(x),
}));

const { defineAction, defineQuery, defineRoute, isCrossOrigin } = await import("./endpoint");
const { getEndpoint, listEndpoints } = await import("./registry");

const user = (extra: Partial<UserContext> = {}): UserContext => {
  const ctx = {
    userId: "u1",
    sessionId: "s1",
    email: "someone@example.test",
    activeOrganizationId: "o1",
    ...extra,
  };
  minted.user.add(ctx);
  return ctx;
};
const org = (role: Role): OrgContext => {
  const ctx = { organizationId: "o1", userId: "u1", role } as unknown as OrgContext;
  minted.org.add(ctx);
  return ctx;
};

let n = 0;
const id = (p: string) => `${p}.${++n}`;
const logs: Record<string, unknown>[] = [];

beforeEach(() => {
  trace.length = 0;
  logs.length = 0;
  session.user = null;
  session.org = null;
  setLogSink((l) => logs.push(JSON.parse(l)));
});

describe("registration", () => {
  it("registers each kind by id and rejects a duplicate id", () => {
    const a = defineAction({
      id: "dup.action",
      access: { kind: "user" },
      input: z.object({}),
      handler: async () => 1,
    });
    const q = defineQuery({
      id: "dup.query",
      access: { kind: "user" },
      input: z.object({}),
      handler: async () => 1,
    });
    const r = defineRoute({
      id: "dup.route",
      method: "GET",
      access: { kind: "public", auth: "none" },
      params: z.object({}),
      handler: async () => 1,
    });
    expect(getEndpoint("dup.action")).toBe(a);
    expect(getEndpoint("dup.query")).toBe(q);
    expect(getEndpoint("dup.route")).toBe(r);
    expect(listEndpoints().map((e) => e.id)).toEqual(
      expect.arrayContaining(["dup.action", "dup.query", "dup.route"]),
    );
    expect(() =>
      defineAction({
        id: "dup.action",
        access: { kind: "user" },
        input: z.object({}),
        handler: async () => 1,
      }),
    ).toThrow(/Duplicate/);
    expect(() =>
      defineQuery({
        id: "dup.route",
        access: { kind: "user" },
        input: z.object({}),
        handler: async () => 1,
      }),
    ).toThrow(/Duplicate/);
    expect(() =>
      defineRoute({
        id: "dup.query",
        method: "GET",
        access: { kind: "public", auth: "none" },
        params: z.object({}),
        handler: async () => 1,
      }),
    ).toThrow(/Duplicate/);
  });
});

describe("pipeline order", () => {
  const handler = vi.fn(async (_c: unknown, _t: unknown, input: { name: string }) => input.name);
  const ep = defineAction({
    id: "order.act",
    access: { kind: "org", permission: ["board", "create"] },
    input: z.object({ name: z.string().min(1) }),
    handler,
  });
  beforeEach(() => {
    handler.mockClear();
  });

  it("unauthenticated first", async () => {
    expect(await ep.action({})).toMatchObject({ ok: false, error: { code: "unauthenticated" } });
    expect(handler).not.toHaveBeenCalled();
  });

  it("then not_found (session without an organization), before looking at the input", async () => {
    session.user = user({ activeOrganizationId: null });
    expect(await ep.action({ wrong: 1 })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
  });

  it("then invalid_input, before forbidden", async () => {
    session.user = user();
    session.org = org("viewer"); // would be forbidden
    expect(await ep.action({ name: "" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it("then forbidden, before any transaction", async () => {
    session.user = user();
    session.org = org("viewer");
    expect(await ep.action({ name: "x" })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(trace).toEqual([]);
  });

  it("then the handler inside withOrgTx with the context, the tx and parsed input", async () => {
    session.user = user();
    session.org = org("member");
    expect(await ep.action({ name: "x", extra: "stripped" })).toEqual({ ok: true, data: "x" });
    expect(trace).toEqual(["tx:org:o1"]);
    expect(handler).toHaveBeenCalledWith(
      session.org,
      fakeTx,
      { name: "x" },
      expect.objectContaining({ requestId: expect.any(String) }),
    );
  });

  it("run(ctx, raw) runs the same pipeline with a supplied context", async () => {
    expect(await ep.run(null, { name: "x" })).toMatchObject({ error: { code: "unauthenticated" } });
    expect(await ep.run(org("owner"), {})).toMatchObject({ error: { code: "invalid_input" } });
    expect(await ep.run(org("viewer"), { name: "x" })).toMatchObject({
      error: { code: "forbidden" },
    });
    expect(await ep.run(org("admin"), { name: "y" })).toEqual({ ok: true, data: "y" });
  });

  it("derives the outcome for every role from can()", async () => {
    for (const role of ROLES) {
      const r = await ep.run(org(role), { name: "x" });
      expect(r.ok).toBe(can(role, "board", "create"));
    }
  });

  it("user access needs only a session and runs in a system transaction", async () => {
    const u = defineAction({
      id: id("user"),
      access: { kind: "user" },
      input: z.object({}),
      handler: async (c) => c.userId,
    });
    expect(await u.action({})).toMatchObject({ error: { code: "unauthenticated" } });
    session.user = user({ activeOrganizationId: null });
    expect(await u.action({})).toEqual({ ok: true, data: "u1" });
    expect(trace).toEqual(["tx:system"]);
  });

  it("public access needs no session and no transaction", async () => {
    const p = defineQuery({
      id: id("pub"),
      access: { kind: "public", auth: "none" },
      input: z.object({}),
      handler: async (c, tx) => [c, tx],
    });
    expect(await p.action({})).toEqual({ ok: true, data: [null, null] });
    expect(trace).toEqual([]);
  });
});

describe("error mapping", () => {
  const classes: Record<ErrorCode, new (m?: string) => Error> = {
    unauthenticated: Unauthenticated,
    not_found: NotFound,
    forbidden: Forbidden,
    invalid_input: InvalidInput,
    stale: Stale,
    conflict: Conflict,
    limit_reached: LimitReached,
    rate_limited: RateLimited,
    replay_miss: ReplayMiss,
    unavailable: Unavailable,
  };

  it("a thrown typed error yields the matching code", async () => {
    for (const code of ERROR_CODES) {
      const ep = defineAction({
        id: id("err"),
        access: { kind: "org", permission: ["board", "read"] },
        input: z.object({}),
        handler: async () => {
          throw new classes[code]("custom message");
        },
      });
      expect(await ep.run(org("viewer"), {})).toEqual({
        ok: false,
        error: { code, message: "custom message" },
      });
    }
  });

  it("an unknown error is unavailable with the request id and no stack or message", async () => {
    const ep = defineAction({
      id: id("boom"),
      access: { kind: "org", permission: ["board", "read"] },
      input: z.object({}),
      handler: async () => {
        throw new Error("secret detail at /srv/app.ts:42");
      },
    });
    const r = await ep.run(org("viewer"), {});
    expect(r).toMatchObject({ ok: false, error: { code: "unavailable" } });
    const text = JSON.stringify(r);
    expect(text).not.toContain("secret detail");
    expect(text).not.toMatch(/\.ts:\d+|stack|\bat\b.*\(/);
    expect(text).toContain(String(logs[0]!.requestId));
  });
});

describe("route handlers", () => {
  const req = (url: string, init: RequestInit = {}) => new Request(url, init);
  const publicRoute = (
    extra: Partial<{ auth: "signature" | "none"; method: "GET" | "POST" }> = {},
  ) =>
    defineRoute({
      id: id("route"),
      method: extra.method ?? "POST",
      access: { kind: "public", auth: extra.auth ?? "none" },
      params: z.object({ code: z.string().optional() }),
      handler: async (_c, _t, p) => {
        if (p.code) {
          const C = (
            {
              unauthenticated: Unauthenticated,
              not_found: NotFound,
              forbidden: Forbidden,
              invalid_input: InvalidInput,
              stale: Stale,
              conflict: Conflict,
              limit_reached: LimitReached,
              rate_limited: RateLimited,
              replay_miss: ReplayMiss,
              unavailable: Unavailable,
            } as const
          )[p.code as ErrorCode];
          throw new C();
        }
        return { fine: true };
      },
    });

  it("maps every error code to its HTTP status", async () => {
    const r = publicRoute();
    for (const code of ERROR_CODES) {
      const res = await r.handler(req("http://app.test/x", { method: "POST" }), {
        params: Promise.resolve({ code }),
      });
      expect(res.status, code).toBe(HTTP_STATUS[code]);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(code);
    }
    expect(HTTP_STATUS).toMatchObject({
      unauthenticated: 401,
      not_found: 404,
      forbidden: 403,
      invalid_input: 400,
      stale: 409,
      conflict: 409,
      limit_reached: 403,
      rate_limited: 429,
      replay_miss: 404,
      unavailable: 503,
    });
  });

  it("returns 200 with the result envelope and a request id; a Response passes through", async () => {
    const res = await publicRoute().handler(req("http://app.test/x", { method: "POST" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, data: { fine: true } });
    expect(res.headers.get("x-request-id")).toBeTruthy();
    const raw = defineRoute({
      id: id("raw"),
      method: "GET",
      access: { kind: "public", auth: "none" },
      params: z.object({}),
      handler: async () => new Response("stream", { status: 202 }),
    });
    const rr = await raw.handler(req("http://app.test/x"));
    expect(rr.status).toBe(202);
    expect(await rr.text()).toBe("stream");
  });

  it("reuses a well-formed inbound x-request-id", async () => {
    const res = await publicRoute().handler(
      req("http://app.test/x", { method: "POST", headers: { "x-request-id": "abc-12345678" } }),
    );
    expect(res.headers.get("x-request-id")).toBe("abc-12345678");
  });

  it("validates params (400) and applies the org pipeline to routes", async () => {
    const r = defineRoute({
      id: id("org"),
      method: "GET",
      access: { kind: "org", permission: ["board", "read"] },
      params: z.object({ boardId: z.uuid() }),
      handler: async () => ({}),
    });
    expect(
      (await r.handler(req("http://app.test/x"), { params: Promise.resolve({ boardId: "nope" }) }))
        .status,
    ).toBe(401);
    session.user = user();
    session.org = org("viewer");
    expect(
      (await r.handler(req("http://app.test/x"), { params: Promise.resolve({ boardId: "nope" }) }))
        .status,
    ).toBe(400);
    expect(
      (
        await r.handler(req("http://app.test/x"), {
          params: Promise.resolve({ boardId: crypto.randomUUID() }),
        })
      ).status,
    ).toBe(200);
  });

  it("rejects a cross-origin Origin on non-GET routes, except public signature routes", async () => {
    const evil = { origin: "https://evil.test" };
    const post = publicRoute({ method: "POST" });
    expect(
      (await post.handler(req("http://app.test/x", { method: "POST", headers: evil }))).status,
    ).toBe(403);
    expect(
      (
        await post.handler(
          req("http://app.test/x", { method: "POST", headers: { origin: "http://app.test" } }),
        )
      ).status,
    ).toBe(200);
    expect((await post.handler(req("http://app.test/x", { method: "POST" }))).status).toBe(200);
    const get = publicRoute({ method: "GET" });
    expect(
      (await get.handler(req("http://app.test/x", { method: "GET", headers: evil }))).status,
    ).toBe(200);
    const sig = publicRoute({ auth: "signature" });
    expect(
      (await sig.handler(req("http://app.test/x", { method: "POST", headers: evil }))).status,
    ).toBe(200);
  });

  it("isCrossOrigin honors the forwarded host", () => {
    const r = req("http://internal:3000/x", {
      method: "POST",
      headers: {
        origin: "https://app.example",
        "x-forwarded-host": "app.example",
        "x-forwarded-proto": "https",
      },
    });
    expect(isCrossOrigin(r)).toBe(false);
  });
});

describe("logging", () => {
  it("writes one JSON line per invocation with ids, outcome and duration, and never inputs or emails", async () => {
    const ep = defineAction({
      id: "log.one",
      access: { kind: "org", permission: ["board", "create"] },
      input: z.object({ email: z.string() }),
      handler: async (_c, _t, input) => {
        if (input.email === "throw") throw new Error("leak victim@example.test");
        return input.email;
      },
    });
    await ep.run(org("member"), { email: "victim@example.test" });
    await ep.run(org("member"), { email: 987654321987 });
    await ep.run(org("viewer"), { email: "victim@example.test" });
    await ep.run(org("member"), { email: "throw" });
    expect(logs).toHaveLength(4);
    expect(logs.map((l) => l.outcome)).toEqual(["ok", "invalid_input", "forbidden", "unavailable"]);
    for (const l of logs) {
      expect(l).toMatchObject({
        endpoint: "log.one",
        organizationId: "o1",
        userId: "u1",
        msg: "endpoint",
      });
      expect(typeof l.requestId).toBe("string");
      expect(typeof l.durationMs).toBe("number");
    }
    expect(JSON.stringify(logs)).not.toContain("victim@example.test");
    expect(JSON.stringify(logs)).not.toContain("987654321987");
    const closed = [
      "durationMs",
      "endpoint",
      "level",
      "msg",
      "organizationId",
      "outcome",
      "requestId",
      "ts",
      "userId",
    ];
    for (const l of logs) {
      const expected = l.outcome === "unavailable" ? [...closed, "errorName"] : closed;
      expect(Object.keys(l).sort()).toEqual([...expected].sort());
    }
  });

  it("run() with a context of the wrong kind is not_found / unauthenticated", async () => {
    const orgEp = defineAction({
      id: id("kind"),
      access: { kind: "org", permission: ["board", "read"] },
      input: z.object({}),
      handler: async () => 1,
    });
    const userEp = defineAction({
      id: id("kind"),
      access: { kind: "user" },
      input: z.object({}),
      handler: async () => 1,
    });
    const r1 = await orgEp.run(user() as never, {});
    expect(!r1.ok && r1.error.code).toBe("not_found");
    const r2 = await userEp.run(org("owner") as never, {});
    expect(!r2.ok && r2.error.code).toBe("unauthenticated");
  });

  it("logs null ids when unauthenticated", async () => {
    const ep = defineAction({
      id: id("log"),
      access: { kind: "user" },
      input: z.object({}),
      handler: async () => 1,
    });
    await ep.run(null, {});
    expect(logs[0]).toMatchObject({
      organizationId: null,
      userId: null,
      outcome: "unauthenticated",
    });
  });
});

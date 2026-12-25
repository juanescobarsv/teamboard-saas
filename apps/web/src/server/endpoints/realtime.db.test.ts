import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/db/client";
import * as tenant from "@/db/schema/tenant";
import { resetEnvCache } from "@/lib/env";
import { dbAvailable } from "@/test/db-harness";
import type { OrgContext } from "@/server/auth/org-context";
import { buildWorld, type World } from "./__suites__/harness";

const session = vi.hoisted(() => ({
  user: null as unknown,
  org: null as unknown,
  headers: [] as (Headers | undefined)[],
}));
vi.mock("@/server/auth/org-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/auth/org-context")>();
  return {
    ...actual,
    resolveSessionContexts: async (headers?: Headers) => {
      session.headers.push(headers);
      return { user: session.user, org: session.org };
    },
  };
});

const txCalls = vi.hoisted(() => ({ n: 0 }));
vi.mock("@/db/tx", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/tx")>();
  return {
    ...actual,
    withOrgTx: ((ctx: never, fn: never) => {
      txCalls.n += 1;
      return actual.withOrgTx(ctx, fn);
    }) as typeof actual.withOrgTx,
  };
});

import { boardEvents } from "./realtime";
import { createTransport, setTransport } from "@/server/realtime";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!dbAvailable)("realtime.events route (real Postgres)", () => {
  let w: World;
  const previous = { app: process.env.DATABASE_URL_APP, poll: process.env.REALTIME_POLL_MS };
  beforeAll(async () => {
    w = await buildWorld();
    process.env.DATABASE_URL_APP = w.db.appUrl;
    process.env.REALTIME_POLL_MS = "100";
    resetEnvCache();
    await closeDb();
  }, 120_000);
  afterAll(async () => {
    setTransport(undefined);
    await closeDb();
    process.env.DATABASE_URL_APP = previous.app;
    if (previous.poll === undefined) delete process.env.REALTIME_POLL_MS;
    else process.env.REALTIME_POLL_MS = previous.poll;
    resetEnvCache();
    await w.close();
  });
  afterEach(async () => {
    setTransport(undefined);
    await w.reset();
  });

  const as = async (user: "a" | "b", role: "owner" | "viewer" | "member" = "owner") => {
    const ctx: OrgContext = await w.ctxOf(w[user].users[role]);
    session.user = { userId: ctx.userId, email: "x", activeOrganizationId: ctx.organizationId };
    session.org = ctx;
  };
  const url = (boardId: string, after?: number) =>
    `http://localhost/api/boards/${boardId}/events${after === undefined ? "" : `?after=${after}`}`;
  const get = (boardId: string, init?: RequestInit & { after?: number }) =>
    boardEvents.handler(new Request(url(boardId, init?.after), init), {
      params: Promise.resolve({ boardId }),
    });
  const insertEvents = (from: number, to: number) =>
    w.db.owner.db.insert(tenant.boardEvents).values(
      Array.from({ length: to - from + 1 }, (_, i) => ({
        id: w.id(),
        organizationId: w.a.id,
        boardId: w.a.board.id,
        seq: from + i,
        type: "task.moved",
        payload: { n: from + i },
      })),
    );
  const bumpHead = (seq: number) =>
    w.db.owner.pool.query("update boards set last_seq = $1 where id = $2", [seq, w.a.board.id]);

  it("JSON: a viewer reads events in seq order with lastSeq", async () => {
    await insertEvents(2, 4);
    await bumpHead(4);
    await as("a", "viewer");
    const res = await get(w.a.board.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = (await res.json()) as { events: { seq: number }[]; lastSeq: number };
    expect(body.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(body.lastSeq).toBe(4);
    const next = (await (await get(w.a.board.id, { after: 3 })).json()) as typeof body;
    expect(next.events.map((e) => e.seq)).toEqual([4]);
    const none = (await (await get(w.a.board.id, { after: 4 })).json()) as typeof body;
    expect(none).toEqual({ events: [], lastSeq: 4 });
  });

  it("JSON: more than 500 behind answers reset with no events", async () => {
    await bumpHead(900);
    await as("a");
    const body = await (await get(w.a.board.id, { after: 0 })).json();
    expect(body).toEqual({ events: [], lastSeq: 0, reset: true });
  });

  it("JSON: a cursor ahead of the board (a restored or reseeded database) answers reset", async () => {
    await as("a");
    const body = await (await get(w.a.board.id, { after: 40 })).json();
    expect(body).toEqual({ events: [], lastSeq: 40, reset: true });
  });

  it("rejects a malformed cursor with 400", async () => {
    await as("a");
    const res = await get(w.a.board.id, { after: -1 });
    expect(res.status).toBe(400);
  });

  it("a member of another organization gets 404 and no stream", async () => {
    await as("b");
    const res = await get(w.a.board.id, { headers: { accept: "text/event-stream" } });
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(await res.text()).not.toContain(w.a.board.id);
  });

  it("no session is 401, no active organization is 404", async () => {
    session.user = null;
    session.org = null;
    expect((await get(w.a.board.id)).status).toBe(401);
    session.user = { userId: "u", email: "x", activeOrganizationId: null };
    expect((await get(w.a.board.id)).status).toBe(404);
  });

  it("SSE: retry, then frames with ids; delivers a new event across instances within the poll", async () => {
    // pg-tail transport that nobody publishes to: the event can only arrive by polling.
    setTransport(createTransport("pg-tail", 100));
    await as("a", "viewer");
    const abort = new AbortController();
    const res = await get(w.a.board.id, {
      headers: { accept: "text/event-stream" },
      signal: abort.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const until = async (needle: string) => {
      const deadline = Date.now() + 5_000;
      while (!text.includes(needle) && Date.now() < deadline) {
        const r = await Promise.race([reader.read(), sleep(200).then(() => null)]);
        if (r && !r.done) text += decoder.decode(r.value);
        if (r?.done) break;
      }
      expect(text).toContain(needle);
    };
    await until("id: 1\n");
    expect(text.startsWith("retry: 300\n\n")).toBe(true);
    const callsBefore = txCalls.n;
    await insertEvents(2, 2);
    await bumpHead(2);
    await until("id: 2\n");
    expect(text.indexOf("id: 1\n")).toBeLessThan(text.indexOf("id: 2\n"));
    expect(txCalls.n).toBeGreaterThan(callsBefore); // each tail read is its own transaction
    abort.abort();
    await reader.cancel().catch(() => undefined);
  });
});

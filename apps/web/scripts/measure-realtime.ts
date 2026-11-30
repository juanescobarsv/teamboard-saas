import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { summarizeLatencies } from "../src/lib/latency-stats";
import { SEED_USERS } from "../src/lib/seed-manifest";
import { splitSseFrames } from "../src/lib/sse-frames";

/**
 * `pnpm measure:realtime` (run `pnpm build` first): publish-to-frame latency over 200 mutations.
 *
 * It recreates a dedicated local database (`teamboard_measure` on the server named by
 * `DATABASE_URL_TEST`, which must be this machine), migrates and seeds it, starts a production
 * build (`next start`) on it and signs in through the demo endpoint. A client then holds the real
 * SSE stream of a seeded board open while this process, a second instance that shares nothing
 * with the server but the database, commits `tasks.update` mutations through the real endpoint.
 * The sample is the time from the transport's `publish` (stamped in this process, right after
 * commit) to the arrival of the frame carrying that `seq`. That is the cross-instance `pg-tail`
 * path, the one a multi-instance deployment pays, so it is the pessimistic number. Mutations are
 * spaced by a random pause so the samples cover every phase of the server's poll cycle.
 *
 * Environment: MEASURE_PORT (3110), MEASURE_POLL_MS (500, the server's REALTIME_POLL_MS),
 * MEASURE_MUTATIONS (200), MEASURE_BUDGET_MS (1000). Exit code 1 when a frame never arrives or
 * the p95 is over the budget.
 */

const DATABASE = "teamboard_measure";
const APP_ROLE = "teamboard_app";
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const REFERENCE_DATE = "2026-11-29";
const BOARD_ID = "seed-board-acme-q4-launch";
const DEMO_EMAIL = SEED_USERS.casey.email;
const FRAME_TIMEOUT_MS = 15_000;

const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  return value;
};

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function withDatabase(url: string, database: string): URL {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u;
}

function assertLocal(url: string): void {
  const u = new URL(url);
  if (
    u.searchParams.has("host") ||
    u.searchParams.has("hostaddr") ||
    !LOCAL_HOSTS.has(u.hostname)
  ) {
    throw new Error(
      "measure:realtime refuses a non-local database: DATABASE_URL_TEST must be localhost",
    );
  }
}

/** Seeded random pause generator, so two runs space their mutations the same way. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Arrivals = {
  seen: Map<number, number>;
  waiters: Map<number, () => void>;
  ready: Promise<void>;
  stop(): void;
};

/** Holds the SSE stream open (reconnecting after `bye`) and stamps each frame's arrival time. */
function followStream(origin: string, cookie: string, after: number): Arrivals {
  const seen = new Map<number, number>();
  const waiters = new Map<number, () => void>();
  const abort = new AbortController();
  let cursor = after;
  let markReady!: () => void;
  let ready = new Promise<void>((r) => (markReady = r));

  void (async () => {
    const decoder = new TextDecoder();
    while (!abort.signal.aborted) {
      try {
        const res = await fetch(`${origin}/api/boards/${BOARD_ID}/events?after=${cursor}`, {
          headers: { accept: "text/event-stream", cookie },
          signal: abort.signal,
        });
        if (!res.ok || !res.body) throw new Error(`events route answered ${res.status}`);
        markReady();
        const reader = res.body.getReader();
        let buffer = "";
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const at = performance.now();
          const split = splitSseFrames(buffer + decoder.decode(chunk.value, { stream: true }));
          buffer = split.rest;
          for (const frame of split.frames) {
            const seq = frame.id === undefined ? NaN : Number(frame.id);
            if (!Number.isInteger(seq) || seq <= cursor) continue;
            cursor = seq;
            seen.set(seq, at);
            waiters.get(seq)?.();
          }
        }
      } catch (err) {
        if (abort.signal.aborted) return;
        console.error(`stream error: ${err instanceof Error ? err.message : String(err)}`);
        ready = new Promise<void>((r) => (markReady = r));
        await sleep(250);
      }
    }
  })();

  return {
    seen,
    waiters,
    get ready() {
      return ready;
    },
    stop: () => abort.abort(),
  };
}

async function waitForServer(origin: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error("next start exited early");
    try {
      if ((await fetch(`${origin}/sign-up`)).ok) return;
    } catch {
      /* not listening yet */
    }
    await sleep(250);
  }
  throw new Error("the production server did not become ready");
}

async function main(): Promise<void> {
  const testUrl = process.env.DATABASE_URL_TEST;
  if (!testUrl) throw new Error("DATABASE_URL_TEST is required (a local Postgres)");
  assertLocal(testUrl);
  if (!existsSync(resolve(".next/BUILD_ID")))
    throw new Error("no production build: run `pnpm build` first");

  const port = num("MEASURE_PORT", 3110);
  const pollMs = num("MEASURE_POLL_MS", 500);
  const mutations = num("MEASURE_MUTATIONS", 200);
  const budgetMs = num("MEASURE_BUDGET_MS", 1000);
  const origin = `http://127.0.0.1:${port}`;

  // Per-run secrets, built at runtime.
  const authSecret = randomBytes(24).toString("hex");
  const webhookSecret = randomBytes(24).toString("hex");
  const ownerUrl = withDatabase(testUrl, DATABASE);
  const appUrl = new URL(ownerUrl);
  appUrl.username = APP_ROLE;
  appUrl.password = randomBytes(18).toString("hex");

  const admin = new Pool({ connectionString: testUrl, max: 1 });
  try {
    await admin.query(`drop database if exists ${ident(DATABASE)} with (force)`);
    await admin.query(`create database ${ident(DATABASE)}`);
  } finally {
    await admin.end();
  }
  const scriptEnv = {
    ...process.env,
    DATABASE_URL: ownerUrl.toString(),
    DATABASE_URL_APP: appUrl.toString(),
    SEED_REFERENCE_DATE: REFERENCE_DATE,
    SEED_ALLOW_REMOTE: "false",
  };
  for (const script of ["db:migrate", "db:setup-roles", "db:seed"]) {
    execFileSync("pnpm", ["run", script], { env: scriptEnv, stdio: "pipe" });
  }

  const shared = {
    BETTER_AUTH_SECRET: authSecret,
    BETTER_AUTH_URL: origin,
    BILLING_FAKE_WEBHOOK_SECRET: webhookSecret,
    BILLING_PROVIDER: "fake",
    AI_PROVIDER: "replay",
    DEMO_MODE: "true",
    AUTH_RATE_LIMIT_SIGN_IN_MAX: "1000",
    REALTIME_POLL_MS: String(pollMs),
    DATABASE_URL: "",
    DATABASE_URL_TEST: "",
    DATABASE_URL_APP: appUrl.toString(),
  };
  const server = spawn(
    "pnpm",
    ["exec", "next", "start", "--port", String(port), "--hostname", "127.0.0.1"],
    {
      env: { ...process.env, ...shared, NODE_ENV: "production" },
      stdio: "ignore",
    },
  );
  let arrivals: Arrivals | undefined;
  try {
    await waitForServer(origin, server);

    const signIn = await fetch(`${origin}/api/auth/demo/sign-in`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: DEMO_EMAIL, organization: "acme" }),
    });
    if (!signIn.ok) throw new Error(`demo sign-in answered ${signIn.status}`);
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");

    // This process is a second instance on the same database: same session, own transport.
    Object.assign(process.env, shared);
    delete process.env.DATABASE_URL;
    delete process.env.DATABASE_URL_TEST;
    const { setTransport, createTransport } = await import("../src/server/realtime");
    const { resolveOrgContext } = await import("../src/server/auth/org-context");
    const { snapshot, update } = await import("../src/server/endpoints/tasks");
    const { closeDb } = await import("../src/db/client");

    const publishedAt = new Map<number, number>();
    const inner = createTransport("pg-tail", pollMs);
    setTransport({
      publish(boardId, seq) {
        publishedAt.set(seq, performance.now());
        inner.publish(boardId, seq);
      },
      subscribe: (boardId, onHint) => inner.subscribe(boardId, onHint),
    });

    const ctx = await resolveOrgContext(new Headers({ cookie }));
    if (!ctx) throw new Error("the demo session did not resolve to an organization");
    const snap = await snapshot.run(ctx, { boardId: BOARD_ID });
    if (!snap.ok) throw new Error(`snapshot failed: ${snap.error.code}`);
    const task = snap.data.tasks[0];
    if (!task) throw new Error("the seeded board has no tasks");

    arrivals = followStream(origin, cookie, snap.data.lastSeq);
    let version = task.version;
    const pause = seeded(20261129);
    const latencies: number[] = [];
    let missing = 0;

    for (let i = 0; i < mutations; i++) {
      await arrivals.ready;
      await sleep(Math.floor(pause() * pollMs * 1.2));
      const res = await update.run(ctx, {
        boardId: BOARD_ID,
        taskId: task.id,
        mutationId: `measure-${randomBytes(6).toString("hex")}`,
        expectedVersion: version,
        title: `Measured ${i + 1}`,
      });
      if (!res.ok) throw new Error(`update failed: ${res.error.code}`);
      version = res.data.task.version;
      const seq = res.data.events[0]!.seq;
      if (!arrivals.seen.has(seq)) {
        const waiters = arrivals.waiters;
        await Promise.race([
          new Promise<void>((done) => waiters.set(seq, done)),
          sleep(FRAME_TIMEOUT_MS),
        ]);
        waiters.delete(seq);
      }
      const arrived = arrivals.seen.get(seq);
      const published = publishedAt.get(seq);
      if (arrived === undefined || published === undefined) missing += 1;
      else latencies.push(Math.max(0, arrived - published));
    }

    arrivals.stop();
    await closeDb();

    const out = latencies.length > 0 ? summarizeLatencies(latencies) : null;
    const round = (n: number) => Math.round(n * 10) / 10;
    console.log(
      JSON.stringify({
        metric: "publish-to-frame",
        path: "pg-tail, cross-instance, production build",
        mutations,
        framesReceived: latencies.length,
        framesMissing: missing,
        serverPollMs: pollMs,
        ms: out && {
          min: round(out.min),
          p50: round(out.p50),
          p95: round(out.p95),
          p99: round(out.p99),
          max: round(out.max),
          mean: round(out.mean),
        },
        budgetMs,
      }),
    );
    const pass = missing === 0 && out !== null && out.p95 <= budgetMs;
    console.log(
      out
        ? `publish-to-frame p95 ${round(out.p95)} ms over ${latencies.length}/${mutations} mutations (budget ${budgetMs} ms): ${pass ? "PASS" : "FAIL"}`
        : "no frame arrived: FAIL",
    );
    process.exitCode = pass ? 0 : 1;
  } finally {
    arrivals?.stop();
    server.kill("SIGTERM");
    const cleanup = new Pool({ connectionString: testUrl, max: 1 });
    try {
      await sleep(300);
      await cleanup.query(`drop database if exists ${ident(DATABASE)} with (force)`);
    } finally {
      await cleanup.end();
    }
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

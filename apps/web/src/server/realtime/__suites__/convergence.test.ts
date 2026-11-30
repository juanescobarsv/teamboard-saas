import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import {
  applyEvents,
  keyBetween,
  SyncEngine,
  type BoardEvent,
  type BoardState,
  type BoardTask,
  type Mutation,
} from "@teamboard/shared/board";
import { withOrgTx } from "@/db/tx";
import { toBoardEvent } from "@/lib/realtime-client";
import { splitSseFrames, type SseFrame } from "@/lib/sse-frames";
import type { OrgContext } from "@/server/auth/org-context";
import { buildWorld, type World } from "@/server/endpoints/__suites__/harness";
import { create, move, snapshot, update } from "@/server/endpoints/tasks";
import { boardHead, readEventsAfter } from "@/server/repo/events";
import { dbAvailable } from "@/test/db-harness";
import { createTransport, setTransport, type RealtimeTransport } from "..";
import { createEventStream, RESET_THRESHOLD, type TailRead } from "../stream";
import { PgTailTransport } from "../pg-tail";
import { MemoryTransport } from "../memory";

/**
 * Convergence (T32). Two `SyncEngine` clients drive the real task endpoints on Postgres and learn
 * about each other's writes through the real SSE tail (`createEventStream`) over a fault-injecting
 * transport: hints are dropped, duplicated and delayed, and clients disconnect and reconnect at
 * random. The contract is on the outcome, never on timing: once the faults stop, both clients
 * and the server snapshot are deep-equal and every `seq` was applied exactly once per client.
 */

const MUTATIONS = 200;
const SEEDS = [1, 2, 3, 4, 5];
const EXPECTED_REJECTIONS = new Set(["stale", "conflict", "not_found"]);

/** Small seeded PRNG (mulberry32), so a failing seed can be replayed. */
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until(label: string, condition: () => boolean, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(10);
  }
}

type FaultOptions = { drop: number; duplicate: number; maxDelayMs: number };

/** Wraps a transport and breaks `publish`: a hint may vanish, arrive twice or arrive late. */
class FaultInjectingTransport implements RealtimeTransport {
  enabled = true;
  readonly stats = { published: 0, dropped: 0, duplicated: 0 };
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly inner: RealtimeTransport,
    private readonly random: () => number,
    private readonly faults: FaultOptions,
  ) {}

  publish(boardId: string, seq: number): void {
    this.stats.published += 1;
    if (!this.enabled) return this.inner.publish(boardId, seq);
    if (this.random() < this.faults.drop) {
      this.stats.dropped += 1;
      return;
    }
    const copies = this.random() < this.faults.duplicate ? 2 : 1;
    if (copies === 2) this.stats.duplicated += 1;
    for (let i = 0; i < copies; i++) {
      const timer = setTimeout(
        () => {
          this.timers.delete(timer);
          this.inner.publish(boardId, seq);
        },
        Math.floor(this.random() * this.faults.maxDelayMs),
      );
      this.timers.add(timer);
    }
  }

  subscribe(boardId: string, onHint: (seq?: number) => void): () => void {
    return this.inner.subscribe(boardId, onHint);
  }

  close(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

type NodeOptions = {
  boardId: string;
  transport: RealtimeTransport;
  /** The stream's own safety-net poll. Huge values leave the transport as the only wake-up. */
  streamPollMs: number;
  streamMaxMs: number;
};

/** A client: a `SyncEngine` fed by mutation results and by its own SSE connection. */
class ClientNode {
  readonly engine: SyncEngine;
  readonly delivered = new Map<number, number>();
  readonly applied = new Map<number, number>();
  readonly rejections: Record<string, number> = {};
  readonly errors: string[] = [];
  disconnects = 0;
  private abort: AbortController | null = null;
  private pump: Promise<void> = Promise.resolve();

  constructor(
    readonly name: string,
    readonly ctx: OrgContext,
    private readonly options: NodeOptions,
    initial: BoardState,
  ) {
    this.engine = new SyncEngine(initial);
  }

  get connected(): boolean {
    return this.abort !== null;
  }

  /** Feeds events in order and records, per `seq`, how often it arrived and how often it applied. */
  ingest(events: readonly BoardEvent[]): void {
    for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
      this.delivered.set(event.seq, (this.delivered.get(event.seq) ?? 0) + 1);
      if (this.engine.receive(event) === "applied") {
        this.applied.set(event.seq, (this.applied.get(event.seq) ?? 0) + 1);
      }
    }
  }

  connect(): void {
    if (this.abort) return;
    const abort = new AbortController();
    this.abort = abort;
    this.pump = this.run(abort).catch((err: unknown) => {
      this.errors.push(err instanceof Error ? err.message : String(err));
    });
  }

  disconnect(): void {
    if (!this.abort) return;
    this.disconnects += 1;
    this.abort.abort();
    this.abort = null;
  }

  async close(): Promise<void> {
    this.disconnect();
    await this.pump;
  }

  private readonly read = (cursor: number): Promise<TailRead | null> =>
    withOrgTx(this.ctx, async (tx) => {
      const head = await boardHead(tx, this.ctx.organizationId, this.options.boardId);
      if (head === null) return null;
      const events = await readEventsAfter(
        tx,
        this.ctx.organizationId,
        this.options.boardId,
        cursor,
        RESET_THRESHOLD,
      );
      return { events, head };
    });

  /** Consumes streams back to back (`bye` or a dropped stream resumes from the engine's seq). */
  private async run(abort: AbortController): Promise<void> {
    const decoder = new TextDecoder();
    while (!abort.signal.aborted) {
      const stream = createEventStream({
        boardId: this.options.boardId,
        after: this.engine.seq,
        read: this.read,
        transport: this.options.transport,
        pollMs: this.options.streamPollMs,
        maxMs: this.options.streamMaxMs,
        signal: abort.signal,
      });
      const reader = stream.getReader();
      let buffer = "";
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        const split = splitSseFrames(buffer + decoder.decode(chunk.value, { stream: true }));
        buffer = split.rest;
        for (const frame of split.frames) this.onFrame(frame);
      }
    }
  }

  private onFrame(frame: SseFrame): void {
    if (frame.event === "reset") {
      this.errors.push("unexpected reset frame");
      return;
    }
    if (frame.event !== undefined || frame.data === undefined) return; // retry hint, bye
    const parsed = toBoardEvent(JSON.parse(frame.data));
    if (!parsed) {
      this.errors.push("a frame did not parse as a BoardEvent");
      return;
    }
    this.ingest([parsed]);
  }
}

type Scenario = {
  name: string;
  /** Builds the transports: the one the endpoints publish to, and one per client. */
  build(random: () => number): {
    publishTo: FaultInjectingTransport;
    forClient: [RealtimeTransport, RealtimeTransport];
    streamPollMs: number;
    streamMaxMs: number;
    assertNoLeaks(): void;
    dispose(): void;
  };
};

const FAULTS: FaultOptions = { drop: 0.35, duplicate: 0.25, maxDelayMs: 40 };

const SCENARIOS: Scenario[] = [
  {
    name: "memory transport, one shared instance",
    build(random) {
      const memory = new MemoryTransport();
      const faulty = new FaultInjectingTransport(memory, random, FAULTS);
      return {
        publishTo: faulty,
        forClient: [faulty, faulty],
        // A dropped hint costs up to one poll interval (ADR-012).
        streamPollMs: 400,
        streamMaxMs: 1_500,
        assertNoLeaks: () => expect(memory.size()).toBe(0),
        dispose: () => faulty.close(),
      };
    },
  },
  {
    name: "two pg-tail instances that share no memory",
    build(random) {
      const a = createTransport("pg-tail", 25) as PgTailTransport;
      const b = createTransport("pg-tail", 25) as PgTailTransport;
      const faulty = new FaultInjectingTransport(a, random, FAULTS);
      return {
        // Every mutation publishes on instance A only; client 2 listens on instance B.
        publishTo: faulty,
        forClient: [a, b],
        // No stream poll to speak of: the transport is the only thing waking the stream.
        streamPollMs: 600_000,
        // Nor a `bye` reconnect to catch up on: the tail runs until the client leaves.
        streamMaxMs: 600_000,
        assertNoLeaks: () => {
          expect(a.watching()).toBe(0);
          expect(b.watching()).toBe(0);
        },
        dispose: () => faulty.close(),
      };
    },
  },
];

type Counters = {
  attempted: number;
  committed: number;
  retried: number;
  rejected: Record<string, number>;
};

describe.skipIf(!dbAvailable)("realtime convergence (real Postgres)", () => {
  let w: World;
  beforeAll(async () => {
    w = await buildWorld();
  }, 120_000);
  afterAll(async () => {
    setTransport(undefined);
    await w.close();
  });
  beforeEach(async () => {
    await w.reset();
  });

  async function serverState(ctx: OrgContext, boardId: string): Promise<BoardState> {
    const res = await snapshot.run(ctx, { boardId });
    if (!res.ok) throw new Error(res.error.message);
    const tasks: Record<string, BoardTask> = {};
    // The snapshot also carries `completedAt`, which board state does not track.
    for (const t of res.data.tasks) {
      tasks[t.id] = {
        id: t.id,
        number: t.number,
        title: t.title,
        columnId: t.columnId,
        position: t.position,
        version: t.version,
        description: t.description,
        assigneeId: t.assigneeId,
        priority: t.priority,
        dueDate: t.dueDate,
      };
    }
    return { seq: res.data.lastSeq, name: res.data.board.name, tasks };
  }

  async function runScenario(scenario: Scenario, seed: number) {
    const opRandom = seededRandom(seed);
    const faultRandom = seededRandom(seed * 7919 + 13);
    const built = scenario.build(faultRandom);
    setTransport(built.publishTo);

    const boardId = w.a.board.id;
    const columns = w.a.columns.map((c) => c.id);
    const [ctxA, ctxB] = await Promise.all([w.ctxOf(w.a.users.member), w.ctxOf(w.a.users.admin)]);
    const initial = await serverState(ctxA, boardId);
    const options = { boardId, streamPollMs: built.streamPollMs, streamMaxMs: built.streamMaxMs };
    const nodes = [
      new ClientNode("one", ctxA, { ...options, transport: built.forClient[0] }, initial),
      new ClientNode("two", ctxB, { ...options, transport: built.forClient[1] }, initial),
    ] as const;
    for (const node of nodes) node.connect();

    const counters: Counters = { attempted: 0, committed: 0, retried: 0, rejected: {} };
    let titleCounter = 0;

    const tasksOf = (node: ClientNode) => Object.values(node.engine.getConfirmed().tasks);
    const inColumn = (node: ClientNode, columnId: string, except?: string) =>
      tasksOf(node)
        .filter((t) => t.columnId === columnId && t.id !== except)
        .sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : 0));
    const pick = <T>(items: readonly T[]): T => items[Math.floor(opRandom() * items.length)]!;

    /** One mutation as a client does it: optimistic dispatch, call, then confirm or roll back. */
    async function mutate(
      node: ClientNode,
      kind: "create" | "update" | "move",
      sameTask?: { id: string; version: number },
    ): Promise<void> {
      counters.attempted += 1;
      const mutationId = w.id();
      const target = sameTask ?? pick(tasksOf(node));
      let mutation: Mutation;
      let call: () => ReturnType<typeof create.run>;

      if (kind === "create" || !target) {
        const columnId = pick(columns);
        const siblings = inColumn(node, columnId);
        const title = `task ${(titleCounter += 1)}`;
        mutation = {
          mutationId,
          op: {
            kind: "create",
            columnId,
            position: keyBetween(siblings.at(-1)?.position ?? null, null),
            title,
          },
        };
        call = () => create.run(node.ctx, { boardId, columnId, mutationId, title });
      } else if (kind === "update") {
        const title = `title ${(titleCounter += 1)}`;
        const priority = pick(["low", "medium", "high", "urgent"] as const);
        mutation = {
          mutationId,
          op: { kind: "update", taskId: target.id, patch: { title, priority } },
        };
        const expectedVersion =
          sameTask?.version ?? node.engine.getConfirmed().tasks[target.id]?.version ?? 1;
        call = () =>
          update.run(node.ctx, {
            boardId,
            taskId: target.id,
            mutationId,
            expectedVersion,
            title,
            priority,
          });
      } else {
        const toColumnId = pick(columns);
        const siblings = inColumn(node, toColumnId, target.id);
        const after = opRandom() < 0.5 ? undefined : pick(siblings.length ? siblings : [undefined]);
        const next = after ? siblings[siblings.indexOf(after) + 1] : undefined;
        mutation = {
          mutationId,
          op: {
            kind: "move",
            taskId: target.id,
            toColumnId,
            position: keyBetween(
              after?.position ?? siblings.at(-1)?.position ?? null,
              after ? (next?.position ?? null) : null,
            ),
          },
        };
        const expectedVersion =
          sameTask?.version ?? node.engine.getConfirmed().tasks[target.id]?.version ?? 1;
        call = () =>
          move.run(node.ctx, {
            boardId,
            taskId: target.id,
            mutationId,
            expectedVersion,
            toColumnId,
            afterId: after?.id ?? null,
          });
      }

      node.engine.dispatch(mutation);
      const res = await call();
      if (!res.ok) {
        const code = res.error.code;
        counters.rejected[code] = (counters.rejected[code] ?? 0) + 1;
        node.rejections[code] = (node.rejections[code] ?? 0) + 1;
        node.engine.reject(mutationId, code);
        return;
      }
      counters.committed += 1;
      // Sometimes the response is lost on the way back and the client retries the same mutation
      // ID. The server must answer with the stored event and write nothing.
      if (opRandom() < 0.12) {
        counters.retried += 1;
        await sleep(Math.floor(opRandom() * 30));
        const again = await call();
        if (!again.ok) throw new Error(`retry of ${mutationId} failed: ${again.error.code}`);
        expect(again.data).toEqual(res.data);
      }
      node.ingest(res.data.events);
    }

    // The last stretch runs with both clients connected and no more disconnects, so the final
    // events can only reach them through the transport (or the stream's own poll).
    const QUIET_TAIL = 24;
    for (let step = 0; counters.attempted < MUTATIONS; step++) {
      if (counters.attempted >= MUTATIONS - QUIET_TAIL) {
        for (const node of nodes) node.connect();
      } else if (opRandom() < 0.18) {
        const node = pick(nodes);
        if (node.connected) node.disconnect();
        else node.connect();
      }
      const remaining = MUTATIONS - counters.attempted;
      if (remaining >= 2 && step % 9 === 0) {
        // Same-task conflict: both clients edit one task at the version they last saw.
        const [one, two] = nodes;
        const known = tasksOf(one);
        const task = pick(known);
        const version = Math.max(
          task.version,
          one.engine.getConfirmed().tasks[task.id]?.version ?? 0,
        );
        await Promise.all([
          mutate(one, "update", { id: task.id, version }),
          mutate(two, "update", { id: task.id, version }),
        ]);
        continue;
      }
      const kinds = ["create", "update", "update", "move", "move"] as const;
      const actors = remaining >= 2 && opRandom() < 0.5 ? [...nodes] : [pick(nodes)];
      await Promise.all(actors.map((node) => mutate(node, pick(kinds))));
    }

    // Faults stop and the system settles on its own; nobody reconnects or asks for a catch-up.
    built.publishTo.enabled = false;
    const head = (await serverState(ctxA, boardId)).seq;
    await until(
      `both clients to reach seq ${head} (at ${nodes.map((n) => n.engine.seq).join(", ")})`,
      () => nodes.every((n) => n.engine.seq === head && n.engine.pending.length === 0),
    );
    await Promise.all(nodes.map((n) => n.close()));
    built.dispose();
    built.assertNoLeaks();
    setTransport(undefined);

    return { nodes, counters, initial, boardId, ctxA, faults: built.publishTo.stats, head };
  }

  describe.each(SCENARIOS)("$name", (scenario) => {
    it.each(SEEDS)(
      "converges after 200 interleaved mutations (seed %i)",
      async (seed) => {
        const { nodes, counters, initial, boardId, ctxA, faults, head } = await runScenario(
          scenario,
          seed,
        );

        // The scenario really exercised the faults it claims to.
        expect(counters.attempted).toBe(MUTATIONS);
        expect(counters.rejected.stale ?? 0).toBeGreaterThan(0);
        expect(counters.retried).toBeGreaterThan(0);
        expect(faults.dropped).toBeGreaterThan(0);
        expect(nodes.reduce((n, node) => n + node.disconnects, 0)).toBeGreaterThan(0);
        for (const code of Object.keys(counters.rejected)) {
          expect(EXPECTED_REJECTIONS.has(code), `unexpected rejection code ${code}`).toBe(true);
        }
        for (const node of nodes) expect(node.errors).toEqual([]);

        // Server side: one event per committed mutation, contiguous, no duplicated mutation ID.
        const server = await serverState(ctxA, boardId);
        expect(server.seq).toBe(initial.seq + counters.committed);
        expect(head).toBe(server.seq);
        const log = await w.db.owner.db.execute<{ seq: number; mutation_id: string | null }>(
          sql`select seq, mutation_id from board_events where board_id = ${boardId} order by seq`,
        );
        expect(log.rows.map((r) => Number(r.seq))).toEqual(
          Array.from({ length: server.seq }, (_, i) => i + 1),
        );
        const ids = log.rows.map((r) => r.mutation_id).filter((id) => id !== null);
        expect(new Set(ids).size).toBe(ids.length);

        // Both clients and the server snapshot are deep-equal.
        for (const node of nodes) {
          expect(node.engine.getConfirmed()).toEqual(server);
          expect(node.engine.pending).toEqual([]);
          expect(
            node.engine
              .getView()
              .tasks.map((t) => t.id)
              .sort(),
          ).toEqual(Object.keys(server.tasks).sort());
        }

        // Every seq applied exactly once per client: none lost, none duplicated.
        for (const node of nodes) {
          const missing: number[] = [];
          const repeated: number[] = [];
          for (let seq = initial.seq + 1; seq <= server.seq; seq++) {
            const times = node.applied.get(seq) ?? 0;
            if (times === 0) missing.push(seq);
            if (times > 1) repeated.push(seq);
          }
          expect({ client: node.name, missing }).toEqual({ client: node.name, missing: [] });
          expect({ client: node.name, repeated }).toEqual({ client: node.name, repeated: [] });
          expect(
            [...node.applied.keys()].every((seq) => seq > initial.seq && seq <= server.seq),
          ).toBe(true);
        }
        // Duplicates did arrive (results plus the tail, redelivered frames); applying them was a no-op.
        const duplicates = nodes.reduce(
          (n, node) => n + [...node.delivered.values()].reduce((s, c) => s + (c - 1), 0),
          0,
        );
        expect(duplicates).toBeGreaterThan(0);

        // The persisted log is the truth: replaying it, even with every event twice, gives the
        // same state the endpoints left in the tables.
        const rows = await withOrgTx(ctxA, (tx) =>
          readEventsAfter(tx, ctxA.organizationId, boardId, initial.seq, 10_000),
        );
        const events = rows.map((r) => toBoardEvent(r)!);
        expect(events).toHaveLength(counters.committed);
        const replayed = applyEvents(
          initial,
          events.flatMap((e) => [e, e]),
        );
        expect(replayed.gapAt).toBeNull();
        expect(replayed.state).toEqual(server);
      },
      180_000,
    );
  });
});

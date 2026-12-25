import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncEngine, emptyBoard } from "@teamboard/shared/board";
import {
  BACKOFF_MAX_MS,
  POLL_MS,
  RealtimeClient,
  SSE_RETRY_MS,
  toBoardEvent,
  type EventSourceLike,
  type RealtimeStatus,
} from "./realtime-client";

class FakeES implements EventSourceLike {
  static all: FakeES[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closed = false;
  private handlers = new Map<string, (ev: { data?: string }) => void>();
  constructor(public url: string) {
    FakeES.all.push(this);
  }
  addEventListener(type: string, l: (ev: { data?: string }) => void) {
    this.handlers.set(type, l);
  }
  close() {
    this.closed = true;
  }
  emit(type: string) {
    this.handlers.get(type)?.({});
  }
  send(row: unknown) {
    this.onmessage?.({ data: JSON.stringify(row) });
  }
}

const created = (seq: number) => ({
  seq,
  type: "task.created",
  payload: { taskId: `t${seq}`, number: seq, title: `T${seq}`, columnId: "c1", position: "a" },
  taskId: `t${seq}`,
  actorId: "u1",
  mutationId: null,
  createdAt: "2026-01-01T00:00:00.000Z",
});

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

const live = () => FakeES.all.filter((e) => !e.closed);

type Ctx = {
  engine: SyncEngine;
  statuses: RealtimeStatus[];
  lost: string[];
  fetchImpl: ReturnType<typeof vi.fn>;
  client: RealtimeClient;
};

function setup(
  fetchImpl: ReturnType<typeof vi.fn>,
  extra: Partial<ConstructorParameters<typeof RealtimeClient>[0]> = {},
): Ctx {
  const engine = new SyncEngine(emptyBoard("B"));
  const statuses: RealtimeStatus[] = [];
  const lost: string[] = [];
  const client = new RealtimeClient({
    boardId: "b1",
    engine,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    createEventSource: (u) => new FakeES(u),
    random: () => 1,
    onStatus: (s) => statuses.push(s),
    onAccessLost: (r) => lost.push(r),
    ...extra,
  });
  return { engine, statuses, lost, fetchImpl, client };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

describe("RealtimeClient", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeES.all = [];
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("connects with after=<seq>, feeds frames, and goes live", () => {
    const c = setup(vi.fn());
    c.client.start();
    expect(FakeES.all[0]?.url).toBe("/api/boards/b1/events?after=0");
    FakeES.all[0]?.onopen?.({});
    FakeES.all[0]?.send(created(1));
    expect(c.engine.seq).toBe(1);
    expect(c.client.getStatus()).toBe("live");
    c.client.stop();
  });

  it("ignores malformed frames", () => {
    const c = setup(vi.fn());
    c.client.start();
    FakeES.all[0]?.send({ nonsense: true });
    FakeES.all[0]?.onmessage?.({ data: "not json" });
    expect(c.engine.seq).toBe(0);
    c.client.stop();
  });

  it("reconnects at once after bye, from the new cursor", () => {
    const c = setup(vi.fn());
    c.client.start();
    FakeES.all[0]?.onopen?.({});
    FakeES.all[0]?.send(created(1));
    FakeES.all[0]?.emit("bye");
    expect(FakeES.all[0]?.closed).toBe(true);
    expect(FakeES.all[1]?.url).toBe("/api/boards/b1/events?after=1");
    c.client.stop();
  });

  it("backs off with a capped delay, then polls after 3 failures and retries SSE every 30 s", async () => {
    const fetchImpl = vi.fn(() => json({ events: [], lastSeq: 0 }));
    const c = setup(fetchImpl);
    c.client.start();
    FakeES.all[0]?.onerror?.({});
    await flush();
    expect(FakeES.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(250); // first backoff <= 250 ms
    expect(FakeES.all).toHaveLength(2);
    FakeES.all[1]?.onerror?.({});
    await flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeES.all).toHaveLength(3);
    FakeES.all[2]?.onerror?.({});
    await flush();
    expect(c.client.getStatus()).toBe("polling");
    expect(BACKOFF_MAX_MS).toBe(5000);

    const before = fetchImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 2);
    expect(fetchImpl.mock.calls.length).toBeGreaterThanOrEqual(before + 2);

    await vi.advanceTimersByTimeAsync(SSE_RETRY_MS);
    expect(FakeES.all.length).toBeGreaterThanOrEqual(4);
    c.client.stop();
    expect(live()).toHaveLength(0);
  });

  it("returns to live and stops polling once SSE reopens", async () => {
    const fetchImpl = vi.fn(() => json({ events: [], lastSeq: 0 }));
    const c = setup(fetchImpl);
    c.client.start();
    for (let i = 0; i < 3; i++) {
      FakeES.all.at(-1)?.onerror?.({});
      await flush();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(c.client.getStatus()).toBe("polling");
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MS);
    FakeES.all.at(-1)?.onopen?.({});
    expect(c.client.getStatus()).toBe("live");
    const calls = fetchImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(fetchImpl.mock.calls.length).toBe(calls);
    c.client.stop();
  });

  it("catches up over JSON on a gap, then reconnects", async () => {
    const fetchImpl = vi.fn(() =>
      json({ events: [created(1), created(2), created(3)], lastSeq: 3 }),
    );
    const c = setup(fetchImpl);
    c.client.start();
    FakeES.all[0]?.onopen?.({});
    FakeES.all[0]?.send(created(3)); // gap: 1 and 2 missing
    expect(c.engine.needsCatchUp).toBe(true);
    await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(c.engine.seq).toBe(3);
    expect(c.engine.needsCatchUp).toBe(false);
    expect(FakeES.all[0]?.closed).toBe(true);
    expect(FakeES.all.at(-1)?.url).toBe("/api/boards/b1/events?after=3");
    c.client.stop();
  });

  it("requests a new snapshot on reset", async () => {
    const loadSnapshot = vi.fn(() => Promise.resolve({ seq: 900, name: "Fresh", tasks: {} }));
    const c = setup(vi.fn(), { loadSnapshot });
    c.client.start();
    FakeES.all[0]?.emit("reset");
    await flush();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
    expect(c.engine.seq).toBe(900);
    expect(FakeES.all.at(-1)?.url).toBe("/api/boards/b1/events?after=900");
    c.client.stop();
  });

  it("requests a snapshot when the JSON page says reset", async () => {
    const loadSnapshot = vi.fn(() => Promise.resolve({ seq: 700, name: "Fresh", tasks: {} }));
    const c = setup(
      vi.fn(() => json({ events: [], lastSeq: 0, reset: true })),
      { loadSnapshot },
    );
    c.client.start();
    FakeES.all[0]?.onerror?.({});
    await flush();
    expect(loadSnapshot).toHaveBeenCalledTimes(1);
    expect(c.engine.seq).toBe(700);
    c.client.stop();
  });

  it.each([401, 404])("stops and reports access_lost on %i", async (status) => {
    const c = setup(vi.fn(() => json({}, status)));
    c.client.start();
    FakeES.all[0]?.onerror?.({});
    await flush();
    expect(c.lost).toEqual(["access_lost"]);
    expect(c.client.getStatus()).toBe("offline");
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MS * 2);
    expect(FakeES.all).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes while hidden and catches up on return", async () => {
    let hidden = false;
    const target = new EventTarget();
    const doc = {
      get hidden() {
        return hidden;
      },
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
    } as unknown as Document;
    const fetchImpl = vi.fn(() => json({ events: [created(1)], lastSeq: 1 }));
    const c = setup(fetchImpl, { doc });
    c.client.start();
    FakeES.all[0]?.onopen?.({});
    hidden = true;
    target.dispatchEvent(new Event("visibilitychange"));
    expect(FakeES.all[0]?.closed).toBe(true);
    expect(c.client.getStatus()).toBe("offline");
    hidden = false;
    target.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(c.engine.seq).toBe(1);
    expect(FakeES.all.at(-1)?.url).toBe("/api/boards/b1/events?after=1");
    c.client.stop();
    expect(live()).toHaveLength(0);
  });

  it("leaves no timer or connection after stop, mid-backoff and mid-poll", async () => {
    const c = setup(vi.fn(() => json({ events: [], lastSeq: 0 })));
    c.client.start();
    FakeES.all[0]?.onerror?.({});
    await flush();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    c.client.stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(live()).toHaveLength(0);
  });

  it("keeps one polling loop while the stream keeps failing", async () => {
    let calls = 0;
    const slow = vi.fn(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 100 + ((calls * 370) % 900)));
      return new Response(JSON.stringify({ events: [], lastSeq: 0 }));
    });
    const c = setup(slow, {
      createEventSource: (u) => {
        const es = new FakeES(u);
        setTimeout(() => es.onerror?.({}), 50);
        return es;
      },
    });
    c.client.start();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const before = calls;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(calls - before).toBeLessThanOrEqual((10 * 60_000) / POLL_MS);
    expect(calls - before).toBeGreaterThan(100);
    c.client.stop();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts one loop when polling stops and restarts while a poll is in flight", async () => {
    let release: (() => void) | undefined;
    let hold = false;
    const fetchImpl = vi.fn(async () => {
      if (hold) await new Promise<void>((r) => (release = r));
      return new Response(JSON.stringify({ events: [], lastSeq: 0 }));
    });
    const c = setup(fetchImpl);
    const failTimes = async (n: number) => {
      for (let i = 0; i < n; i++) {
        FakeES.all.at(-1)?.onerror?.({});
        await flush();
        if (i < n - 1) await vi.advanceTimersByTimeAsync(600);
      }
    };
    c.client.start();
    await failTimes(3);
    expect(c.client.getStatus()).toBe("polling");
    await vi.advanceTimersByTimeAsync(SSE_RETRY_MS - POLL_MS + 1);
    hold = true;
    await vi.advanceTimersByTimeAsync(POLL_MS); // the stream retries, and one poll is in flight
    expect(release).toBeDefined();
    FakeES.all.at(-1)?.onopen?.({});
    await failTimes(3);
    expect(c.client.getStatus()).toBe("polling");
    hold = false;
    release!();
    await flush();
    const before = fetchImpl.mock.calls.length;
    await vi.advanceTimersByTimeAsync(POLL_MS * 5);
    expect(fetchImpl.mock.calls.length - before).toBe(5);
    c.client.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("backs off when the server says reset and the snapshot cannot be loaded, then recovers", async () => {
    let down = true;
    const loadSnapshot = vi.fn(async () => {
      if (down) throw new Error("snapshot down");
      return { seq: 700, name: "Fresh", tasks: {} };
    });
    const latency = () => new Promise((r) => setTimeout(r, 5));
    const fetchImpl = vi.fn(async () => {
      await latency();
      return new Response(JSON.stringify({ events: [], lastSeq: 0, reset: true }));
    });
    const c = setup(fetchImpl, { loadSnapshot });
    c.client.start();
    FakeES.all[0]?.onopen?.({});
    FakeES.all[0]?.emit("reset");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(loadSnapshot.mock.calls.length).toBeLessThanOrEqual(5);
    expect(fetchImpl.mock.calls.length).toBeLessThanOrEqual(5);
    const before = loadSnapshot.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(loadSnapshot.mock.calls.length - before).toBeLessThanOrEqual(
      60_000 / BACKOFF_MAX_MS + 2,
    );
    down = false;
    await vi.advanceTimersByTimeAsync(BACKOFF_MAX_MS + 10);
    expect(c.engine.seq).toBe(700);
    expect(FakeES.all.at(-1)?.url).toBe("/api/boards/b1/events?after=700");
    c.client.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("maps log rows to validated events", () => {
    expect(toBoardEvent(created(2))?.seq).toBe(2);
    expect(toBoardEvent({ seq: 1, type: "nope" })).toBeNull();
    expect(toBoardEvent(null)).toBeNull();
  });
});

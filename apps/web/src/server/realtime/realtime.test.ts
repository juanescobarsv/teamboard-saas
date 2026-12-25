import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardEventRow } from "@/server/repo/events";
import { MemoryTransport } from "./memory";
import { PgTailTransport } from "./pg-tail";
import { createEventStream, RESET_THRESHOLD, type TailRead } from "./stream";

const ev = (seq: number): BoardEventRow => ({
  seq,
  type: "task.created",
  payload: {},
  taskId: null,
  actorId: null,
  mutationId: null,
  createdAt: new Date(0).toISOString(),
});

describe("transports", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("memory: delivers to subscribers of that board only, and unsubscribes idempotently", () => {
    const t = new MemoryTransport();
    const a = vi.fn();
    const b = vi.fn();
    const offA = t.subscribe("b1", a);
    t.subscribe("b2", b);
    t.publish("b1", 7);
    expect(a).toHaveBeenCalledWith(7);
    expect(b).not.toHaveBeenCalled();
    offA();
    offA();
    t.publish("b1", 8);
    expect(a).toHaveBeenCalledTimes(1);
    expect(t.size()).toBe(1);
  });

  it("pg-tail: same-instance publish hints at once", () => {
    const t = new PgTailTransport({ pollMs: 500 });
    const hint = vi.fn();
    const off = t.subscribe("b1", hint);
    t.publish("b1", 3);
    expect(hint).toHaveBeenCalledWith(3);
    off();
    expect(t.watching()).toBe(0);
  });

  it("pg-tail: two instances sharing no memory deliver within one poll interval", async () => {
    let head = 5; // stands in for boards.last_seq in the shared database
    const probe = async () => head;
    const writer = new PgTailTransport({ pollMs: 500, probe });
    const reader = new PgTailTransport({ pollMs: 500, probe });
    const hint = vi.fn();
    reader.subscribe("b1", hint);
    await vi.advanceTimersByTimeAsync(500); // first probe records the baseline
    expect(hint).not.toHaveBeenCalled();
    head = 6;
    writer.publish("b1", 6); // reaches nobody on the reader instance
    expect(hint).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(hint).toHaveBeenCalledWith(6);
  });

  it("pg-tail: the last unsubscribe clears the timer", () => {
    const t = new PgTailTransport({ pollMs: 500 });
    const off1 = t.subscribe("b1", () => {});
    const off2 = t.subscribe("b1", () => {});
    off1();
    expect(t.watching()).toBe(1);
    off2();
    expect(t.watching()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("event stream", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const drain = (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    const chunks: string[] = [];
    const done = (async () => {
      for (;;) {
        const r = await reader.read();
        if (r.done) return;
        chunks.push(decoder.decode(r.value));
      }
    })();
    return { chunks, done, text: () => chunks.join("") };
  };

  const base = (
    read: (after: number) => Promise<TailRead | null>,
    transport = new MemoryTransport(),
  ) => ({
    boardId: "b1",
    after: 0,
    read,
    transport,
    pollMs: 500,
    maxMs: 25_000,
  });

  it("sends retry, frames in seq order with ids, then picks up a hinted event", async () => {
    const log = [ev(1), ev(2)];
    const read = vi.fn(async (after: number) => ({
      events: log.filter((e) => e.seq > after),
      head: log.length,
    }));
    const transport = new MemoryTransport();
    const out = drain(createEventStream(base(read, transport)));
    await vi.advanceTimersByTimeAsync(0);
    expect(out.text()).toMatch(/^retry: 300\n\n/);
    expect(out.text()).toContain("id: 1\n");
    expect(out.text().indexOf("id: 1\n")).toBeLessThan(out.text().indexOf("id: 2\n"));
    log.push(ev(3));
    transport.publish("b1", 3);
    await vi.advanceTimersByTimeAsync(0);
    expect(out.text()).toContain("id: 3\n");
    expect(read).toHaveBeenLastCalledWith(2);
    await vi.advanceTimersByTimeAsync(25_000);
    await out.done;
  });

  it("picks up an unhinted event within one poll interval", async () => {
    const log: BoardEventRow[] = [];
    const read = async (after: number) => ({
      events: log.filter((e) => e.seq > after),
      head: log.length,
    });
    const out = drain(createEventStream(base(read)));
    await vi.advanceTimersByTimeAsync(0);
    log.push(ev(1));
    await vi.advanceTimersByTimeAsync(500);
    expect(out.text()).toContain("id: 1\n");
    await vi.advanceTimersByTimeAsync(25_000);
    await out.done;
  });

  it("sends bye and closes at the max duration, leaving no timer or subscription", async () => {
    const transport = new MemoryTransport();
    const out = drain(createEventStream(base(async () => ({ events: [], head: 0 }), transport)));
    await vi.advanceTimersByTimeAsync(24_999);
    expect(out.text()).not.toContain("event: bye");
    await vi.advanceTimersByTimeAsync(1);
    await out.done;
    expect(out.text()).toContain("event: bye\n");
    expect(transport.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends reset and closes when more than 500 events behind", async () => {
    const transport = new MemoryTransport();
    const out = drain(
      createEventStream(base(async () => ({ events: [], head: RESET_THRESHOLD + 1 }), transport)),
    );
    await vi.advanceTimersByTimeAsync(0);
    await out.done;
    expect(out.text()).toContain("event: reset\n");
    expect(out.text()).not.toContain("id: ");
    expect(transport.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends reset when the cursor is ahead of the board", async () => {
    const out = drain(
      createEventStream({ ...base(async () => ({ events: [], head: 5 })), after: 40 }),
    );
    await vi.advanceTimersByTimeAsync(25_000);
    await out.done;
    expect(out.text()).toContain('event: reset\ndata: {"head":5}');
  });

  it("exactly 500 behind is not a reset", async () => {
    const out = drain(createEventStream(base(async () => ({ events: [], head: RESET_THRESHOLD }))));
    await vi.advanceTimersByTimeAsync(0);
    expect(out.text()).not.toContain("event: reset");
    await vi.advanceTimersByTimeAsync(25_000);
    await out.done;
  });

  it("stops on client abort with no timer or subscription left", async () => {
    const transport = new MemoryTransport();
    const controller = new AbortController();
    const out = drain(
      createEventStream({
        ...base(async () => ({ events: [], head: 0 }), transport),
        signal: controller.signal,
      }),
    );
    await vi.advanceTimersByTimeAsync(1_200);
    controller.abort();
    await out.done;
    expect(transport.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops on reader cancel with nothing left", async () => {
    const transport = new MemoryTransport();
    const stream = createEventStream(base(async () => ({ events: [], head: 0 }), transport));
    const reader = stream.getReader();
    await vi.advanceTimersByTimeAsync(600);
    await reader.cancel();
    expect(transport.size()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("closes without detail when the board is gone or a read fails", async () => {
    const gone = drain(createEventStream(base(async () => null)));
    await vi.advanceTimersByTimeAsync(0);
    await gone.done;
    expect(gone.text()).not.toContain("data:");
    const failing = drain(
      createEventStream(
        base(async () => {
          throw new Error("secret detail");
        }),
      ),
    );
    await vi.advanceTimersByTimeAsync(0);
    await failing.done;
    expect(failing.text()).not.toContain("secret");
    expect(vi.getTimerCount()).toBe(0);
  });
});

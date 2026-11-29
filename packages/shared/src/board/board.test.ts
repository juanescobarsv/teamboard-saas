import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "../errors.js";
import {
  BoardEventSchema,
  SyncEngine,
  ROLLBACK_MESSAGES,
  applyEvent,
  applyEvents,
  compareTasks,
  emptyBoard,
  keyBetween,
  keysBetween,
  type BoardEvent,
  type BoardState,
  type RollbackNotification,
} from "./index.js";

/** Small seeded PRNG (mulberry32) so property loops are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const base = { actorId: "u1", at: "2026-01-01T00:00:00.000Z" };

/** Random contiguous log of valid events. */
function randomLog(seed: number, n: number): BoardEvent[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)] as T;
  const cols = ["c1", "c2", "c3"];
  const ids: string[] = [];
  const positions: string[] = [];
  const log: BoardEvent[] = [];
  for (let seq = 1; seq <= n; seq++) {
    const roll = r();
    const mutationId = `m${seq}`;
    if (ids.length === 0 || roll < 0.3) {
      const taskId = `t${ids.length}`;
      const position = keyBetween(positions.at(-1) ?? null, null);
      positions.push(position);
      ids.push(taskId);
      log.push({
        ...base,
        seq,
        mutationId,
        type: "task.created",
        payload: { taskId, number: ids.length, title: `T${seq}`, columnId: pick(cols), position },
      });
    } else if (roll < 0.6) {
      log.push({
        ...base,
        seq,
        mutationId,
        type: "task.updated",
        payload: { taskId: pick(ids), version: seq, title: `U${seq}` },
      });
    } else if (roll < 0.95) {
      log.push({
        ...base,
        seq,
        mutationId,
        type: "task.moved",
        payload: { taskId: pick(ids), toColumnId: pick(cols), position: `a${seq}`, version: seq },
      });
    } else {
      log.push({ ...base, seq, mutationId, type: "board.renamed", payload: { name: `B${seq}` } });
    }
  }
  return log;
}

function bytesCompare(x: string, y: string): number {
  const a = new TextEncoder().encode(x);
  const b = new TextEncoder().encode(y);
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const d = (a[i] as number) - (b[i] as number);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

function fold(events: BoardEvent[], from: BoardState = emptyBoard()): BoardState {
  return applyEvents(from, events).state;
}

describe("BoardEventSchema", () => {
  it("parses every event type, including the seeded payload shapes", () => {
    const parsed = [
      {
        ...base,
        seq: 1,
        mutationId: "seed-mutation-0-1",
        type: "task.created",
        payload: { taskId: "t", number: 1, title: "x", columnId: "c", position: "a0" },
      },
      {
        ...base,
        seq: 2,
        mutationId: null,
        type: "task.moved",
        payload: { taskId: "t", toColumnId: "c2", position: "a1", version: 2 },
      },
      {
        ...base,
        seq: 3,
        mutationId: "m",
        type: "task.updated",
        payload: { taskId: "t", version: 3, priority: "high", dueDate: null },
      },
      { ...base, seq: 4, mutationId: "m", type: "board.renamed", payload: { name: "N" } },
    ].map((e) => BoardEventSchema.safeParse(e));
    expect(parsed.every((p) => p.success)).toBe(true);
  });

  it("rejects unknown types, bad seq and missing fields", () => {
    expect(
      BoardEventSchema.safeParse({ ...base, seq: 1, mutationId: "m", type: "x", payload: {} })
        .success,
    ).toBe(false);
    expect(
      BoardEventSchema.safeParse({
        ...base,
        seq: 0,
        mutationId: "m",
        type: "board.renamed",
        payload: { name: "n" },
      }).success,
    ).toBe(false);
    expect(
      BoardEventSchema.safeParse({ seq: 1, type: "board.renamed", payload: { name: "n" } }).success,
    ).toBe(false);
  });
});

describe("applyEvent", () => {
  it("applies each event type", () => {
    const log = randomLog(1, 60);
    const s = fold(log);
    expect(s.seq).toBe(60);
    expect(Object.keys(s.tasks).length).toBeGreaterThan(0);
  });

  it("is pure: input state is not mutated", () => {
    const [e1, e2] = randomLog(2, 2) as [BoardEvent, BoardEvent];
    const s1 = applyEvent(emptyBoard(), e1).state;
    const snapshot = JSON.stringify(s1);
    applyEvent(s1, e2);
    expect(JSON.stringify(s1)).toBe(snapshot);
  });

  it("treats seq at or below current as a no-op", () => {
    const log = randomLog(3, 5);
    const s = fold(log);
    const r = applyEvent(s, log[2] as BoardEvent);
    expect(r.outcome).toBe("duplicate");
    expect(r.state).toBe(s);
  });

  it("detects a gap and does not apply", () => {
    const log = randomLog(4, 5);
    const s = fold(log.slice(0, 2));
    const r = applyEvent(s, log[3] as BoardEvent);
    expect(r.outcome).toBe("gap");
    expect(r.state).toBe(s);
    expect(applyEvents(s, log.slice(3))).toEqual({ state: s, gapAt: 4 });
  });

  it("ignores updates and moves for unknown tasks but advances seq", () => {
    const s0 = emptyBoard();
    const u = applyEvent(s0, {
      ...base,
      seq: 1,
      mutationId: null,
      type: "task.updated",
      payload: { taskId: "ghost", version: 2, title: "x" },
    }).state;
    const m = applyEvent(u, {
      ...base,
      seq: 2,
      mutationId: null,
      type: "task.moved",
      payload: { taskId: "ghost", toColumnId: "c", position: "a", version: 3 },
    }).state;
    expect(m).toEqual({ seq: 2, name: "", tasks: {} });
  });

  it("applies every optional update field", () => {
    const created = applyEvent(emptyBoard(), {
      ...base,
      seq: 1,
      mutationId: "m1",
      type: "task.created",
      payload: {
        taskId: "t",
        number: 1,
        title: "x",
        columnId: "c",
        position: "a0",
        description: "d",
        priority: "low",
      },
    }).state;
    const s = applyEvent(created, {
      ...base,
      seq: 2,
      mutationId: "m2",
      type: "task.updated",
      payload: {
        taskId: "t",
        version: 2,
        title: "y",
        description: null,
        assigneeId: "u9",
        priority: "urgent",
        dueDate: "2026-02-01",
      },
    }).state;
    expect(s.tasks.t).toMatchObject({
      title: "y",
      description: null,
      assigneeId: "u9",
      priority: "urgent",
      dueDate: "2026-02-01",
      version: 2,
    });
  });

  it("property: replaying any prefix, or duplicating events, yields the same state", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const log = randomLog(seed, 30 + (seed % 25));
      const full = fold(log);
      const r = rng(seed * 7919);
      const k = Math.floor(r() * log.length);
      // a prefix, then the whole log again
      expect(fold(log, fold(log.slice(0, k)))).toEqual(full);
      // every event duplicated, in place
      expect(fold(log.flatMap((e) => [e, e]))).toEqual(full);
      // random duplicates of earlier events interleaved
      const noisy = log.flatMap((e, i) =>
        r() < 0.4 ? [e, log[Math.floor(r() * (i + 1))] as BoardEvent] : [e],
      );
      expect(fold(noisy)).toEqual(full);
      // folding twice is a fixed point
      expect(fold(log, full)).toEqual(full);
    }
  });
});

describe("keyBetween", () => {
  it("keeps strict bytewise order with no equal keys over 1,000 random insertions", () => {
    for (const seed of [1, 2, 3]) {
      const r = rng(seed);
      const keys: string[] = [];
      for (let i = 0; i < 1000; i++) {
        const idx = Math.floor(r() * (keys.length + 1));
        keys.splice(idx, 0, keyBetween(keys[idx - 1] ?? null, keys[idx] ?? null));
      }
      expect(new Set(keys).size).toBe(1000);
      for (let i = 1; i < keys.length; i++) {
        expect(bytesCompare(keys[i - 1] as string, keys[i] as string)).toBeLessThan(0);
      }
    }
  });

  it("handles open ends and batches", () => {
    const a = keyBetween(null, null);
    expect(keyBetween(a, null) > a).toBe(true);
    expect(keyBetween(null, a) < a).toBe(true);
    const many = keysBetween(null, null, 20);
    expect(many).toHaveLength(20);
    expect([...many].sort()).toEqual(many);
  });

  it("compareTasks orders by position then id", () => {
    expect(compareTasks({ position: "a", id: "1" }, { position: "b", id: "0" })).toBe(-1);
    expect(compareTasks({ position: "b", id: "0" }, { position: "a", id: "1" })).toBe(1);
    expect(compareTasks({ position: "a", id: "1" }, { position: "a", id: "2" })).toBe(-1);
    expect(compareTasks({ position: "a", id: "2" }, { position: "a", id: "1" })).toBe(1);
    expect(compareTasks({ position: "a", id: "1" }, { position: "a", id: "1" })).toBe(0);
  });
});

describe("SyncEngine", () => {
  const created = (seq: number, mutationId: string | null, taskId = "srv1"): BoardEvent => ({
    ...base,
    seq,
    mutationId,
    type: "task.created",
    payload: { taskId, number: seq, title: "Hello", columnId: "c1", position: "a0" },
  });

  function engineWithTask(): SyncEngine {
    const e = new SyncEngine();
    e.receive(created(1, null, "t1"));
    return e;
  }

  it("dispatch updates the view synchronously and notifies", () => {
    const e = engineWithTask();
    let calls = 0;
    e.subscribe(() => calls++);
    const view = e.dispatch({
      mutationId: "m1",
      op: { kind: "move", taskId: "t1", toColumnId: "c2", position: "b" },
    });
    expect(view.tasks[0]).toMatchObject({ columnId: "c2", position: "b", pending: true });
    expect(e.getConfirmed().tasks.t1?.columnId).toBe("c1");
    expect(e.getView()).toBe(view);
    expect(calls).toBe(1);
  });

  it("rejects a duplicate mutationId", () => {
    const e = engineWithTask();
    const m = { mutationId: "m1", op: { kind: "rename", name: "X" } } as const;
    e.dispatch(m);
    expect(() => e.dispatch(m)).toThrow(/duplicate/);
  });

  it("a server event with a pending mutationId removes that entry", () => {
    const e = engineWithTask();
    e.dispatch({ mutationId: "m1", op: { kind: "update", taskId: "t1", patch: { title: "New" } } });
    e.dispatch({ mutationId: "m2", op: { kind: "rename", name: "Board" } });
    expect(e.pending.map((m) => m.mutationId)).toEqual(["m1", "m2"]);
    e.receive({
      ...base,
      seq: 2,
      mutationId: "m1",
      type: "task.updated",
      payload: { taskId: "t1", version: 2, title: "New" },
    });
    expect(e.pending.map((m) => m.mutationId)).toEqual(["m2"]);
    expect(e.getView().tasks[0]).toMatchObject({ title: "New", pending: false });
    expect(e.getView().name).toBe("Board");
  });

  it("removes a pending entry even when the event was a duplicate", () => {
    const e = engineWithTask();
    e.dispatch({ mutationId: "m1", op: { kind: "rename", name: "B" } });
    const dup: BoardEvent = {
      ...base,
      seq: 1,
      mutationId: "m1",
      type: "board.renamed",
      payload: { name: "B" },
    };
    expect(e.receive(dup)).toBe("duplicate");
    expect(e.pending).toHaveLength(0);
  });

  it.each(ERROR_CODES.map((c) => [c] as const))(
    "reject(%s) removes the entry and emits rollback",
    (code) => {
      const e = engineWithTask();
      const notes: RollbackNotification[] = [];
      const off = e.onRollback((n) => notes.push(n));
      e.dispatch({
        mutationId: "m1",
        op: { kind: "move", taskId: "t1", toColumnId: "c2", position: "b" },
      });
      const note = e.reject("m1", code);
      expect(note).toEqual(notes[0]);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toMatchObject({ mutationId: "m1", code, message: ROLLBACK_MESSAGES[code] });
      expect(notes[0]?.message.length).toBeGreaterThan(0);
      expect(e.pending).toHaveLength(0);
      expect(e.getView().tasks[0]).toMatchObject({ columnId: "c1", pending: false });
      off();
      e.dispatch({ mutationId: "m2", op: { kind: "rename", name: "n" } });
      e.reject("m2", code);
      expect(notes).toHaveLength(1);
    },
  );

  it("reject of an unknown mutation is a no-op", () => {
    const e = engineWithTask();
    expect(e.reject("nope", "stale")).toBeNull();
  });

  it("rebases pending over confirmed when remote events arrive", () => {
    const e = engineWithTask();
    e.dispatch({
      mutationId: "m1",
      op: { kind: "update", taskId: "t1", patch: { title: "Mine", priority: "high" } },
    });
    e.receive({
      ...base,
      seq: 2,
      mutationId: "other",
      type: "task.moved",
      payload: { taskId: "t1", toColumnId: "c3", position: "z", version: 2 },
    });
    expect(e.getView().tasks[0]).toMatchObject({
      title: "Mine",
      priority: "high",
      columnId: "c3",
      position: "z",
    });
  });

  it("pending ops on tasks that vanish or never existed are skipped", () => {
    const e = new SyncEngine();
    e.dispatch({
      mutationId: "m1",
      op: { kind: "update", taskId: "ghost", patch: { title: "x" } },
    });
    e.dispatch({
      mutationId: "m2",
      op: { kind: "move", taskId: "ghost", toColumnId: "c", position: "a" },
    });
    expect(e.getView().tasks).toEqual([]);
  });

  it("a locally created task keeps its mutation ID as a stable key after confirmation", () => {
    const e = new SyncEngine();
    e.dispatch({
      mutationId: "mut-1",
      op: {
        kind: "create",
        columnId: "c1",
        position: "a0",
        title: "Hello",
        priority: "low",
        dueDate: "2026-03-01",
      },
    });
    e.dispatch({
      mutationId: "mut-2",
      op: { kind: "update", taskId: "mut-1", patch: { title: "Hello 2" } },
    });
    const before = e.getView().tasks[0];
    expect(before).toMatchObject({
      id: "mut-1",
      key: "mut-1",
      pending: true,
      priority: "low",
      number: 0,
    });

    e.receive(created(1, "mut-1", "srv-9"));
    const mid = e.getView().tasks;
    expect(mid).toHaveLength(1);
    expect(mid[0]).toMatchObject({ id: "srv-9", key: "mut-1", title: "Hello 2", pending: true });

    e.receive({
      ...base,
      seq: 2,
      mutationId: "mut-2",
      type: "task.updated",
      payload: { taskId: "srv-9", version: 2, title: "Hello 2" },
    });
    expect(e.getView().tasks[0]).toMatchObject({
      id: "srv-9",
      key: "mut-1",
      title: "Hello 2",
      pending: false,
    });
  });

  it("a gap sets needsCatchUp; catchUp heals it and tolerates unordered input", () => {
    const e = new SyncEngine();
    const log = randomLog(11, 8);
    e.receive(log[0] as BoardEvent);
    expect(e.receive(log[3] as BoardEvent)).toBe("gap");
    expect(e.needsCatchUp).toBe(true);
    expect(e.seq).toBe(1);
    e.catchUp([log[3], log[1], log[2], log[0]] as BoardEvent[]);
    expect(e.needsCatchUp).toBe(false);
    expect(e.seq).toBe(4);
    e.catchUp([log[7]] as BoardEvent[]);
    expect(e.needsCatchUp).toBe(true);
    expect(e.getConfirmed()).toEqual(fold(log.slice(0, 4)));
  });

  it("resetTo replaces confirmed state, clears the gap flag and keeps pending", () => {
    const e = new SyncEngine();
    e.receive(created(5, null));
    expect(e.needsCatchUp).toBe(true);
    e.dispatch({ mutationId: "m1", op: { kind: "rename", name: "Mine" } });
    const snap = fold(randomLog(5, 10));
    e.resetTo(snap);
    expect(e.needsCatchUp).toBe(false);
    expect(e.seq).toBe(10);
    expect(e.getView().name).toBe("Mine");
    expect(e.pending).toHaveLength(1);
  });

  it("property: two engines receiving the same log in different shapes converge", () => {
    for (let seed = 1; seed <= 20; seed++) {
      const log = randomLog(seed, 40);
      const r = rng(seed);
      const a = new SyncEngine();
      log.forEach((ev) => a.receive(ev));
      const b = new SyncEngine();
      b.catchUp([...log].sort(() => r() - 0.5));
      b.catchUp(log);
      expect(b.getView()).toEqual(a.getView());
    }
  });
});

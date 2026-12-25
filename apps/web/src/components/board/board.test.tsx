import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { can } from "@teamboard/shared/permissions";
import type { BoardEvent } from "@teamboard/shared/board";
import { fail } from "@teamboard/shared/errors";

const nav = vi.hoisted(() => ({ replace: vi.fn() }));
const toast = vi.hoisted(() => ({ show: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, refresh: vi.fn() }),
}));
vi.mock("@/app/_actions/tasks", () => ({
  createTask: vi.fn(),
  updateTask: vi.fn(),
  moveTask: vi.fn(),
  loadSnapshot: vi.fn(),
}));
vi.mock("@/components/ui/toast", async (orig) => ({
  ...(await orig<object>()),
  useToast: () => toast,
}));

const sync = vi.hoisted(() => ({
  opts: null as null | { engine: unknown; onAccessLost?: () => void },
  status: "live",
}));
vi.mock("./use-board-sync", () => ({
  useBoardSync: (o: { engine: unknown; onAccessLost?: () => void }) => {
    sync.opts = o;
    return sync.status;
  },
}));

import { Board } from "./board";
import { createBoardStore, snapshotToState } from "./board-store";
import { formatDue } from "./card";
import type { SnapshotData } from "./board-store";

const snapshot: SnapshotData = {
  board: { id: "b1", name: "Q4 Launch" },
  columns: [
    { id: "c1", name: "Backlog", position: "a0", isDone: false },
    { id: "c2", name: "Done", position: "a1", isDone: true },
  ],
  tasks: [
    {
      id: "t1",
      number: 7,
      title: "Write spec",
      columnId: "c1",
      position: "a0",
      version: 1,
      description: null,
      assigneeId: "u1",
      priority: "urgent",
      dueDate: "2026-12-05",
    },
    {
      id: "t2",
      number: 8,
      title: "Ship it",
      columnId: "c2",
      position: "a0",
      version: 1,
      description: null,
      assigneeId: null,
      priority: "low",
      dueDate: null,
    },
  ],
  lastSeq: 2,
};
const columns = snapshot.columns.map((c) => ({ id: c.id, name: c.name }));
const props = {
  boardId: "b1",
  columns,
  snapshot,
  role: "member" as const,
  names: { u1: "Avery Quinn" },
  activity: <div>feed</div>,
};

beforeEach(() => {
  sync.status = "live";
  sync.opts = null;
  nav.replace.mockReset();
  toast.show.mockReset();
});
afterEach(cleanup);

describe("Board", () => {
  it("server HTML contains every column and card", () => {
    const html = renderToString(<Board {...props} />);
    for (const text of [
      "Backlog",
      "Done",
      "Write spec",
      "Ship it",
      "Avery Quinn",
      "Urgent",
      "Unassigned",
      "Dec 5",
      "feed",
    ]) {
      expect(html).toContain(text);
    }
  });

  it("cards show priority label, assignee and a mono due date", () => {
    render(<Board {...props} />);
    expect(screen.getAllByTestId("task-card")).toHaveLength(2);
    expect(screen.getByTestId("card-due").className).toContain("font-mono");
    expect(screen.getAllByTestId("card-priority")[0]?.textContent).toContain("Urgent");
    expect(formatDue("2026-01-31")).toBe("Jan 31");
  });

  it("shows the connection status as icon plus label", () => {
    sync.status = "offline";
    render(<Board {...props} />);
    const s = screen.getByTestId("connection-status");
    expect(s.textContent).toBe("Offline");
    expect(s.querySelector("svg")).toBeTruthy();
  });

  it("add-task affordance follows can(task, create) for every role", () => {
    for (const role of ROLES) {
      const { unmount } = render(<Board {...props} role={role} />);
      expect(screen.queryAllByRole("button", { name: "Add task" }).length > 0, role).toBe(
        can(role, "task", "create"),
      );
      unmount();
    }
  });

  it("events from another session appear without a reload", () => {
    render(<Board {...props} />);
    const engine = sync.opts!.engine as { receive(e: BoardEvent): unknown };
    act(() => {
      engine.receive({
        seq: 3,
        type: "task.created",
        mutationId: null,
        actorId: "u2",
        createdAt: "2026-01-01T00:00:00.000Z",
        payload: {
          taskId: "t3",
          number: 9,
          title: "From elsewhere",
          columnId: "c1",
          position: "a1",
        },
      } as unknown as BoardEvent);
    });
    expect(screen.getByText("From elsewhere")).toBeTruthy();
  });

  it("access_lost redirects to /boards with a message", () => {
    render(<Board {...props} />);
    act(() => sync.opts!.onAccessLost!());
    expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" }));
    expect(nav.replace).toHaveBeenCalledWith("/boards");
  });
});

describe("board store", () => {
  const ok = (events: BoardEvent[]) =>
    Promise.resolve({ ok: true as const, data: { events, task: { id: "t1", version: 2 } } });

  it("dispatches optimistically, then confirms through the action result", async () => {
    const update = vi.fn(() =>
      ok([
        {
          seq: 3,
          type: "task.updated",
          mutationId: "m1",
          actorId: "u",
          createdAt: "x",
          payload: { taskId: "t1", version: 2, title: "Renamed" },
        } as unknown as BoardEvent,
      ]),
    );
    const store = createBoardStore({
      boardId: "b1",
      initial: snapshotToState(snapshot),
      actions: { create: vi.fn(), update, move: vi.fn() },
    });
    const p = store.dispatch({
      mutationId: "m1",
      op: { kind: "update", taskId: "t1", patch: { title: "Renamed" } },
    });
    expect(store.getView().tasks.find((t) => t.id === "t1")?.title).toBe("Renamed");
    expect(store.getView().tasks.find((t) => t.id === "t1")?.pending).toBe(true);
    await p;
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        boardId: "b1",
        taskId: "t1",
        expectedVersion: 1,
        mutationId: "m1",
      }),
    );
    expect(store.getView().tasks.find((t) => t.id === "t1")?.pending).toBe(false);
    expect(store.engine.seq).toBe(3);
  });

  it("rolls back when the action is refused", async () => {
    const move = vi.fn(() => Promise.resolve(fail("stale")));
    const store = createBoardStore({
      boardId: "b1",
      initial: snapshotToState(snapshot),
      actions: { create: vi.fn(), update: vi.fn(), move },
    });
    const notes: string[] = [];
    store.engine.onRollback((n) => notes.push(n.code));
    await store.dispatch({
      mutationId: "m2",
      op: { kind: "move", taskId: "t1", toColumnId: "c2", position: "a1" },
    });
    expect(store.getView().tasks.find((t) => t.id === "t1")?.columnId).toBe("c1");
    expect(notes).toEqual(["stale"]);
    expect(move).toHaveBeenCalledWith(
      expect.objectContaining({ toColumnId: "c2", afterId: "t2", beforeId: null }),
    );
  });

  it("a thrown action rolls back as unavailable", async () => {
    const create = vi.fn(() => Promise.reject(new Error("net")));
    const store = createBoardStore({
      boardId: "b1",
      initial: snapshotToState(snapshot),
      actions: { create, update: vi.fn(), move: vi.fn() },
    });
    const notes: string[] = [];
    store.engine.onRollback((n) => notes.push(n.code));
    await store.dispatch({
      mutationId: "m3",
      op: { kind: "create", columnId: "c1", position: "a5", title: "X" },
    });
    expect(notes).toEqual(["unavailable"]);
    expect(store.getView().tasks).toHaveLength(2);
  });
});

describe("board store ordering", () => {
  it("sends a second write to the same task only after the first settled, with the fresh version", async () => {
    const calls: number[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const update = vi.fn(async (i: Record<string, unknown>) => {
      calls.push(i.expectedVersion as number);
      if (calls.length === 1) await gate;
      return {
        ok: true as const,
        data: {
          events: [
            {
              seq: calls.length + 2,
              type: "task.updated",
              mutationId: i.mutationId,
              actorId: "u",
              at: "x",
              payload: { taskId: "t1", version: calls.length + 1, title: "x" },
            } as unknown as BoardEvent,
          ],
          task: { id: "t1", version: calls.length + 1 },
        },
      };
    });
    const store = createBoardStore({
      boardId: "b1",
      initial: snapshotToState(snapshot),
      actions: { create: vi.fn(), update, move: vi.fn() },
    });
    const p1 = store.dispatch({
      mutationId: "a",
      op: { kind: "update", taskId: "t1", patch: { title: "one" } },
    });
    const p2 = store.dispatch({
      mutationId: "b",
      op: { kind: "update", taskId: "t1", patch: { title: "two" } },
    });
    await Promise.resolve();
    expect(update).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([p1, p2]);
    expect(calls).toEqual([1, 2]);
  });
});

describe("createBoardStore", () => {
  it("never names a card that is still being created as a neighbour of a move", async () => {
    const move = vi.fn(() => Promise.resolve(fail("unavailable")));
    const actions = { create: () => new Promise<never>(() => undefined), update: vi.fn(), move };
    const store = createBoardStore({
      boardId: "b1",
      initial: snapshotToState(snapshot),
      actions: actions as never,
    });
    void store.dispatch({
      mutationId: "MUT-1",
      op: {
        kind: "create",
        columnId: "c1",
        position: "a1",
        title: "Pending",
        description: null,
        assigneeId: null,
        priority: "low",
        dueDate: null,
      },
    });
    await store.dispatch({
      mutationId: "MUT-2",
      op: { kind: "move", taskId: "t2", toColumnId: "c1", position: "a2" },
    });
    expect(move).toHaveBeenCalledWith(expect.objectContaining({ afterId: "t1", beforeId: null }));
  });
});

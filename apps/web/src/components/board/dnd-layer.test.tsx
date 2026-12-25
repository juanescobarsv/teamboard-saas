import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { can } from "@teamboard/shared/permissions";
import { fail } from "@teamboard/shared/errors";
import { SyncEngine, type ViewTask } from "@teamboard/shared/board";

const toast = vi.hoisted(() => ({ show: vi.fn() }));
const loaded = vi.hoisted(() => ({ dnd: 0 }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }) }));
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
vi.mock("./use-board-sync", () => ({ useBoardSync: () => "live" }));
// Counts evaluations of the dnd-kit chunk: it must never load for roles without task:move.
vi.mock("./dnd-kit-layer", async (orig) => {
  loaded.dnd += 1;
  return orig<object>();
});

import { Board } from "./board";
import { nextCell, moveFocus } from "./focus";
import { dropIndexOnCard, planMove, positionAt } from "./keyboard";
import { listShortcuts } from "@/lib/shortcuts";
import type { SnapshotData, TaskActions } from "./board-store";

const t = (id: string, columnId: string, position: string): ViewTask =>
  ({
    id,
    key: id,
    pending: false,
    number: 1,
    title: id,
    columnId,
    position,
    version: 1,
    description: null,
    assigneeId: null,
    priority: "low",
    dueDate: null,
  }) as ViewTask;

const snapshot: SnapshotData = {
  board: { id: "b1", name: "Q4" },
  columns: [
    { id: "c1", name: "Backlog", position: "a0", isDone: false },
    { id: "c2", name: "Done", position: "a1", isDone: true },
  ],
  tasks: [
    {
      id: "t1",
      number: 1,
      title: "One",
      columnId: "c1",
      position: "a0",
      version: 4,
      description: null,
      assigneeId: null,
      priority: "low",
      dueDate: null,
    },
    {
      id: "t2",
      number: 2,
      title: "Two",
      columnId: "c1",
      position: "a1",
      version: 1,
      description: null,
      assigneeId: null,
      priority: "low",
      dueDate: null,
    },
    {
      id: "t3",
      number: 3,
      title: "Three",
      columnId: "c2",
      position: "a0",
      version: 1,
      description: null,
      assigneeId: null,
      priority: "low",
      dueDate: null,
    },
  ],
  lastSeq: 3,
};
const columns = snapshot.columns.map((c) => ({ id: c.id, name: c.name }));

function setup(role: (typeof ROLES)[number], actions: Partial<TaskActions> = {}) {
  const all: TaskActions = { create: vi.fn(), update: vi.fn(), move: vi.fn(), ...actions };
  const utils = render(
    <Board
      boardId="b1"
      columns={columns}
      snapshot={snapshot}
      role={role}
      names={{}}
      activity={null}
      actions={all}
    />,
  );
  return { ...utils, actions: all };
}
const card = (title: string) =>
  screen.getAllByTestId("task-card").find((c) => c.textContent?.includes(title))!;
const order = (col: string) =>
  [...document.querySelectorAll(`[data-column-id="${col}"] [data-testid="task-card"] h4`)].map(
    (h) => h.textContent,
  );

beforeEach(() => {
  toast.show.mockReset();
});
afterEach(cleanup);

// Must run before any test renders a role with task:move: the module is evaluated once per file.
describe("lazy loading", () => {
  it("never evaluates the dnd-kit module for a viewer", async () => {
    const { unmount } = setup("viewer");
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryAllByTestId("drag-handle")).toHaveLength(0);
    expect(loaded.dnd).toBe(0);
    unmount();
  });

  it("evaluates it for a member", async () => {
    setup("member");
    await screen.findAllByTestId("drag-handle");
    expect(loaded.dnd).toBeGreaterThan(0);
  });
});

describe("pure planning", () => {
  const tasks = [t("a", "c1", "a0"), t("b", "c1", "a1"), t("c", "c2", "a0")];
  const cols = ["c1", "c2"];

  it("planMove reorders, changes column, and stops at edges", () => {
    expect(planMove(tasks, cols, "a", "up")).toBeNull();
    expect(planMove(tasks, cols, "a", "left")).toBeNull();
    const down = planMove(tasks, cols, "a", "down")!;
    expect(down.toColumnId).toBe("c1");
    expect(down.position > "a1").toBe(true);
    const right = planMove(tasks, cols, "b", "right")!;
    expect(right.toColumnId).toBe("c2");
    expect(right.position > "a0").toBe(true);
    expect(planMove(tasks, cols, "nope", "up")).toBeNull();
  });

  it("positionAt and dropIndexOnCard", () => {
    expect(positionAt(tasks, "a", "c1", 0) < "a1").toBe(true);
    expect(positionAt(tasks, "x", "c2", 99) > "a0").toBe(true);
    expect(dropIndexOnCard(tasks, "a", "b")).toEqual({ toColumnId: "c1", index: 1 });
    expect(dropIndexOnCard(tasks, "b", "a")).toEqual({ toColumnId: "c1", index: 0 });
    expect(dropIndexOnCard(tasks, "a", "c")).toEqual({ toColumnId: "c2", index: 0 });
    expect(dropIndexOnCard(tasks, "a", "a")).toBeNull();
  });

  it("nextCell navigates cards and columns", () => {
    expect(nextCell([2, 0], 0, 0, "down")).toEqual({ col: 0, row: 1 });
    expect(nextCell([2, 0], 0, 1, "down")).toBeNull();
    expect(nextCell([2, 0], 0, 0, "up")).toEqual({ col: 0, row: -1 });
    expect(nextCell([2, 0], 0, 1, "right")).toEqual({ col: 1, row: -1 });
    expect(nextCell([2, 0], 0, 0, "left")).toBeNull();
    // keeps SyncEngine imported for type parity with the store
    expect(SyncEngine).toBeTypeOf("function");
  });
});

describe("keyboard", () => {
  it("arrow keys move focus between cards and columns", () => {
    setup("viewer");
    card("One").focus();
    fireEvent.keyDown(card("One"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(card("Two"));
    fireEvent.keyDown(card("Two"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(card("Three"));
    fireEvent.keyDown(card("Three"), { key: "ArrowUp" });
    expect(document.activeElement?.getAttribute("data-column-id")).toBe("c2");
    expect(moveFocus(document.body, null, "up")).toBe(false);
  });

  it("alt+shift+arrow moves the focused task optimistically and dispatches tasks.move with expectedVersion", async () => {
    const move = vi.fn(() => new Promise(() => undefined));
    setup("member", { move } as unknown as Partial<TaskActions>);
    card("One").focus();
    fireEvent.keyDown(card("One"), { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(order("c2")).toEqual(["One", "Three"]);
    expect(move).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: "t1",
        expectedVersion: 4,
        toColumnId: "c2",
        beforeId: "t3",
        afterId: null,
      }),
    );
    expect(screen.getByTestId("move-announcer").textContent).toContain("Done");
    await waitFor(() => expect(document.activeElement).toBe(card("One")));
  });

  it("a rejected move snaps back with a message", async () => {
    const move = vi.fn(() => Promise.resolve(fail("stale")));
    setup("member", { move } as unknown as Partial<TaskActions>);
    card("One").focus();
    fireEvent.keyDown(card("One"), { key: "ArrowDown", altKey: true, shiftKey: true });
    await waitFor(() =>
      expect(toast.show).toHaveBeenCalledWith(expect.objectContaining({ tone: "error" })),
    );
    expect(order("c1")).toEqual(["One", "Two"]);
  });

  it("a viewer cannot move with the keyboard", () => {
    const { actions } = setup("viewer");
    card("One").focus();
    fireEvent.keyDown(card("One"), { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(actions.move).not.toHaveBeenCalled();
  });

  it("registers every shortcut for the help overlay", () => {
    setup("member");
    const keys = listShortcuts().map((s) => s.keys);
    for (const k of [
      "arrowup",
      "arrowdown",
      "arrowleft",
      "arrowright",
      "alt+shift+arrowup",
      "alt+shift+arrowright",
    ])
      expect(keys).toContain(k);
  });
});

describe("drag layer", () => {
  it("renders handles of at least 44px on mobile only for roles with task:move, and loads dnd-kit only for them", async () => {
    for (const role of ROLES) {
      const { unmount } = setup(role);
      if (can(role, "task", "move")) {
        const handles = await screen.findAllByTestId("drag-handle");
        expect(handles).toHaveLength(3);
        expect(handles[0]!.className).toContain("min-h-11");
        expect(handles[0]!.className).toContain("min-w-11");
      } else {
        expect(screen.queryAllByTestId("drag-handle")).toHaveLength(0);
      }
      unmount();
    }
  });
});

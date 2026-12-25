import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { can } from "@teamboard/shared/permissions";
import { ROLLBACK_MESSAGES, type BoardEvent } from "@teamboard/shared/board";
import { fail, type ErrorCode } from "@teamboard/shared/errors";

const toast = vi.hoisted(() => ({ show: vi.fn() }));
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
const sync = vi.hoisted(() => ({ engine: null as unknown }));
vi.mock("./use-board-sync", () => ({
  useBoardSync: (o: { engine: unknown }) => {
    sync.engine = o.engine;
    return "live";
  },
}));

import { Board } from "./board";
import { diffPatch, taskFormSchema } from "./task-dialog";
import { commandsFor } from "@/lib/commands";
import { listShortcuts } from "@/lib/shortcuts";
import type { SnapshotData, TaskActions } from "./board-store";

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
      version: 3,
      description: null,
      assigneeId: "u1",
      priority: "urgent",
      dueDate: "2026-12-05",
    },
  ],
  lastSeq: 2,
};
const columns = snapshot.columns.map((c) => ({ id: c.id, name: c.name }));

const created = (mutationId: string): BoardEvent =>
  ({
    seq: 3,
    type: "task.created",
    mutationId,
    actorId: "u1",
    at: "2026-01-01T00:00:00.000Z",
    payload: { taskId: "t9", number: 9, title: "Fresh", columnId: "c1", position: "a1" },
  }) as unknown as BoardEvent;

function setup(
  role: (typeof ROLES)[number],
  actions: Partial<TaskActions> = {},
  loadSnapshotAction = vi.fn(),
) {
  const all: TaskActions = { create: vi.fn(), update: vi.fn(), move: vi.fn(), ...actions };
  const utils = render(
    <Board
      boardId="b1"
      columns={columns}
      snapshot={snapshot}
      role={role}
      names={{ u1: "Avery Quinn", u2: "Blake" }}
      activity={null}
      actions={all}
      loadSnapshotAction={loadSnapshotAction}
    />,
  );
  return { ...utils, actions: all, loadSnapshotAction };
}

beforeEach(() => toast.show.mockReset());
afterEach(cleanup);

describe("New task", () => {
  it("button follows can(task, create) for every role", () => {
    for (const role of ROLES) {
      const { unmount } = setup(role);
      expect(screen.queryByRole("button", { name: /New task/ }) !== null, role).toBe(
        can(role, "task", "create"),
      );
      unmount();
    }
  });

  it("c opens the dialog for creators and explains itself to viewers", () => {
    const { unmount } = setup("member");
    fireEvent.keyDown(document.body, { key: "c" });
    expect(screen.getByRole("dialog", { name: "New task" })).toBeTruthy();
    unmount();
    const viewer = setup("viewer");
    fireEvent.keyDown(document.body, { key: "c" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(toast.show).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Viewers cannot create tasks" }),
    );
    viewer.unmount();
  });

  it("registers Create task on the command bus and c in the shortcut list", () => {
    setup("member");
    expect(commandsFor("member").map((c) => c.title)).toContain("Create task");
    expect(commandsFor("viewer").map((c) => c.title)).not.toContain("Create task");
    expect(listShortcuts()).toContainEqual({ keys: "c", description: "Create task" });
  });

  it("validates with the schema and shows the error", () => {
    setup("member");
    fireEvent.click(screen.getByRole("button", { name: /New task/ }));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    expect(screen.getByText("Title is required")).toBeTruthy();
    expect(
      taskFormSchema.safeParse({
        title: "x",
        description: "",
        assigneeId: "",
        priority: "nope",
        dueDate: "",
      }).success,
    ).toBe(false);
  });

  it("paints the card before the action resolves", async () => {
    let resolve!: (v: unknown) => void;
    const create = vi.fn(() => new Promise((r) => (resolve = r)));
    const { actions } = setup("member", { create: create as unknown as TaskActions["create"] });
    fireEvent.click(screen.getByRole("button", { name: /New task/ }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Fresh" } });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "high" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    // The action is still pending, yet the card is on the board.
    expect(screen.getByText("Fresh")).toBeTruthy();
    expect(
      screen
        .getAllByTestId("task-card")
        .find((c) => c.textContent?.includes("Fresh"))
        ?.getAttribute("aria-busy"),
    ).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
    const mutationId = (actions.create as ReturnType<typeof vi.fn>).mock.calls[0]![0]
      .mutationId as string;
    expect(actions.create).toHaveBeenCalledWith(
      expect.objectContaining({ boardId: "b1", columnId: "c1", title: "Fresh", priority: "high" }),
    );
    await act(async () =>
      resolve({
        ok: true,
        data: { events: [created(mutationId)], task: { id: "t9", version: 1 } },
      }),
    );
    await waitFor(() =>
      expect(
        screen.getAllByTestId("task-card").every((c) => c.getAttribute("aria-busy") === null),
      ).toBe(true),
    );
  });
});

describe("rejections", () => {
  const CODES: ErrorCode[] = [
    "stale",
    "forbidden",
    "limit_reached",
    "invalid_input",
    "unavailable",
  ];

  it.each(CODES)("%s rolls the card back with its own message", async (code) => {
    const create = vi.fn(() => Promise.resolve(fail(code)));
    const { loadSnapshotAction } = setup("member", { create } as unknown as Partial<TaskActions>);
    loadSnapshotAction.mockResolvedValue({ ok: true, data: snapshot });
    fireEvent.click(screen.getByRole("button", { name: /New task/ }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Doomed" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    expect(screen.getByText("Doomed")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Doomed")).toBeNull());
    expect(toast.show).toHaveBeenCalledWith({ title: ROLLBACK_MESSAGES[code], tone: "error" });
    await waitFor(() => expect(loadSnapshotAction).toHaveBeenCalledTimes(code === "stale" ? 1 : 0));
  });

  it("every code in the table has a distinct message", () => {
    expect(new Set(CODES.map((c) => ROLLBACK_MESSAGES[c])).size).toBe(CODES.length);
  });
});

describe("edit", () => {
  it("opens on click and on Enter, sends only changed fields with expectedVersion, Esc returns focus", async () => {
    const update = vi.fn(() => Promise.resolve(fail("stale")));
    setup("member", { update } as unknown as Partial<TaskActions>);
    const card = screen.getByTestId("task-card");
    card.focus();
    fireEvent.keyDown(card, { key: "Enter" });
    const dialog = screen.getByRole("dialog", { name: "Edit task" });
    expect((within(dialog).getByLabelText("Title") as HTMLInputElement).value).toBe("Write spec");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(card);

    fireEvent.click(card);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Write the spec" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(screen.getByText("Write the spec")).toBeTruthy();
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        boardId: "b1",
        mutationId: expect.any(String),
        taskId: "t1",
        expectedVersion: 3,
        title: "Write the spec",
      }),
    );
    await waitFor(() => expect(screen.getByText("Write spec")).toBeTruthy());
  });

  it("keeps another user's edit that arrives while the dialog is open", async () => {
    const update = vi.fn(() => Promise.resolve(fail("unavailable")));
    setup("member", { update } as unknown as Partial<TaskActions>);
    fireEvent.click(screen.getByTestId("task-card"));
    act(() => {
      (sync.engine as { receive(e: BoardEvent): unknown }).receive({
        seq: 3,
        type: "task.updated",
        mutationId: null,
        actorId: "u2",
        at: "2026-01-01T00:00:00.000Z",
        payload: { taskId: "t1", version: 4, title: "Their title", description: "Their text" },
      });
    });
    fireEvent.change(screen.getByLabelText("Priority"), { target: { value: "low" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        boardId: "b1",
        mutationId: expect.any(String),
        taskId: "t1",
        expectedVersion: 4,
        priority: "low",
      }),
    );
  });

  it("a viewer's cards do not open", () => {
    setup("viewer");
    fireEvent.click(screen.getByTestId("task-card"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("diffPatch lists only changed fields", () => {
    const base = {
      title: "a",
      description: "",
      assigneeId: "u1",
      priority: "low" as const,
      dueDate: "",
    };
    expect(diffPatch(base, base)).toEqual({});
    expect(
      diffPatch(base, { ...base, assigneeId: "", dueDate: "2026-01-02", description: "d" }),
    ).toEqual({ assigneeId: null, dueDate: "2026-01-02", description: "d" });
  });
});

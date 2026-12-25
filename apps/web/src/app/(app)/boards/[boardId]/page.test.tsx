import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fail, ok } from "@teamboard/shared/errors";

const state = vi.hoisted(() => ({ ctx: null as unknown, snap: null as unknown }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("@/lib/env", () => ({ getEnv: () => ({ AI_PROVIDER: "replay" }) }));
vi.mock("@/server/auth/org-context", () => ({ resolveOrgContext: async () => state.ctx }));
vi.mock("@/server/endpoints/tasks", () => ({ snapshot: { run: async () => state.snap } }));
vi.mock("@/server/endpoints/audit", () => ({
  boardActivity: {
    run: async () =>
      ok({
        events: [
          {
            id: "e1",
            actorType: "user",
            actorId: "u1",
            action: "task.created",
            targetType: "task",
            targetId: "t1",
            summary: {},
            requestId: null,
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
  },
}));
vi.mock("@/server/endpoints/members", () => ({
  list: { run: async () => ok([{ userId: "u1", name: "Avery Quinn" }]) },
}));
vi.mock("@/app/_actions/tasks", () => ({
  createTask: vi.fn(),
  updateTask: vi.fn(),
  moveTask: vi.fn(),
  loadSnapshot: vi.fn(),
}));
vi.mock("@/components/ui/toast", async (orig) => ({
  ...(await orig<object>()),
  useToast: () => ({ show: vi.fn() }),
}));

import BoardPage from "./page";

const data = {
  board: { id: "b1", name: "Q4 Launch" },
  columns: [
    { id: "c1", name: "Backlog", position: "a0", isDone: false },
    { id: "c2", name: "Review", position: "a1", isDone: false },
  ],
  tasks: [
    {
      id: "t1",
      number: 1,
      title: "Plan launch",
      columnId: "c2",
      position: "a0",
      version: 1,
      description: null,
      assigneeId: "u1",
      priority: "high",
      dueDate: null,
    },
  ],
  lastSeq: 1,
};

beforeEach(() => {
  state.ctx = { organizationId: "o", userId: "u1", role: "member" };
  state.snap = ok(data);
});

describe("board page", () => {
  it("renders every column, card and the activity feed in server HTML", async () => {
    const el = await BoardPage({ params: Promise.resolve({ boardId: "b1" }) });
    const html = renderToString(el);
    for (const t of [
      "Q4 Launch",
      "Backlog",
      "Review",
      "Plan launch",
      "Avery Quinn",
      "Activity",
      "task created",
    ])
      expect(html).toContain(t);
  });

  it.each(["not_found", "forbidden"] as const)("renders the 404 page on %s", async (code) => {
    state.snap = fail(code);
    await expect(BoardPage({ params: Promise.resolve({ boardId: "x" }) })).rejects.toThrow(
      "NOT_FOUND",
    );
  });

  it("redirects a signed-out visitor", async () => {
    state.ctx = null;
    await expect(BoardPage({ params: Promise.resolve({ boardId: "b1" }) })).rejects.toThrow(
      "REDIRECT:/sign-in",
    );
  });
});

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { can } from "@teamboard/shared/permissions";
import { createBoardStore, type TaskActions } from "@/components/board/board-store";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, refresh: nav.refresh }) }));
vi.mock("@/app/_actions/ai-nl", () => ({ draftTask: vi.fn() }));
vi.mock("next/dynamic", async () => {
  const mod = await import("./nl-dialog");
  return { default: () => mod.NlDraftDialog };
});

import { commandsFor, getCommands } from "@/lib/commands";
import { AiHost, CREATE_WITH_AI_ID, WEEKLY_SUMMARY_ID } from "./ai-host";
import { NlDraftDialog, type Draft, type DraftResponse } from "./nl-dialog";
import { SafeText, isSameOriginHref } from "./safe-text";
import { readFrames, SummaryView } from "./summary-view";

beforeAll(() => {
  window.matchMedia ??= ((q: string) =>
    ({ matches: false, media: q }) as MediaQueryList) as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const columns = [
  { id: "c1", name: "Backlog" },
  { id: "c2", name: "Review" },
];
const members = [{ id: "u1", name: "Avery Quinn" }];
const draft = (over: Partial<Draft> = {}): Draft => ({
  title: "Ship pricing copy",
  description: null,
  columnId: "c2",
  assigneeId: "u1",
  priority: "high",
  dueDate: "2026-12-04",
  unresolved: [],
  fallback: false,
  ...over,
});

function makeStore() {
  const create = vi.fn<TaskActions["create"]>(async () => ({
    ok: true as const,
    data: { events: [], task: { id: "t9", version: 1 } },
  }));
  const actions: TaskActions = { create, update: vi.fn(), move: vi.fn() };
  const store = createBoardStore({
    boardId: "b1",
    initial: { seq: 0, name: "B", tasks: {} },
    actions,
  });
  return { store, create };
}

function renderDialog(
  action: (i: { boardId: string; sentence: string }) => Promise<DraftResponse>,
  provider = "replay",
) {
  const { store, create } = makeStore();
  render(
    <NlDraftDialog
      open
      onOpenChange={() => undefined}
      boardId="b1"
      store={store}
      columns={columns}
      members={members}
      provider={provider}
      curatedSentences={["Ship pricing page copy, Mia, due Friday"]}
      draftAction={action}
    />,
  );
  return { create };
}

const type = (s: string) =>
  fireEvent.change(screen.getByLabelText("Task sentence"), { target: { value: s } });

describe("NlDraftDialog", () => {
  it("counts to 500, labels replay and lists curated sentences", () => {
    renderDialog(async () => ({ ok: true, data: { status: "ok", draft: draft() } }));
    expect(screen.getByText("AI: replay")).toBeTruthy();
    expect(screen.getByText("0 / 500")).toBeTruthy();
    type("hello");
    expect(screen.getByText("5 / 500")).toBeTruthy();
    expect((screen.getByLabelText("Task sentence") as HTMLTextAreaElement).maxLength).toBe(500);
    fireEvent.click(screen.getByText("Ship pricing page copy, Mia, due Friday"));
    expect((screen.getByLabelText("Task sentence") as HTMLTextAreaElement).value).toContain("Mia");
  });

  it("hides curated sentences outside replay mode", () => {
    renderDialog(async () => ({ ok: true, data: { status: "ok", draft: draft() } }), "claude-cli");
    expect(screen.queryByText("Recorded sentences you can try")).toBeNull();
    expect(screen.getByText("AI: claude-cli")).toBeTruthy();
  });

  it("previews editable fields, lists unresolved ones, and confirms through the board store only", async () => {
    const action = vi.fn(async () => ({
      ok: true as const,
      data: {
        status: "ok" as const,
        draft: draft({ assigneeId: null, unresolved: ["assignee: Zed"] }),
      },
    }));
    const { create } = renderDialog(action);
    type("Ship pricing copy, Zed, Friday");
    fireEvent.click(screen.getByText("Draft task"));
    await screen.findByLabelText("Title");
    expect((screen.getByLabelText("Assignee") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("Column") as HTMLSelectElement).value).toBe("c2");
    expect((screen.getByLabelText("Priority") as HTMLSelectElement).value).toBe("high");
    expect((screen.getByLabelText("Due date") as HTMLInputElement).value).toBe("2026-12-04");
    expect(screen.getByText(/Could not match: assignee: Zed/)).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Edited title" } });
    fireEvent.click(screen.getByText("Create task"));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      boardId: "b1",
      columnId: "c2",
      title: "Edited title",
      priority: "high",
    });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it("shows the fallback note for a plain draft", async () => {
    renderDialog(async () => ({
      ok: true,
      data: { status: "fallback", draft: draft({ fallback: true }) },
    }));
    type("x");
    fireEvent.click(screen.getByText("Draft task"));
    await screen.findByText(/could not be used/);
  });

  it("designs replay_miss with the curated sentences and an editable plain draft", async () => {
    renderDialog(async () => ({
      ok: true,
      data: {
        status: "replay_miss",
        draft: draft({ fallback: true }),
        curatedSentences: ["Fix the flaky checkout test"],
      },
    }));
    type("something unknown");
    fireEvent.click(screen.getByText("Draft task"));
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-failure")).toBe("replay_miss");
    expect(screen.getByText("Fix the flaky checkout test")).toBeTruthy();
    expect(screen.getByLabelText("Title")).toBeTruthy();
  });

  it.each([
    [{ code: "limit_reached", message: "limit" }, "limit_reached"],
    [
      { code: "unavailable", message: "daily live AI call limit reached (app: 200)" },
      "daily_guard",
    ],
    [{ code: "rate_limited", message: "x" }, "rate_limited"],
    [{ code: "unavailable", message: "x" }, "unavailable"],
  ])("designs the %j state", async (error, failure) => {
    renderDialog(async () => ({ ok: false, error }));
    type("x");
    fireEvent.click(screen.getByText("Draft task"));
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-failure")).toBe(failure);
    if (failure === "limit_reached")
      expect(screen.getByText("Upgrade your plan").getAttribute("href")).toBe("/billing");
    expect(screen.queryByLabelText("Title")).toBeNull();
  });
});

describe("AiHost command registration", () => {
  const mount = (role: (typeof ROLES)[number]) => {
    const { store } = makeStore();
    return render(
      <AiHost
        boardId="b1"
        store={store}
        columns={columns}
        names={{ u1: "Avery" }}
        role={role}
        ai={{ provider: "replay", sentences: [] }}
      />,
    );
  };

  it("registers both commands with the ai:use permission, visible per the matrix", () => {
    const { unmount } = mount("member");
    const ids = getCommands().map((c) => c.id);
    expect(ids).toEqual(expect.arrayContaining([CREATE_WITH_AI_ID, WEEKLY_SUMMARY_ID]));
    for (const c of getCommands().filter((c) =>
      [CREATE_WITH_AI_ID, WEEKLY_SUMMARY_ID].includes(c.id),
    )) {
      expect(c.permission).toEqual(["ai", "use"]);
    }
    for (const role of ROLES) {
      const visible = commandsFor(role).map((c) => c.id);
      expect(visible.includes(CREATE_WITH_AI_ID)).toBe(can(role, "ai", "use"));
    }
    unmount();
    expect(getCommands().map((c) => c.id)).not.toContain(CREATE_WITH_AI_ID);
  });

  it("registers nothing for a viewer, and Weekly summary navigates", () => {
    const v = mount("viewer");
    expect(getCommands().map((c) => c.id)).not.toContain(WEEKLY_SUMMARY_ID);
    v.unmount();
    mount("member");
    void getCommands()
      .find((c) => c.id === WEEKLY_SUMMARY_ID)
      ?.run();
    expect(nav.push).toHaveBeenCalledWith("/boards/b1/summary");
  });

  it("offers every AI tool as a visible control, and none to a viewer", async () => {
    const v = mount("viewer");
    expect(screen.queryByRole("navigation", { name: "AI tools" })).toBeNull();
    v.unmount();
    mount("member");
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/boards/b1/summary", "/boards/b1/triage", "/boards/b1/bottlenecks"]);
    fireEvent.click(screen.getByRole("button", { name: "Create with AI" }));
    expect(await screen.findByText("Create task with AI")).toBeTruthy();
  });

  it("opens the dialog from the command", async () => {
    mount("member");
    expect(screen.queryByText("Create task with AI")).toBeNull();
    fireEvent.click(document.body);
    await import("react").then(({ act }) =>
      act(
        () =>
          void getCommands()
            .find((c) => c.id === CREATE_WITH_AI_ID)
            ?.run(),
      ),
    );
    expect(await screen.findByText("Create task with AI")).toBeTruthy();
  });
});

describe("SafeText", () => {
  it("renders an img onerror tag as literal text", () => {
    const { container } = render(<p>{SafeText({ text: 'hi <img src=x onerror="alert(1)">' })}</p>);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=");
  });
  it("drops remote markdown images", () => {
    const { container } = render(
      <p>{SafeText({ text: "![logo](https://evil.example/a.png) done" })}</p>,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).not.toContain("evil.example");
  });
  it("keeps only same-origin links", () => {
    const { container } = render(
      <p>
        {SafeText({
          text: "[js](javascript:alert(1)) [ext](https://evil.example) [proto](//evil.example) [ok](/boards/b1?task=t1)",
        })}
      </p>,
    );
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toEqual(["/boards/b1?task=t1"]);
    expect(container.textContent).toContain("js");
    expect(isSameOriginHref("/\\evil.example")).toBe(false);
    expect(isSameOriginHref("javascript:alert(1)")).toBe(false);
  });
});

const ndjson = (frames: object[], status = 200) =>
  new Response(frames.map((f) => `${JSON.stringify(f)}\n`).join(""), { status });

describe("SummaryView", () => {
  const props = {
    boardId: "b1",
    boardName: "Q4",
    taskIds: { T1: "t-one" },
    usage: { used: 3, limit: 10 },
    canGenerate: true,
  };

  it("streams counts and validated items with task links, flags and the recording label", async () => {
    const fetchImpl = vi.fn(async () =>
      ndjson([
        { type: "counts", created: 4, completed: 2, overdue: 1, truncated: true },
        {
          type: "item",
          kind: "highlight",
          text: 'Shipped <img src=x onerror="alert(1)"> ![x](https://evil.example/i.png)',
          citations: ["T1", "T9"],
        },
        { type: "item", kind: "risk", text: "[bad](javascript:alert(1)) risk", citations: [] },
        { type: "flag", reason: "citation_removed", removed: ["T99", "T98"] },
        { type: "done", recording: true, items: 2, ok: true },
      ]),
    ) as unknown as typeof fetch;
    const { container } = render(<SummaryView {...props} fetchImpl={fetchImpl} />);
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("3");
    fireEvent.click(screen.getByText("Generate summary"));
    await screen.findByText("recording");
    expect(screen.getByText("4")).toBeTruthy();
    expect(screen.getByText(/more activity than fits/)).toBeTruthy();
    expect(screen.getByText(/2 references removed/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText("T1").getAttribute("href")).toBe("/boards/b1");
    expect(screen.getByText("T9").tagName).toBe("SPAN");
    expect(container.textContent).toContain("onerror=");
    expect(JSON.parse(vi.mocked(fetchImpl).mock.calls[0]?.[1]?.body as string)).toEqual({
      boardId: "b1",
    });
    expect(nav.refresh).toHaveBeenCalled();
  });

  it("shows the upgrade prompt on limit_reached", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ ok: false, error: { code: "limit_reached", message: "x" } }, { status: 403 }),
    ) as unknown as typeof fetch;
    render(<SummaryView {...props} fetchImpl={fetchImpl} />);
    fireEvent.click(screen.getByText("Generate summary"));
    expect((await screen.findByRole("alert")).getAttribute("data-failure")).toBe("limit_reached");
    expect(screen.getByText("Upgrade your plan")).toBeTruthy();
  });

  it("shows replay_miss as a plain failure", async () => {
    const fetchImpl = vi.fn(async () =>
      Response.json({ ok: false, error: { code: "replay_miss", message: "x" } }, { status: 404 }),
    ) as unknown as typeof fetch;
    render(<SummaryView {...props} fetchImpl={fetchImpl} />);
    fireEvent.click(screen.getByText("Generate summary"));
    expect((await screen.findByRole("alert")).getAttribute("data-failure")).toBe("replay_miss");
  });

  it("disables generation when the role cannot use AI", () => {
    render(<SummaryView {...props} canGenerate={false} />);
    expect((screen.getByText("Generate summary") as HTMLButtonElement).disabled).toBe(true);
  });

  it("readFrames reassembles lines split across chunks", async () => {
    const enc = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(enc.encode('{"type":"done","recording":false,"it'));
        c.enqueue(enc.encode('ems":0,"ok":true}\nnot json\n'));
        c.close();
      },
    });
    const out = [];
    for await (const f of readFrames(body)) out.push(f);
    expect(out).toEqual([{ type: "done", recording: false, items: 0, ok: true }]);
  });
});

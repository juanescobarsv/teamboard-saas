import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentRunMeta, ToolEvidence } from "@teamboard/shared/agent";

vi.mock("@/app/_actions/ai-agent", () => ({
  triageRun: vi.fn(),
  triageApply: vi.fn(),
  bottlenecksRun: vi.fn(),
  auditDigest: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import { AuditDigestView } from "./audit-digest-view";
import { BottlenecksView } from "./bottlenecks-view";
import { TriageView } from "./triage-view";

afterEach(cleanup);

const call = (over: Partial<ToolEvidence> = {}): ToolEvidence => ({
  seq: 1,
  tool: "list_backlog_items",
  args: { boardId: "b1" },
  ok: true,
  digest: { sha256: "abcd1234abcd1234", bytes: 321, preview: '{"items":[]}' },
  ...over,
});
const meta = (over: Partial<AgentRunMeta> = {}): AgentRunMeta => ({
  runId: "run-1",
  provider: "replay",
  model: "claude-sonnet-5-5",
  usage: { inputTokens: 1000, outputTokens: 200 },
  costEstimateUsd: "0.003200",
  toolCalls: [call()],
  dropped: 1,
  ...over,
});
const suggestion = {
  taskId: "t1",
  taskNumber: 12,
  title: "Fix <b>login</b>",
  version: 4,
  proof: "signed",
  currentPriority: "low" as const,
  currentAssigneeId: null,
  priority: "urgent" as const,
  assigneeId: "u1",
  reason: "Overdue and unowned.",
};
const base = {
  boardId: "b1",
  boardName: "Platform",
  usage: { used: 3, limit: 100 },
  canGenerate: true,
};

describe("TriageView", () => {
  const props = (over: Record<string, unknown> = {}) => ({
    ...base,
    members: [{ id: "u1", name: "Casey Nguyen" }],
    canApply: true,
    run: vi.fn(async () => ({
      ok: true as const,
      data: { meta: meta(), invalid: false, suggestions: [suggestion] },
    })),
    apply: vi.fn(async () => ({ ok: true as const, data: {} })),
    ...over,
  });

  it("shows suggestions only after a run, and approving applies exactly that suggestion with its source", async () => {
    const p = props();
    render(<TriageView {...p} />);
    expect(screen.queryByText("T12")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    expect(await screen.findByText("T12")).toBeTruthy();
    expect(p.apply).not.toHaveBeenCalled();
    expect(screen.getByText("Casey Nguyen")).toBeTruthy();
    // Task text is rendered as text, never as markup.
    expect(screen.getByText("Fix <b>login</b>")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Approve suggestion for T12" }));
    await waitFor(() => expect(screen.getByText(/Applied and recorded/)).toBeTruthy());
    expect(p.apply).toHaveBeenCalledTimes(1);
    expect(p.apply).toHaveBeenCalledWith({
      boardId: "b1",
      taskId: "t1",
      version: 4,
      proof: "signed",
      priority: "urgent",
      assigneeId: "u1",
      source: { feature: "backlog_triage", provider: "replay", runId: "run-1" },
    });
    expect(
      (screen.getByRole("button", { name: "Approve suggestion for T12" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });

  it("reject changes nothing on the server", async () => {
    const p = props();
    render(<TriageView {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    fireEvent.click(await screen.findByRole("button", { name: "Reject suggestion for T12" }));
    expect(screen.getByText(/Rejected. Nothing changed/)).toBeTruthy();
    expect(p.apply).not.toHaveBeenCalled();
  });

  it("a role without task:update sees suggestions but cannot approve", async () => {
    render(<TriageView {...props({ canApply: false })} />);
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    const approve = await screen.findByRole("button", { name: "Approve suggestion for T12" });
    expect((approve as HTMLButtonElement).disabled).toBe(true);
  });

  it("reports an apply failure on the row", async () => {
    render(
      <TriageView
        {...props({
          apply: vi.fn(async () => ({
            ok: false as const,
            error: { code: "not_found", message: "x" },
          })),
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    fireEvent.click(await screen.findByRole("button", { name: "Approve suggestion for T12" }));
    expect(await screen.findByText(/Could not apply/)).toBeTruthy();
  });

  it("has loading, empty, invalid and error states", async () => {
    let release: (v: unknown) => void = () => undefined;
    const slow = vi.fn(() => new Promise((r) => (release = r)));
    const { rerender } = render(<TriageView {...props({ run: slow })} />);
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    expect(
      screen
        .getByRole("status", { name: "The agent is reading the backlog" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    release({ ok: true, data: { meta: meta(), invalid: false, suggestions: [] } });
    expect(await screen.findByText("Nothing to change")).toBeTruthy();

    rerender(
      <TriageView
        {...props({
          run: vi.fn(async () => ({
            ok: true,
            data: { meta: meta(), invalid: true, suggestions: [] },
          })),
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    expect(await screen.findByText(/did not pass validation/)).toBeTruthy();

    rerender(
      <TriageView
        {...props({
          run: vi.fn(async () => ({ ok: false, error: { code: "limit_reached", message: "x" } })),
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    expect(await screen.findByText("Monthly AI limit reached")).toBeTruthy();
  });

  it("discloses the tool calls as evidence, with run cost and removed items", async () => {
    render(<TriageView {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    const details = (await screen.findByText(/Evidence: tool calls \(1\)/)).closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText("list_backlog_items")).toBeTruthy();
    expect(screen.getByText("1200 tokens")).toBeTruthy();
    expect(screen.getByText("~$0.0032")).toBeTruthy();
    expect(screen.getByText(/1 model item removed by validation/)).toBeTruthy();
  });

  it("shows no arguments or preview when the server hid them", async () => {
    const hidden = meta({
      toolCalls: [
        call({ args: null, digest: { sha256: "abcd1234abcd1234", bytes: 9, preview: null } }),
      ],
    });
    render(
      <TriageView
        {...props({
          run: vi.fn(async () => ({
            ok: true,
            data: { meta: hidden, invalid: false, suggestions: [] },
          })),
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Suggest priorities" }));
    expect(await screen.findByText(/visible to owners and admins/)).toBeTruthy();
    expect(screen.queryByText('{"boardId":"b1"}')).toBeNull();
  });
});

describe("BottlenecksView", () => {
  it("lists findings with their evidence calls", async () => {
    const finding = {
      kind: "growing_queue" as const,
      subject: "In progress",
      summary: "The queue is growing.",
      severity: "high" as const,
      evidence: [call({ tool: "column_stats" })],
    };
    const run = vi.fn(async () => ({
      ok: true as const,
      data: { meta: meta(), invalid: false, findings: [finding] },
    }));
    render(<BottlenecksView {...base} run={run} />);
    fireEvent.click(screen.getByRole("button", { name: "Find bottlenecks" }));
    expect(await screen.findByText("Growing queue")).toBeTruthy();
    expect(screen.getByText("high severity")).toBeTruthy();
    const evidence = screen.getByText("Evidence (1)").closest("details")!;
    expect(within(evidence).getByText("column_stats")).toBeTruthy();
  });

  it("shows the empty state", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      data: { meta: meta(), invalid: false, findings: [] },
    }));
    render(<BottlenecksView {...base} run={run} />);
    fireEvent.click(screen.getByRole("button", { name: "Find bottlenecks" }));
    expect(await screen.findByText("No bottlenecks found")).toBeTruthy();
  });
});

describe("AuditDigestView", () => {
  it("shows cited event ids and how many citations were removed", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      data: {
        meta: meta(),
        invalid: false,
        removedCitations: 2,
        items: [{ kind: "risk" as const, text: "Roles changed.", citations: ["0123456789abcdef"] }],
      },
    }));
    render(<AuditDigestView run={run} />);
    fireEvent.click(screen.getByRole("button", { name: "Summarize the week" }));
    expect(await screen.findByText("Roles changed.")).toBeTruthy();
    expect(screen.getByText("01234567").getAttribute("title")).toBe("Audit event 0123456789abcdef");
    expect(screen.getByText(/2 citations removed/)).toBeTruthy();
  });

  it("shows a failure notice", async () => {
    const run = vi.fn(async () => ({
      ok: false as const,
      error: { code: "replay_miss", message: "x" },
    }));
    render(<AuditDigestView run={run} />);
    fireEvent.click(screen.getByRole("button", { name: "Summarize the week" }));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});

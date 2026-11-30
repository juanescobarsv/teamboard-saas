import { describe, expect, it } from "vitest";
import type { BoardScan, ScanTask } from "@/server/repo/mcp-reads";
import { ageDays, assigneeLoad, boardStats, columnStats, cycleTimes, isOverdue } from "./metrics";
import { ToolCallRecorder } from "./recorder";
import { UNTRUSTED_MAX_CHARS, untrusted } from "./untrusted";
import { MCP_TOOLS, MCP_TOOL_NAMES } from "@/server/endpoints/mcp";

const now = new Date("2026-11-30T12:00:00Z");
const day = (n: number) => new Date(now.getTime() - n * 86_400_000);
const task = (over: Partial<ScanTask> & { number: number }): ScanTask => ({
  title: `t${over.number}`,
  columnId: "todo",
  assigneeId: null,
  priority: "medium",
  dueDate: null,
  createdAt: day(10),
  completedAt: null,
  ...over,
});
const scan: BoardScan = {
  boardName: "B",
  columns: [
    { id: "todo", name: "Todo", isDone: false },
    { id: "done", name: "Done", isDone: true },
  ],
  tasks: [
    task({
      number: 1,
      assigneeId: "u1",
      priority: "urgent",
      dueDate: "2026-11-01",
      createdAt: day(20),
    }),
    task({ number: 2, assigneeId: "u1", createdAt: day(2) }),
    task({ number: 3, columnId: "done", completedAt: day(1), createdAt: day(5), assigneeId: "u2" }),
    task({ number: 4, columnId: "done", completedAt: day(30), createdAt: day(40) }),
  ],
  truncated: false,
};

describe("mcp metrics", () => {
  it("board stats", () => {
    expect(boardStats(scan, now)).toMatchObject({
      total: 4,
      open: 2,
      done: 2,
      overdue: 1,
      createdLast7Days: 2,
      completedLast7Days: 1,
      openByPriority: { urgent: 1, medium: 1 },
    });
  });
  it("column stats", () => {
    expect(columnStats(scan, now)).toEqual([
      { columnId: "todo", name: "Todo", isDone: false, count: 2, oldestAgeDays: 20 },
      { columnId: "done", name: "Done", isDone: true, count: 2, oldestAgeDays: 40 },
    ]);
  });
  it("age and cycle time", () => {
    expect(ageDays(scan.tasks[1]!, now)).toBe(2);
    expect(cycleTimes(scan, now)).toEqual({
      openCount: 2,
      avgOpenAgeDays: 11,
      completedCount: 2,
      avgCycleDays: 7,
    });
  });
  it("a done task is never overdue", () => {
    expect(isOverdue(scan, task({ number: 9, columnId: "done", dueDate: "2020-01-01" }), now)).toBe(
      false,
    );
  });
  it("assignee load counts open tasks only, busiest first", () => {
    expect(assigneeLoad(scan, now)).toEqual([
      { assigneeId: "u1", open: 2, overdue: 1, urgentOrHigh: 1 },
    ]);
  });
});

describe("untrusted text", () => {
  it("tags, strips control characters and truncates", () => {
    const out = untrusted(`a\u0000b\n${"x".repeat(500)}`);
    expect(out.untrusted).toBe(true);
    expect(out.text).not.toMatch(/[\u0000-\u001f]/);
    expect(out.text.length).toBe(UNTRUSTED_MAX_CHARS + 1);
  });
});

describe("untrusted text, hidden characters", () => {
  it("strips zero-width, bidi and Unicode tag characters", () => {
    const tag = String.fromCodePoint(0xe0041, 0xe0042);
    expect(untrusted(`a\u200bb\u202ec\u2066d\ufeffe${tag}f`).text).toBe("abcdef");
  });
});

describe("recorder", () => {
  it("records name, args and a result digest in order", () => {
    const r = new ToolCallRecorder();
    r.record({ tool: "board_stats", args: { boardId: "b" }, ok: true, result: { a: 1 } });
    r.record({
      tool: "x",
      args: {},
      ok: false,
      errorCode: "not_found",
      result: { code: "not_found" },
    });
    expect(r.calls().map((c) => [c.seq, c.tool, c.ok])).toEqual([
      [1, "board_stats", true],
      [2, "x", false],
    ]);
    expect(r.calls()[0]!.resultDigest).toMatchObject({ bytes: 7, preview: '{"a":1}' });
    expect(r.calls()[0]!.resultDigest.sha256).toHaveLength(16);
  });
});

describe("tool inputs", () => {
  it.each(MCP_TOOL_NAMES)("%s has no org or user field and rejects extra keys", (name) => {
    const { input } = MCP_TOOLS[name];
    const keys = Object.keys((input as unknown as { shape: object }).shape);
    expect(keys.filter((k) => /org|user|tenant/i.test(k))).toEqual([]);
    const base = name === "recent_audit_events" ? {} : { boardId: "b" };
    expect(input.safeParse(base).success).toBe(true);
    expect(input.safeParse({ ...base, organizationId: "other" }).success).toBe(false);
    expect(input.safeParse({ ...base, orgId: "other" }).success).toBe(false);
  });
});

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActivityFeed } from "./activity-feed";
import { AuditTable } from "./audit-table";
import type { AuditItem } from "./format";

afterEach(cleanup);

const item = (over: Partial<AuditItem> = {}): AuditItem => ({
  id: "e1",
  actorType: "user",
  actorId: "u1",
  action: "task.moved",
  targetType: "task",
  targetId: "abcdef1234567",
  summary: { number: 4, toColumnId: "c2" },
  requestId: "req-123",
  createdAt: "2026-03-01T10:20:30.000Z",
  ...over,
});

describe("AuditTable", () => {
  it("shows actor, action, target, change, request ID and time", () => {
    render(<AuditTable events={[item()]} names={{ u1: "Avery Stone" }} nextCursor={null} />);
    expect(screen.getByText("Avery Stone")).toBeTruthy();
    expect(screen.getByText("Task moved")).toBeTruthy();
    expect(screen.getByText("task abcdef12")).toBeTruthy();
    expect(screen.getByText("number: 4, toColumnId: c2")).toBeTruthy();
    expect(screen.getByText("req-123").className).toContain("font-mono");
    expect(screen.getByText(/Mar 01, 2026/).className).toContain("font-mono");
  });

  it("links to the next page only when there is one", () => {
    const { rerender } = render(<AuditTable events={[item()]} names={{}} nextCursor="a b" />);
    expect(screen.getByRole("link", { name: "Older events" }).getAttribute("href")).toBe(
      "/audit?cursor=a%20b",
    );
    rerender(<AuditTable events={[item()]} names={{}} nextCursor={null} />);
    expect(screen.queryByRole("link", { name: "Older events" })).toBeNull();
  });

  it("labels system actors and handles an empty log", () => {
    const { rerender } = render(
      <AuditTable
        events={[item({ actorType: "system", actorId: null })]}
        names={{}}
        nextCursor={null}
      />,
    );
    expect(screen.getByText("System")).toBeTruthy();
    rerender(<AuditTable events={[]} names={{}} nextCursor={null} />);
    expect(screen.getByText("No audit events yet")).toBeTruthy();
  });
});

describe("ActivityFeed", () => {
  it("lists events newest first as given", () => {
    render(
      <ActivityFeed
        events={[item({ id: "a", action: "task.created" }), item({ id: "b" })]}
        names={{ u1: "Avery Stone" }}
      />,
    );
    const items = screen.getAllByTestId("activity-item");
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain("Avery Stone task created");
  });

  it("renders an empty state", () => {
    render(<ActivityFeed events={[]} names={{}} />);
    expect(screen.getByText("No activity yet")).toBeTruthy();
  });
});

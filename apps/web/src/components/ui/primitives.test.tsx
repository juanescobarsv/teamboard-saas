import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  Kbd,
  Meter,
  Panel,
  Select,
  Skeleton,
  StatusBadge,
  Table,
  Textarea,
} from ".";

afterEach(cleanup);

describe("primitives", () => {
  it("Button fires, respects disabled, and has a 44px mobile touch target", () => {
    const fn = vi.fn();
    render(<Button onClick={fn}>Go</Button>);
    const b = screen.getByRole("button", { name: "Go" });
    expect(b.className).toContain("min-h-11");
    expect(b).toHaveAttribute("type", "button");
    fireEvent.click(b);
    expect(fn).toHaveBeenCalledTimes(1);
    cleanup();
    render(
      <Button disabled onClick={fn}>
        Go
      </Button>,
    );
    fireEvent.click(screen.getByRole("button"));
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("IconButton requires an accessible label and is a 44px target", () => {
    render(<IconButton label="Close" icon="close" />);
    const b = screen.getByRole("button", { name: "Close" });
    expect(b.className).toContain("min-w-11");
    expect(b.querySelector("svg")).not.toBeNull();
  });

  it("fields associate label, hint and error", () => {
    render(
      <>
        <Input label="Name" hint="Visible to all" error="Required" />
        <Textarea label="Notes" />
        <Select label="Role" options={[{ value: "a", label: "Admin" }]} />
      </>,
    );
    const input = screen.getByLabelText("Name");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Visible to all Required");
    expect(screen.getByLabelText("Notes").tagName).toBe("TEXTAREA");
    expect(screen.getByLabelText("Role").tagName).toBe("SELECT");
  });

  it("Panel header is 36px and Table rows are 34px with mono numerals", () => {
    render(
      <>
        <Panel title="Members">body</Panel>
        <Table
          caption="People"
          columns={[
            { key: "n", header: "Name" },
            { key: "c", header: "Count", numeric: true },
          ]}
          rows={[{ n: "Ana", c: 3 }]}
        />
      </>,
    );
    expect(screen.getByText("Members").parentElement?.className).toContain("h-9");
    expect(screen.getByText("Ana").closest("tr")?.className).toContain("h-[34px]");
    expect(screen.getByText("3").className).toContain("font-mono");
  });

  it("StatusBadge always renders icon plus label", () => {
    render(<StatusBadge status="critical">Failed</StatusBadge>);
    const el = screen.getByText("Failed").closest("[data-status]")!;
    expect(el).toHaveAttribute("data-status", "critical");
    expect(el.querySelector("svg")).not.toBeNull();
    expect(screen.getByText("Failed").className).toContain("text-text");
    expect(el.querySelector("svg")?.getAttribute("class")).toContain("text-critical");
  });

  it("Table uses rowKey when given", () => {
    render(
      <Table
        caption="t"
        columns={[{ key: "id", header: "Id" }]}
        rows={[{ id: "a" }, { id: "b" }]}
        rowKey={(r) => String(r.id)}
      />,
    );
    expect(screen.getAllByRole("row")).toHaveLength(3);
  });

  it("Badge and Kbd render", () => {
    render(
      <>
        <Badge>Synthetic data</Badge>
        <Kbd>K</Kbd>
      </>,
    );
    expect(screen.getByText("K").tagName).toBe("KBD");
    expect(screen.getByText("Synthetic data")).toBeInTheDocument();
  });

  it("Meter exposes meter semantics, clamps, and is mono", () => {
    render(<Meter label="AI actions" value={12} max={10} />);
    const m = screen.getByRole("meter", { name: "AI actions" });
    expect(m).toHaveAttribute("aria-valuenow", "10");
    expect(m).toHaveAttribute("aria-valuemax", "10");
    expect(screen.getByText("10 / 10").className).toContain("font-mono");
  });

  it("Skeleton is hidden from AT; EmptyState and ErrorState give actions", () => {
    const retry = vi.fn();
    render(
      <>
        <Skeleton data-testid="sk" />
        <EmptyState title="No boards" description="Create one" action={<Button>New</Button>} />
        <ErrorState title="Failed" description="Try again" onRetry={retry} />
      </>,
    );
    expect(screen.getByTestId("sk")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("No boards")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Failed");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalled();
  });
});

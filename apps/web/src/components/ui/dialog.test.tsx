import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Button } from "./button";
import { Dialog } from "./dialog";

afterEach(cleanup);

function Harness({ onOpenChange }: { onOpenChange?: (o: boolean) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Open</Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          onOpenChange?.(o);
        }}
        title="Rename board"
        description="Pick a new name"
      >
        <input aria-label="Name" />
        <Button>Save</Button>
      </Dialog>
    </>
  );
}

function openDialog() {
  const trigger = screen.getByRole("button", { name: "Open" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe("Dialog", () => {
  it("renders an accessible modal and moves focus inside", () => {
    render(<Harness />);
    expect(screen.queryByRole("dialog")).toBeNull();
    openDialog();
    const dlg = screen.getByRole("dialog", { name: "Rename board" });
    expect(dlg).toHaveAttribute("aria-modal", "true");
    expect(dlg).toHaveAccessibleDescription("Pick a new name");
    expect(dlg.contains(document.activeElement)).toBe(true);
  });

  it("traps focus: Tab on the last element wraps to the first, Shift+Tab the reverse", () => {
    render(<Harness />);
    openDialog();
    const dlg = screen.getByRole("dialog");
    const focusables = Array.from(dlg.querySelectorAll<HTMLElement>("button, input"));
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(first).toHaveFocus();
    first.focus();
    fireEvent.keyDown(first, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  it("pulls focus back in when it escapes the dialog", () => {
    render(<Harness />);
    const trigger = openDialog();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Tab" });
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  it("closes on Escape and returns focus to the trigger", () => {
    const seen: boolean[] = [];
    render(<Harness onOpenChange={(o) => seen.push(o)} />);
    const trigger = openDialog();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(seen).toEqual([false]);
    expect(trigger).toHaveFocus();
  });

  it("closes on backdrop click but not on content click", () => {
    render(<Harness />);
    openDialog();
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("dialog-backdrop"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

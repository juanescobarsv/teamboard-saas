import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listShortcuts, registerShortcut, useShortcut } from "./shortcuts";

function press(target: Element | Document, key: string, init: KeyboardEventInit = {}) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
  );
}

function Probe({
  keys,
  fn,
  allowInInputs,
}: {
  keys: string;
  fn: () => void;
  allowInInputs?: boolean;
}) {
  useShortcut(keys, fn, { allowInInputs });
  return null;
}

afterEach(() => {
  cleanup(); // no vitest globals, so Testing Library does not auto-clean
});

describe("shortcuts", () => {
  it("fires on a matching key and stops after unmount", () => {
    const fn = vi.fn();
    const { unmount } = render(<Probe keys="?" fn={fn} />);
    press(document.body, "?", { shiftKey: true });
    expect(fn).toHaveBeenCalledTimes(1);
    unmount();
    press(document.body, "?");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("supports mod combos for ctrl and meta, and rejects missing modifiers", () => {
    const fn = vi.fn();
    render(<Probe keys="mod+k" fn={fn} />);
    press(document.body, "k");
    expect(fn).not.toHaveBeenCalled();
    press(document.body, "k", { ctrlKey: true });
    press(document.body, "k", { metaKey: true });
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("ignores inputs, textareas, selects and contenteditable", () => {
    const fn = vi.fn();
    render(
      <div>
        <Probe keys="c" fn={fn} />
        <input data-testid="i" />
        <textarea data-testid="t" />
        <select data-testid="s" />
        <div data-testid="ce" contentEditable="true" suppressContentEditableWarning />
      </div>,
    );
    for (const id of ["i", "t", "s"]) press(document.querySelector(`[data-testid=${id}]`)!, "c");
    const ce = document.querySelector("[data-testid=ce]") as HTMLElement;
    Object.defineProperty(ce, "isContentEditable", { value: true }); // jsdom does not compute it
    press(ce, "c");
    expect(fn).not.toHaveBeenCalled();
    press(document.body, "c");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("allowInInputs opts in", () => {
    const fn = vi.fn();
    render(
      <div>
        <Probe keys="mod+k" fn={fn} allowInInputs />
        <input data-testid="i" />
      </div>,
    );
    press(document.querySelector("input")!, "k", { ctrlKey: true });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("ignores everything while a modal dialog is open", () => {
    const fn = vi.fn();
    render(
      <div>
        <Probe keys="c" fn={fn} />
        <div role="dialog" aria-modal="true" />
      </div>,
    );
    press(document.body, "c");
    expect(fn).not.toHaveBeenCalled();
    document.querySelector("[role=dialog]")!.remove();
    press(document.body, "c");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("handles two-key sequences and lists described shortcuts", () => {
    const fn = vi.fn();
    const off = registerShortcut({ keys: "g b", description: "Go to boards", run: fn });
    press(document.body, "b");
    expect(fn).not.toHaveBeenCalled();
    press(document.body, "g");
    press(document.body, "b");
    expect(fn).toHaveBeenCalledTimes(1);
    expect(listShortcuts()).toContainEqual({ keys: "g b", description: "Go to boards" });
    off();
    expect(listShortcuts()).not.toContainEqual({ keys: "g b", description: "Go to boards" });
  });

  it("uses the latest handler without re-registering", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Probe keys="x" fn={first} />);
    rerender(<Probe keys="x" fn={second} />);
    press(document.body, "x");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});

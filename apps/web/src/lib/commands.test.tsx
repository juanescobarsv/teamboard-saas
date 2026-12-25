import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { can } from "@teamboard/shared/permissions";
import {
  commandsFor,
  getCommands,
  registerCommand,
  subscribeCommands,
  useCommands,
} from "./commands";

const run = () => undefined;

describe("command bus", () => {
  it("registers, notifies subscribers, and unregisters", () => {
    const listener = vi.fn();
    const off = subscribeCommands(listener);
    const unregister = registerCommand({ id: "t.a", title: "A", permission: null, run });
    expect(getCommands().map((c) => c.id)).toContain("t.a");
    expect(listener).toHaveBeenCalledTimes(1);
    unregister();
    expect(getCommands().map((c) => c.id)).not.toContain("t.a");
    expect(listener).toHaveBeenCalledTimes(2);
    off();
  });

  it("keeps a stable snapshot between changes and replaces by id", () => {
    const a = registerCommand({ id: "t.b", title: "one", permission: null, run });
    const snap = getCommands();
    expect(getCommands()).toBe(snap);
    const b = registerCommand({ id: "t.b", title: "two", permission: null, run });
    expect(
      getCommands()
        .filter((c) => c.id === "t.b")
        .map((c) => c.title),
    ).toEqual(["two"]);
    a(); // stale unregister must not remove the replacement
    expect(getCommands().some((c) => c.title === "two")).toBe(true);
    b();
  });

  it("filters by the permission matrix for every role", () => {
    const off = [
      registerCommand({ id: "t.audit", title: "Audit", permission: ["audit", "read"], run }),
      registerCommand({ id: "t.board", title: "Board", permission: ["board", "create"], run }),
      registerCommand({ id: "t.any", title: "Any", permission: null, run }),
    ];
    for (const role of ROLES) {
      const ids = commandsFor(role).map((c) => c.id);
      expect(ids.includes("t.audit")).toBe(can(role, "audit", "read"));
      expect(ids.includes("t.board")).toBe(can(role, "board", "create"));
      expect(ids).toContain("t.any");
    }
    off.forEach((f) => f());
  });

  it("useCommands re-renders on registration", () => {
    const { result } = renderHook(() => useCommands("owner"));
    expect(result.current.some((c) => c.id === "t.hook")).toBe(false);
    let off = () => {};
    act(() => {
      off = registerCommand({ id: "t.hook", title: "H", permission: null, run });
    });
    expect(result.current.some((c) => c.id === "t.hook")).toBe(true);
    act(off);
  });
});

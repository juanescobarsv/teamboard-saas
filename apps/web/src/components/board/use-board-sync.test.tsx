import { renderHook } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SyncEngine, emptyBoard } from "@teamboard/shared/board";
import { useBoardSync } from "./use-board-sync";

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  addEventListener() {}
  close() {
    this.closed = true;
  }
}

describe("useBoardSync", () => {
  it("is not offline before the first effect runs (server render)", () => {
    const engine = new SyncEngine(emptyBoard("B"));
    function Probe() {
      return <span>{useBoardSync({ boardId: "b1", engine })}</span>;
    }
    expect(renderToString(<Probe />)).toContain("catching-up");
  });

  beforeEach(() => {
    vi.useFakeTimers();
    FakeEventSource.all = [];
    vi.stubGlobal("EventSource", FakeEventSource);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("connects, reports status, and unmount leaves no connection or timer", () => {
    const engine = new SyncEngine(emptyBoard("B"));
    const { result, unmount } = renderHook(() => useBoardSync({ boardId: "b1", engine }));
    expect(FakeEventSource.all).toHaveLength(1);
    expect(result.current).toBe("catching-up");
    unmount();
    expect(FakeEventSource.all.every((e) => e.closed)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});

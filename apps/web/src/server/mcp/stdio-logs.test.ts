import { afterEach, describe, expect, it, vi } from "vitest";
import { logInvocation, setLogSink } from "@/lib/logger";
import { routeLogsToStderr } from "./stdio-logs";

describe("stdio log routing", () => {
  afterEach(() => {
    setLogSink();
    vi.restoreAllMocks();
  });
  it("writes invocation logs to stderr and never to stdout", () => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const err = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    routeLogsToStderr();
    logInvocation({
      requestId: "r",
      endpoint: "mcp.board_stats",
      organizationId: null,
      userId: null,
      outcome: "ok",
      durationMs: 1,
    });
    expect(out).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalledOnce();
    expect(String(err.mock.calls[0]![0])).toContain("mcp.board_stats");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  usePathname: () => "/dev/shell",
}));

import ShellHarnessPage from "./page";

afterEach(() => vi.unstubAllEnvs());
const params = Promise.resolve({});

describe("/dev/shell gating", () => {
  it("renders in development", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await expect(ShellHarnessPage({ searchParams: params })).resolves.toBeTruthy();
  });
  it.each(["", "false", "true"])("404s with DEMO_MODE=%j in production", async (v) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", v);
    await expect(ShellHarnessPage({ searchParams: params })).rejects.toThrow("NOT_FOUND");
  });
});

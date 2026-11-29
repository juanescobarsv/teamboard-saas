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
  it("renders with DEMO_MODE=true", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", "true");
    await expect(ShellHarnessPage({ searchParams: params })).resolves.toBeTruthy();
  });
  it.each(["", "false", "0"])("404s with DEMO_MODE=%j in production", async (v) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", v);
    await expect(ShellHarnessPage({ searchParams: params })).rejects.toThrow("NOT_FOUND");
  });
});

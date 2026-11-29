import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("./gallery", () => ({ Gallery: () => null }));

import UiGalleryPage from "./page";

afterEach(() => vi.unstubAllEnvs());

describe("/dev/ui gating", () => {
  it.each(["true", "1"])("renders with DEMO_MODE=%s", (v) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", v);
    expect(() => UiGalleryPage()).not.toThrow();
  });
  it.each(["", "false", "0"])("404s with DEMO_MODE=%j in production", (v) => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DEMO_MODE", v);
    expect(() => UiGalleryPage()).toThrow("NOT_FOUND");
  });
});

import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const cookieValue = vi.hoisted(() => ({ v: undefined as string | undefined }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (n: string) => (n === "tb-theme" && cookieValue.v ? { value: cookieValue.v } : undefined),
  }),
}));
vi.mock("next/font/google", () => ({
  Geist: () => ({ variable: "f-sans" }),
  Geist_Mono: () => ({ variable: "f-mono" }),
}));

import RootLayout, { metadata } from "./layout";

async function html() {
  return renderToStaticMarkup(await RootLayout({ children: <h1>hello</h1> }));
}

beforeEach(() => {
  cookieValue.v = undefined;
});

describe("root layout", () => {
  it.each(["light", "dark"])("renders data-theme=%s from the cookie on the server", async (t) => {
    cookieValue.v = t;
    expect(await html()).toContain(`data-theme="${t}"`);
  });
  it("omits the attribute when unset or invalid (system preference)", async () => {
    expect(await html()).not.toContain("data-theme");
    cookieValue.v = 'evil"><script>';
    expect(await html()).not.toContain("data-theme");
  });
  it("carries the badges, toasts and children on every page", async () => {
    const out = await html();
    expect(out).toContain("Synthetic data");
    expect(out).toContain("Billing:");
    expect(out).toContain("AI:");
    expect(out).toContain("toast-region");
    expect(out).toContain("hello");
  });
  it("sets metadataBase", () => {
    expect(metadata.metadataBase).toBeInstanceOf(URL);
  });
});

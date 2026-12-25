import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  ctx: { user: null, org: null } as { user: unknown; org: unknown },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  usePathname: () => "/boards",
}));
vi.mock("@/server/auth/org-context", () => ({ resolveSessionContexts: async () => state.ctx }));
vi.mock("@/components/shell/org-header", () => ({ OrgHeader: () => null }));

import AppLayout from "./layout";

beforeEach(() => {
  state.ctx = { user: null, org: null };
});

describe("(app) layout", () => {
  it("redirects a signed-out visitor to /sign-in", async () => {
    await expect(AppLayout({ children: null })).rejects.toThrow("REDIRECT:/sign-in");
  });
  it("redirects a user without an organization to /onboarding", async () => {
    state.ctx = { user: { userId: "u" }, org: null };
    await expect(AppLayout({ children: null })).rejects.toThrow("REDIRECT:/onboarding");
  });
  it("renders the shell for a member", async () => {
    state.ctx = {
      user: { userId: "u" },
      org: { role: "member", organizationId: "o", userId: "u" },
    };
    const el = await AppLayout({ children: null });
    expect(el.props.role).toBe("member");
  });
});

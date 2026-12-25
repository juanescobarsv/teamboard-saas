import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  ctx: { user: null, org: null } as { user: unknown; org: unknown },
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/server/auth/org-context", () => ({ resolveSessionContexts: async () => state.ctx }));
vi.mock("@/app/_actions/org", () => ({ createOrg: vi.fn() }));

import OnboardingPage from "./page";

beforeEach(() => {
  state.ctx = { user: null, org: null };
});

describe("onboarding page", () => {
  it("sends a signed-out visitor to /sign-in", async () => {
    await expect(OnboardingPage()).rejects.toThrow("REDIRECT:/sign-in");
  });
  it("sends a user who already has an organization to /boards", async () => {
    state.ctx = { user: { userId: "u" }, org: { organizationId: "o" } };
    await expect(OnboardingPage()).rejects.toThrow("REDIRECT:/boards");
  });
  it("renders the form for a user without an organization", async () => {
    state.ctx = { user: { userId: "u" }, org: null };
    const el = await OnboardingPage();
    expect(el.props.title).toMatch(/organization/i);
  });
});

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as null | { userId: string; email: string; activeOrganizationId: string | null },
  result: { ok: false, error: { code: "not_found" } } as unknown,
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/server/auth/org-context", () => ({
  resolveSessionContexts: async () => ({ user: state.user, org: null }),
}));
vi.mock("@/server/endpoints/members", () => ({ getInvitation: { run: async () => state.result } }));
vi.mock("@/app/_actions/members", () => ({ acceptInvitationAction: vi.fn() }));

import AcceptInvitePage from "./page";

const render_ = async (searchParams: { email?: string } = {}) =>
  render(
    await AcceptInvitePage({
      params: Promise.resolve({ id: "inv_1" }),
      searchParams: Promise.resolve(searchParams),
    }),
  );

beforeEach(() => {
  state.user = { userId: "u", email: "invitee@example.com", activeOrganizationId: null };
});
afterEach(cleanup);

describe("accept-invite page", () => {
  it("sends a signed-out visitor to sign-up with the return URL and the invited address", async () => {
    state.user = null;
    await expect(
      AcceptInvitePage({
        params: Promise.resolve({ id: "inv_1" }),
        searchParams: Promise.resolve({ email: "invitee@example.com" }),
      }),
    ).rejects.toThrow(
      "REDIRECT:/sign-up?next=%2Faccept-invite%2Finv_1&email=invitee%40example.com",
    );
  });

  it("shows the wrong-account state when the server answers not_found", async () => {
    await render_();
    expect(screen.getByTestId("invite-wrong-account")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("not for this account");
  });

  it.each(["expired", "revoked", "accepted"] as const)(
    "shows a designed %s state",
    async (status) => {
      state.result = {
        ok: true,
        data: {
          id: "inv_1",
          organizationName: "Acme",
          role: "member",
          status,
          expiresAt: "2026-01-01T00:00:00.000Z",
        },
      };
      await render_();
      expect(screen.getByTestId(`invite-${status}`)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Accept invitation" })).toBeNull();
    },
  );

  it("offers Accept for a pending invitation", async () => {
    state.result = {
      ok: true,
      data: {
        id: "inv_1",
        organizationName: "Acme",
        role: "admin",
        status: "pending",
        expiresAt: "2026-01-01T00:00:00.000Z",
      },
    };
    await render_();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Join Acme");
    expect(screen.getByRole("button", { name: "Accept invitation" })).toBeInTheDocument();
  });
});

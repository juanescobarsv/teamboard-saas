import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/auth-client", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth-client")>()),
  authClient: { signIn: { email: vi.fn() }, signUp: { email: vi.fn() } },
}));

import { resetEnvCache } from "@/lib/env";
import { DEMO_USERS_BY_ORG } from "@/lib/seed-manifest";
import SignInPage from "./sign-in/page";
import SignUpPage from "./sign-up/page";

const DEMO_KEY = "DEMO_MODE";
beforeEach(() => {
  process.env.BETTER_AUTH_SECRET = "x".repeat(32);
  process.env.DATABASE_URL_APP = "postgres://app@localhost/x";
  process.env.BILLING_FAKE_WEBHOOK_SECRET = "y".repeat(32);
});
afterEach(() => {
  cleanup();
  delete process.env[DEMO_KEY];
  resetEnvCache();
});

describe("auth pages", () => {
  it("carry the synthetic notice and one h1", async () => {
    render(await SignUpPage({}));
    expect(screen.getByTestId("synthetic-notice")).toHaveTextContent(
      "Synthetic demo. Do not enter real personal information.",
    );
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("sign-in hides the demo buttons with DEMO_MODE off", async () => {
    process.env[DEMO_KEY] = "false";
    resetEnvCache();
    render(await SignInPage({}));
    expect(screen.queryByTestId("demo-sign-in")).toBeNull();
    expect(screen.getByTestId("synthetic-notice")).toBeInTheDocument();
  });

  it("sign-in shows one button per seeded role and organization with DEMO_MODE on", async () => {
    process.env[DEMO_KEY] = "true";
    resetEnvCache();
    render(await SignInPage({}));
    const expected = Object.values(DEMO_USERS_BY_ORG).reduce(
      (n, r) => n + Object.keys(r).length,
      0,
    );
    expect(screen.getByTestId("demo-sign-in").querySelectorAll("button")).toHaveLength(expected);
    expect(screen.getByTestId("demo-acme-owner")).toBeInTheDocument();
    expect(screen.getByTestId("demo-globex-member")).toBeInTheDocument();
  });
});

describe("invitation return URL", () => {
  it("sign-up prefills the invited address and keeps the return URL on the sign-in link", async () => {
    render(
      await SignUpPage({
        searchParams: Promise.resolve({
          next: "/accept-invite/inv_1",
          email: "invitee@example.com",
        }),
      }),
    );
    expect(screen.getByLabelText("Email")).toHaveValue("invitee@example.com");
    expect(screen.getByRole("link", { name: "Sign in" }).getAttribute("href")).toContain(
      "next=%2Faccept-invite%2Finv_1",
    );
  });

  it("ignores a return URL that is not an invitation path", async () => {
    render(
      await SignUpPage({
        searchParams: Promise.resolve({ next: "https://evil.example", email: "a@example.com" }),
      }),
    );
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  });
});

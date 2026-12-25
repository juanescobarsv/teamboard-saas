import { cleanup, render, screen, within, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROLES } from "@teamboard/shared/roles";
import { hasPermission } from "@/lib/commands";

vi.mock("next/navigation", () => ({
  usePathname: () => "/boards",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("@/app/_actions/org", () => ({ setActiveOrg: vi.fn() }));

import { SystemBadges, systemBadges } from "./badges";
import { NAV_ITEMS, visibleNav } from "./nav";
import { Shell } from "./shell";

beforeEach(() => {
  window.matchMedia ??= ((q: string) =>
    ({ matches: false, media: q }) as MediaQueryList) as typeof window.matchMedia;
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-theme");
  document.cookie = "tb-theme=; Max-Age=0; Path=/";
});

describe("navigation filtering", () => {
  it("matches the permission matrix and the spec for each role", () => {
    for (const role of ROLES) {
      for (const item of NAV_ITEMS) {
        expect(visibleNav(role).includes(item)).toBe(hasPermission(role, item.permission));
      }
    }
    const labels = (r: (typeof ROLES)[number]) => visibleNav(r).map((i) => i.label);
    expect(labels("owner")).toEqual(["Boards", "Members", "Audit", "Billing"]);
    expect(labels("admin")).toEqual(["Boards", "Members", "Audit"]);
    expect(labels("member")).toEqual(["Boards", "Members"]);
    expect(labels("viewer")).toEqual(["Boards", "Members"]);
  });
});

describe("Shell", () => {
  it("renders the nav for the role, a static heading, the org slot and the active item", () => {
    render(
      <Shell role="admin" orgSlot={<span>Acme</span>}>
        <p>content</p>
      </Shell>,
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(["Boards", "Members", "Audit"]);
    expect(within(nav).getByRole("link", { name: "Boards" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Boards");
    expect(screen.getByTestId("org-slot")).toHaveTextContent("Acme");
    expect(screen.getByText("content")).toBeInTheDocument();
  });

  it("uses a 208px sidebar from md and collapses below", () => {
    const { container } = render(
      <Shell role="owner" orgSlot={null}>
        x
      </Shell>,
    );
    const aside = container.querySelector("aside")!;
    expect(aside.className).toContain("md:w-[208px]");
    expect(container.firstElementChild!.className).toContain("flex-col md:flex-row");
  });

  it("toggle flips data-theme and persists the cookie", () => {
    document.documentElement.dataset.theme = "dark";
    render(
      <Shell role="owner" orgSlot={null}>
        x
      </Shell>,
    );
    fireEvent.click(screen.getAllByRole("button", { name: "Toggle theme" })[0]!);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.cookie).toContain("tb-theme=light");
  });
});

describe("badges", () => {
  it("derives labels from env", () => {
    expect(systemBadges({}).map((b) => b.label)).toEqual([
      "Synthetic data",
      "Billing: fake",
      "AI: replay",
    ]);
    expect(
      systemBadges({ BILLING_PROVIDER: "stripe", AI_PROVIDER: "claude-cli" }).map((b) => b.label),
    ).toEqual(["Synthetic data", "Billing: Stripe test", "AI: claude-cli"]);
    expect(systemBadges({ AI_PROVIDER: " " })[2]!.label).toBe("AI: replay");
  });
  it("renders all three", () => {
    render(<SystemBadges env={{ BILLING_PROVIDER: "fake", AI_PROVIDER: "replay" }} />);
    const g = screen.getByTestId("system-badges");
    for (const t of ["Synthetic data", "Billing: fake", "AI: replay"])
      expect(within(g).getByText(t)).toBeInTheDocument();
  });
});

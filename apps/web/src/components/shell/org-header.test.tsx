import "@testing-library/jest-dom/vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
const listRun = vi.hoisted(() => vi.fn());
vi.mock("@/server/endpoints/org", () => ({ current: { run }, listMine: { run: listRun } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/app/_actions/org", () => ({ setActiveOrg: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));

import { ToastProvider } from "@/components/ui";
import { OrgHeader } from "./org-header";

const withToasts = async (props: Parameters<typeof OrgHeader>[0]) =>
  renderToStaticMarkup(<ToastProvider>{await OrgHeader(props)}</ToastProvider>);

const ctx = {} as never;
const user = {} as never;

describe("OrgHeader", () => {
  it("shows the organization and plan from org.current", async () => {
    run.mockResolvedValue({
      ok: true,
      data: { id: "o", name: "Acme Robotics", role: "owner", plan: "pro" },
    });
    const out = renderToStaticMarkup(await OrgHeader({ ctx }));
    expect(run).toHaveBeenCalledWith(ctx, {});
    expect(out).toContain("Acme Robotics");
    expect(out).toContain("Pro");
    expect(out).not.toContain("org-switcher");
  });
  it("degrades quietly on failure", async () => {
    run.mockResolvedValue({ ok: false, error: { code: "not_found", message: "x" } });
    expect(renderToStaticMarkup(await OrgHeader({ ctx }))).toContain("Organization");
  });
  it("lists org.listMine in the switcher for a user in two organizations, plus sign out", async () => {
    run.mockResolvedValue({
      ok: true,
      data: { id: "a", name: "Acme", role: "admin", plan: "pro" },
    });
    listRun.mockResolvedValue({
      ok: true,
      data: [
        { id: "a", name: "Acme", slug: "acme", role: "admin" },
        { id: "g", name: "Globex", slug: "globex", role: "member" },
      ],
    });
    const out = await withToasts({ ctx, user });
    expect(listRun).toHaveBeenCalledWith(user, {});
    expect(out).toContain("org-switcher");
    expect(out).toContain("Globex (member)");
    expect(out).toContain("sign-out");
  });
  it("omits the switcher with a single organization", async () => {
    run.mockResolvedValue({
      ok: true,
      data: { id: "a", name: "Acme", role: "admin", plan: "pro" },
    });
    listRun.mockResolvedValue({
      ok: true,
      data: [{ id: "a", name: "Acme", slug: "acme", role: "admin" }],
    });
    const out = await withToasts({ ctx, user });
    expect(out).not.toContain("org-switcher");
    expect(out).toContain("sign-out");
  });
});

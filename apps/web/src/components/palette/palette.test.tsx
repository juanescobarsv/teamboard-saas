import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { can } from "@teamboard/shared/permissions";
import { ROLES } from "@teamboard/shared/roles";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), setActiveOrg: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, refresh: nav.refresh }) }));
vi.mock("@/lib/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("@/app/_actions/org", () => ({ setActiveOrg: nav.setActiveOrg }));

import { registerCommand } from "@/lib/commands";
import { PaletteMount } from "./mount";
import { PaletteCommands } from "./palette-commands";

beforeAll(() => {
  window.matchMedia ??= ((q: string) =>
    ({ matches: false, media: q }) as MediaQueryList) as typeof window.matchMedia;
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView ??= () => undefined;
});

afterEach(cleanup);

const press = (init: KeyboardEventInit) => fireEvent.keyDown(document.body, init);
const openPalette = async () => {
  press({ key: "k", ctrlKey: true });
  return screen.findByRole("dialog", { name: "Command palette" });
};

describe("palette", () => {
  it("opens with Ctrl+K and with Cmd+K, and Esc closes and returns focus", async () => {
    render(<button>opener</button>);
    render(<PaletteMount role="owner" />);
    screen.getByText("opener").focus();
    await openPalette();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByText("opener"));
    press({ key: "k", metaKey: true });
    await screen.findByRole("dialog", { name: "Command palette" });
  });

  it("lists static commands and every item has an accessible name", async () => {
    render(<PaletteMount role="member" />);
    const dialog = await openPalette();
    const options = within(dialog).getAllByRole("option");
    const names = options.map((o) => o.textContent);
    expect(names).toEqual(expect.arrayContaining(["Toggle theme", "Sign out"]));
    for (const o of options) expect(o).toHaveAccessibleName();
    expect(within(dialog).getByRole("combobox", { name: "Commands" })).toBeInTheDocument();
  });

  it("navigates with the arrow keys", async () => {
    render(<PaletteMount role="owner" />);
    const dialog = await openPalette();
    const input = within(dialog).getByRole("combobox");
    const selected = () =>
      within(dialog)
        .getAllByRole("option")
        .findIndex((o) => o.getAttribute("aria-selected") === "true");
    expect(selected()).toBe(0);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(selected()).toBe(1));
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await waitFor(() => expect(selected()).toBe(0));
  });

  it("lists dynamic bus commands only when the role may run them (all four roles)", async () => {
    const off = registerCommand({
      id: "t.audit",
      title: "Open audit log",
      permission: ["audit", "read"],
      run: () => undefined,
    });
    for (const role of ROLES) {
      const view = render(<PaletteMount role={role} />);
      const dialog = await openPalette();
      const listed = within(dialog).queryByRole("option", { name: "Open audit log" }) !== null;
      expect(listed).toBe(can(role, "audit", "read"));
      view.unmount();
    }
    off();
  });

  it("runs the selected command and closes", async () => {
    const run = vi.fn();
    const off = registerCommand({ id: "t.run", title: "Run me", permission: null, run });
    render(<PaletteMount role="viewer" />);
    const dialog = await openPalette();
    fireEvent.click(within(dialog).getByRole("option", { name: "Run me" }));
    expect(run).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    off();
  });
});

describe("dynamic commands (PaletteCommands)", () => {
  const boards = [
    { id: "b1", name: "Roadmap" },
    { id: "b2", name: "Ops" },
  ];
  const orgs = [
    { id: "o-active", name: "Active Org" },
    { id: "o-other", name: "Other Org" },
  ];
  const setup = () => {
    const cmds = render(<PaletteCommands boards={boards} orgs={orgs} activeOrgId="o-active" />);
    render(<PaletteMount role="viewer" />);
    return cmds;
  };
  const choose = async (name: string) => {
    const dialog = await openPalette();
    fireEvent.click(within(dialog).getByRole("option", { name }));
  };

  beforeEach(() => vi.clearAllMocks());

  it("lists boards and other organizations, never the active one", async () => {
    setup();
    const dialog = await openPalette();
    const names = within(dialog)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(names).toEqual(
      expect.arrayContaining([
        "Go to board: Roadmap",
        "Go to board: Ops",
        "Switch organization: Other Org",
      ]),
    );
    expect(names).not.toContain("Switch organization: Active Org");
  });

  it("navigates to the board", async () => {
    setup();
    await choose("Go to board: Ops");
    expect(nav.push).toHaveBeenCalledWith("/boards/b2");
  });

  it("switches organization and navigates only when setActiveOrg succeeds", async () => {
    nav.setActiveOrg.mockResolvedValueOnce({ ok: true });
    setup();
    await choose("Switch organization: Other Org");
    expect(nav.setActiveOrg).toHaveBeenCalledWith({ organizationId: "o-other" });
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith("/boards"));
    expect(nav.refresh).toHaveBeenCalledTimes(1);
  });

  it("does not navigate or refresh when setActiveOrg fails", async () => {
    nav.setActiveOrg.mockResolvedValueOnce({ ok: false });
    setup();
    await choose("Switch organization: Other Org");
    await waitFor(() => expect(nav.setActiveOrg).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(nav.push).not.toHaveBeenCalled();
    expect(nav.refresh).not.toHaveBeenCalled();
  });

  it("unregisters its commands on unmount", async () => {
    const cmds = setup();
    cmds.unmount();
    const dialog = await openPalette();
    expect(within(dialog).queryByRole("option", { name: /Go to board/ })).toBeNull();
  });
});

describe("shortcut help", () => {
  it("opens with ? from the registry and Esc closes it", async () => {
    render(<PaletteMount role="owner" />);
    press({ key: "?", shiftKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("Open the command palette")).toBeInTheDocument();
    expect(within(dialog).getByText("Show keyboard shortcuts")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("bundle", () => {
  it("cmdk is imported only by the lazily loaded view, never statically by the mount", () => {
    const dir = __dirname;
    const importers = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f) && !f.includes(".test."))
      .filter((f) => /from\s+["']cmdk["']/.test(readFileSync(join(dir, f), "utf8")));
    expect(importers).toEqual(["palette-view.tsx"]);
    const mount = readFileSync(join(dir, "mount.tsx"), "utf8");
    expect(mount).toMatch(/lazy\(\(\) => import\("\.\/palette-view"\)\)/);
    expect(mount).not.toMatch(/from\s+["']\.\/palette-view["']/);
  });
});

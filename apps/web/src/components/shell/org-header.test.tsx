import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const run = vi.hoisted(() => vi.fn());
vi.mock("@/server/endpoints/org", () => ({ current: { run } }));

import { OrgHeader } from "./org-header";

const ctx = {} as never;

describe("OrgHeader", () => {
  it("shows the organization and plan from org.current", async () => {
    run.mockResolvedValue({ ok: true, data: { id: "o", name: "Acme Robotics", role: "owner", plan: "pro" } });
    const out = renderToStaticMarkup(await OrgHeader({ ctx }));
    expect(run).toHaveBeenCalledWith(ctx, {});
    expect(out).toContain("Acme Robotics");
    expect(out).toContain("Pro");
  });
  it("degrades quietly on failure", async () => {
    run.mockResolvedValue({ ok: false, error: { code: "not_found", message: "x" } });
    expect(renderToStaticMarkup(await OrgHeader({ ctx }))).toContain("Organization");
  });
});

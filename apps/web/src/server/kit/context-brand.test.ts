import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineAction, defineQuery } from "./endpoint";
import { isMintedOrgContext, isMintedUserContext, unsafeMintOrgContext } from "../auth/org-context";

/** The OrgContext/UserContext brand is real at runtime: a plain object never passes `run()`. */
describe("context brand", () => {
  const input = z.object({});
  const orgEp = defineAction({
    id: "brand.org",
    access: { kind: "org", permission: ["board", "read"] },
    input,
    handler: async () => "ran",
  });
  const userEp = defineQuery({
    id: "brand.user",
    access: { kind: "user" },
    input,
    handler: async () => "ran",
  });

  it("rejects a plain object shaped like an org context", async () => {
    const forged = { organizationId: "victim-org", role: "owner", userId: "x" };
    const res = await orgEp.run(forged as never, {});
    expect(res).toMatchObject({ ok: false, error: { code: "unauthenticated" } });
  }, 15_000);

  it("rejects a plain object shaped like a user context, and a spread copy of a real one", async () => {
    const forged = { userId: "x", email: "x@example.test", activeOrganizationId: null };
    expect(await userEp.run(forged as never, {})).toMatchObject({
      ok: false,
      error: { code: "unauthenticated" },
    });
    const real = unsafeMintOrgContext({ organizationId: "o", userId: "u", role: "owner" });
    expect(await orgEp.run({ ...real }, {})).toMatchObject({
      ok: false,
      error: { code: "unauthenticated" },
    });
  }, 15_000);

  it("tracks minted contexts only", () => {
    const real = unsafeMintOrgContext({ organizationId: "o", userId: "u", role: "viewer" });
    expect(isMintedOrgContext(real)).toBe(true);
    expect(isMintedOrgContext({ ...real })).toBe(false);
    expect(isMintedOrgContext(null)).toBe(false);
    expect(isMintedUserContext(real)).toBe(false);
  });
});

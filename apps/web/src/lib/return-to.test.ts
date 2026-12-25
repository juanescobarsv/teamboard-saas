import { describe, expect, it } from "vitest";
import { authQuery, safeReturnTo } from "./return-to";

describe("safeReturnTo", () => {
  it("accepts invitation paths only", () => {
    expect(safeReturnTo("/accept-invite/abc_123")).toBe("/accept-invite/abc_123");
    for (const bad of [
      "https://evil.example/x",
      "//evil.example",
      "/boards",
      "/accept-invite/../x",
      "/accept-invite/a/b",
      undefined,
      "",
    ]) {
      expect(safeReturnTo(bad), String(bad)).toBeNull();
    }
    expect(safeReturnTo(["/accept-invite/a", "/x"])).toBe("/accept-invite/a");
  });
  it("builds the query string", () => {
    expect(authQuery(null, "a@example.com")).toBe("");
    expect(authQuery("/accept-invite/a", "a@example.com")).toBe(
      "?next=%2Faccept-invite%2Fa&email=a%40example.com",
    );
  });
});

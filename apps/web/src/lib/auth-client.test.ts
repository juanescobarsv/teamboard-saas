import { describe, expect, it } from "vitest";
import { describeAuthFailure } from "./auth-client";

describe("describeAuthFailure", () => {
  it("maps 429 to the rate-limited state in both flows", () => {
    for (const flow of ["sign-in", "sign-up"] as const) {
      expect(describeAuthFailure({ status: 429 }, flow).kind).toBe("rate_limited");
    }
  });
  it("never echoes server text", () => {
    const v = describeAuthFailure({ status: 500, message: "SELECT * FROM secrets" }, "sign-in");
    expect(JSON.stringify(v)).not.toContain("SELECT");
    expect(v.kind).toBe("error");
  });
  it("designs the bad-credentials and duplicate-email cases", () => {
    expect(describeAuthFailure({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" }, "sign-in").title).toMatch(
      /incorrect/,
    );
    expect(describeAuthFailure({ status: 422, code: "USER_ALREADY_EXISTS" }, "sign-up").title).toMatch(
      /already/,
    );
  });
});

import { describe, expect, it } from "vitest";
import { canAdd, PLAN_LIMITS, PlanSchema } from "./plan-limits.js";

describe("canAdd", () => {
  it("allows up to the limit and blocks at it", () => {
    expect(canAdd("free", "boards", PLAN_LIMITS.free.boards - 1)).toBe(true);
    expect(canAdd("free", "boards", PLAN_LIMITS.free.boards)).toBe(false);
    expect(canAdd("pro", "seats", 0)).toBe(true);
  });

  it("rejects negative or fractional counts", () => {
    expect(() => canAdd("free", "seats", -1)).toThrow(RangeError);
    expect(() => canAdd("free", "seats", 1.5)).toThrow(RangeError);
  });

  it("parses only known plans", () => {
    expect(PlanSchema.parse("pro")).toBe("pro");
    expect(() => PlanSchema.parse("enterprise")).toThrow();
  });
});

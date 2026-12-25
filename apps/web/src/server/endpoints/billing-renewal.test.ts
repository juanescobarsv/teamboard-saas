import { describe, expect, it } from "vitest";
import { renewedPeriodEnd } from "./billing";

const at = (d: string) => new Date(`${d}T12:00:00Z`);
const roll = (end: string, now: string) =>
  renewedPeriodEnd(at(end), at(now)).toISOString().slice(0, 10);

describe("renewedPeriodEnd", () => {
  it("keeps a future period end", () =>
    expect(roll("2026-12-21", "2026-12-01")).toBe("2026-12-21"));
  it("rolls a past one forward by whole months, across the year", () => {
    expect(roll("2026-12-21", "2026-12-24")).toBe("2027-01-21");
    expect(roll("2026-12-21", "2027-05-22")).toBe("2027-06-21");
  });
  it("clamps to the last day of a short month", () => {
    expect(roll("2027-01-31", "2027-02-01")).toBe("2027-02-28");
    expect(roll("2027-01-31", "2027-03-01")).toBe("2027-03-31");
  });
});

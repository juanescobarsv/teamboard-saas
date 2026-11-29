import { describe, expect, it } from "vitest";
import {
  HANDLED_EVENT_TYPES,
  SUBSCRIPTION_STATUSES,
  isHandledEventType,
  planFromSubscription,
} from "./billing.js";

describe("planFromSubscription (ADR-020)", () => {
  const expected = {
    active: "pro",
    trialing: "pro",
    past_due: "pro",
    canceled: "free",
    unpaid: "free",
    incomplete_expired: "free",
    incomplete: "free",
    paused: "free",
  } as const;

  it.each(SUBSCRIPTION_STATUSES)("maps %s", (status) => {
    expect(planFromSubscription(status)).toBe(expected[status]);
  });

  it("covers every status exactly once", () => {
    expect(Object.keys(expected).sort()).toEqual([...SUBSCRIPTION_STATUSES].sort());
  });

  it("gives Free to no subscription", () => {
    expect(planFromSubscription(null)).toBe("free");
    expect(planFromSubscription(undefined)).toBe("free");
  });
});

describe("handled event types", () => {
  it("recognizes exactly the six", () => {
    expect(HANDLED_EVENT_TYPES).toHaveLength(6);
    for (const t of HANDLED_EVENT_TYPES) expect(isHandledEventType(t)).toBe(true);
    expect(isHandledEventType("customer.updated")).toBe(false);
  });
});

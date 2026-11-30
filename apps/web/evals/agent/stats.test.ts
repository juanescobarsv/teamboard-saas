import { describe, expect, it } from "vitest";
import { bootstrapMean, wilson } from "./stats";

describe("wilson", () => {
  it("matches the textbook interval for 8 of 10", () => {
    expect(wilson(8, 10)).toEqual({
      kind: "proportion",
      k: 8,
      n: 10,
      value: 0.8,
      ci: [0.4902, 0.9433],
    });
  });

  it("stays inside [0, 1] at the edges and is null without trials", () => {
    expect(wilson(0, 20).ci).toEqual([0, 0.1611]);
    expect(wilson(20, 20).ci).toEqual([0.8389, 1]);
    expect(wilson(0, 0)).toMatchObject({ value: null, ci: null });
  });
});

describe("bootstrapMean", () => {
  it("is deterministic, brackets the mean and reports n and clusters", () => {
    const data = [[1, 2, 3], [10, 11], [5]];
    const a = bootstrapMean(data);
    expect(a).toEqual(bootstrapMean(data));
    expect(a.n).toBe(6);
    expect(a.clusters).toBe(3);
    expect(a.value).toBeCloseTo(32 / 6, 4);
    expect(a.ci![0]).toBeLessThanOrEqual(a.value!);
    expect(a.ci![1]).toBeGreaterThanOrEqual(a.value!);
  });

  it("gives a zero-width interval for a constant and null for no data", () => {
    expect(bootstrapMean([[4, 4], [4]]).ci).toEqual([4, 4]);
    expect(bootstrapMean([[], []])).toMatchObject({ n: 0, value: null, ci: null });
  });
});

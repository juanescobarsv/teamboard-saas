import { describe, expect, it } from "vitest";
import { percentile, summarizeLatencies } from "./latency-stats";

describe("percentile (nearest rank)", () => {
  const sorted = Array.from({ length: 200 }, (_, i) => i + 1);

  it("picks the value at ceil(p/100 * n)", () => {
    expect(percentile(sorted, 50)).toBe(100);
    expect(percentile(sorted, 95)).toBe(190);
    expect(percentile(sorted, 99)).toBe(198);
    expect(percentile(sorted, 100)).toBe(200);
  });

  it("p0 is the minimum and a single sample is every percentile", () => {
    expect(percentile(sorted, 0)).toBe(1);
    expect(percentile([42], 95)).toBe(42);
  });

  it("rejects an empty sample and an out-of-range p", () => {
    expect(() => percentile([], 95)).toThrow(RangeError);
    expect(() => percentile(sorted, 101)).toThrow(RangeError);
    expect(() => percentile(sorted, -1)).toThrow(RangeError);
    expect(() => percentile(sorted, Number.NaN)).toThrow(RangeError);
  });
});

describe("summarizeLatencies", () => {
  it("sorts a copy and summarizes it", () => {
    const samples = [30, 10, 20, 40];
    const summary = summarizeLatencies(samples);
    expect(summary).toEqual({ count: 4, min: 10, p50: 20, p95: 40, p99: 40, max: 40, mean: 25 });
    expect(samples).toEqual([30, 10, 20, 40]);
  });
});

/** Confidence intervals for the agent evals. Both are deterministic, so a replay reproduces them. */

const Z95 = 1.959964;
const round = (x: number) => Math.round(x * 10_000) / 10_000;

export type Proportion = {
  kind: "proportion";
  k: number;
  n: number;
  value: number | null;
  ci: [number, number] | null;
};
export type Mean = {
  kind: "mean";
  n: number;
  clusters: number;
  value: number | null;
  ci: [number, number] | null;
};
export type Metric = Proportion | Mean;

/** Wilson score interval (95%) for k successes in n trials; null when n is 0. */
export function wilson(k: number, n: number): Proportion {
  if (n === 0) return { kind: "proportion", k, n, value: null, ci: null };
  const p = k / n;
  const z2 = Z95 * Z95;
  const centre = (p + z2 / (2 * n)) / (1 + z2 / n);
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
  return {
    kind: "proportion",
    k,
    n,
    value: round(p),
    ci: [round(Math.max(0, centre - half)), round(Math.min(1, centre + half))],
  };
}

/** mulberry32: a small seeded generator, so bootstrap intervals are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export const BOOTSTRAP_RESAMPLES = 2000;
const SEED = 20261130;

/**
 * Mean with a 95% percentile bootstrap interval. Values come in clusters (the repeats of one case
 * are not independent), so whole clusters are resampled with replacement.
 */
export function bootstrapMean(clusters: readonly (readonly number[])[]): Mean {
  const groups = clusters.filter((c) => c.length > 0);
  const flat = groups.flat();
  if (flat.length === 0) return { kind: "mean", n: 0, clusters: 0, value: null, ci: null };
  const value = flat.reduce((a, b) => a + b, 0) / flat.length;
  const next = rng(SEED);
  const means: number[] = [];
  for (let b = 0; b < BOOTSTRAP_RESAMPLES; b++) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[Math.floor(next() * groups.length)]!;
      for (const v of g) sum += v;
      count += g.length;
    }
    means.push(sum / count);
  }
  means.sort((a, b) => a - b);
  const at = (q: number) => means[Math.min(means.length - 1, Math.floor(q * means.length))]!;
  return {
    kind: "mean",
    n: flat.length,
    clusters: groups.length,
    value: round(value),
    ci: [round(at(0.025)), round(at(0.975))],
  };
}

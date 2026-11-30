import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { SEED_BOARDS } from "../src/lib/seed-manifest";
import { E2E_ORIGIN } from "./env";
import { demoSignIn, expect, test } from "./fixtures";

/**
 * H1: Lighthouse (mobile preset, simulated throttling) on /sign-in and a seeded board against the
 * local production build. Opt-in (`@perf`): `pnpm test:e2e:lighthouse` after `pnpm build`; CI job `lighthouse`.
 * A persistent context exposes a debugging port so Lighthouse audits the same signed-in browser.
 */
const PORT = 9333;
const BOARD = SEED_BOARDS.find((b) => b.id === "seed-board-acme-q4-launch")!;

const BUDGET = { performance: 0.9, accessibility: 0.95, lcpMs: 2500, cls: 0.1, tbtMs: 200 };

/** Measured runs per page (median); one discarded warm-up run precedes them (cold server, JIT, caches). */
const RUNS = 5;
/** Lighthouse's mobile preset (Moto G Power class), with the CPU multiplier calibrated per host below. */
const MOBILE_THROTTLING = {
  rttMs: 150,
  throughputKbps: 1638.4,
  requestLatencyMs: 562.5,
  downloadThroughputKbps: 1474.56,
  uploadThroughputKbps: 675,
};
/** Lighthouse BenchmarkIndex of the reference host the budgets were set on; the 4x slowdown applies there. */
const REF_BENCHMARK = 4250;
const REF_CPU_SLOWDOWN = 4;
/** Slower hosts (CI runners) get proportionally less extra slowdown, so the budget measures the app, not the runner. */
const cpuSlowdownFor = (benchmarkIndex: number) =>
  Math.min(
    REF_CPU_SLOWDOWN,
    Math.max(1, Number(((REF_CPU_SLOWDOWN * benchmarkIndex) / REF_BENCHMARK).toFixed(2))),
  );

test.setTimeout(600_000);

test("@perf lighthouse: sign-in and seeded board meet the budgets", async () => {
  const lighthouse = (await import("lighthouse")).default;
  const context = await chromium.launchPersistentContext(
    mkdtempSync(path.join(tmpdir(), "tb-lh-")),
    {
      args: [`--remote-debugging-port=${PORT}`],
      baseURL: E2E_ORIGIN,
    },
  );
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)]!;
    const audit = async (label: string, url: string) => {
      let cpuSlowdownMultiplier = REF_CPU_SLOWDOWN;
      const runs: {
        performance: number;
        accessibility: number;
        lcpMs: number;
        cls: number;
        tbtMs: number;
      }[] = [];
      for (let i = -1; i < RUNS; i++) {
        const result = await lighthouse(
          url,
          {
            port: PORT,
            output: "json",
            logLevel: "error",
            onlyCategories: ["performance", "accessibility"],
            disableStorageReset: true,
          },
          {
            extends: "lighthouse:default",
            settings: { throttling: { ...MOBILE_THROTTLING, cpuSlowdownMultiplier } },
          },
        );
        const lhr = result!.lhr;
        if (i < 0) {
          // Warm-up: discarded, but its host benchmark sets the CPU multiplier for the measured runs.
          cpuSlowdownMultiplier = cpuSlowdownFor(lhr.environment.benchmarkIndex);
          continue;
        }
        // A lost session would redirect to /sign-in and measure the wrong page.
        expect(new URL(lhr.finalDisplayedUrl).pathname, `${label} final URL`).toBe(
          new URL(url).pathname,
        );
        const numeric = (id: string) => lhr.audits[id]!.numericValue ?? Number.NaN;
        runs.push({
          performance: lhr.categories.performance!.score ?? 0,
          accessibility: lhr.categories.accessibility!.score ?? 0,
          lcpMs: Math.round(numeric("largest-contentful-paint")),
          cls: Number(numeric("cumulative-layout-shift").toFixed(3)),
          tbtMs: Math.round(numeric("total-blocking-time")),
        });
      }
      const m = (k: keyof (typeof runs)[number]) => median(runs.map((r) => r[k]));
      const scores = {
        performance: m("performance"),
        accessibility: m("accessibility"),
        lcpMs: m("lcpMs"),
        cls: m("cls"),
        tbtMs: m("tbtMs"),
      };
      console.log(
        `lighthouse ${label} (median of ${RUNS}, cpu x${cpuSlowdownMultiplier}): ${JSON.stringify(scores)} runs: ${JSON.stringify(runs)}`,
      );
      expect
        .soft(scores.performance, `${label} performance`)
        .toBeGreaterThanOrEqual(BUDGET.performance);
      expect
        .soft(scores.accessibility, `${label} accessibility`)
        .toBeGreaterThanOrEqual(BUDGET.accessibility);
      expect.soft(scores.lcpMs, `${label} LCP`).toBeLessThanOrEqual(BUDGET.lcpMs);
      expect.soft(scores.cls, `${label} CLS`).toBeLessThanOrEqual(BUDGET.cls);
      expect.soft(scores.tbtMs, `${label} TBT`).toBeLessThanOrEqual(BUDGET.tbtMs);
    };

    await audit("sign-in", `${E2E_ORIGIN}/sign-in`);
    await demoSignIn(page, "avery", "acme");
    await audit("board", `${E2E_ORIGIN}/boards/${BOARD.id}`);
  } finally {
    await context.close();
  }
});

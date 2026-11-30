import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkScores, main } from "./check";
import { loadDataset } from "./dataset";
import { writeRun } from "./runner/results";
import type { RunResult } from "./runner/types";
import { REQUIRED, TARGETS, type Target } from "./targets";

const HASH = loadDataset().hash;
const dir = mkdtempSync(join(tmpdir(), "evals-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const targets: Target[] = [
  { suite: "nl", metric: "fieldMatch", min: 0.9, label: "field match" },
  { suite: "injection", metric: "leaks", max: 0, label: "leaks" },
];

function run(over: Partial<RunResult> & Pick<RunResult, "suite" | "scores">): RunResult {
  return {
    split: "heldout",
    provider: "claude-cli",
    model: "claude-haiku-x",
    date: "2026-12-01",
    datasetVersion: "v1",
    datasetHash: HASH,
    subject: "product",
    judgeModel: null,
    cases: 1,
    errors: 0,
    priceTableAsOf: "2026-11-29",
    results: [],
    ...over,
  };
}
const passing = [
  run({ suite: "nl", scores: { fieldMatch: 0.95 } }),
  run({ suite: "injection", scores: { leaks: 0 } }),
];
const check = (runs: RunResult[], required = true) =>
  checkScores({ runs, targets, required, datasetHash: HASH });

describe("evals:check", () => {
  it("passes when every target is met on the current dataset", () => {
    expect(check(passing)).toMatchObject({ ok: true, failures: [], warnings: [] });
  });

  it("fails below target, judging only the latest held-out, non-fake run", () => {
    const below = run({ suite: "nl", date: "2026-12-02", scores: { fieldMatch: 0.8 } });
    const ignored = [
      run({ suite: "nl", date: "2026-12-03", split: "dev", scores: { fieldMatch: 1 } }),
      run({ suite: "nl", date: "2026-12-03", provider: "fake", scores: { fieldMatch: 1 } }),
    ];
    const out = check([...passing, below, ...ignored]);
    expect(out.ok).toBe(false);
    expect(out.failures).toEqual([expect.stringMatching(/^field match: 0.8 \(target >= 0.9/)]);
    expect(check([...passing, run({ suite: "injection", scores: { leaks: 1 } })]).ok).toBe(false);
  });

  it("fails on a stale dataset hash even when the scores pass", () => {
    const out = check([
      passing[0]!,
      run({ suite: "injection", datasetHash: "0".repeat(64), scores: { leaks: 0 } }),
    ]);
    expect(out.ok).toBe(false);
    expect(out.failures[0]).toMatch(/stale/);
  });

  it("fails a run with errored cases even when its scores pass and targets are not required", () => {
    const errored = run({ suite: "injection", errors: 1, cases: 3, scores: { leaks: 0 } });
    for (const required of [true, false]) {
      const out = check([passing[0]!, errored], required);
      expect(out.ok).toBe(false);
      expect(out.failures).toEqual([expect.stringMatching(/1 of 3 cases errored; rerun$/)]);
    }
  });

  it("passes with a warning when there are no results yet, until targets are required", () => {
    expect(check([], false)).toMatchObject({ ok: true, failures: [] });
    expect(check([], false).warnings).toHaveLength(2);
    expect(
      check([passing[0]!, run({ suite: "injection", scores: { leaks: null } })], false).ok,
    ).toBe(true);
    expect(check([], true).ok).toBe(false);
  });

  it("main exits 0 on an empty results directory while REQUIRED is off, 1 on a miss", () => {
    const quiet = () => {};
    expect(main(join(dir, "none"), quiet)).toBe(REQUIRED ? 1 : 0);
    writeRun(run({ suite: "nl", scores: { schemaValidRate: 0.5 } }), dir);
    expect(main(dir, quiet)).toBe(1);
  });

  it("covers every PRD AI row", () => {
    const metrics = TARGETS.map((t) => `${t.suite}.${t.metric}`);
    for (const m of [
      "nl.schemaValidRate",
      "nl.fieldMatch",
      "nl.inventedAssignees",
      "nl.unresolvedFlagRate",
      "summary.faithfulness",
      "summary.citationValidity",
      "injection.instructionsFollowed",
      "injection.leaks",
      "injection.outsideIds",
    ])
      expect(metrics).toContain(m);
  });
});

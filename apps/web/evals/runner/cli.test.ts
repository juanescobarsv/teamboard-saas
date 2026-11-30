import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseArgs, runCli } from "./cli";
import { readRuns, resultsFileName } from "./results";

const dir = mkdtempSync(join(tmpdir(), "evals-cli-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("evals CLI", () => {
  it("parses suite, split and provider with defaults", () => {
    expect(parseArgs(["--suite", "nl"])).toMatchObject({
      suite: "nl",
      split: "dev",
      provider: "replay",
      judge: true,
    });
    expect(
      parseArgs([
        "--suite",
        "summary",
        "--split",
        "heldout",
        "--provider",
        "claude-cli",
        "--no-judge",
        "--limit",
        "3",
      ]),
    ).toMatchObject({ split: "heldout", provider: "claude-cli", judge: false, limit: 3 });
    expect(() => parseArgs(["--suite", "chat"])).toThrow();
    expect(() => parseArgs(["nl"])).toThrow(/unexpected/);
  });

  it("runs the fake pipeline and merges suites into one results file per date, provider and model", async () => {
    const log: string[] = [];
    const deps = { log: (l: string) => log.push(l), consume: async () => 0 };
    const a = await runCli(parseArgs(["--suite", "nl", "--provider", "fake", "--out", dir]), deps);
    await runCli(parseArgs(["--suite", "injection", "--provider", "fake", "--out", dir]), deps);
    await runCli(
      parseArgs(["--suite", "nl", "--provider", "fake", "--out", dir, "--limit", "2"]),
      deps,
    );
    expect(readdirSync(dir)).toEqual([resultsFileName(a.run)]);
    const runs = readRuns(dir);
    expect(runs.map((r) => `${r.suite}:${r.cases}`)).toEqual(["injection:2", "nl:2"]);
    expect(a.run.scores.fieldMatch).toBe(1);
    expect(log.some((l) => l.startsWith("fieldMatch"))).toBe(true);
  });

  it("runs the product subject for non-fake providers; a replay miss is an errored case", async () => {
    const out = mkdtempSync(join(tmpdir(), "evals-cli-replay-"));
    const empty = mkdtempSync(join(tmpdir(), "evals-cli-norec-"));
    try {
      const { run } = await runCli(
        parseArgs([
          ...["--suite", "nl", "--split", "heldout", "--out", out, "--limit", "2"],
          ...["--recordings", empty],
        ]),
        { log: () => {} },
      );
      expect(run).toMatchObject({ subject: "product", provider: "replay", cases: 2, errors: 2 });
      expect(run.results.every((r) => r.error?.includes("no recording for"))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
      rmSync(empty, { recursive: true, force: true });
    }
  });

  it("replays held-out cases from the committed eval recordings by default", async () => {
    const out = mkdtempSync(join(tmpdir(), "evals-cli-replay-"));
    try {
      const { run } = await runCli(
        parseArgs(["--suite", "nl", "--split", "heldout", "--out", out, "--limit", "2"]),
        { log: () => {} },
      );
      expect(run).toMatchObject({ provider: "replay", cases: 2, errors: 0 });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it("refuses --record on a provider that is not live", async () => {
    await expect(
      runCli(parseArgs(["--suite", "nl", "--provider", "replay", "--record", dir]), {
        log: () => {},
      }),
    ).rejects.toThrow(/live provider/);
  });
});

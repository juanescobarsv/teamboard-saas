import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFakeProvider } from "./fake";
import { assertNotCi, recordAll, renderIndex } from "./record";
import { createReplayProvider, replayKey, type Recording } from "./replay";

const run = promisify(execFile);

describe("evals:record", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "rec-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("refuses to run when CI is set", () => {
    expect(() => assertNotCi({ CI: "true" })).toThrow(/CI/);
    expect(() => assertNotCi({ CI: "1" })).toThrow(/CI/);
    expect(() => assertNotCi({})).not.toThrow();
    expect(() => assertNotCi({ CI: "false" })).not.toThrow();
    expect(() => assertNotCi({ CI: "" })).not.toThrow();
  });

  it("the script exits non-zero under CI without reading inputs or calling anything", async () => {
    const web = join(__dirname, "..", "..", "..");
    await expect(
      run("pnpm", ["exec", "tsx", "scripts/record-llm.ts", "--inputs", join(dir, "none.json")], {
        cwd: web,
        env: { ...process.env, CI: "true" },
        timeout: 60_000,
      }),
    ).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining("refuses to run") });
  }, 90_000);

  it("writes key, input, chunks, usage, model and date, and regenerates the index", async () => {
    const fake = createFakeProvider([
      { chunks: ["{", "}"], usage: { inputTokens: 5, outputTokens: 2 }, model: "claude-haiku-x" },
    ]);
    const input = { feature: "nl_task_draft", model: "haiku" as const, system: "S", user: "U" };
    const [rec] = await recordAll({
      inputs: [input],
      dir,
      provider: fake,
      now: () => new Date("2026-11-29T10:00:00Z"),
    });
    expect(rec).toEqual({
      key: replayKey("nl_task_draft", input),
      feature: "nl_task_draft",
      input: { system: "S", user: "U" },
      chunks: ["{", "}"],
      usage: { inputTokens: 5, outputTokens: 2 },
      model: "claude-haiku-x",
      date: "2026-11-29",
      provider: "fake",
    });
    const files = await readdir(dir);
    expect(files).toEqual(expect.arrayContaining([`${rec!.key}.json`, "index.ts"]));
    const onDisk = JSON.parse(await readFile(join(dir, `${rec!.key}.json`), "utf8")) as Recording;
    expect(onDisk).toEqual(rec);
    const index = await readFile(join(dir, "index.ts"), "utf8");
    expect(index).toContain(`import r0 from "./${rec!.key}.json";`);
    // The recording replays for the same input.
    const replay = createReplayProvider({ [onDisk.key]: onDisk });
    expect((await replay.generate({ ...input, maxOutputTokens: 10 })).text).toBe("{}");
  });

  it("renders an empty index for no recordings", () => {
    expect(renderIndex([])).toContain("const all: Recording[] = [];");
  });
});

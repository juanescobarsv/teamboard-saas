import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collect, createFakeProvider, createReplayProvider, type LlmRequest } from "@/server/ai";
import { createRecorder, loadRecordings } from "./recorder";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "evals-rec-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const req = (user: string): LlmRequest => ({
  feature: "nl_task_draft",
  model: "haiku",
  system: "sys",
  user,
  maxOutputTokens: 100,
});
const now = () => new Date("2026-11-30T10:00:00Z");

describe("record-through provider", () => {
  it("records a live answer once, then serves it from the file without a live call", async () => {
    const dir = tmp();
    const live = createFakeProvider([{ text: '{"title":"A"}' }]);
    const rec = createRecorder(live, { dir, now });
    const first = await rec.generate(req("one"));
    const second = await rec.generate(req("one"));
    expect(first.text).toBe('{"title":"A"}');
    expect(second.text).toBe(first.text);
    expect(live.calls).toHaveLength(1);
    expect(rec.stats).toEqual({ hits: 1, recorded: 1 });

    const all = loadRecordings(dir);
    const only = Object.values(all)[0]!;
    expect(only).toMatchObject({
      feature: "nl_task_draft",
      date: "2026-11-30",
      provider: live.id,
      input: { system: "sys", user: "one" },
    });
    // The replay provider answers the same request from the same file.
    const replayed = await createReplayProvider(all).generate(req("one"));
    expect(replayed.text).toBe(first.text);
  });

  it("records streamed chunks as they arrive and replays them in order", async () => {
    const dir = tmp();
    const live = createFakeProvider([{ chunks: ["a", "b"] }]);
    const rec = createRecorder(live, { dir, now });
    expect((await collect(rec.stream(req("s")))).text).toBe("ab");
    const again = await collect(rec.stream(req("s")));
    expect(again.text).toBe("ab");
    expect(Object.values(loadRecordings(dir))[0]!.chunks).toEqual(["a", "b"]);
  });

  it("writes nothing when the live call fails", async () => {
    const dir = tmp();
    const rec = createRecorder(createFakeProvider([{ error: new Error("boom") }]), { dir, now });
    await expect(rec.generate(req("x"))).rejects.toThrow("boom");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("rejects a recording whose key does not match its file name", () => {
    const dir = tmp();
    const rec = {
      key: "a".repeat(64),
      feature: "f",
      input: { system: "", user: "u" },
      chunks: [],
      usage: { inputTokens: 1, outputTokens: 1 },
      model: "m",
      date: "2026-11-30",
    };
    writeFileSync(join(dir, `${"b".repeat(64)}.json`), JSON.stringify(rec));
    expect(() => loadRecordings(dir)).toThrow(/does not match/);
    expect(loadRecordings(join(dir, "missing"))).toEqual({});
  });
});

import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildArgs, createClaudeCliProvider } from "./claude-cli";
import { createProvider } from "./index";
import type { LlmChunk, LlmRequest } from "./provider";

/**
 * The stub is a node script selected by STUB_MODE; it records argv and stdin to STUB_LOG.
 * The real CLI is never run by tests.
 */
const STUB = `#!/usr/bin/env node
const fs = require("fs");
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  const mode = process.env.STUB_MODE;
  if (process.env.STUB_LOG) fs.writeFileSync(process.env.STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), input, mentions: process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS }));
  const stream = process.argv.includes("stream-json");
  const usage = { input_tokens: 11, cache_read_input_tokens: 4, output_tokens: 7 };
  const result = { type: "result", subtype: "success", is_error: false, result: "hello world", usage, modelUsage: { "claude-haiku-test": {} } };
  if (mode === "hang") { setInterval(() => {}, 1000); return; }
  if (mode === "huge") { process.stdout.write("x".repeat(6 * 1024 * 1024)); setInterval(() => {}, 1000); return; }
  if (mode === "exit") { process.exit(3); }
  if (mode === "garbage") { console.log("not json at all"); return; }
  if (mode === "empty") { console.log(JSON.stringify({ ...result, result: "  " })); return; }
  if (mode === "error-result") { console.log(JSON.stringify({ ...result, is_error: true })); return; }
  if (mode === "no-result" && stream) { console.log(JSON.stringify({ type: "system" })); return; }
  if (!stream) { console.log(JSON.stringify(result, null, 2)); return; }
  const delta = (text) => JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
  console.log(JSON.stringify({ type: "system", subtype: "init" }));
  if (mode !== "no-partials") { console.log(delta("hello ")); console.log(delta("world")); }
  console.log(JSON.stringify(result));
});
`;

const req = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  feature: "nl_task_draft",
  model: "haiku",
  system: "SYSTEM TEXT",
  user: "USER TEXT with 'quotes' and $dollars",
  maxOutputTokens: 100,
  ...over,
});

async function drain(it: AsyncIterable<LlmChunk>): Promise<LlmChunk[]> {
  const out: LlmChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

describe("claude-cli provider (stub executable)", () => {
  let dir: string;
  let stub: string;
  let log: string;
  const setMode = (m: string) => {
    process.env.STUB_MODE = m;
  };

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "claude-stub-"));
    stub = join(dir, "claude-stub.js");
    log = join(dir, "log.json");
    await writeFile(stub, STUB);
    await chmod(stub, 0o755);
    process.env.STUB_LOG = log;
  });
  afterAll(async () => {
    delete process.env.STUB_MODE;
    delete process.env.STUB_LOG;
    await rm(dir, { recursive: true, force: true });
  });

  const provider = (timeoutMs = 20_000) => createClaudeCliProvider({ path: stub, timeoutMs });

  it("builds the documented flags: print mode, model alias, no tools, prompt not in argv", () => {
    const args = buildArgs(req(), false);
    expect(args.slice(0, 4)).toEqual(["-p", "--model", "haiku", "--tools"]);
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args).toEqual(
      expect.arrayContaining(["--no-session-persistence", "--strict-mcp-config"]),
    );
    expect(args).toContain("json");
    expect(args.join(" ")).not.toContain("USER TEXT");
    expect(buildArgs(req(), true)).toEqual(
      expect.arrayContaining(["stream-json", "--verbose", "--include-partial-messages"]),
    );
  });

  it("generate returns text, usage and latency; the user text goes on stdin", async () => {
    setMode("ok");
    const res = await provider().generate(req({ model: "sonnet" }));
    expect(res).toMatchObject({
      text: "hello world",
      usage: { inputTokens: 15, outputTokens: 7 },
      model: "claude-haiku-test",
    });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
    const seen = JSON.parse(await readFile(log, "utf8")) as { argv: string[]; input: string };
    expect(seen.input).toBe(req().user);
    expect(seen.argv).toEqual(
      expect.arrayContaining(["--model", "sonnet", "--system-prompt", "SYSTEM TEXT"]),
    );
    expect(seen.argv.join(" ")).not.toContain("USER TEXT");
  });

  it("disables @file mention expansion in the child env, even if the parent sets it off", async () => {
    setMode("ok");
    const prev = process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
    process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = "0";
    try {
      await provider().generate(req({ user: "see @/etc/hosts" }));
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS;
      else process.env.CLAUDE_CODE_DISABLE_FILE_MENTIONS = prev;
    }
    const seen = JSON.parse(await readFile(log, "utf8")) as { mentions?: string };
    expect(seen.mentions).toBe("1");
  });

  it.each(["VERCEL", "VERCEL_ENV"])("refuses to be created when %s is set", (name) => {
    const prev = process.env[name];
    process.env[name] = "1";
    try {
      expect(() => createClaudeCliProvider({ path: stub })).toThrow(
        expect.objectContaining({ kind: "not_configured" }),
      );
      expect(() => createProvider("claude-cli")).toThrow(
        expect.objectContaining({ kind: "not_configured" }),
      );
    } finally {
      if (prev === undefined) delete process.env[name];
      else process.env[name] = prev;
    }
  });

  it("stream yields deltas then one done chunk", async () => {
    setMode("ok");
    const chunks = await drain(provider().stream(req()));
    expect(chunks).toHaveLength(3);
    expect(chunks.slice(0, 2)).toEqual([
      { type: "delta", text: "hello " },
      { type: "delta", text: "world" },
    ]);
    expect(chunks[2]).toMatchObject({ type: "done", usage: { inputTokens: 15, outputTokens: 7 } });
  });

  it("stream falls back to the final text when no partial messages arrive", async () => {
    setMode("no-partials");
    const chunks = await drain(provider().stream(req()));
    expect(chunks[0]).toEqual({ type: "delta", text: "hello world" });
    expect(chunks.at(-1)?.type).toBe("done");
  });

  it("returns a typed error for a missing binary", async () => {
    const p = createClaudeCliProvider({ path: join(dir, "does-not-exist") });
    await expect(p.generate(req())).rejects.toMatchObject({
      code: "unavailable",
      kind: "binary_missing",
    });
    await expect(drain(p.stream(req()))).rejects.toMatchObject({ kind: "binary_missing" });
  });

  it("kills a hanging process at the timeout and returns a typed error", async () => {
    setMode("hang");
    const started = Date.now();
    await expect(provider(400).generate(req())).rejects.toMatchObject({
      code: "unavailable",
      kind: "timeout",
    });
    await expect(drain(provider(400).stream(req()))).rejects.toMatchObject({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("maps non-zero exit, error results, garbage and empty output to typed errors", async () => {
    setMode("exit");
    await expect(provider().generate(req())).rejects.toMatchObject({ kind: "exit" });
    setMode("error-result");
    await expect(provider().generate(req())).rejects.toMatchObject({ kind: "exit" });
    setMode("garbage");
    await expect(provider().generate(req())).rejects.toMatchObject({ kind: "unparsable" });
    await expect(drain(provider().stream(req()))).rejects.toMatchObject({ kind: "unparsable" });
    setMode("empty");
    await expect(provider().generate(req())).rejects.toMatchObject({ kind: "unparsable" });
    setMode("no-result");
    await expect(drain(provider().stream(req()))).rejects.toMatchObject({ kind: "unparsable" });
  });

  it("an abort signal kills the process and returns an aborted error", async () => {
    setMode("hang");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    await expect(provider().generate(req({ signal: ac.signal }))).rejects.toMatchObject({
      kind: "aborted",
    });
  }, 30_000);

  it("kills a process that floods stdout with one huge line (cap is on total bytes)", async () => {
    setMode("huge");
    const started = Date.now();
    await expect(provider().generate(req())).rejects.toMatchObject({ kind: "unparsable" });
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 30_000);

  it("an abort during a stream kills the process and rejects with aborted", async () => {
    setMode("hang");
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    await expect(drain(provider().stream(req({ signal: ac.signal })))).rejects.toMatchObject({
      kind: "aborted",
    });
  }, 30_000);

  it("is selected by AI_PROVIDER=claude-cli and honours CLAUDE_CLI_PATH", async () => {
    setMode("ok");
    const prev = process.env.CLAUDE_CLI_PATH;
    process.env.CLAUDE_CLI_PATH = stub;
    try {
      const p = createProvider("claude-cli");
      expect(p.id).toBe("claude-cli");
      expect((await p.generate(req())).text).toBe("hello world");
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_CLI_PATH;
      else process.env.CLAUDE_CLI_PATH = prev;
    }
  });
});

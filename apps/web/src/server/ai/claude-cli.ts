import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import {
  LlmError,
  type LlmChunk,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
} from "./provider";

export const CLAUDE_CLI_TIMEOUT_MS = 60_000;
/** Stdout beyond this is treated as unparsable output (a runaway process must not fill memory). */
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Env forced on the child: turns off `@file` mention expansion of untrusted prompt text. */
export const CLAUDE_CLI_ENV_OVERRIDES = { CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1" } as const;

export type ClaudeCliOptions = {
  /** Executable; default `CLAUDE_CLI_PATH` or `claude`. Tests point this at a stub. */
  path?: string;
  timeoutMs?: number;
};

/**
 * Flags, checked against `claude --help` (Claude Code 2.1.332):
 * `-p` print mode; `--model haiku|sonnet` aliases; `--tools ""` disables every built-in tool;
 * `--system-prompt` replaces the default prompt; `--no-session-persistence` writes nothing to
 * disk; `--disable-slash-commands` and `--strict-mcp-config` (no `--mcp-config` given) drop
 * skills and MCP servers; `--output-format json` for generate, `stream-json --verbose
 * --include-partial-messages` for stream. The user prompt goes on stdin, never in argv.
 * `--tools ""` does not stop the CLI itself from expanding `@path` mentions in the prompt (it
 * reads the file and sends it to the model), so the child env sets
 * `CLAUDE_CODE_DISABLE_FILE_MENTIONS=1` (verified on 2.1.332). Re-run the canary check (an
 * `@/abs/file` mention must not reach the request) whenever the CLI is upgraded.
 */
export function buildArgs(req: Pick<LlmRequest, "model" | "system">, streaming: boolean): string[] {
  return [
    "-p",
    "--model",
    req.model,
    "--tools",
    "",
    "--system-prompt",
    req.system,
    "--no-session-persistence",
    "--disable-slash-commands",
    "--strict-mcp-config",
    "--output-format",
    streaming ? "stream-json" : "json",
    ...(streaming ? ["--verbose", "--include-partial-messages"] : []),
  ];
}

type Parsed = { text?: string; usage?: LlmUsage; model?: string };

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function usageOf(u: unknown): LlmUsage | undefined {
  if (!isObj(u)) return undefined;
  return {
    inputTokens:
      num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens),
    outputTokens: num(u.output_tokens),
  };
}

/** Reads the final `result` object (single `json` document or the last `stream-json` line). */
export function parseResult(obj: unknown): Parsed {
  if (!isObj(obj) || obj.type !== "result") throw new LlmError("unparsable", "no result object");
  if (obj.is_error === true) throw new LlmError("exit", "claude reported an error result");
  const modelUsage = isObj(obj.modelUsage) ? Object.keys(obj.modelUsage)[0] : undefined;
  return {
    text: typeof obj.result === "string" ? obj.result : undefined,
    usage: usageOf(obj.usage),
    model: modelUsage,
  };
}

export function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new LlmError("unparsable", "output is not JSON");
  }
}

/** Spawns the CLI and yields stdout lines; resolves cleanly only on exit code 0 within the timeout. */
export async function* runLines(
  path: string,
  args: string[],
  input: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): AsyncGenerator<string> {
  if (signal?.aborted) throw new LlmError("aborted", "request aborted");
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(path, args, {
      stdio: ["pipe", "pipe", "ignore"],
      cwd: tmpdir(), // keeps project CLAUDE.md files out of the prompt
      env: { ...process.env, ...CLAUDE_CLI_ENV_OVERRIDES },
      detached: true, // own process group, so a timeout kills grandchildren too
    });
  } catch {
    throw new LlmError("exit", "claude could not be started"); // e.g. E2BIG
  }
  let spawnError: NodeJS.ErrnoException | undefined;
  let timedOut = false;
  let aborted = false;
  let bytes = 0;
  let oversize = false;
  const killGroup = () => {
    try {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  };
  const exited = new Promise<number | null>((resolve) => {
    child.once("close", (code) => resolve(code));
    child.once("error", (e: NodeJS.ErrnoException) => {
      spawnError = e;
      resolve(null);
    });
  });
  const rl = child.stdout
    ? createInterface({ input: child.stdout, crlfDelay: Infinity })
    : undefined;
  // Destroying the stream alone never ends a readline iterator; close the interface too.
  const stopReading = () => {
    rl?.close();
    child.stdout?.destroy();
  };
  // The cap is on total bytes read, so one huge line without a newline is stopped too.
  child.stdout?.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > MAX_OUTPUT_BYTES && !oversize) {
      oversize = true;
      killGroup();
      stopReading();
    }
  });
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup();
    stopReading();
  }, timeoutMs);
  const onAbort = () => {
    aborted = true;
    killGroup();
    stopReading();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  child.stdin?.on("error", () => undefined); // EPIPE when the process exits before reading
  child.stdin?.end(input);

  try {
    if (rl) {
      for await (const line of rl) {
        if (oversize) break;
        if (line.trim()) yield line;
      }
    }
    if (oversize) {
      killGroup();
      throw new LlmError("unparsable", "output too large");
    }
    const code = await exited;
    if (spawnError) {
      throw new LlmError(
        spawnError.code === "ENOENT" || spawnError.code === "EACCES" ? "binary_missing" : "exit",
        spawnError.code === "ENOENT" || spawnError.code === "EACCES"
          ? "claude binary not found or not executable"
          : "claude could not be started",
      );
    }
    if (timedOut) throw new LlmError("timeout", `claude timed out after ${timeoutMs} ms`);
    if (aborted) throw new LlmError("aborted", "request aborted");
    if (code !== 0) throw new LlmError("exit", `claude exited with code ${String(code)}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (child.exitCode === null && child.signalCode === null) killGroup();
  }
}

/** `claude -p` as a provider: tools off, prompt on stdin, 60 s timeout, typed errors (no hangs). */
export function createClaudeCliProvider(opts: ClaudeCliOptions = {}): LlmProvider {
  // Local/eval only: on a deployed host it would drive the operator's subscription.
  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    throw new LlmError("not_configured", "claude-cli is not available on deployed environments");
  }
  const path = () => opts.path || process.env.CLAUDE_CLI_PATH?.trim() || "claude";
  const timeoutMs = opts.timeoutMs ?? CLAUDE_CLI_TIMEOUT_MS;

  async function generate(req: LlmRequest) {
    const started = Date.now();
    const lines: string[] = [];
    for await (const l of runLines(path(), buildArgs(req, false), req.user, timeoutMs, req.signal))
      lines.push(l);
    // `json` prints one document, possibly pretty-printed across lines.
    const parsed = parseResult(parseJson(lines.join("\n")));
    if (!parsed.text?.trim()) throw new LlmError("unparsable", "empty result");
    return {
      text: parsed.text,
      usage: parsed.usage ?? { inputTokens: 0, outputTokens: 0 },
      model: parsed.model ?? req.model,
      latencyMs: Date.now() - started,
    };
  }

  async function* stream(req: LlmRequest): AsyncGenerator<LlmChunk> {
    const started = Date.now();
    let sawDelta = false;
    let final: Parsed | undefined;
    for await (const line of runLines(
      path(),
      buildArgs(req, true),
      req.user,
      timeoutMs,
      req.signal,
    )) {
      const obj = parseJson(line);
      if (!isObj(obj)) continue;
      if (obj.type === "stream_event" && isObj(obj.event)) {
        const ev = obj.event;
        if (
          ev.type === "content_block_delta" &&
          isObj(ev.delta) &&
          ev.delta.type === "text_delta"
        ) {
          const text = ev.delta.text;
          if (typeof text === "string" && text) {
            sawDelta = true;
            yield { type: "delta", text };
          }
        }
      } else if (obj.type === "result") {
        final = parseResult(obj);
      }
    }
    if (!final) throw new LlmError("unparsable", "stream ended without a result");
    if (!sawDelta) {
      // No partial messages arrived (older CLI); fall back to the final text as one delta.
      if (!final.text?.trim()) throw new LlmError("unparsable", "empty result");
      yield { type: "delta", text: final.text };
    }
    yield {
      type: "done",
      usage: final.usage ?? { inputTokens: 0, outputTokens: 0 },
      model: final.model ?? req.model,
      latencyMs: Date.now() - started,
    };
  }

  return { id: "claude-cli", generate, stream };
}

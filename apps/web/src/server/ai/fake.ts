import {
  collect,
  LlmError,
  throwIfAborted,
  type LlmChunk,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
} from "./provider";

export type FakeStep = {
  text?: string;
  /** Streamed pieces; defaults to `[text]`. */
  chunks?: string[];
  usage?: LlmUsage;
  model?: string;
  /** Throw this instead of answering. */
  error?: Error;
  delayMs?: number;
};

export type FakeScript = FakeStep[] | ((req: LlmRequest, call: number) => FakeStep);

export type FakeProvider = LlmProvider & {
  /** Every request seen, in order (a test reads the prompt from here). */
  readonly calls: LlmRequest[];
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Scriptable provider for tests: one step per call; an exhausted array script is an error. */
export function createFakeProvider(script: FakeScript = [{ text: "ok" }]): FakeProvider {
  const calls: LlmRequest[] = [];
  const step = (req: LlmRequest): FakeStep => {
    const n = calls.length;
    calls.push(req);
    if (typeof script === "function") return script(req, n);
    const s = script[n];
    if (!s) throw new LlmError("script_exhausted", `fake script has no step ${n + 1}`);
    return s;
  };

  async function* run(req: LlmRequest): AsyncGenerator<LlmChunk> {
    throwIfAborted(req.signal);
    const s = step(req);
    if (s.delayMs) await sleep(s.delayMs);
    throwIfAborted(req.signal);
    if (s.error) throw s.error;
    const chunks = s.chunks ?? [s.text ?? ""];
    for (const text of chunks) yield { type: "delta", text };
    yield {
      type: "done",
      usage: s.usage ?? { inputTokens: 10, outputTokens: 5 },
      model: s.model ?? "fake",
      latencyMs: s.delayMs ?? 0,
    };
  }

  return {
    id: "fake",
    calls,
    generate: (req) => collect(run(req)),
    stream: (req) => run(req),
  };
}

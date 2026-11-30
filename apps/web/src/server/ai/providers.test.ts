import { trace, type Span, type Tracer, type TracerProvider } from "@opentelemetry/api";
import { afterEach, describe, expect, it } from "vitest";
import { createFakeProvider } from "./fake";
import { createProvider, getLlmProvider } from "./index";
import { collect, LlmError, type LlmChunk, type LlmRequest } from "./provider";
import { createReplayProvider, normalizeInput, replayKey, type Recording } from "./replay";
import { estimateCostUsd, PRICE_TABLE } from "./calls";

const req = (over: Partial<LlmRequest> = {}): LlmRequest => ({
  feature: "nl_task_draft",
  model: "haiku",
  system: "You draft tasks.",
  user: "Write the launch post by 2026-03-04",
  maxOutputTokens: 200,
  ...over,
});

async function drain(it: AsyncIterable<LlmChunk>): Promise<LlmChunk[]> {
  const out: LlmChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}

describe("fake provider", () => {
  it("is scriptable per call and records requests", async () => {
    const fake = createFakeProvider([
      { text: "one", usage: { inputTokens: 1, outputTokens: 2 } },
      { chunks: ["a", "b"] },
      { error: new LlmError("timeout") },
    ]);
    expect((await fake.generate(req())).text).toBe("one");
    const chunks = await drain(fake.stream(req()));
    expect(chunks.map((c) => (c.type === "delta" ? c.text : "|"))).toEqual(["a", "b", "|"]);
    await expect(fake.generate(req())).rejects.toMatchObject({
      code: "unavailable",
      kind: "timeout",
    });
    await expect(fake.generate(req())).rejects.toMatchObject({ kind: "script_exhausted" });
    expect(fake.calls).toHaveLength(4);
  });

  it("accepts a function script and honours an aborted signal", async () => {
    const fake = createFakeProvider((r, n) => ({ text: `${r.feature}:${n}` }));
    expect((await fake.generate(req())).text).toBe("nl_task_draft:0");
    const ac = new AbortController();
    ac.abort();
    await expect(fake.generate(req({ signal: ac.signal }))).rejects.toMatchObject({
      kind: "aborted",
    });
  });
});

describe("replay provider", () => {
  const input = { system: "S", user: "U  on 2026-01-02" };
  const key = replayKey("nl_task_draft", input);
  const rec: Recording = {
    key,
    feature: "nl_task_draft",
    input,
    chunks: ['{"ti', 'tle":"x"}'],
    usage: { inputTokens: 40, outputTokens: 9 },
    model: "claude-haiku",
    date: "2026-11-29",
  };
  const replay = createReplayProvider({ [key]: rec });

  it("keys on sha256(feature + normalized input): whitespace and ISO dates do not matter", () => {
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(replayKey("nl_task_draft", { system: " S ", user: "U on\n2031-12-31" })).toBe(key);
    expect(replayKey("weekly_summary", input)).not.toBe(key);
    expect(replayKey("nl_task_draft", { system: "S", user: "other" })).not.toBe(key);
    expect(normalizeInput("a \t\n b")).toBe("a b");
  });

  it("streams recorded chunks and generates their concatenation", async () => {
    const req2 = req({ system: "S", user: "U on 2030-05-05" });
    const chunks = await drain(replay.stream(req2));
    expect(chunks.slice(0, 2)).toEqual([
      { type: "delta", text: '{"ti' },
      { type: "delta", text: 'tle":"x"}' },
    ]);
    expect(chunks[2]).toMatchObject({ type: "done", usage: rec.usage, model: "claude-haiku" });
    const res = await replay.generate(req2);
    expect(res.text).toBe('{"title":"x"}');
  });

  it("returns a typed replay_miss for an unrecorded input", async () => {
    await expect(replay.generate(req({ user: "never recorded" }))).rejects.toMatchObject({
      code: "replay_miss",
    });
    await expect(drain(replay.stream(req({ user: "never recorded" })))).rejects.toMatchObject({
      code: "replay_miss",
    });
  });
});

describe("provider selection", () => {
  const saved = process.env.AI_PROVIDER;
  afterEach(() => {
    if (saved === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = saved;
  });

  it("AI_PROVIDER selects replay (default), fake and claude-cli", () => {
    delete process.env.AI_PROVIDER;
    expect(getLlmProvider().id).toBe("replay");
    process.env.AI_PROVIDER = "fake";
    expect(getLlmProvider().id).toBe("fake");
    process.env.AI_PROVIDER = "claude-cli";
    expect(getLlmProvider().id).toBe("claude-cli");
    process.env.AI_PROVIDER = "bogus";
    expect(() => getLlmProvider()).toThrow(/AI_PROVIDER/);
  });

  it("fake is usable through the instrumented wrapper", async () => {
    const p = createProvider("fake", { fake: createFakeProvider([{ text: "hi" }]) });
    expect((await collect(p.stream(req()))).text).toBe("hi");
  });
});

describe("price table", () => {
  it("is dated and flagged when unverified", () => {
    expect(PRICE_TABLE.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(typeof PRICE_TABLE.verified).toBe("boolean");
  });
  it("estimates from tokens with 6 decimals; unknown models cost 0", () => {
    const { input, output } = PRICE_TABLE.usdPerMTok.sonnet;
    const expected = ((1000 * input + 500 * output) / 1_000_000).toFixed(6);
    expect(estimateCostUsd("claude-sonnet-x", { inputTokens: 1000, outputTokens: 500 })).toBe(
      expected,
    );
    expect(estimateCostUsd("replay", { inputTokens: 1000, outputTokens: 500 })).toBe("0.000000");
    expect(estimateCostUsd("haiku", undefined)).toBe("0.000000");
  });
});

describe("otel spans", () => {
  type Rec = { name: string; attrs: Record<string, unknown>; ended: boolean; error: boolean };

  function install(): Rec[] {
    const spans: Rec[] = [];
    const mkSpan = (name: string, attributes: Record<string, unknown> = {}): Span => {
      const rec: Rec = { name, attrs: { ...attributes }, ended: false, error: false };
      spans.push(rec);
      const span = {
        setAttribute: (k: string, v: unknown) => ((rec.attrs[k] = v), span),
        setAttributes: (a: Record<string, unknown>) => (Object.assign(rec.attrs, a), span),
        setStatus: () => ((rec.error = true), span),
        end: () => void (rec.ended = true),
        spanContext: () => ({ traceId: "0".repeat(32), spanId: "0".repeat(16), traceFlags: 0 }),
        isRecording: () => true,
        recordException: () => undefined,
        updateName: () => span,
        addEvent: () => span,
        addLink: () => span,
        addLinks: () => span,
      };
      return span as unknown as Span;
    };
    const tracer = {
      startSpan: (n: string, o?: { attributes?: Record<string, unknown> }) =>
        mkSpan(n, o?.attributes),
      startActiveSpan: (
        n: string,
        o: { attributes?: Record<string, unknown> },
        fn: (s: Span) => unknown,
      ) => fn(mkSpan(n, o?.attributes)),
    } as unknown as Tracer;
    trace.setGlobalTracerProvider({ getTracer: () => tracer } as TracerProvider);
    return spans;
  }

  afterEach(() => trace.disable());

  it("runs generate and stream inside spans and ends them, also on failure", async () => {
    const spans = install();
    const p = createProvider("fake", {
      fake: createFakeProvider([
        { text: "a", usage: { inputTokens: 3, outputTokens: 4 } },
        { chunks: ["b"] },
        { error: new LlmError("exit") },
      ]),
    });
    await p.generate(req());
    await drain(p.stream(req()));
    await expect(p.generate(req())).rejects.toThrow();
    expect(spans.map((s) => s.name)).toEqual(["llm.generate", "llm.stream", "llm.generate"]);
    expect(spans.every((s) => s.ended)).toBe(true);
    expect(spans[0]?.attrs).toMatchObject({ "ai.provider": "fake", "ai.input_tokens": 3 });
    expect(spans[2]?.error).toBe(true);
    // Prompts never become attributes.
    expect(JSON.stringify(spans)).not.toContain("You draft tasks");
  });

  it("is a silent no-op when no SDK is registered", async () => {
    trace.disable();
    const p = createProvider("fake", { fake: createFakeProvider([{ text: "ok" }]) });
    await expect(p.generate(req())).resolves.toMatchObject({ text: "ok" });
  });
});

import { AI_PROVIDER_IDS, type AiProviderId } from "@teamboard/shared/ai";
import { RECORDINGS as AGENT_RECORDINGS } from "../../../fixtures/llm/agent";
import { RECORDINGS } from "../../../fixtures/llm/replay";
import { createClaudeCliProvider, type ClaudeCliOptions } from "./claude-cli";
import { createFakeProvider } from "./fake";
import { LlmError, type LlmChunk, type LlmProvider, type LlmRequest } from "./provider";
import { createReplayProvider, type RecordingIndex } from "./replay";
import { withSpan, withStreamSpan } from "@/server/observability/otel";

export * from "./provider";
export { authorizeAiCall, DailyGuardExhausted, type AuthorizeOptions } from "./budget";
export { runCharged } from "./charged";
export { recordAiCall, estimateCostUsd, PRICE_TABLE, type AiCallRecord } from "./calls";
export { createClaudeCliProvider, buildArgs, type ClaudeCliOptions } from "./claude-cli";
export { createFakeProvider, type FakeProvider, type FakeScript, type FakeStep } from "./fake";
export { createReplayProvider, replayKey, normalizeInput, type Recording } from "./replay";

export type ProviderOptions = {
  recordings?: RecordingIndex;
  fake?: LlmProvider;
  cli?: ClaudeCliOptions;
};

const spanAttrs = (provider: AiProviderId, req: LlmRequest) => ({
  "ai.provider": provider,
  "ai.feature": req.feature,
  "ai.model": req.model,
});

/** Wraps a provider so every call runs inside an `@opentelemetry/api` span (no-op without an SDK). */
export function instrument(inner: LlmProvider): LlmProvider {
  return {
    id: inner.id,
    generate: (req) =>
      withSpan("llm.generate", spanAttrs(inner.id, req), async (span) => {
        const res = await inner.generate(req);
        span.setAttributes({
          "ai.input_tokens": res.usage.inputTokens,
          "ai.output_tokens": res.usage.outputTokens,
          "ai.latency_ms": res.latencyMs,
        });
        return res;
      }),
    stream: (req) =>
      withStreamSpan("llm.stream", spanAttrs(inner.id, req), async function* (span) {
        for await (const c of inner.stream(req) as AsyncIterable<LlmChunk>) {
          if (c.type === "done") {
            span.setAttributes({
              "ai.input_tokens": c.usage.inputTokens,
              "ai.output_tokens": c.usage.outputTokens,
              "ai.latency_ms": c.latencyMs,
            });
          }
          yield c;
        }
      }),
  };
}

/** Builds the provider for an ID without reading the environment. */
export function createProvider(id: AiProviderId, opts: ProviderOptions = {}): LlmProvider {
  switch (id) {
    case "replay":
      return instrument(
        createReplayProvider(opts.recordings ?? { ...RECORDINGS, ...AGENT_RECORDINGS }),
      );
    case "fake":
      return instrument(opts.fake ?? createFakeProvider());
    case "claude-cli":
      return instrument(createClaudeCliProvider(opts.cli));
  }
}

function configuredId(): AiProviderId {
  const raw = process.env.AI_PROVIDER?.trim() || "replay";
  const id = AI_PROVIDER_IDS.find((p) => p === raw);
  if (!id)
    throw new LlmError(
      "not_configured",
      `AI_PROVIDER must be one of ${AI_PROVIDER_IDS.join(", ")}`,
    );
  return id;
}

/** The provider selected by `AI_PROVIDER` (default `replay`). */
export function getLlmProvider(opts: ProviderOptions = {}): LlmProvider {
  return createProvider(configuredId(), opts);
}

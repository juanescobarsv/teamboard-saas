import { Unavailable } from "@teamboard/shared/errors";
import type { AiProviderId, LlmModel } from "@teamboard/shared/ai";

export type LlmRequest = {
  /** Stable feature name, part of the replay key (for example `nl_task_draft`). */
  feature: string;
  model: LlmModel;
  system: string;
  user: string;
  maxOutputTokens: number;
  signal?: AbortSignal;
};

export type LlmUsage = { inputTokens: number; outputTokens: number };

export type LlmResult = {
  text: string;
  usage: LlmUsage;
  /** Concrete model that answered (the recording's model for replay). */
  model: string;
  latencyMs: number;
};

export type LlmChunk =
  | { type: "delta"; text: string }
  | { type: "done"; usage: LlmUsage; model: string; latencyMs: number };

/**
 * Structured output is parsed and validated by callers, never by the provider. Failures are
 * `AppError`s: `ReplayMiss` (code `replay_miss`) for an unrecorded input, `LlmError` (code
 * `unavailable`) for everything a live provider can do wrong.
 */
export interface LlmProvider {
  readonly id: AiProviderId;
  generate(req: LlmRequest): Promise<LlmResult>;
  /** Yields `delta` chunks and ends with exactly one `done` chunk. */
  stream(req: LlmRequest): AsyncIterable<LlmChunk>;
}

export type LlmErrorKind =
  | "binary_missing"
  | "timeout"
  | "exit"
  | "unparsable"
  | "aborted"
  | "not_configured"
  | "script_exhausted";

/** A provider could not produce an answer. Maps to `unavailable` (HTTP 503). */
export class LlmError extends Unavailable {
  constructor(
    readonly kind: LlmErrorKind,
    message?: string,
  ) {
    super(message ?? `llm provider failed: ${kind}`);
    this.name = "LlmError";
  }
}

/** Only these providers spend real model capacity and therefore consume the daily guard. */
export function isLiveProvider(id: AiProviderId): boolean {
  return id === "claude-cli";
}

/** Collects a stream into a result; shared by providers that implement `generate` over `stream`. */
export async function collect(chunks: AsyncIterable<LlmChunk>): Promise<LlmResult> {
  let text = "";
  for await (const c of chunks) {
    if (c.type === "delta") text += c.text;
    else return { text, usage: c.usage, model: c.model, latencyMs: c.latencyMs };
  }
  throw new LlmError("unparsable", "stream ended without a done chunk");
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new LlmError("aborted", "request aborted");
}

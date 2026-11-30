import { createHash } from "node:crypto";
import { ReplayMiss } from "@teamboard/shared/errors";
import {
  collect,
  throwIfAborted,
  type LlmChunk,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
} from "./provider";

/** A committed recording (`fixtures/llm/replay/<key>.json`). */
export type Recording = {
  key: string;
  feature: string;
  input: { system: string; user: string };
  chunks: string[];
  usage: LlmUsage;
  model: string;
  /** ISO date the recording was made. */
  date: string;
  /** Provider that produced it (`claude-cli`); absent on recordings made before T33. */
  provider?: string;
};

/**
 * Normalization applied to both the recorded and the replayed input: Unicode NFC, collapsed
 * whitespace, and ISO dates replaced by a placeholder so a prompt that carries "today" still
 * hits the recording made on another day (ADR-027; callers re-anchor date offsets).
 */
export function normalizeInput(text: string): string {
  return text
    .normalize("NFC")
    .replace(/\d{4}-\d{2}-\d{2}/g, "<date>")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Replay key: `sha256(feature + normalized input)`, hex. Model and token limit are not part of it.
 * Prompts must use relative dates ("tomorrow", "in 3 days") and no weekday names: ISO dates are
 * normalized away, so absolute dates or weekdays would make distinct inputs collide or drift.
 */
export function replayKey(feature: string, input: { system: string; user: string }): string {
  const body = `${normalizeInput(input.system)}\u0000${normalizeInput(input.user)}`;
  return createHash("sha256").update(`${feature}\u0000${body}`).digest("hex");
}

export type RecordingIndex = Readonly<Record<string, Recording>>;

/** Serves recordings by key; a miss is a typed `replay_miss`. Chunks are streamed as recorded. */
export function createReplayProvider(recordings: RecordingIndex): LlmProvider {
  const lookup = (req: LlmRequest): Recording => {
    const rec = recordings[replayKey(req.feature, req)];
    if (!rec) throw new ReplayMiss(`no recording for feature ${req.feature}`);
    return rec;
  };

  async function* run(req: LlmRequest): AsyncGenerator<LlmChunk> {
    throwIfAborted(req.signal);
    const started = Date.now();
    const rec = lookup(req);
    for (const text of rec.chunks) yield { type: "delta", text };
    yield { type: "done", usage: rec.usage, model: rec.model, latencyMs: Date.now() - started };
  }

  return {
    id: "replay",
    generate: (req) => collect(run(req)),
    stream: (req) => run(req),
  };
}

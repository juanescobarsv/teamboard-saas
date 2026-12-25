import type { SummaryItem } from "@teamboard/shared/ai";
import type { ErrorCode } from "@teamboard/shared/errors";
import { AppError } from "@teamboard/shared/errors";
import type { SummaryCounts, SummaryInput } from "@/server/repo/summary";
import { createLineSplitter, validateLine } from "./citations";
import {
  SUMMARY_FEATURE,
  SUMMARY_MAX_ITEMS,
  SUMMARY_MAX_OUTPUT_TOKENS,
  SUMMARY_MODEL,
  SUMMARY_SYSTEM,
  summaryUserPrompt,
} from "./prompts/summary";
import type { LlmChunk, LlmRequest, LlmUsage } from "./provider";

/** Frames the route streams as JSON Lines. Only validated content reaches `item`. */
export type SummaryFrame =
  | ({ type: "counts"; truncated: boolean } & SummaryCounts)
  | ({ type: "item" } & SummaryItem)
  | { type: "flag"; reason: "citation_removed"; removed: string[] }
  | { type: "flag"; reason: "line_dropped"; why: "unparsable" | "invalid" | "over_limit" }
  | {
      type: "done";
      /** True when the answer is a committed recording, not a live model call. */
      recording: boolean;
      /** Last day of the seeded week a recording describes; absent for a live answer. */
      weekEnding?: string;
      items: number;
      ok: boolean;
      error?: ErrorCode;
      noActivity?: boolean;
    };

export const NO_ACTIVITY_TEXT = "No activity on this board in the last 7 days.";

/** The fixed answer for an empty window: no provider call, no quota. */
export function noActivityFrames(input: SummaryInput): SummaryFrame[] {
  return [
    { type: "counts", truncated: false, ...input.counts },
    { type: "item", kind: "highlight", text: NO_ACTIVITY_TEXT, citations: [] },
    { type: "done", recording: false, items: 1, ok: true, noActivity: true },
  ];
}

/** Task numbers the model may cite: every task it was shown. */
export function allowedCitations(input: SummaryInput): Set<string> {
  const out = new Set<string>();
  for (const t of input.tasks) out.add(`T${t.number}`);
  for (const e of input.events) if (e.taskNumber !== null) out.add(`T${e.taskNumber}`);
  return out;
}

export function buildSummaryRequest(input: SummaryInput, signal?: AbortSignal): LlmRequest {
  return {
    feature: SUMMARY_FEATURE,
    model: SUMMARY_MODEL,
    system: SUMMARY_SYSTEM,
    user: summaryUserPrompt({
      boardName: input.boardName,
      events: input.events,
      tasks: input.tasks,
      truncated: input.eventsTruncated,
    }),
    maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS,
    signal,
  };
}

export type StreamStats = {
  items: number;
  usage?: LlmUsage;
  model?: string;
  latencyMs?: number;
  ok: boolean;
  error?: ErrorCode;
};

/**
 * Turns the provider's text stream into frames, validating JSON Lines line by line. `first` is a
 * chunk the caller already pulled (to detect a replay miss before any byte is streamed).
 */
export async function* summaryFrames(opts: {
  input: SummaryInput;
  first: IteratorResult<LlmChunk>;
  rest: AsyncIterator<LlmChunk>;
  recording: boolean;
  weekEnding?: string;
  stats: StreamStats;
}): AsyncGenerator<SummaryFrame> {
  const { input, stats } = opts;
  const allowed = allowedCitations(input);
  const splitter = createLineSplitter();
  yield { type: "counts", truncated: input.truncated, ...input.counts };

  const handle = function* (line: string): Generator<SummaryFrame> {
    const res = validateLine(line, allowed);
    if (!res.ok) {
      if (res.reason !== "empty") yield { type: "flag", reason: "line_dropped", why: res.reason };
      return;
    }
    if (stats.items >= SUMMARY_MAX_ITEMS) {
      yield { type: "flag", reason: "line_dropped", why: "over_limit" };
      return;
    }
    if (res.removed.length)
      yield { type: "flag", reason: "citation_removed", removed: res.removed };
    stats.items += 1;
    yield { type: "item", ...res.item };
  };

  try {
    let step = opts.first;
    while (!step.done) {
      const chunk = step.value;
      if (chunk.type === "delta") {
        for (const line of splitter.push(chunk.text)) yield* handle(line);
      } else {
        stats.usage = chunk.usage;
        stats.model = chunk.model;
        stats.latencyMs = chunk.latencyMs;
      }
      step = await opts.rest.next();
    }
    for (const line of splitter.flush()) yield* handle(line);
    stats.ok = true;
  } catch (err) {
    stats.ok = false;
    stats.error = err instanceof AppError ? err.code : "unavailable";
  }
  yield {
    type: "done",
    recording: opts.recording,
    ...(opts.weekEnding ? { weekEnding: opts.weekEnding } : {}),
    items: stats.items,
    ok: stats.ok,
    ...(stats.error ? { error: stats.error } : {}),
  };
}

export const encodeFrame = (frame: SummaryFrame): string => `${JSON.stringify(frame)}\n`;

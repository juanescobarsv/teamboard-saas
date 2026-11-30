import { createHash } from "node:crypto";

export type ToolCallRecord = {
  seq: number;
  tool: string;
  /** The arguments exactly as the caller supplied them. */
  args: unknown;
  ok: boolean;
  errorCode?: string;
  /** Short fingerprint of the result, for "evidence tool calls" in the UI; never the full data. */
  resultDigest: { sha256: string; bytes: number; preview: string };
  at: string;
};

const PREVIEW_CHARS = 200;

export function digestOf(result: unknown): ToolCallRecord["resultDigest"] {
  const text = JSON.stringify(result) ?? "";
  return {
    sha256: createHash("sha256").update(text).digest("hex").slice(0, 16),
    bytes: Buffer.byteLength(text),
    preview: text.slice(0, PREVIEW_CHARS),
  };
}

/** Captures every tool call of one run, in order. */
export class ToolCallRecorder {
  private readonly log: ToolCallRecord[] = [];

  record(entry: Omit<ToolCallRecord, "seq" | "at" | "resultDigest"> & { result: unknown }): void {
    const { result, ...rest } = entry;
    this.log.push({
      ...rest,
      seq: this.log.length + 1,
      resultDigest: digestOf(result),
      at: new Date().toISOString(),
    });
  }

  calls(): readonly ToolCallRecord[] {
    return this.log;
  }
}

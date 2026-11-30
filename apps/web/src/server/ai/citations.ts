import { SummaryItemSchema, type SummaryItem } from "@teamboard/shared/ai";

export type LineResult =
  | { ok: true; item: SummaryItem; removed: string[] }
  | { ok: false; reason: "empty" | "unparsable" | "invalid" };

/**
 * Keeps only citations that name a task of the input set; the rest are removed and reported. The
 * model never decides what counts as a valid citation.
 */
export function stripCitations<T extends { citations: string[] }>(
  item: T,
  allowed: ReadonlySet<string>,
): { item: T; removed: string[] } {
  const kept: string[] = [];
  const removed: string[] = [];
  for (const c of item.citations) {
    if (allowed.has(c)) {
      if (!kept.includes(c)) kept.push(c);
    } else removed.push(c);
  }
  return { item: { ...item, citations: kept }, removed };
}

/** Validates one JSON Lines line from the model; a line that fails never reaches the client. */
export function validateLine(line: string, allowed: ReadonlySet<string>): LineResult {
  const text = line.trim();
  if (!text) return { ok: false, reason: "empty" };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: "unparsable" };
  }
  const parsed = SummaryItemSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const { item, removed } = stripCitations(parsed.data, allowed);
  return { ok: true, item, removed };
}

/** Splits a text stream into lines; `flush` returns the unterminated tail. */
export function createLineSplitter(maxLine = 4000) {
  let buf = "";
  return {
    push(chunk: string): string[] {
      buf += chunk;
      const parts = buf.split("\n");
      buf = parts.pop() ?? "";
      if (buf.length > maxLine) buf = ""; // a runaway line is dropped, not buffered forever
      return parts;
    },
    flush(): string[] {
      const rest = buf;
      buf = "";
      return rest.trim() ? [rest] : [];
    },
  };
}

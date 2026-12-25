"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Badge, Button, Meter, Panel } from "@/components/ui";
import { SafeText } from "./safe-text";
import { classifyFailure, FailureNotice, type AiFailure } from "./states";

type Counts = { created: number; completed: number; overdue: number };
type Item = { kind: "highlight" | "risk" | "next"; text: string; citations: string[] };

type Frame =
  | ({ type: "counts"; truncated: boolean } & Counts)
  | ({ type: "item" } & Item)
  | { type: "flag"; reason: "citation_removed"; removed: string[] }
  | { type: "flag"; reason: "line_dropped"; why: string }
  | {
      type: "done";
      recording: boolean;
      weekEnding?: string;
      items: number;
      ok: boolean;
      error?: string;
      noActivity?: boolean;
    };

export type SummaryViewProps = {
  boardId: string;
  boardName: string;
  /** Task number (`T17`) to task id, so citations link to the task. */
  taskIds: Record<string, string>;
  usage: { used: number; limit: number };
  canGenerate: boolean;
  /** Tests inject a fetch; production uses `fetch`. */
  fetchImpl?: typeof fetch;
};

const KIND_LABEL: Record<Item["kind"], string> = {
  highlight: "Highlights",
  risk: "Risks",
  next: "Next steps",
};
const KINDS: Item["kind"][] = ["highlight", "risk", "next"];

/** Parses NDJSON frames as they arrive; a trailing partial line waits for the next chunk. */
export async function* readFrames(body: ReadableStream<Uint8Array>): AsyncGenerator<Frame> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const parse = (line: string): Frame | null => {
    if (!line.trim()) return null;
    try {
      return JSON.parse(line) as Frame;
    } catch {
      return null;
    }
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let nl = buffer.indexOf("\n");
    while (nl >= 0) {
      const f = parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      if (f) yield f;
      nl = buffer.indexOf("\n");
    }
    if (done) break;
  }
  const rest = parse(buffer);
  if (rest) yield rest;
}

type State = {
  status: "idle" | "streaming" | "done" | "failed";
  counts?: Counts;
  truncated: boolean;
  items: Item[];
  removed: number;
  recording: boolean;
  weekEnding?: string;
  noActivity: boolean;
  failure?: AiFailure;
};

const INITIAL: State = {
  status: "idle",
  truncated: false,
  items: [],
  removed: 0,
  recording: false,
  noActivity: false,
};

export function SummaryView({
  boardId,
  boardName,
  taskIds,
  usage,
  canGenerate,
  fetchImpl,
}: SummaryViewProps) {
  const router = useRouter();
  const [s, setS] = useState<State>(INITIAL);
  const abort = useRef<AbortController | null>(null);

  async function generate() {
    abort.current?.abort();
    const ctl = new AbortController();
    abort.current = ctl;
    setS({ ...INITIAL, status: "streaming" });
    try {
      const res = await (fetchImpl ?? fetch)("/api/ai/summary", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ boardId }),
        signal: ctl.signal,
      });
      if (!res.ok || !res.body) {
        let code: string | undefined;
        let message: string | undefined;
        try {
          const j = (await res.json()) as { error?: { code?: string; message?: string } };
          code = j.error?.code;
          message = j.error?.message;
        } catch {
          /* not JSON */
        }
        setS({ ...INITIAL, status: "failed", failure: classifyFailure(code, message) });
        return;
      }
      for await (const f of readFrames(res.body)) {
        setS((p) => reduce(p, f));
      }
      setS((p) => (p.status === "streaming" ? { ...p, status: "done" } : p));
      router.refresh(); // refreshes the usage meter
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      setS((p) => ({ ...p, status: "failed", failure: "unavailable" }));
    }
  }

  const busy = s.status === "streaming";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-text">{`Weekly summary: ${boardName}`}</h2>
          {s.recording && <Badge>recording</Badge>}
        </div>
        <Button variant="primary" onClick={generate} disabled={!canGenerate || busy}>
          {busy ? "Generating..." : s.status === "idle" ? "Generate summary" : "Regenerate"}
        </Button>
      </div>

      <Meter
        label="AI actions this month"
        value={usage.used}
        max={usage.limit}
        className="max-w-xs"
      />

      {s.status === "failed" && s.failure && <FailureNotice failure={s.failure} subject="board" />}

      {s.weekEnding && (
        <p role="note" className="max-w-prose text-[12px] text-text-2">
          {`Recorded model answer for the seeded week ending ${s.weekEnding}. The text does not include later changes to this board.`}
        </p>
      )}

      {s.counts && (
        <dl className="grid grid-cols-3 gap-3" aria-label="Counts for the week">
          {(
            [
              ["Created", s.counts.created],
              ["Completed", s.counts.completed],
              ["Overdue", s.counts.overdue],
            ] as const
          ).map(([label, n]) => (
            <div key={label} className="rounded-panel border border-border p-3">
              <dt className="text-[12px] text-text-2">{label}</dt>
              <dd className="font-mono text-xl tabular-nums text-text">{n}</dd>
            </div>
          ))}
        </dl>
      )}

      {s.truncated && (
        <p role="status" className="text-[12px] text-text-2">
          This board had more activity than fits in one summary. Only the most recent events and
          tasks were used.
        </p>
      )}

      <div aria-live="polite" className="flex flex-col gap-3">
        {KINDS.map((kind) => {
          const items = s.items.filter((i) => i.kind === kind);
          if (items.length === 0) return null;
          return (
            <Panel key={kind} title={KIND_LABEL[kind]}>
              <ul className="flex flex-col divide-y divide-border">
                {items.map((it, i) => (
                  <li key={i} className="flex flex-col gap-1 px-3 py-2 text-[13px] text-text">
                    <span>
                      <SafeText text={it.text} />
                    </span>
                    {it.citations.length > 0 && (
                      <span className="flex flex-wrap gap-1.5 text-[12px]">
                        {it.citations.map((c) => {
                          const id = taskIds[c];
                          return id ? (
                            <a
                              key={c}
                              href={`/boards/${boardId}`}
                              title={`Open the board to find ${c}`}
                              className="font-mono text-accent underline"
                            >
                              {c}
                            </a>
                          ) : (
                            <span key={c} className="font-mono text-text-3">
                              {c}
                            </span>
                          );
                        })}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </Panel>
          );
        })}
      </div>

      {s.removed > 0 && (
        <p role="status" className="text-[12px] text-text-2">
          {`${s.removed} ${s.removed === 1 ? "reference" : "references"} removed because ${s.removed === 1 ? "it" : "they"} did not match any task on this board.`}
        </p>
      )}
    </div>
  );
}

function reduce(p: State, f: Frame): State {
  switch (f.type) {
    case "counts":
      return {
        ...p,
        counts: { created: f.created, completed: f.completed, overdue: f.overdue },
        truncated: f.truncated,
      };
    case "item":
      return { ...p, items: [...p.items, { kind: f.kind, text: f.text, citations: f.citations }] };
    case "flag":
      return f.reason === "citation_removed" ? { ...p, removed: p.removed + f.removed.length } : p;
    case "done":
      return {
        ...p,
        status: f.ok ? "done" : "failed",
        failure: f.ok ? undefined : classifyFailure(f.error),
        recording: f.recording,
        weekEnding: f.weekEnding,
        noActivity: !!f.noActivity,
      };
  }
}

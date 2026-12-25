import Link from "next/link";
import type { AgentRunMeta, ToolEvidence } from "@teamboard/shared/agent";
import { Badge, Skeleton } from "@/components/ui";
import { classifyFailure, FailureNotice, type AiFailure } from "./states";

export type ActionResult<T> =
  { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

export function failureOf(res: { ok: false; error: { code: string; message: string } }): AiFailure {
  return classifyFailure(res.error.code, res.error.message);
}

/** Tabs between the AI pages of one board. */
export function BoardAiNav({
  boardId,
  current,
}: {
  boardId: string;
  current: "summary" | "triage" | "bottlenecks";
}) {
  const items = [
    ["summary", "Weekly summary"],
    ["triage", "Triage"],
    ["bottlenecks", "Bottlenecks"],
  ] as const;
  return (
    <nav
      aria-label="AI tools for this board"
      className="flex gap-1 border-b border-border pb-2 text-[13px]"
    >
      {items.map(([key, label]) => (
        <Link
          key={key}
          href={`/boards/${boardId}/${key}`}
          aria-current={current === key ? "page" : undefined}
          className={
            current === key
              ? "rounded-control bg-raised px-2 py-1 font-medium text-text"
              : "rounded-control px-2 py-1 text-text-2 hover:bg-raised hover:text-text"
          }
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function RunningState({ label }: { label: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="flex flex-col gap-2">
      <p className="text-[13px] text-text-2">{label}</p>
      <Skeleton className="h-16 w-full" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

export function RunFailure({ failure }: { failure: AiFailure }) {
  return <FailureNotice failure={failure} subject="board" />;
}

export function InvalidAnswer() {
  return (
    <p role="status" className="rounded-panel border border-border p-3 text-[13px] text-text-2">
      The model&apos;s answer did not pass validation, so nothing is shown. Nothing was changed. Try
      again.
    </p>
  );
}

/** Tokens, cost, provider and what validation removed, for one run. */
export function RunSummaryLine({ meta }: { meta: AgentRunMeta }) {
  const cost = Number(meta.costEstimateUsd);
  return (
    <div className="flex flex-col gap-1">
      {meta.provider === "replay" && (
        <p role="note" className="max-w-prose text-[12px] text-text-2">
          Recorded run on the seeded data: the tool calls run again on the current data, the
          model&apos;s answer does not change.
        </p>
      )}
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-text-2">
        <Badge>{meta.provider === "replay" ? "recording" : meta.provider}</Badge>
        <span className="font-mono tabular-nums">{`${meta.usage.inputTokens + meta.usage.outputTokens} tokens`}</span>
        <span className="font-mono tabular-nums">
          {cost > 0 ? `~$${cost.toFixed(4)}` : "$0 (recorded or subscription run)"}
        </span>
        <span>{`${meta.toolCalls.length} tool ${meta.toolCalls.length === 1 ? "call" : "calls"}`}</span>
        {meta.dropped > 0 && (
          <span>{`${meta.dropped} model ${meta.dropped === 1 ? "item" : "items"} removed by validation`}</span>
        )}
      </p>
    </div>
  );
}

/** The recorded MCP tool calls behind a result. A native disclosure: keyboard and screen reader friendly. */
export function EvidenceList({
  calls,
  label = "Evidence: tool calls",
}: {
  calls: readonly ToolEvidence[];
  label?: string;
}) {
  return (
    <details className="group rounded-control border border-border text-[12px]">
      <summary className="cursor-pointer select-none px-2 py-1.5 text-text-2 hover:text-text">
        {`${label} (${calls.length})`}
      </summary>
      <ol className="flex flex-col divide-y divide-border border-t border-border">
        {calls.map((c) => (
          <li key={c.seq} className="flex flex-col gap-1 px-2 py-1.5">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-text-3">{`#${c.seq}`}</span>
              <code className="font-mono text-text">{c.tool}</code>
              <Badge>{c.ok ? "ok" : (c.errorCode ?? "failed")}</Badge>
              <span className="font-mono text-text-3" title="SHA-256 prefix and size of the result">
                {`${c.digest.sha256} · ${c.digest.bytes} B`}
              </span>
            </span>
            {c.args === null ? (
              <span className="text-text-3">
                Arguments and result preview are visible to owners and admins.
              </span>
            ) : (
              <>
                <code className="break-all font-mono text-text-2">{JSON.stringify(c.args)}</code>
                {c.digest.preview && (
                  <code className="break-all font-mono text-text-3">{c.digest.preview}</code>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

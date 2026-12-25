"use client";

import { useState } from "react";
import { auditDigest } from "@/app/_actions/ai-agent";
import { Button, EmptyState, Panel, StatusBadge } from "@/components/ui";
import type { AuditDigestResult } from "@/server/endpoints/ai-agent";
import {
  EvidenceList,
  failureOf,
  InvalidAnswer,
  RunFailure,
  RunningState,
  RunSummaryLine,
  type ActionResult,
} from "./agent-parts";
import { SafeText } from "./safe-text";
import type { AiFailure } from "./states";

export type AuditDigestViewProps = {
  run?: (input: Record<string, never>) => Promise<ActionResult<AuditDigestResult>>;
};

/** Weekly audit summary: every sentence cites audit event IDs that exist in this organization. */
export function AuditDigestView({ run = auditDigest }: AuditDigestViewProps) {
  const [state, setState] = useState<{
    status: "idle" | "running" | "done" | "failed";
    data?: AuditDigestResult;
    failure?: AiFailure;
  }>({ status: "idle" });

  async function generate() {
    setState({ status: "running" });
    try {
      const res = await run({});
      setState(
        res.ok ? { status: "done", data: res.data } : { status: "failed", failure: failureOf(res) },
      );
    } catch {
      setState({ status: "failed", failure: "unavailable" });
    }
  }

  const busy = state.status === "running";
  const data = state.data;
  return (
    <Panel
      title="Weekly audit summary"
      actions={
        <Button variant="primary" onClick={generate} disabled={busy} className="my-1">
          {busy ? "Summarizing..." : state.status === "idle" ? "Summarize the week" : "Run again"}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 p-3" aria-live="polite">
        {state.status === "idle" && (
          <p className="text-[12px] text-text-2">
            An AI agent reads the audit log through a read-only tool and summarizes it. Each
            sentence cites the audit events it rests on; citations that do not exist in this
            organization are removed.
          </p>
        )}
        {busy && <RunningState label="The agent is reading the audit log" />}
        {state.status === "failed" && state.failure && <RunFailure failure={state.failure} />}
        {state.status === "done" && data && (
          <>
            <RunSummaryLine meta={data.meta} />
            {data.invalid ? (
              <InvalidAnswer />
            ) : data.items.length === 0 ? (
              <EmptyState
                title="Nothing to report"
                description="No summary sentence had a valid citation."
              />
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.items.map((it, i) => (
                  <li key={i} className="flex flex-col gap-1 py-2 text-[13px] text-text">
                    <span className="flex flex-wrap items-center gap-2">
                      {it.kind === "risk" ? (
                        <StatusBadge status="warning">Review</StatusBadge>
                      ) : (
                        <StatusBadge status="good">Highlight</StatusBadge>
                      )}
                      <SafeText text={it.text} />
                    </span>
                    <span
                      className="flex flex-wrap gap-1.5 text-[12px]"
                      aria-label="Cited audit events"
                    >
                      {it.citations.map((c) => (
                        <code
                          key={c}
                          title={`Audit event ${c}`}
                          className="rounded-tag border border-border px-1 font-mono text-text-2"
                        >
                          {c.slice(0, 8)}
                        </code>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {data.removedCitations > 0 && (
              <p role="status" className="text-[12px] text-text-2">
                {`${data.removedCitations} ${data.removedCitations === 1 ? "citation" : "citations"} removed because no such audit event exists in this organization.`}
              </p>
            )}
            <EvidenceList calls={data.meta.toolCalls} label="Tool calls of this run" />
          </>
        )}
      </div>
    </Panel>
  );
}

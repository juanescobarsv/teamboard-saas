"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { bottlenecksRun } from "@/app/_actions/ai-agent";
import { Button, EmptyState, Meter, Panel, StatusBadge } from "@/components/ui";
import type { BottlenecksRunResult } from "@/server/endpoints/ai-agent";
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

const KIND_LABEL = {
  growing_queue: "Growing queue",
  blocked_or_stale: "Blocked or stale",
  overloaded_assignee: "Overloaded assignee",
} as const;
const SEVERITY = { low: "warning", medium: "serious", high: "critical" } as const;

export type BottlenecksViewProps = {
  boardId: string;
  boardName: string;
  usage: { used: number; limit: number };
  canGenerate: boolean;
  run?: (input: { boardId: string }) => Promise<ActionResult<BottlenecksRunResult>>;
};

export function BottlenecksView({
  boardId,
  boardName,
  usage,
  canGenerate,
  run = bottlenecksRun,
}: BottlenecksViewProps) {
  const router = useRouter();
  const [state, setState] = useState<{
    status: "idle" | "running" | "done" | "failed";
    data?: BottlenecksRunResult;
    failure?: AiFailure;
  }>({ status: "idle" });

  async function generate() {
    setState({ status: "running" });
    try {
      const res = await run({ boardId });
      setState(
        res.ok ? { status: "done", data: res.data } : { status: "failed", failure: failureOf(res) },
      );
      if (res.ok) router.refresh(); // refreshes the usage meter
    } catch {
      setState({ status: "failed", failure: "unavailable" });
    }
  }

  const busy = state.status === "running";
  const data = state.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text">{`Bottlenecks: ${boardName}`}</h2>
        <Button variant="primary" onClick={generate} disabled={!canGenerate || busy}>
          {busy ? "Analyzing..." : state.status === "idle" ? "Find bottlenecks" : "Run again"}
        </Button>
      </div>
      <p className="max-w-prose text-[12px] text-text-2">
        Every finding lists the read-only tool calls it rests on. A finding without a recorded call
        is discarded.
      </p>
      <Meter
        label="AI actions this month"
        value={usage.used}
        max={usage.limit}
        className="max-w-xs"
      />
      {!canGenerate && (
        <p role="note" className="text-[12px] text-text-2">
          Your role cannot run AI features.
        </p>
      )}

      {busy && <RunningState label="The agent is analyzing the board" />}
      {state.status === "failed" && state.failure && <RunFailure failure={state.failure} />}

      {state.status === "done" && data && (
        <div className="flex flex-col gap-3" aria-live="polite">
          <RunSummaryLine meta={data.meta} />
          {data.invalid ? (
            <InvalidAnswer />
          ) : data.findings.length === 0 ? (
            <Panel title="Findings">
              <EmptyState
                title="No bottlenecks found"
                description="Queues, ages and workloads on this board look balanced."
              />
            </Panel>
          ) : (
            <Panel title={`Findings (${data.findings.length})`}>
              <ul className="flex flex-col divide-y divide-border">
                {data.findings.map((f, i) => (
                  <li key={i} className="flex flex-col gap-2 px-3 py-2.5 text-[13px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge
                        status={SEVERITY[f.severity]}
                      >{`${f.severity} severity`}</StatusBadge>
                      <span className="text-[12px] text-text-2">{KIND_LABEL[f.kind]}</span>
                      <span className="font-medium text-text">
                        <SafeText text={f.subject} />
                      </span>
                    </div>
                    <p className="text-text-2">
                      <SafeText text={f.summary} />
                    </p>
                    <EvidenceList calls={f.evidence} label="Evidence" />
                  </li>
                ))}
              </ul>
            </Panel>
          )}
          <EvidenceList calls={data.meta.toolCalls} label="All tool calls of this run" />
        </div>
      )}
    </div>
  );
}

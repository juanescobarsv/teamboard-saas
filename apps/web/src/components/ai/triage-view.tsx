"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { SuggestionSource } from "@teamboard/shared/agent";
import { triageApply, triageRun } from "@/app/_actions/ai-agent";
import { Badge, Button, EmptyState, Meter, Panel } from "@/components/ui";
import type { TriageRunResult } from "@/server/endpoints/ai-agent";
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

type Row = "pending" | "applying" | "applied" | "rejected" | "failed";

type Suggestion = TriageRunResult["suggestions"][number];

export type TriageViewProps = {
  boardId: string;
  boardName: string;
  members: { id: string; name: string }[];
  usage: { used: number; limit: number };
  canGenerate: boolean;
  canApply: boolean;
  /** Tests inject the actions; production uses the server actions. */
  run?: (input: { boardId: string }) => Promise<ActionResult<TriageRunResult>>;
  apply?: (input: {
    boardId: string;
    taskId: string;
    version: number;
    priority: Suggestion["priority"];
    assigneeId: string | null;
    proof: string;
    source: SuggestionSource;
  }) => Promise<ActionResult<unknown>>;
};

export function TriageView({
  boardId,
  boardName,
  members,
  usage,
  canGenerate,
  canApply,
  run = triageRun,
  apply = triageApply,
}: TriageViewProps) {
  const router = useRouter();
  const [state, setState] = useState<{
    status: "idle" | "running" | "done" | "failed";
    data?: TriageRunResult;
    failure?: AiFailure;
  }>({ status: "idle" });
  const [rows, setRows] = useState<Record<string, Row>>({});
  const names = new Map(members.map((m) => [m.id, m.name]));
  const who = (id: string | null) => (id ? (names.get(id) ?? "Unknown member") : "Unassigned");

  async function generate() {
    setState({ status: "running" });
    setRows({});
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

  async function approve(s: Suggestion, data: TriageRunResult) {
    setRows((r) => ({ ...r, [s.taskId]: "applying" }));
    try {
      const res = await apply({
        boardId,
        taskId: s.taskId,
        version: s.version,
        priority: s.priority,
        assigneeId: s.assigneeId,
        proof: s.proof,
        source: { feature: "backlog_triage", provider: data.meta.provider, runId: data.meta.runId },
      });
      setRows((r) => ({ ...r, [s.taskId]: res.ok ? "applied" : "failed" }));
    } catch {
      setRows((r) => ({ ...r, [s.taskId]: "failed" }));
    }
  }

  const busy = state.status === "running";
  const data = state.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold text-text">{`Backlog triage: ${boardName}`}</h2>
        <Button variant="primary" onClick={generate} disabled={!canGenerate || busy}>
          {busy
            ? "Reading the backlog..."
            : state.status === "idle"
              ? "Suggest priorities"
              : "Run again"}
        </Button>
      </div>
      <p className="max-w-prose text-[12px] text-text-2">
        An agent reads this board through read-only tools and suggests priorities and owners.
        Nothing changes until you approve a suggestion. Task text is treated as untrusted data.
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

      {busy && <RunningState label="The agent is reading the backlog" />}
      {state.status === "failed" && state.failure && <RunFailure failure={state.failure} />}

      {state.status === "done" && data && (
        <div className="flex flex-col gap-3" aria-live="polite">
          <RunSummaryLine meta={data.meta} />
          {data.invalid ? (
            <InvalidAnswer />
          ) : data.suggestions.length === 0 ? (
            <Panel title="Suggestions">
              <EmptyState
                title="Nothing to change"
                description="The agent found no open task whose priority or owner it would change."
              />
            </Panel>
          ) : (
            <Panel title={`Suggestions (${data.suggestions.length})`}>
              <ul className="flex flex-col divide-y divide-border">
                {data.suggestions.map((s) => {
                  const row = rows[s.taskId] ?? "pending";
                  const done = row === "applied" || row === "rejected";
                  return (
                    <li
                      key={s.taskId}
                      data-row={row}
                      className="flex flex-col gap-2 px-3 py-2.5 text-[13px]"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-text-3">{`T${s.taskNumber}`}</span>
                        <span className="min-w-0 flex-1 font-medium text-text">
                          <SafeText text={s.title} />
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[12px] text-text-2">
                        <span>Priority</span>
                        <Badge>{s.currentPriority}</Badge>
                        {s.priority !== s.currentPriority && (
                          <>
                            <span aria-hidden="true">to</span>
                            <span className="sr-only">changes to</span>
                            <Badge className="border-accent text-text">{s.priority}</Badge>
                          </>
                        )}
                        {s.assigneeId !== s.currentAssigneeId && (
                          <>
                            <span>Owner</span>
                            <Badge>{who(s.currentAssigneeId)}</Badge>
                            <span aria-hidden="true">to</span>
                            <span className="sr-only">changes to</span>
                            <Badge className="border-accent text-text">{who(s.assigneeId)}</Badge>
                          </>
                        )}
                      </div>
                      <p className="text-text-2">
                        <SafeText text={s.reason} />
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="primary"
                          onClick={() => approve(s, data)}
                          disabled={!canApply || done || row === "applying"}
                          aria-label={`Approve suggestion for T${s.taskNumber}`}
                        >
                          {row === "applying" ? "Applying..." : "Approve"}
                        </Button>
                        <Button
                          onClick={() => setRows((r) => ({ ...r, [s.taskId]: "rejected" }))}
                          disabled={done || row === "applying"}
                          aria-label={`Reject suggestion for T${s.taskNumber}`}
                        >
                          Reject
                        </Button>
                        <span role="status" className="text-[12px] text-text-2">
                          {row === "applied" && "Applied and recorded in the audit log."}
                          {row === "rejected" && "Rejected. Nothing changed."}
                          {row === "failed" &&
                            "Could not apply. The task may have changed or you lack access."}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ul>
              {!canApply && (
                <p className="border-t border-border px-3 py-2 text-[12px] text-text-2">
                  Your role can read suggestions but not apply them.
                </p>
              )}
            </Panel>
          )}
          <EvidenceList calls={data.meta.toolCalls} />
        </div>
      )}
    </div>
  );
}

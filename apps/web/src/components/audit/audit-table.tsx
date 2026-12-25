import Link from "next/link";
import { EmptyState, Table, type TableColumn } from "@/components/ui";
import { actionLabel, actorLabel, stamp, summaryText, targetText, type AuditItem } from "./format";

type Row = {
  id: string;
  actor: string;
  action: string;
  target: string;
  summary: string;
  requestId: string;
  at: string;
};

const mono = (text: string) => (
  <span className="font-mono text-[12px] tabular-nums text-text-2">{text}</span>
);

const columns: TableColumn<Row>[] = [
  { key: "actor", header: "Actor" },
  { key: "action", header: "Action" },
  { key: "target", header: "Target", render: (r) => mono(r.target) },
  {
    key: "summary",
    header: "Change",
    render: (r) => <span className="text-text-2">{r.summary}</span>,
  },
  { key: "requestId", header: "Request ID", render: (r) => mono(r.requestId) },
  { key: "at", header: "Time", render: (r) => mono(r.at) },
];

export type AuditTableProps = {
  events: AuditItem[];
  names: Record<string, string>;
  /** Cursor for the next (older) page, or null on the last page. */
  nextCursor: string | null;
};

/** The organization audit log: actor, action, target, change summary, request ID and time. */
export function AuditTable({ events, names, nextCursor }: AuditTableProps) {
  if (events.length === 0) {
    return (
      <EmptyState
        title="No audit events yet"
        description="Changes to boards, tasks and members appear here."
      />
    );
  }
  const rows: Row[] = events.map((e) => ({
    id: e.id,
    actor: actorLabel(e, names),
    action: actionLabel(e.action),
    target: targetText(e),
    summary: summaryText(e.summary),
    requestId: e.requestId ?? "none",
    at: stamp(e.createdAt),
  }));
  return (
    <div className="flex flex-col gap-3">
      <Table caption="Audit log" columns={columns} rows={rows} rowKey={(r) => r.id} />
      {nextCursor && (
        <div className="px-3 pb-3">
          <Link
            href={`/audit?cursor=${encodeURIComponent(nextCursor)}`}
            className="inline-flex min-h-11 items-center text-[13px] text-accent underline"
          >
            Older events
          </Link>
        </div>
      )}
    </div>
  );
}

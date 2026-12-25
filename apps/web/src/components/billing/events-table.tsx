"use client";

import { Badge, Button, StatusBadge, Table, type TableColumn } from "@/components/ui";
import { formatUtc, type BillingEvent } from "./format";

type Row = BillingEvent & Record<string, unknown>;

function StatusCell({ event }: { event: BillingEvent }) {
  if (event.status === "processed") return <StatusBadge status="good">Processed</StatusBadge>;
  if (event.status === "failed") return <StatusBadge status="critical">Failed</StatusBadge>;
  return (
    <StatusBadge status="warning">
      {event.hasError || event.attempts > 0 ? "Retrying" : "Received"}
    </StatusBadge>
  );
}

const mono = (value: string) => <span className="font-mono text-[12px]">{value}</span>;

export type EventsTableProps = {
  events: BillingEvent[];
  /** Fake provider only. */
  onRedeliver?: (eventId: string) => void;
  busy?: boolean;
};

/** Webhook events of the organization: status (icon plus label), attempts, deliveries, times. */
export function EventsTable({ events, onRedeliver, busy }: EventsTableProps) {
  const columns: TableColumn<Row>[] = [
    { key: "type", header: "Type" },
    { key: "id", header: "Event ID", render: (e) => mono(e.id) },
    { key: "status", header: "Status", render: (e) => <StatusCell event={e} /> },
    { key: "attempts", header: "Attempts", numeric: true },
    {
      key: "deliveryCount",
      header: "Deliveries",
      numeric: true,
      render: (e) => (
        <span className="inline-flex items-center justify-end gap-1.5">
          {e.deliveryCount}
          {e.deliveryCount > 1 && <Badge data-testid="duplicate-badge">duplicate</Badge>}
        </span>
      ),
    },
    { key: "receivedAt", header: "Received", render: (e) => mono(formatUtc(e.receivedAt)) },
    { key: "processedAt", header: "Processed", render: (e) => mono(formatUtc(e.processedAt)) },
  ];
  if (onRedeliver) {
    columns.push({
      key: "actions" as never,
      header: "",
      render: (e) => (
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => onRedeliver(e.id)}
          aria-label={`Redeliver ${e.id}`}
        >
          Redeliver
        </Button>
      ),
    });
  }
  return (
    <Table
      caption="Billing webhook events"
      columns={columns}
      rows={events as Row[]}
      rowKey={(e) => e.id}
    />
  );
}

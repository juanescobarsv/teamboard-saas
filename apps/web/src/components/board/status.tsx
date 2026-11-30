import type { RealtimeStatus } from "@/lib/realtime-client";
import { StatusBadge, type Status } from "@/components/ui";

const MAP: Record<RealtimeStatus, { status: Status; label: string }> = {
  live: { status: "good", label: "Live" },
  "catching-up": { status: "warning", label: "Catching up" },
  polling: { status: "warning", label: "Polling" },
  offline: { status: "critical", label: "Offline" },
};

/** Connection state as icon plus label. */
export function ConnectionStatus({ status }: { status: RealtimeStatus }) {
  const s = MAP[status];
  return (
    <span role="status" aria-label={`Connection: ${s.label}`} data-testid="connection-status">
      <StatusBadge status={s.status}>{s.label}</StatusBadge>
    </span>
  );
}

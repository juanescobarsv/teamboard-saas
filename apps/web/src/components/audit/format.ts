export type AuditItem = {
  id: string;
  actorType: "user" | "system";
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  summary: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
};

/** Actor display name by user ID. Unknown IDs (a removed member) fall back to a short ID. */
export function actorLabel(
  item: Pick<AuditItem, "actorType" | "actorId">,
  names: Record<string, string>,
): string {
  if (item.actorType === "system" || !item.actorId) return "System";
  return names[item.actorId] ?? `User ${item.actorId.slice(0, 8)}`;
}

/** "task.moved" becomes "Task moved". */
export function actionLabel(action: string): string {
  const text = action.replace(/[._]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function scalar(value: unknown): string {
  if (Array.isArray(value)) return value.map(scalar).join(", ");
  if (value === null || value === undefined) return "none";
  if (typeof value === "object") return "...";
  return String(value);
}

/** Compact "key: value" facts from the summary JSON; no task text or emails live there. */
export function summaryText(summary: Record<string, unknown>): string {
  const parts = Object.entries(summary).map(([k, v]) => `${k}: ${scalar(v)}`);
  return parts.length > 0 ? parts.join(", ") : "No details";
}

export function targetText(item: Pick<AuditItem, "targetType" | "targetId">): string {
  return item.targetId ? `${item.targetType} ${item.targetId.slice(0, 8)}` : item.targetType;
}

const STAMP = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
  timeZone: "UTC",
});

/** Fixed UTC formatting keeps server and client output identical. */
export function stamp(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${STAMP.format(d)} UTC`;
}

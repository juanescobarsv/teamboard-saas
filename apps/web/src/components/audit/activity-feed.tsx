import { EmptyState, Panel } from "@/components/ui";
import { actionLabel, actorLabel, stamp, summaryText, type AuditItem } from "./format";

export type ActivityFeedProps = {
  events: AuditItem[];
  names: Record<string, string>;
};

/** Latest changes on one board, newest first. Mounted on the board page. */
export function ActivityFeed({ events, names }: ActivityFeedProps) {
  return (
    <Panel title="Activity" aria-label="Board activity">
      {events.length === 0 ? (
        <EmptyState title="No activity yet" description="Changes to this board show up here." />
      ) : (
        <ol className="divide-y divide-border">
          {events.map((e) => (
            <li
              key={e.id}
              className="flex flex-col gap-0.5 px-3 py-2 text-[13px]"
              data-testid="activity-item"
            >
              <span className="text-text">
                <span className="font-medium">{actorLabel(e, names)}</span>{" "}
                {actionLabel(e.action).toLowerCase()}
              </span>
              <span className="truncate text-text-2">{summaryText(e.summary)}</span>
              <time
                dateTime={e.createdAt}
                className="font-mono text-[11px] tabular-nums text-text-3"
              >
                {stamp(e.createdAt)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

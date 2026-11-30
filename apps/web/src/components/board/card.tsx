import type { ViewTask } from "@teamboard/shared/board";
import { Icon, type IconName } from "@/components/ui";
import { cn } from "@/components/ui/cn";

const PRIORITY: Record<ViewTask["priority"], { label: string; icon: IconName; cls: string }> = {
  low: { label: "Low", icon: "circle", cls: "text-text-3" },
  medium: { label: "Medium", icon: "info", cls: "text-text-2" },
  high: { label: "High", icon: "warning", cls: "text-warning" },
  urgent: { label: "Urgent", icon: "alert", cls: "text-critical" },
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-12-05" to "Dec 5". Pure string work so server and client render the same text. */
export function formatDue(date: string): string {
  const [, m, d] = date.split("-");
  const month = MONTHS[Number(m) - 1];
  return month ? `${month} ${Number(d)}` : date;
}

export type CardProps = { task: ViewTask; assignee: string | null };

export function Card({ task, assignee }: CardProps) {
  const p = PRIORITY[task.priority];
  return (
    <article
      data-testid="task-card"
      data-task-id={task.id}
      aria-busy={task.pending || undefined}
      className={cn("flex flex-col gap-1.5 rounded-panel border border-border bg-surface p-2.5", task.pending && "opacity-70")}
    >
      <div className="flex items-start gap-2">
        {task.number > 0 && <span className="font-mono text-[11px] tabular-nums text-text-3">#{task.number}</span>}
        <h4 className="text-[13px] font-medium text-text">{task.title}</h4>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-text-2">
        <span className={cn("inline-flex items-center gap-1", p.cls)} data-testid="card-priority">
          <Icon name={p.icon} size={11} />
          <span className="text-text-2">{p.label}</span>
        </span>
        <span data-testid="card-assignee">{assignee ?? "Unassigned"}</span>
        {task.dueDate && (
          <time dateTime={task.dueDate} className="font-mono tabular-nums" data-testid="card-due">
            {formatDue(task.dueDate)}
          </time>
        )}
      </div>
    </article>
  );
}

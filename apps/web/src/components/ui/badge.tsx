import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "./cn";
import { Icon, type IconName } from "./icons";

export function Badge({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] items-center rounded-tag border border-border-strong bg-raised px-1.5 text-[11px] font-medium text-text-2",
        className,
      )}
      {...rest}
    />
  );
}

export type Status = "good" | "warning" | "serious" | "critical";

const statusStyle: Record<Status, { icon: IconName; border: string; iconCls: string }> = {
  good: { icon: "check", border: "border-good", iconCls: "text-good" },
  warning: { icon: "warning", border: "border-warning", iconCls: "text-warning" },
  serious: { icon: "warning", border: "border-serious", iconCls: "text-serious" },
  critical: { icon: "alert", border: "border-critical", iconCls: "text-critical" },
};

/** Status is never colour alone: icon plus label. Colour is on the border and icon only; the label stays text-text for AA contrast. */
export function StatusBadge({
  status,
  children,
  className,
}: {
  status: Status;
  children: ReactNode;
  className?: string;
}) {
  const s = statusStyle[status];
  return (
    <span
      data-status={status}
      className={cn(
        "inline-flex h-[18px] items-center gap-1 rounded-tag border bg-surface px-1.5 text-[11px] font-medium",
        s.border,
        className,
      )}
    >
      <Icon name={s.icon} size={11} className={s.iconCls} />
      <span className="text-text">{children}</span>
    </span>
  );
}

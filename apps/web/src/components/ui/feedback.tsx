import type { HTMLAttributes, ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Icon } from "./icons";

/** Loading placeholder; size it to match the final layout. */
export function Skeleton({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      aria-hidden="true"
      className={cn("animate-pulse rounded-control bg-raised", className ?? "h-4 w-full")}
      {...rest}
    />
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <Icon name="inbox" size={20} className="text-text-3" />
      <p className="text-[13px] font-medium text-text">{title}</p>
      {description && <p className="max-w-xs text-[12px] text-text-2">{description}</p>}
      {action}
    </div>
  );
}

export function ErrorState({
  title,
  description,
  onRetry,
}: {
  title: string;
  description?: string;
  onRetry?: () => void;
}) {
  return (
    <div role="alert" className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <Icon name="alert" size={20} className="text-critical" />
      <p className="text-[13px] font-medium text-text">{title}</p>
      {description && <p className="max-w-xs text-[12px] text-text-2">{description}</p>}
      {onRetry && (
        <Button onClick={onRetry}>
          <Icon name="refresh" />
          Retry
        </Button>
      )}
    </div>
  );
}

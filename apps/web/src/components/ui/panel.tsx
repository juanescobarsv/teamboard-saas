import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "./cn";

export type PanelProps = Omit<HTMLAttributes<HTMLElement>, "title"> & { title: ReactNode; actions?: ReactNode };

/** Hairline panel with a 36px header. */
export function Panel({ title, actions, className, children, ...rest }: PanelProps) {
  return (
    <section className={cn("overflow-hidden rounded-panel border border-border bg-surface", className)} {...rest}>
      <header className="flex h-9 items-center justify-between border-b border-border px-3">
        <h3 className="text-[13px] font-medium text-text">{title}</h3>
        {actions}
      </header>
      <div>{children}</div>
    </section>
  );
}

import type { HTMLAttributes } from "react";
import { cn } from "./cn";

export function Kbd({ className, ...rest }: HTMLAttributes<HTMLElement>) {
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-tag border border-border-strong bg-raised px-1 font-mono text-[11px] text-text-2",
        className,
      )}
      {...rest}
    />
  );
}

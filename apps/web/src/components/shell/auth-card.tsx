import type { ReactNode } from "react";
import { Icon } from "@/components/ui";
import type { AuthFailureView } from "@/lib/auth-client";

export const SYNTHETIC_NOTICE = "Synthetic demo. Do not enter real personal information.";

/** Page frame of the signed-out screens. Owns the page `h1` (no shell around these pages). */
export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center gap-4 p-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-[20px] font-semibold text-text">{title}</h1>
        {description && <p className="text-[13px] text-text-2">{description}</p>}
      </div>
      <div className="flex flex-col gap-4 rounded-panel border border-border bg-surface p-4">
        {children}
      </div>
      {footer && <p className="text-[13px] text-text-2">{footer}</p>}
      <p role="note" data-testid="synthetic-notice" className="text-[12px] text-text-3">
        {SYNTHETIC_NOTICE}
      </p>
    </main>
  );
}

/** Designed error and rate-limited states: icon plus label, never color alone. */
export function FormFailure({ view }: { view: AuthFailureView }) {
  const limited = view.kind === "rate_limited";
  return (
    <div
      role="alert"
      data-testid={limited ? "rate-limited" : "form-error"}
      className="flex items-start gap-2 rounded-control border border-border bg-raised p-2.5"
    >
      <Icon
        name={limited ? "warning" : "alert"}
        size={16}
        className={limited ? "text-warning" : "text-critical"}
      />
      <div className="flex flex-col gap-0.5">
        <p className="text-[13px] font-medium text-text">{view.title}</p>
        <p className="text-[12px] text-text-2">{view.description}</p>
      </div>
    </div>
  );
}

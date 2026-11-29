import { cn } from "./cn";

export type MeterProps = { label: string; value: number; max: number; className?: string };

/** Inline usage meter. Colour steps good, warning, critical at 80% and 100%; the numeral is always shown. */
export function Meter({ label, value, max, className }: MeterProps) {
  const now = Math.min(Math.max(value, 0), max);
  const ratio = max > 0 ? now / max : 0;
  const tone = ratio >= 1 ? "bg-critical" : ratio >= 0.8 ? "bg-warning" : "bg-good";
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <div className="flex items-baseline justify-between text-[12px]">
        <span className="text-text-2">{label}</span>
        <span className="font-mono tabular-nums text-text">{`${now} / ${max}`}</span>
      </div>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={now}
        className="h-1.5 overflow-hidden rounded-tag bg-raised"
      >
        <div className={cn("h-full", tone)} style={{ width: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

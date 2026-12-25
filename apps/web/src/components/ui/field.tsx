import {
  useId,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { cn } from "./cn";

type FieldMeta = { label: string; hint?: string; error?: string };

const control =
  "w-full rounded-control border bg-surface text-text placeholder:text-text-3 px-2.5 text-[13px] " +
  "transition-colors duration-[120ms] ease-linear hover:border-text-3 disabled:opacity-50 " +
  "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent";

function Field({
  id,
  label,
  hint,
  error,
  children,
}: FieldMeta & { id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[12px] font-medium text-text-2">
        {label}
      </label>
      {children}
      {hint && (
        <p id={`${id}-hint`} className="text-[11px] text-text-3">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-[11px] text-critical">
          {error}
        </p>
      )}
    </div>
  );
}

function aria(id: string, { hint, error }: Pick<FieldMeta, "hint" | "error">) {
  const ids = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return {
    "aria-describedby": ids || undefined,
    "aria-invalid": error ? true : undefined,
  } as const;
}

const border = (error?: string) => (error ? "border-critical" : "border-border-strong");

export function Input({
  label,
  hint,
  error,
  className,
  id,
  ...rest
}: FieldMeta & InputHTMLAttributes<HTMLInputElement>) {
  const gen = useId();
  const fid = id ?? gen;
  return (
    <Field id={fid} label={label} hint={hint} error={error}>
      <input
        id={fid}
        className={cn(control, border(error), "min-h-11 md:min-h-[28px]", className)}
        {...aria(fid, { hint, error })}
        {...rest}
      />
    </Field>
  );
}

export function Textarea({
  label,
  hint,
  error,
  className,
  id,
  ...rest
}: FieldMeta & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const gen = useId();
  const fid = id ?? gen;
  return (
    <Field id={fid} label={label} hint={hint} error={error}>
      <textarea
        id={fid}
        rows={3}
        className={cn(control, border(error), "min-h-16 py-1.5", className)}
        {...aria(fid, { hint, error })}
        {...rest}
      />
    </Field>
  );
}

export type SelectOption = { value: string; label: string; disabled?: boolean };

export function Select({
  label,
  hint,
  error,
  options,
  className,
  id,
  ...rest
}: FieldMeta & { options: SelectOption[] } & SelectHTMLAttributes<HTMLSelectElement>) {
  const gen = useId();
  const fid = id ?? gen;
  return (
    <Field id={fid} label={label} hint={hint} error={error}>
      <select
        id={fid}
        className={cn(control, border(error), "min-h-11 md:min-h-[28px]", className)}
        {...aria(fid, { hint, error })}
        {...rest}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

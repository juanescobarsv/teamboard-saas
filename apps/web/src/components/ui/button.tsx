import type { ButtonHTMLAttributes } from "react";
import { cn } from "./cn";
import { Icon, type IconName } from "./icons";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const base =
  "inline-flex items-center justify-center gap-1.5 rounded-control border font-medium whitespace-nowrap select-none " +
  "transition-[color,background-color,border-color,opacity,transform] duration-[120ms] ease-linear active:translate-y-px disabled:opacity-50 disabled:pointer-events-none " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

const variants: Record<ButtonVariant, string> = {
  primary: "bg-accent text-on-accent border-transparent hover:opacity-90",
  secondary: "bg-surface text-text border-border-strong hover:bg-raised",
  ghost: "bg-transparent text-text-2 border-transparent hover:bg-raised hover:text-text",
  danger: "bg-transparent text-critical border-critical hover:bg-raised",
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant };

/** 26px control on desktop, 44px touch target below md. */
export function Button({
  variant = "secondary",
  className,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        base,
        variants[variant],
        "min-h-11 px-3 text-[13px] md:min-h-[26px] md:px-2.5",
        className,
      )}
      {...rest}
    />
  );
}

export type IconButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> & {
  /** Required accessible name. */
  label: string;
  icon: IconName;
  variant?: ButtonVariant;
};

export function IconButton({
  label,
  icon,
  variant = "ghost",
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cn(
        base,
        variants[variant],
        "min-h-11 min-w-11 md:min-h-[26px] md:min-w-[26px]",
        className,
      )}
      {...rest}
    >
      <Icon name={icon} />
    </button>
  );
}

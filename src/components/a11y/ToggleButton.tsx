import type { ButtonHTMLAttributes } from "react";

export interface ToggleButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-pressed" | "type"> {
  pressed: boolean;
  label?: string;
}

export function ToggleButton({
  pressed,
  label,
  "aria-label": ariaLabel,
  children,
  ...rest
}: ToggleButtonProps) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      aria-label={label ?? ariaLabel}
      {...rest}
    >
      {children}
    </button>
  );
}

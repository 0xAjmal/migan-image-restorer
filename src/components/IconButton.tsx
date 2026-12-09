import type { ButtonHTMLAttributes, ReactNode } from "react";

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label" | "children"> {
  ariaLabel: string;
  icon: ReactNode;
  ariaExpanded?: boolean;
  ariaPressed?: boolean;
}

export function IconButton({
  ariaLabel,
  icon,
  ariaExpanded,
  ariaPressed,
  type = "button",
  "aria-expanded": ariaExpandedAttr,
  "aria-pressed": ariaPressedAttr,
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded ?? ariaExpandedAttr}
      aria-pressed={ariaPressed ?? ariaPressedAttr}
      {...rest}
    >
      <span aria-hidden="true">{icon}</span>
    </button>
  );
}

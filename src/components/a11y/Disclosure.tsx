import type { ButtonHTMLAttributes } from "react";

export interface DisclosureProps
  extends Omit<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "aria-expanded" | "aria-controls" | "onClick" | "type"
  > {
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  label?: string;
}

export function Disclosure({
  expanded,
  controls,
  onToggle,
  label,
  "aria-label": ariaLabel,
  children,
  ...rest
}: DisclosureProps) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={controls}
      aria-label={label ?? ariaLabel}
      onClick={onToggle}
      {...rest}
    >
      {children}
    </button>
  );
}

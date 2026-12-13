import type { ReactNode } from "react";

export interface SrOnlyProps {
  children: ReactNode;
}

/**
 * Renders visually hidden text for assistive technologies while keeping
 * accessible names derived from DOM text (WCAG 2.2 SC 2.5.3 Label in Name,
 * Techniques G208 & G211).
 *
 * Prefer appending `<SrOnly>` context inside text-labeled buttons rather than
 * overriding visible copy with `aria-label`, so voice-control users can always
 * activate controls by speaking their visible label.
 */
export function SrOnly({ children }: SrOnlyProps) {
  return <span className="sr-only">{children}</span>;
}

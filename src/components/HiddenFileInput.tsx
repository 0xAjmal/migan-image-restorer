import type { ComponentPropsWithRef } from "react";

export type HiddenFileInputProps = Omit<
  ComponentPropsWithRef<"input">,
  "type" | "hidden" | "tabIndex" | "aria-hidden" | "className"
>;

/**
 * Renders a programmatic `<input type="file">` that is excluded from the
 * sequential keyboard Tab order and accessibility tree (WCAG 2.2 SC 2.4.7
 * Focus Visible & SC 2.4.3 Focus Order).
 *
 * Trigger file selection via a visible `<button>` calling `ref.current?.click()`
 * instead of styling file inputs with `.sr-only`, which leaves 1x1px clipped
 * invisible Tab stops.
 */
export function HiddenFileInput(props: HiddenFileInputProps) {
  return (
    <input
      {...props}
      type="file"
      hidden
      tabIndex={-1}
      aria-hidden="true"
    />
  );
}

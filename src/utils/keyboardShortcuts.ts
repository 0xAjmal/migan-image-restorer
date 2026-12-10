import { useEffect, useRef, type RefObject } from "react";

const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export const INTERACTIVE_SPACE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]'
].join(", ");

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])'
].join(", ");

export function isEditableTarget(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (EDITABLE_TAGS.has(el.tagName.toUpperCase())) return true;
  return Boolean((el as HTMLElement).isContentEditable);
}

export function isInteractiveSpaceTarget(el: Element | null | undefined): boolean {
  if (!el) return false;
  if (isEditableTarget(el)) return true;
  return typeof el.closest === "function" && el.closest(INTERACTIVE_SPACE_SELECTOR) !== null;
}

export function getFocusableElements(container: HTMLElement | null | undefined): HTMLElement[] {
  if (!container) return [];
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(el => {
    if (el.hasAttribute("disabled") || el.hasAttribute("hidden")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    return true;
  });
}

export function useDialogAccessibility(
  dialogRef: RefObject<HTMLElement | null>,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusables = getFocusableElements(dialog);
    if (focusables.length > 0) {
      focusables[0].focus();
    } else {
      dialog.focus();
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (e.key === "Tab") {
        const currentFocusables = getFocusableElements(dialog);
        if (currentFocusables.length === 0) {
          e.preventDefault();
          dialog.focus();
          return;
        }
        const first = currentFocusables[0];
        const last = currentFocusables[currentFocusables.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [dialogRef]);
}

export function getNextTabIndex(currentIndex: number, total: number, key: string): number | null {
  if (total <= 0) return null;
  if (key === "ArrowRight") return (currentIndex + 1) % total;
  if (key === "ArrowLeft") return (currentIndex - 1 + total) % total;
  if (key === "Home") return 0;
  if (key === "End") return total - 1;
  return null;
}

export interface SliderKeyboardOptions {
  step?: number;
  largeStep?: number;
  min?: number;
  max?: number;
  shiftKey?: boolean;
}

export function getNextSliderValue(
  current: number,
  key: string,
  options: SliderKeyboardOptions = {}
): number | null {
  const { step = 2, largeStep = 10, min = 0, max = 100, shiftKey = false } = options;
  const delta = shiftKey ? largeStep : step;
  if (key === "ArrowLeft" || key === "ArrowDown") {
    return Math.max(min, Math.min(max, current - delta));
  }
  if (key === "ArrowRight" || key === "ArrowUp") {
    return Math.max(min, Math.min(max, current + delta));
  }
  if (key === "Home") return min;
  if (key === "End") return max;
  return null;
}

export type UndoTarget = "mask" | "edit" | "none";

export interface UndoTargetContext {
  workspace: string;
  direction: "undo" | "redo";
  canUndoMask: boolean;
  canRedoMask: boolean;
  canUndoEdit: boolean;
  canRedoEdit: boolean;
  showResult?: boolean;
}

export function resolveUndoTarget(ctx: UndoTargetContext): UndoTarget {
  if (ctx.workspace === "batch") return "none";

  if (ctx.workspace === "restore" && !ctx.showResult) {
    if (ctx.direction === "undo" && ctx.canUndoMask) return "mask";
    if (ctx.direction === "redo" && ctx.canRedoMask) return "mask";
  }

  if (ctx.direction === "undo" && ctx.canUndoEdit) return "edit";
  if (ctx.direction === "redo" && ctx.canRedoEdit) return "edit";
  return "none";
}

import { type RefObject, useEffect } from "react";
import { isElementFocusable, resolveReturnFocusTarget, type FocusableElementLike } from "./focusTrap";

export interface PopoverContainerLike {
  contains: (node: Node | null) => boolean;
}

export interface PopoverPointerEventLike {
  target: EventTarget | null;
}

export interface PopoverKeyEventLike {
  key: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export interface HandlePopoverKeyDownOptions {
  trigger?: FocusableElementLike | null;
  onDismiss: () => void;
  onBeforeEscape?: () => boolean;
}

export interface HandlePopoverOutsidePointerDownOptions {
  container: PopoverContainerLike | null | undefined;
  onDismiss: () => void;
}

export interface UsePopoverDismissOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  onBeforeEscape?: () => boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
}

export function isProgrammaticallyFocusable(
  el: FocusableElementLike | null | undefined
): el is FocusableElementLike {
  if (!el) return false;
  if (el.isConnected === false) return false;
  if (el.disabled === true || el.hasAttribute?.("disabled")) return false;
  if (el.hidden === true || el.hasAttribute?.("hidden")) return false;
  if (el.closest?.("[hidden], [inert]")) return false;

  if (
    typeof window !== "undefined" &&
    typeof window.getComputedStyle === "function" &&
    typeof Element !== "undefined" &&
    el instanceof Element
  ) {
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") {
      return false;
    }
  }

  if (isElementFocusable(el)) return true;

  const tabindexAttr = el.getAttribute?.("tabindex");
  if (tabindexAttr !== null && tabindexAttr !== undefined) {
    const parsed = Number.parseInt(tabindexAttr, 10);
    return !Number.isNaN(parsed);
  }
  return typeof el.tabIndex === "number" && el.tabIndex >= -1;
}

export function focusPopoverInitialTarget(
  target: FocusableElementLike | null | undefined
): boolean {
  if (!isProgrammaticallyFocusable(target)) return false;
  target.focus();
  return true;
}

export function resolvePopoverFocusTarget<
  P extends FocusableElementLike = HTMLElement,
  F extends FocusableElementLike = HTMLElement
>(
  primary: P | null | undefined,
  fallback?: F | null | undefined
): P | F | null {
  const resolvedPrimary = resolveReturnFocusTarget(primary);
  if (resolvedPrimary) return resolvedPrimary;
  const resolvedFallback = resolveReturnFocusTarget(fallback);
  if (resolvedFallback) return resolvedFallback;
  if (primary && isProgrammaticallyFocusable(primary)) {
    return primary;
  }
  if (fallback && isProgrammaticallyFocusable(fallback)) {
    return fallback;
  }
  return null;
}

export function handlePopoverKeyDown(
  event: PopoverKeyEventLike,
  { trigger, onDismiss, onBeforeEscape }: HandlePopoverKeyDownOptions
): boolean {
  if (event.key !== "Escape") return false;
  event.preventDefault();
  event.stopPropagation();

  if (onBeforeEscape?.()) {
    return true;
  }

  onDismiss();
  resolveReturnFocusTarget(trigger)?.focus();
  return true;
}

export function handlePopoverOutsidePointerDown(
  event: PopoverPointerEventLike,
  { container, onDismiss }: HandlePopoverOutsidePointerDownOptions
): boolean {
  if (!container) return false;
  if (container.contains(event.target as Node | null)) return false;
  onDismiss();
  return true;
}

export function usePopoverDismiss({
  open,
  containerRef,
  triggerRef,
  onDismiss,
  onBeforeEscape,
  initialFocusRef
}: UsePopoverDismissOptions): void {
  useEffect(() => {
    if (!open || !initialFocusRef) return;
    focusPopoverInitialTarget(initialFocusRef.current);
  }, [open, initialFocusRef]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: MouseEvent) => {
      handlePopoverOutsidePointerDown(event, {
        container: containerRef.current,
        onDismiss
      });
    };

    const onKeyDown = (event: KeyboardEvent) => {
      handlePopoverKeyDown(event, {
        trigger: triggerRef.current,
        onDismiss,
        onBeforeEscape
      });
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, containerRef, triggerRef, onDismiss, onBeforeEscape]);
}

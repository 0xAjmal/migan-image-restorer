import { type RefObject, useEffect } from "react";
import {
  getFocusableElements,
  isElementFocusable,
  resolveReturnFocusTarget,
  type FocusContainerLike,
  type FocusableElementLike
} from "./focusTrap";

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
  fallbackTrigger?: FocusableElementLike | null;
  onDismiss: () => void;
  onBeforeEscape?: () => boolean;
}

export interface HandlePopoverOutsidePointerDownOptions {
  container: PopoverContainerLike | null | undefined;
  onDismiss: () => void;
}

export interface FocusPopoverInitialTargetOptions {
  initialFocus?: FocusableElementLike | FocusContainerLike | null;
  container?: FocusableElementLike | FocusContainerLike | null;
}

export interface UsePopoverDismissOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLElement | null>;
  fallbackTriggerRef?: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  focusOnOpen?: boolean;
  onDismiss: () => void;
  onBeforeEscape?: () => boolean;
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

function isFocusContainerLike(
  el: FocusableElementLike | FocusContainerLike | null | undefined
): el is FocusContainerLike {
  return Boolean(el && "querySelectorAll" in el && typeof el.querySelectorAll === "function");
}

export function focusPopoverInitialTarget({
  initialFocus,
  container
}: FocusPopoverInitialTargetOptions): FocusableElementLike | null {
  if (initialFocus) {
    if (isElementFocusable(initialFocus)) {
      initialFocus.focus();
      return initialFocus;
    }
    if (isFocusContainerLike(initialFocus)) {
      const firstInInitial = getFocusableElements(initialFocus)[0];
      if (firstInInitial) {
        firstInInitial.focus();
        return firstInInitial;
      }
    }
    if (isProgrammaticallyFocusable(initialFocus)) {
      initialFocus.focus();
      return initialFocus;
    }
  }

  if (container) {
    if (isFocusContainerLike(container)) {
      const firstInContainer = getFocusableElements(container)[0];
      if (firstInContainer) {
        firstInContainer.focus();
        return firstInContainer;
      }
    }
    if (isProgrammaticallyFocusable(container)) {
      container.focus();
      return container;
    }
  }

  return null;
}

export function handlePopoverKeyDown(
  event: PopoverKeyEventLike,
  { trigger, fallbackTrigger, onDismiss, onBeforeEscape }: HandlePopoverKeyDownOptions
): boolean {
  if (event.key !== "Escape") return false;
  event.preventDefault();
  event.stopPropagation();

  if (onBeforeEscape?.()) {
    return true;
  }

  onDismiss();
  resolveReturnFocusTarget(trigger, fallbackTrigger)?.focus();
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
  fallbackTriggerRef,
  initialFocusRef,
  focusOnOpen = false,
  onDismiss,
  onBeforeEscape
}: UsePopoverDismissOptions): void {
  useEffect(() => {
    if (!open) return;
    if (!initialFocusRef && !focusOnOpen) return;

    focusPopoverInitialTarget({
      initialFocus: initialFocusRef?.current,
      container: containerRef.current
    });
  }, [open, initialFocusRef, containerRef, focusOnOpen]);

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
        fallbackTrigger: fallbackTriggerRef?.current,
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
  }, [open, containerRef, triggerRef, fallbackTriggerRef, onDismiss, onBeforeEscape]);
}

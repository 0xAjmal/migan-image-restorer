import { type RefObject, useEffect } from "react";
import { resolveReturnFocusTarget, type FocusableElementLike } from "./focusTrap";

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

export interface UsePopoverDismissOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLElement | null>;
  fallbackTriggerRef?: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  onBeforeEscape?: () => boolean;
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
  onDismiss,
  onBeforeEscape
}: UsePopoverDismissOptions): void {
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

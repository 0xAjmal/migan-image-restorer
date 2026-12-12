import { useEffect, useRef, type RefObject } from "react";
import {
  acquireBodyScrollLock,
  handleModalKeyDown,
  resolveInitialFocusTarget,
  resolveReturnFocusTarget
} from "../utils/focusTrap";

export interface UseModalFocusOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
}

export function useModalFocus({
  open,
  containerRef,
  initialFocusRef,
  returnFocusRef,
  onClose,
  onKeyDown
}: UseModalFocusOptions): void {
  const onCloseRef = useRef(onClose);
  const onKeyDownRef = useRef(onKeyDown);

  onCloseRef.current = onClose;
  onKeyDownRef.current = onKeyDown;

  useEffect(() => {
    if (!open) return;

    const active = document.activeElement;
    const previousFocus = active instanceof HTMLElement ? active : null;
    const releaseScrollLock = acquireBodyScrollLock(document);

    const initialTarget = resolveInitialFocusTarget(
      initialFocusRef?.current,
      containerRef.current
    );
    initialTarget?.focus();

    const listener = (event: KeyboardEvent) => {
      handleModalKeyDown(event, {
        container: containerRef.current,
        onClose: () => onCloseRef.current(),
        onKeyDown: (modalEvent) => onKeyDownRef.current?.(modalEvent as KeyboardEvent)
      });
    };

    window.addEventListener("keydown", listener, true);

    return () => {
      window.removeEventListener("keydown", listener, true);
      releaseScrollLock();
      const returnTarget = resolveReturnFocusTarget(
        previousFocus,
        returnFocusRef?.current
      );
      returnTarget?.focus();
    };
  }, [open, containerRef, initialFocusRef, returnFocusRef]);
}

export const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  'input:not([disabled]):not([type="hidden"])',
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  '[contenteditable]:not([contenteditable="false"])',
  '[tabindex]:not([tabindex="-1"])'
].join(", ");

export interface FocusableElementLike {
  isConnected?: boolean;
  hidden?: boolean;
  disabled?: boolean;
  tabIndex?: number;
  getAttribute?: (name: string) => string | null;
  hasAttribute?: (name: string) => boolean;
  closest?: (selector: string) => Element | null;
  focus: () => void;
}

export interface FocusContainerLike extends FocusableElementLike {
  querySelectorAll: (selector: string) => Iterable<FocusableElementLike> | ArrayLike<FocusableElementLike>;
  contains: (node: Node | null) => boolean;
}

export interface TabKeyEventLike {
  key: string;
  shiftKey: boolean;
  preventDefault: () => void;
}

export function isElementFocusable(el: FocusableElementLike | null | undefined): boolean {
  if (!el) return false;
  if (el.isConnected === false) return false;
  if (el.disabled === true || el.hasAttribute?.("disabled")) return false;
  if (el.hidden === true || el.hasAttribute?.("hidden")) return false;

  const tabindexAttr = el.getAttribute?.("tabindex");
  if (tabindexAttr !== null && tabindexAttr !== undefined) {
    const parsed = Number.parseInt(tabindexAttr, 10);
    if (!Number.isNaN(parsed) && parsed < 0) return false;
  } else if (typeof el.tabIndex === "number" && el.tabIndex < 0) {
    return false;
  }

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

  return true;
}

export function getFocusableElements<T extends FocusableElementLike = HTMLElement>(
  container: FocusContainerLike | null | undefined
): T[] {
  if (!container) return [];
  const candidates = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
  return candidates.filter((el): el is T => isElementFocusable(el));
}

export function trapFocusOnTab(
  event: TabKeyEventLike,
  container: FocusContainerLike | null | undefined,
  activeElement?: unknown
): boolean {
  if (event.key !== "Tab" || !container) return false;

  const focusables = getFocusableElements(container);
  const current =
    activeElement !== undefined
      ? activeElement
      : typeof document !== "undefined"
      ? document.activeElement
      : null;

  if (focusables.length === 0) {
    event.preventDefault();
    container.focus();
    return true;
  }

  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const isInside = current !== null && current !== undefined && container.contains(current as Node);

  if (event.shiftKey) {
    if (!isInside || current === first || current === container) {
      event.preventDefault();
      last.focus();
      return true;
    }
    return false;
  }

  if (!isInside || current === last) {
    event.preventDefault();
    first.focus();
    return true;
  }

  return false;
}

export interface ModalKeyEventLike extends TabKeyEventLike {
  stopPropagation?: () => void;
}

export interface ModalKeyDownOptions {
  container: FocusContainerLike | null | undefined;
  onClose: () => void;
  onKeyDown?: (event: ModalKeyEventLike) => void;
  activeElement?: unknown;
}

export interface BodyScrollDocumentLike {
  body: {
    style: {
      overflow: string;
    };
  };
}

export function resolveInitialFocusTarget<T extends FocusableElementLike = HTMLElement>(
  preferred: T | null | undefined,
  container: FocusContainerLike | null | undefined
): FocusableElementLike | null {
  if (preferred && preferred.isConnected !== false && isElementFocusable(preferred)) {
    return preferred;
  }
  const focusables = getFocusableElements(container);
  if (focusables.length > 0) {
    return focusables[0];
  }
  if (container && container.isConnected !== false) {
    return container;
  }
  return null;
}

export function handleModalKeyDown(
  event: ModalKeyEventLike,
  options: ModalKeyDownOptions
): boolean {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation?.();
    options.onClose();
    return true;
  }

  if (event.key === "Tab") {
    return trapFocusOnTab(event, options.container, options.activeElement);
  }

  options.onKeyDown?.(event);
  return false;
}

const bodyScrollLockState = new WeakMap<
  BodyScrollDocumentLike,
  { count: number; previousOverflow: string }
>();

export function acquireBodyScrollLock(
  doc: BodyScrollDocumentLike | null | undefined = typeof document !== "undefined" ? document : null
): () => void {
  if (!doc?.body?.style) {
    return () => {};
  }

  let state = bodyScrollLockState.get(doc);
  if (!state) {
    state = {
      count: 0,
      previousOverflow: doc.body.style.overflow
    };
    bodyScrollLockState.set(doc, state);
  }

  state.count += 1;
  doc.body.style.overflow = "hidden";

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const current = bodyScrollLockState.get(doc);
    if (!current) return;
    current.count = Math.max(0, current.count - 1);
    if (current.count === 0) {
      doc.body.style.overflow = current.previousOverflow;
      bodyScrollLockState.delete(doc);
    }
  };
}

export function resolveReturnFocusTarget<T extends FocusableElementLike = HTMLElement>(
  previousFocus: T | null | undefined,
  fallback?: T | null | undefined
): T | null {
  if (previousFocus && previousFocus.isConnected !== false && isElementFocusable(previousFocus)) {
    return previousFocus;
  }
  if (fallback && fallback.isConnected !== false && isElementFocusable(fallback)) {
    return fallback;
  }
  return null;
}

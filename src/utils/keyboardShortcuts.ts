const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export const INTERACTIVE_SPACE_SELECTOR = [
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="option"]'
].join(", ");

export interface GlobalShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
}

export type GlobalShortcutAction = "undo" | "redo" | "toggleShortcuts" | null;

export function resolveGlobalShortcut(
  event: GlobalShortcutKeyEvent,
  options: { showExport: boolean }
): GlobalShortcutAction {
  if (options.showExport) return null;
  const mod = event.ctrlKey || event.metaKey;
  const lower = event.key.toLowerCase();
  if (mod && lower === "z") {
    return event.shiftKey ? "redo" : "undo";
  }
  if (mod && lower === "y") {
    return "redo";
  }
  if (event.key === "?") {
    return "toggleShortcuts";
  }
  return null;
}

export type EscapeDismissTarget = "shortcuts" | "text" | "crop" | null;

export function resolveEscapeDismissTarget(options: {
  showExport: boolean;
  showShortcuts: boolean;
  textActive: boolean;
  cropActive: boolean;
}): EscapeDismissTarget {
  if (options.showExport) return null;
  if (options.showShortcuts) return "shortcuts";
  if (options.textActive) return "text";
  if (options.cropActive) return "crop";
  return null;
}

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

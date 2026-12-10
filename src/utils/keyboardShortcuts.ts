import type { WorkspaceTab } from "../types/document";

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

export type UndoRedoDirection = "undo" | "redo";
export type UndoRedoAction = "undo-mask" | "redo-mask" | "undo-edit" | "redo-edit" | "none";

export interface UndoRedoRoutingContext {
  workspace: WorkspaceTab;
  busy: boolean;
  showExport: boolean;
  showResult: boolean;
  commandIdx: number;
  commandCount: number;
  docStateIdx: number;
  docStateCount: number;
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

export function resolveUndoRedoAction(
  direction: UndoRedoDirection,
  ctx: UndoRedoRoutingContext
): UndoRedoAction {
  if (ctx.workspace === "batch" || ctx.busy || ctx.showExport || ctx.showResult) {
    return "none";
  }
  if (direction === "undo") {
    if (ctx.workspace === "restore" && ctx.commandIdx > 0) {
      return "undo-mask";
    }
    if (ctx.docStateIdx > 0) {
      return "undo-edit";
    }
    return "none";
  }
  if (ctx.workspace === "restore" && ctx.commandIdx < ctx.commandCount) {
    return "redo-mask";
  }
  if (ctx.docStateIdx >= 0 && ctx.docStateIdx < ctx.docStateCount - 1) {
    return "redo-edit";
  }
  return "none";
}

export function formatEditHistoryTooltip(
  direction: UndoRedoDirection,
  targetLabel?: string | null
): string {
  const action = direction === "undo" ? "Undo edit" : "Redo edit";
  const shortcut = direction === "undo" ? "Ctrl+Z" : "Ctrl+Y";
  const trimmed = targetLabel?.trim();
  return trimmed ? `${action}: ${trimmed} (${shortcut})` : `${action} (${shortcut})`;
}

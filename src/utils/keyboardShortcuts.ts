import type { WorkspaceTab } from "../types/document";

export type EditorTool =
  | "object"
  | "wand"
  | "brush"
  | "eraser"
  | "box"
  | "lasso"
  | "colorRange"
  | "hand"
  | "dustScratch"
  | "clone"
  | "heal"
  | "dodge"
  | "burn"
  | "sponge";
export type ZoomShortcutAction = "in" | "out" | "fit" | "actual";
export type CropShortcutAction =
  | "swap-orientation"
  | "cycle-guide-next"
  | "cycle-guide-prev"
  | "toggle-guide";
export type EditCompareMode = "off" | "split" | "side" | "before";
export type LiveEditCompareMode = "split" | "side";
export type EditCompareShortcutAction = "toggle-live" | "cycle-layout";
export type SingleKeyShortcutMode = "single" | "alt-shift" | "off";

export const DEFAULT_SINGLE_KEY_SHORTCUT_MODE: SingleKeyShortcutMode = "single";
export const SINGLE_KEY_SHORTCUT_MODE_STORAGE_KEY = "kroma:keyboard:single-key-mode:v1";

export type ShortcutStorageLike = Pick<Storage, "getItem" | "setItem">;

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

export const BRUSH_MIN_SIZE = 4;
export const BRUSH_MAX_SIZE = 160;
export const CUTOUT_BRUSH_MAX_SIZE = 128;
export const BRUSH_SIZE_STEP = 4;

export const TOOL_SHORTCUT_KEYS: Record<EditorTool, string> = {
  object: "O",
  wand: "W",
  brush: "B",
  eraser: "E",
  box: "M",
  lasso: "L",
  colorRange: "C",
  hand: "H",
  dustScratch: "D",
  clone: "S",
  heal: "J",
  dodge: "G",
  burn: "U",
  sponge: "P"
};

const KEY_TO_TOOL: Record<string, EditorTool> = {
  o: "object",
  w: "wand",
  b: "brush",
  e: "eraser",
  m: "box",
  l: "lasso",
  c: "colorRange",
  h: "hand",
  d: "dustScratch",
  s: "clone",
  j: "heal",
  g: "dodge",
  u: "burn",
  p: "sponge"
};

const CODE_TO_TOOL: Record<string, EditorTool> = {
  KeyO: "object",
  KeyW: "wand",
  KeyB: "brush",
  KeyE: "eraser",
  KeyM: "box",
  KeyL: "lasso",
  KeyC: "colorRange",
  KeyH: "hand",
  KeyS: "clone",
  KeyJ: "heal",
  KeyG: "dodge",
  KeyU: "burn",
  KeyP: "sponge"
};

function resolveShortcutStorage(storage?: ShortcutStorageLike | null): ShortcutStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function sanitizeSingleKeyShortcutMode(value: unknown): SingleKeyShortcutMode {
  if (value === "single" || value === "alt-shift" || value === "off") {
    return value;
  }
  return DEFAULT_SINGLE_KEY_SHORTCUT_MODE;
}

export function loadSingleKeyShortcutMode(storage?: ShortcutStorageLike | null): SingleKeyShortcutMode {
  const store = resolveShortcutStorage(storage);
  if (!store) return DEFAULT_SINGLE_KEY_SHORTCUT_MODE;
  try {
    return sanitizeSingleKeyShortcutMode(store.getItem(SINGLE_KEY_SHORTCUT_MODE_STORAGE_KEY));
  } catch {
    return DEFAULT_SINGLE_KEY_SHORTCUT_MODE;
  }
}

export function saveSingleKeyShortcutMode(
  mode: SingleKeyShortcutMode,
  storage?: ShortcutStorageLike | null
): void {
  const store = resolveShortcutStorage(storage);
  if (!store) return;
  try {
    store.setItem(SINGLE_KEY_SHORTCUT_MODE_STORAGE_KEY, sanitizeSingleKeyShortcutMode(mode));
  } catch {
    // Ignore storage quota / security errors.
  }
}

export function formatCharacterShortcutHint(
  keyLabel: string,
  mode: SingleKeyShortcutMode
): string | null {
  if (mode === "off") return null;
  if (mode === "alt-shift") return `Alt+Shift+${keyLabel}`;
  return keyLabel;
}

export function formatShortcutBarCombo(
  keysLabel: string,
  mode: SingleKeyShortcutMode
): string {
  if (mode === "off") return "Off";
  if (mode === "alt-shift") return `Alt+Shift + ${keysLabel}`;
  return keysLabel;
}

export function getSingleKeyShortcutModeAnnouncement(mode: SingleKeyShortcutMode): string {
  if (mode === "off") return "Single-key shortcuts turned off.";
  if (mode === "alt-shift") return "Single-key shortcuts now require Alt+Shift.";
  return "Single-key shortcuts enabled.";
}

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
export type UndoRedoAction =
  | "undo-mask"
  | "redo-mask"
  | "undo-edit-mask"
  | "redo-edit-mask"
  | "undo-cutout"
  | "redo-cutout"
  | "undo-overlay"
  | "redo-overlay"
  | "undo-annotate"
  | "redo-annotate"
  | "undo-redact"
  | "redo-redact"
  | "undo-edit"
  | "redo-edit"
  | "none";

export interface UndoRedoRoutingContext {
  workspace: WorkspaceTab;
  tool?: EditorTool;
  busy: boolean;
  showExport: boolean;
  showResult: boolean;
  commandIdx: number;
  commandCount: number;
  cutoutActive?: boolean;
  cutoutCommandIdx?: number;
  cutoutCommandCount?: number;
  editMaskActive?: boolean;
  editMaskCommandIdx?: number;
  editMaskCommandCount?: number;
  editMaskHasMask?: boolean;
  overlayActive?: boolean;
  overlayHistoryIdx?: number;
  overlayHistoryCount?: number;
  overlayHasDrafts?: boolean;
  annotateActive?: boolean;
  annotateHistoryIdx?: number;
  annotateHistoryCount?: number;
  annotateHasDrafts?: boolean;
  redactActive?: boolean;
  redactHistoryIdx?: number;
  redactHistoryCount?: number;
  redactHasDrafts?: boolean;
  docStateIdx: number;
  docStateCount: number;
  altKey?: boolean;
}

export function isRetouchTool(tool?: EditorTool): boolean {
  return tool === "clone" || tool === "heal" || tool === "dodge" || tool === "burn" || tool === "sponge";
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

export function hasShortcutModifier(e: Pick<KeyEventLike, "ctrlKey" | "metaKey" | "altKey">): boolean {
  return Boolean(e.ctrlKey || e.metaKey || e.altKey);
}

export function matchesCharacterShortcutMode(
  e: Pick<KeyEventLike, "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): boolean {
  if (mode === "off") return false;
  if (mode === "alt-shift") {
    return Boolean(e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey);
  }
  return !hasShortcutModifier(e);
}

export function resolveHelpShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): boolean {
  if (!matchesCharacterShortcutMode(e, mode)) return false;
  if (e.key === "?") return true;
  if (mode === "alt-shift" && (e.key === "/" || e.code === "Slash")) return true;
  return false;
}

export function resolveToolShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): EditorTool | null {
  if (!matchesCharacterShortcutMode(e, mode)) return null;
  const byKey = KEY_TO_TOOL[e.key.toLowerCase()];
  if (byKey) return byKey;
  if (mode === "alt-shift" && e.code) {
    return CODE_TO_TOOL[e.code] ?? null;
  }
  return null;
}

export function resolveBrushShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): -1 | 1 | null {
  if (!matchesCharacterShortcutMode(e, mode)) return null;
  if (e.key === "[") return -1;
  if (e.key === "]") return 1;
  if (mode === "alt-shift") {
    if (e.key === "{" || e.code === "BracketLeft") return -1;
    if (e.key === "}" || e.code === "BracketRight") return 1;
  }
  return null;
}

export function adjustBrushSize(
  currentSize: number,
  direction: -1 | 1,
  step: number = BRUSH_SIZE_STEP,
  minSize: number = BRUSH_MIN_SIZE,
  maxSize: number = BRUSH_MAX_SIZE
): number {
  return Math.min(maxSize, Math.max(minSize, currentSize + direction * step));
}

export function resolveZoomShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): ZoomShortcutAction | null {
  if (!matchesCharacterShortcutMode(e, mode)) return null;
  if (e.key === "+" || e.key === "=") return "in";
  if (e.key === "-") return "out";
  if (e.key === "0") return "fit";
  if (e.key === "1") return "actual";
  if (mode === "alt-shift") {
    if (e.code === "Equal" || e.code === "NumpadAdd") return "in";
    if (e.key === "_" || e.code === "Minus" || e.code === "NumpadSubtract") return "out";
    if (e.key === ")" || e.code === "Digit0" || e.code === "Numpad0") return "fit";
    if (e.key === "!" || e.code === "Digit1" || e.code === "Numpad1") return "actual";
  }
  return null;
}

export function resolveBeforeAfterShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): boolean {
  if (!matchesCharacterShortcutMode(e, mode)) return false;
  if (e.key === "\\") return true;
  if (mode === "alt-shift" && (e.key === "|" || e.code === "Backslash")) return true;
  return false;
}

export function resolveEditCompareShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): EditCompareShortcutAction | null {
  if (!matchesCharacterShortcutMode(e, mode)) return null;
  const key = e.key.toLowerCase();
  if (key === "y" || (mode === "alt-shift" && e.code === "KeyY")) {
    if (mode === "single" && e.shiftKey) {
      return "cycle-layout";
    }
    return "toggle-live";
  }
  return null;
}

export function toggleLiveEditCompareMode(
  current: EditCompareMode,
  lastLive: LiveEditCompareMode = "split"
): EditCompareMode {
  if (current === "split" || current === "side") {
    return "off";
  }
  return lastLive;
}

export function cycleLiveEditCompareLayout(
  current: EditCompareMode
): LiveEditCompareMode {
  return current === "side" ? "split" : "side";
}

export function toggleBeforeEditCompareMode(
  current: EditCompareMode,
  previousNonBefore: Exclude<EditCompareMode, "before"> = "off"
): EditCompareMode {
  return current === "before" ? previousNonBefore : "before";
}

export function resolveCropShortcut(
  e: KeyEventLike,
  mode: SingleKeyShortcutMode = DEFAULT_SINGLE_KEY_SHORTCUT_MODE
): CropShortcutAction | null {
  const key = e.key.toLowerCase();
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (key === "o" || e.code === "KeyO")) {
    return "toggle-guide";
  }
  if (!matchesCharacterShortcutMode(e, mode)) return null;
  if (key === "x" || (mode === "alt-shift" && e.code === "KeyX")) {
    return "swap-orientation";
  }
  if (key === "o" || (mode === "alt-shift" && e.code === "KeyO")) {
    if (mode === "single" && e.shiftKey) {
      return "cycle-guide-prev";
    }
    return "cycle-guide-next";
  }
  return null;
}

export function resolveUndoRedoAction(
  direction: UndoRedoDirection,
  ctx: UndoRedoRoutingContext
): UndoRedoAction {
  if (ctx.workspace === "batch" || ctx.busy || ctx.showExport || ctx.showResult) {
    return "none";
  }
  if (ctx.workspace === "cutout" && ctx.cutoutActive) {
    const cutoutIdx = ctx.cutoutCommandIdx ?? 0;
    const cutoutCount = ctx.cutoutCommandCount ?? 0;
    if (direction === "undo") {
      return cutoutIdx > 0 ? "undo-cutout" : "none";
    }
    return cutoutIdx < cutoutCount ? "redo-cutout" : "none";
  }
  if (ctx.workspace === "restore") {
    if (ctx.altKey || isRetouchTool(ctx.tool)) {
      if (direction === "undo") {
        return ctx.docStateIdx > 0 ? "undo-edit" : "none";
      }
      return ctx.docStateIdx >= 0 && ctx.docStateIdx < ctx.docStateCount - 1 ? "redo-edit" : "none";
    }
    if (direction === "undo") {
      return ctx.commandIdx > 0 ? "undo-mask" : "none";
    }
    return ctx.commandIdx < ctx.commandCount ? "redo-mask" : "none";
  }
  if (ctx.altKey) {
    return "none";
  }
  if (ctx.workspace === "edit") {
    const editMaskIdx = ctx.editMaskCommandIdx ?? 0;
    const editMaskCount = ctx.editMaskCommandCount ?? 0;
    const hasEditMaskState = Boolean(
      ctx.editMaskActive || ctx.editMaskHasMask || editMaskCount > 0 || editMaskIdx > 0
    );
    const hasStageDrafts = Boolean(ctx.annotateHasDrafts || ctx.redactHasDrafts || ctx.overlayHasDrafts);
    if (ctx.overlayActive) {
      const idx = ctx.overlayHistoryIdx ?? 0;
      const count = ctx.overlayHistoryCount ?? 0;
      if (direction === "undo") {
        if (idx > 0) return "undo-overlay";
        if (hasStageDrafts || hasEditMaskState) return "none";
      } else {
        if (idx >= 0 && idx < count - 1) return "redo-overlay";
        if (hasStageDrafts || hasEditMaskState) return "none";
      }
    } else if (ctx.annotateActive) {
      const idx = ctx.annotateHistoryIdx ?? 0;
      const count = ctx.annotateHistoryCount ?? 0;
      if (direction === "undo") {
        if (idx > 0) return "undo-annotate";
        if (hasStageDrafts || hasEditMaskState) return "none";
      } else {
        if (idx >= 0 && idx < count - 1) return "redo-annotate";
        if (hasStageDrafts || hasEditMaskState) return "none";
      }
    } else if (ctx.redactActive) {
      const idx = ctx.redactHistoryIdx ?? 0;
      const count = ctx.redactHistoryCount ?? 0;
      if (direction === "undo") {
        if (idx > 0) return "undo-redact";
        if (hasStageDrafts || hasEditMaskState) return "none";
      } else {
        if (idx >= 0 && idx < count - 1) return "redo-redact";
        if (hasStageDrafts || hasEditMaskState) return "none";
      }
    } else if (hasEditMaskState) {
      if (direction === "undo") {
        return editMaskIdx > 0 ? "undo-edit-mask" : "none";
      }
      return editMaskIdx < editMaskCount ? "redo-edit-mask" : "none";
    } else if (hasStageDrafts) {
      return "none";
    }
  }
  if (direction === "undo") {
    return ctx.docStateIdx > 0 ? "undo-edit" : "none";
  }
  return ctx.docStateIdx >= 0 && ctx.docStateIdx < ctx.docStateCount - 1 ? "redo-edit" : "none";
}

export function formatEditHistoryTooltip(
  direction: UndoRedoDirection,
  targetLabel?: string | null,
  workspace?: WorkspaceTab,
  tool?: EditorTool
): string {
  const action = direction === "undo" ? "Undo edit" : "Redo edit";
  const shortcut =
    workspace === "restore" && !isRetouchTool(tool)
      ? direction === "undo"
        ? "Ctrl+Alt+Z"
        : "Ctrl+Alt+Y"
      : direction === "undo"
      ? "Ctrl+Z"
      : "Ctrl+Y";
  const trimmed = targetLabel?.trim();
  return trimmed ? `${action}: ${trimmed} (${shortcut})` : `${action} (${shortcut})`;
}

export interface ExportShortcutContext {
  hasImage: boolean;
  workspace: WorkspaceTab;
  busy: boolean;
  showExport: boolean;
  showProjectsDrawer?: boolean;
  textActive?: boolean;
  pendingSwitch?: boolean;
}

export function isExportShortcut(e: KeyEventLike): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return false;
  const key = e.key.toLowerCase();
  if (key === "s") return true;
  if (key === "e" && Boolean(e.shiftKey)) return true;
  return false;
}

export function canTriggerExportShortcut(ctx: ExportShortcutContext): boolean {
  if (!ctx.hasImage) return false;
  if (ctx.workspace === "batch") return false;
  if (
    ctx.busy ||
    ctx.showExport ||
    ctx.showProjectsDrawer ||
    ctx.textActive ||
    ctx.pendingSwitch
  ) {
    return false;
  }
  return true;
}

export type OverlayKeyboardAction =
  | { type: "nudge"; dx: number; dy: number }
  | { type: "scale"; deltaPercent: number }
  | { type: "delete" };

export const OVERLAY_SCALE_STEP_PERCENT = 5;

/**
 * Resolves keyboard shortcuts for the currently selected staged Image Overlay:
 * - Arrow keys: nudge by 1 px (Shift + Arrow: 10 px)
 * - `+` / `=` / NumpadAdd: scale up by 5%
 * - `-` / `_` / NumpadSubtract: scale down by 5%
 * - `Delete` / `Backspace`: remove selected overlay
 *
 * Guarded by `isEditableTarget(activeElement)` and modifier keys so inputs
 * and range sliders are never hijacked.
 */
export function resolveOverlayKeyboardAction(
  e: KeyEventLike,
  activeElement?: Element | null
): OverlayKeyboardAction | null {
  if (isEditableTarget(activeElement)) return null;
  if (hasShortcutModifier(e)) return null;

  const step = e.shiftKey ? 10 : 1;
  if (e.key === "ArrowLeft") return { type: "nudge", dx: -step, dy: 0 };
  if (e.key === "ArrowRight") return { type: "nudge", dx: step, dy: 0 };
  if (e.key === "ArrowUp") return { type: "nudge", dx: 0, dy: -step };
  if (e.key === "ArrowDown") return { type: "nudge", dx: 0, dy: step };

  if (e.key === "+" || e.key === "=" || e.code === "NumpadAdd") {
    return { type: "scale", deltaPercent: OVERLAY_SCALE_STEP_PERCENT };
  }
  if (e.key === "-" || e.key === "_" || e.code === "NumpadSubtract") {
    return { type: "scale", deltaPercent: -OVERLAY_SCALE_STEP_PERCENT };
  }

  if (e.key === "Delete" || e.key === "Backspace") {
    return { type: "delete" };
  }

  return null;
}

import { useEffect } from "react";
import { isEditableTarget, isInteractiveSpaceTarget } from "../utils/keyboardShortcuts";

function hasActiveTextSelection(): boolean {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0);
}

export type ShortcutWorkspace = "restore" | "edit" | "expand" | "enhance";
export type ShortcutTool = "brush" | "eraser" | "box" | "lasso";

export interface UseStudioShortcutsOptions {
  workspace: ShortcutWorkspace;
  cropMode: boolean;
  hasImage: boolean;
  busy: boolean;
  showResult: boolean;
  showExport: boolean;
  showShortcuts: boolean;
  textActive?: boolean;
  hasCropRect: boolean;
  canUndoMask: boolean;
  canRedoMask: boolean;
  onSpaceDownChange: (down: boolean) => void;
  onEndPan: () => void;
  onUndoMask: () => void;
  onRedoMask: () => void;
  onUndoEdit: () => void;
  onRedoEdit: () => void;
  onCopyImage?: () => void;
  onSelectTool: (tool: ShortcutTool) => void;
  onActivateCrop: () => void;
  onStepBrush: (direction: -1 | 1) => void;
  onToggleMask: () => void;
  onApplyCrop: () => void;
  onCancelCrop: () => void;
  onToggleShortcuts: () => void;
  onCloseShortcuts: () => void;
}

export function useStudioShortcuts(opts: UseStudioShortcutsOptions) {
  const {
    workspace,
    cropMode,
    hasImage,
    busy,
    showResult,
    showExport,
    showShortcuts,
    textActive = false,
    hasCropRect,
    canUndoMask,
    canRedoMask,
    onSpaceDownChange,
    onEndPan,
    onUndoMask,
    onRedoMask,
    onUndoEdit,
    onRedoEdit,
    onCopyImage,
    onSelectTool,
    onActivateCrop,
    onStepBrush,
    onToggleMask,
    onApplyCrop,
    onCancelCrop,
    onToggleShortcuts,
    onCloseShortcuts
  } = opts;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      if (showExport || isEditableTarget(activeEl)) return;

      if (e.code === "Space" && hasImage && !isInteractiveSpaceTarget(activeEl)) {
        e.preventDefault();
        if (!e.repeat) {
          onSpaceDownChange(true);
        }
        return;
      }

      const mod = e.ctrlKey || e.metaKey;
      const lower = e.key.toLowerCase();

      if (mod && lower === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          if (workspace === "restore" && canRedoMask) onRedoMask();
          else onRedoEdit();
        } else {
          if (workspace === "restore" && canUndoMask) onUndoMask();
          else onUndoEdit();
        }
        return;
      }

      if (mod && lower === "y") {
        e.preventDefault();
        if (workspace === "restore" && canRedoMask) onRedoMask();
        else onRedoEdit();
        return;
      }

      if (mod && !e.altKey && lower === "c") {
        if (!onCopyImage || busy || !hasImage || textActive || showExport || hasActiveTextSelection()) return;
        e.preventDefault();
        onCopyImage();
        return;
      }

      if (mod || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        onToggleShortcuts();
        return;
      }

      if (e.key === "Escape") {
        if (showShortcuts) {
          e.preventDefault();
          onCloseShortcuts();
          return;
        }
        if (workspace === "edit" && cropMode && !busy && !showResult) {
          e.preventDefault();
          onCancelCrop();
        }
        return;
      }

      if (e.key === "Enter") {
        if (workspace === "edit" && cropMode && hasCropRect && !busy && !showResult) {
          e.preventDefault();
          onApplyCrop();
        }
        return;
      }

      if (!hasImage || busy || showResult) return;

      if (lower === "c" && (workspace === "edit" || workspace === "restore")) {
        e.preventDefault();
        onActivateCrop();
        return;
      }

      if (workspace === "restore") {
        if (lower === "b") {
          e.preventDefault();
          onSelectTool("brush");
        } else if (lower === "e") {
          e.preventDefault();
          onSelectTool("eraser");
        } else if (lower === "r") {
          e.preventDefault();
          onSelectTool("box");
        } else if (lower === "l") {
          e.preventDefault();
          onSelectTool("lasso");
        } else if (e.key === "[") {
          e.preventDefault();
          onStepBrush(-1);
        } else if (e.key === "]") {
          e.preventDefault();
          onStepBrush(1);
        } else if (lower === "m") {
          e.preventDefault();
          onToggleMask();
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        onSpaceDownChange(false);
        onEndPan();
      }
    };

    const onBlur = () => {
      onSpaceDownChange(false);
      onEndPan();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [
    workspace,
    cropMode,
    hasImage,
    busy,
    showResult,
    showExport,
    showShortcuts,
    textActive,
    hasCropRect,
    canUndoMask,
    canRedoMask,
    onSpaceDownChange,
    onEndPan,
    onUndoMask,
    onRedoMask,
    onUndoEdit,
    onRedoEdit,
    onCopyImage,
    onSelectTool,
    onActivateCrop,
    onStepBrush,
    onToggleMask,
    onApplyCrop,
    onCancelCrop,
    onToggleShortcuts,
    onCloseShortcuts
  ]);
}

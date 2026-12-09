import { useEffect } from "react";

export type ShortcutWorkspace = "restore" | "edit" | "expand" | "enhance";
export type ShortcutTool = "brush" | "eraser" | "box" | "lasso" | "crop";

export interface UseStudioShortcutsOptions {
  workspace: ShortcutWorkspace;
  tool: ShortcutTool;
  hasImage: boolean;
  busy: boolean;
  showResult: boolean;
  showExport: boolean;
  showShortcuts: boolean;
  hasCropRect: boolean;
  canUndoMask: boolean;
  canRedoMask: boolean;
  onSpaceDownChange: (down: boolean) => void;
  onEndPan: () => void;
  onUndoMask: () => void;
  onRedoMask: () => void;
  onUndoEdit: () => void;
  onRedoEdit: () => void;
  onSelectTool: (tool: ShortcutTool) => void;
  onStepBrush: (direction: -1 | 1) => void;
  onToggleMask: () => void;
  onApplyCrop: () => void;
  onCancelCrop: () => void;
  onToggleShortcuts: () => void;
  onCloseShortcuts: () => void;
}

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

export function useStudioShortcuts(opts: UseStudioShortcutsOptions) {
  const {
    workspace,
    tool,
    hasImage,
    busy,
    showResult,
    showExport,
    showShortcuts,
    hasCropRect,
    canUndoMask,
    canRedoMask,
    onSpaceDownChange,
    onEndPan,
    onUndoMask,
    onRedoMask,
    onUndoEdit,
    onRedoEdit,
    onSelectTool,
    onStepBrush,
    onToggleMask,
    onApplyCrop,
    onCancelCrop,
    onToggleShortcuts,
    onCloseShortcuts
  } = opts;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showExport || isEditableElement(document.activeElement)) return;

      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        onSpaceDownChange(true);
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
        if (workspace === "restore" && tool === "crop" && !busy && !showResult) {
          e.preventDefault();
          onCancelCrop();
        }
        return;
      }

      if (e.key === "Enter") {
        if (workspace === "restore" && tool === "crop" && hasCropRect && !busy && !showResult) {
          e.preventDefault();
          onApplyCrop();
        }
        return;
      }

      if (!hasImage || busy || showResult) return;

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
        } else if (lower === "c") {
          e.preventDefault();
          onSelectTool("crop");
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
    tool,
    hasImage,
    busy,
    showResult,
    showExport,
    showShortcuts,
    hasCropRect,
    canUndoMask,
    canRedoMask,
    onSpaceDownChange,
    onEndPan,
    onUndoMask,
    onRedoMask,
    onUndoEdit,
    onRedoEdit,
    onSelectTool,
    onStepBrush,
    onToggleMask,
    onApplyCrop,
    onCancelCrop,
    onToggleShortcuts,
    onCloseShortcuts
  ]);
}

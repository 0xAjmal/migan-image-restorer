import { describe, expect, it } from "vitest";
import {
  adjustBrushSize,
  BRUSH_MAX_SIZE,
  BRUSH_MIN_SIZE,
  BRUSH_SIZE_STEP,
  canTriggerExportShortcut,
  CUTOUT_BRUSH_MAX_SIZE,
  DEFAULT_SINGLE_KEY_SHORTCUT_MODE,
  formatCharacterShortcutHint,
  formatEditHistoryTooltip,
  formatShortcutBarCombo,
  getSingleKeyShortcutModeAnnouncement,
  hasShortcutModifier,
  isEditableTarget,
  isExportShortcut,
  isInteractiveSpaceTarget,
  loadSingleKeyShortcutMode,
  matchesCharacterShortcutMode,
  OVERLAY_SCALE_STEP_PERCENT,
  resolveBeforeAfterShortcut,
  resolveBrushShortcut,
  resolveCropShortcut,
  resolveEditCompareShortcut,
  resolveHelpShortcut,
  resolveOverlayKeyboardAction,
  resolveToolShortcut,
  resolveUndoRedoAction,
  resolveZoomShortcut,
  sanitizeSingleKeyShortcutMode,
  saveSingleKeyShortcutMode,
  SINGLE_KEY_SHORTCUT_MODE_STORAGE_KEY,
  toggleBeforeEditCompareMode,
  toggleLiveEditCompareMode,
  cycleLiveEditCompareLayout,
  TOOL_SHORTCUT_KEYS,
  type ExportShortcutContext,
  type ShortcutStorageLike,
  type UndoRedoRoutingContext
} from "./keyboardShortcuts";

interface MockElOptions {
  tagName: string;
  attrs?: Record<string, string>;
  isContentEditable?: boolean;
  parent?: MockElement | null;
}

interface MockElement {
  tagName: string;
  isContentEditable: boolean;
  attrs: Record<string, string>;
  parentElement: MockElement | null;
  closest: (selector: string) => Element | null;
}

function matchesSimpleSelector(el: MockElement, selector: string): boolean {
  const trimmed = selector.trim();
  const attrEqMatch = /^([a-z0-9-]*)?\[([a-z0-9-]+)="([^"]+)"\]$/i.exec(trimmed);
  if (attrEqMatch) {
    const [, tag, attr, val] = attrEqMatch;
    if (tag && el.tagName.toUpperCase() !== tag.toUpperCase()) return false;
    return el.attrs[attr] === val;
  }
  const attrPresenceMatch = /^([a-z0-9-]*)?\[([a-z0-9-]+)\]$/i.exec(trimmed);
  if (attrPresenceMatch) {
    const [, tag, attr] = attrPresenceMatch;
    if (tag && el.tagName.toUpperCase() !== tag.toUpperCase()) return false;
    return Object.prototype.hasOwnProperty.call(el.attrs, attr);
  }
  return el.tagName.toUpperCase() === trimmed.toUpperCase();
}

function createMockElement(opts: MockElOptions): Element {
  const el: MockElement = {
    tagName: opts.tagName.toUpperCase(),
    isContentEditable: Boolean(opts.isContentEditable),
    attrs: opts.attrs ?? {},
    parentElement: opts.parent ?? null,
    closest(selector: string): Element | null {
      const parts = selector.split(",");
      let curr: MockElement | null = el;
      while (curr) {
        if (parts.some(part => matchesSimpleSelector(curr!, part))) {
          return curr as unknown as Element;
        }
        curr = curr.parentElement;
      }
      return null;
    }
  };
  return el as unknown as Element;
}

describe("isEditableTarget", () => {
  it("returns true for form inputs and contenteditable elements", () => {
    expect(isEditableTarget(createMockElement({ tagName: "INPUT" }))).toBe(true);
    expect(isEditableTarget(createMockElement({ tagName: "TEXTAREA" }))).toBe(true);
    expect(isEditableTarget(createMockElement({ tagName: "SELECT" }))).toBe(true);
    expect(isEditableTarget(createMockElement({ tagName: "DIV", isContentEditable: true }))).toBe(true);
  });

  it("returns false for buttons, body, canvas, and null", () => {
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
    expect(isEditableTarget(createMockElement({ tagName: "BUTTON" }))).toBe(false);
    expect(isEditableTarget(createMockElement({ tagName: "BODY" }))).toBe(false);
    expect(isEditableTarget(createMockElement({ tagName: "CANVAS" }))).toBe(false);
  });
});

describe("isInteractiveSpaceTarget", () => {
  it("returns true for buttons and nested elements inside buttons", () => {
    const button = createMockElement({ tagName: "BUTTON" });
    const spanInsideButton = createMockElement({
      tagName: "SPAN",
      parent: button as unknown as MockElement
    });
    const svgInsideSpan = createMockElement({
      tagName: "SVG",
      parent: spanInsideButton as unknown as MockElement
    });

    expect(isInteractiveSpaceTarget(button)).toBe(true);
    expect(isInteractiveSpaceTarget(spanInsideButton)).toBe(true);
    expect(isInteractiveSpaceTarget(svgInsideSpan)).toBe(true);
  });

  it("returns true for links with href and summary elements", () => {
    const link = createMockElement({ tagName: "A", attrs: { href: "https://example.com" } });
    const linkChild = createMockElement({ tagName: "SPAN", parent: link as unknown as MockElement });
    const anchorWithoutHref = createMockElement({ tagName: "A" });
    const summary = createMockElement({ tagName: "SUMMARY" });

    expect(isInteractiveSpaceTarget(link)).toBe(true);
    expect(isInteractiveSpaceTarget(linkChild)).toBe(true);
    expect(isInteractiveSpaceTarget(anchorWithoutHref)).toBe(false);
    expect(isInteractiveSpaceTarget(summary)).toBe(true);
  });

  it("returns true for interactive ARIA widget roles and their descendants", () => {
    const roles = ["button", "checkbox", "radio", "switch", "tab", "menuitem", "option"];
    for (const role of roles) {
      const widget = createMockElement({ tagName: "DIV", attrs: { role } });
      const child = createMockElement({ tagName: "SPAN", parent: widget as unknown as MockElement });
      expect(isInteractiveSpaceTarget(widget)).toBe(true);
      expect(isInteractiveSpaceTarget(child)).toBe(true);
    }
  });

  it("returns true for editable form controls", () => {
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "INPUT" }))).toBe(true);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "TEXTAREA" }))).toBe(true);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "SELECT" }))).toBe(true);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "DIV", isContentEditable: true }))).toBe(true);
  });

  it("returns false for document.body, canvas containers, non-interactive roles, and null", () => {
    expect(isInteractiveSpaceTarget(null)).toBe(false);
    expect(isInteractiveSpaceTarget(undefined)).toBe(false);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "BODY" }))).toBe(false);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "DIV" }))).toBe(false);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "CANVAS" }))).toBe(false);
    expect(isInteractiveSpaceTarget(createMockElement({ tagName: "DIV", attrs: { role: "region" } }))).toBe(false);
  });
});

describe("hasShortcutModifier", () => {
  it("returns true when ctrl, meta, or alt is pressed", () => {
    expect(hasShortcutModifier({ ctrlKey: true })).toBe(true);
    expect(hasShortcutModifier({ metaKey: true })).toBe(true);
    expect(hasShortcutModifier({ altKey: true })).toBe(true);
    expect(hasShortcutModifier({ ctrlKey: false, metaKey: false, altKey: false })).toBe(false);
    expect(hasShortcutModifier({})).toBe(false);
  });
});

describe("resolveToolShortcut", () => {
  it("maps unmodified O, W, B, E, M, L, C, H, S, J keys case-insensitively to editor tools", () => {
    expect(resolveToolShortcut({ key: "o" })).toBe("object");
    expect(resolveToolShortcut({ key: "O" })).toBe("object");
    expect(resolveToolShortcut({ key: "w" })).toBe("wand");
    expect(resolveToolShortcut({ key: "W" })).toBe("wand");
    expect(resolveToolShortcut({ key: "b" })).toBe("brush");
    expect(resolveToolShortcut({ key: "B" })).toBe("brush");
    expect(resolveToolShortcut({ key: "e" })).toBe("eraser");
    expect(resolveToolShortcut({ key: "E" })).toBe("eraser");
    expect(resolveToolShortcut({ key: "m" })).toBe("box");
    expect(resolveToolShortcut({ key: "M" })).toBe("box");
    expect(resolveToolShortcut({ key: "l" })).toBe("lasso");
    expect(resolveToolShortcut({ key: "L" })).toBe("lasso");
    expect(resolveToolShortcut({ key: "c" })).toBe("colorRange");
    expect(resolveToolShortcut({ key: "C" })).toBe("colorRange");
    expect(resolveToolShortcut({ key: "h" })).toBe("hand");
    expect(resolveToolShortcut({ key: "H" })).toBe("hand");
    expect(resolveToolShortcut({ key: "d" })).toBe("dustScratch");
    expect(resolveToolShortcut({ key: "D" })).toBe("dustScratch");
    expect(resolveToolShortcut({ key: "s" })).toBe("clone");
    expect(resolveToolShortcut({ key: "S" })).toBe("clone");
    expect(resolveToolShortcut({ key: "j" })).toBe("heal");
    expect(resolveToolShortcut({ key: "J" })).toBe("heal");
    expect(resolveToolShortcut({ key: "g" })).toBe("dodge");
    expect(resolveToolShortcut({ key: "G" })).toBe("dodge");
    expect(resolveToolShortcut({ key: "u" })).toBe("burn");
    expect(resolveToolShortcut({ key: "U" })).toBe("burn");
    expect(resolveToolShortcut({ key: "p" })).toBe("sponge");
    expect(resolveToolShortcut({ key: "P" })).toBe("sponge");
    expect(TOOL_SHORTCUT_KEYS).toEqual({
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
    });
  });

  it("ignores keys with Ctrl, Meta, or Alt modifiers (e.g. Ctrl+C / Cmd+C)", () => {
    expect(resolveToolShortcut({ key: "c", ctrlKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "c", metaKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "b", altKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "w", ctrlKey: true, altKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "h", ctrlKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "h", metaKey: true })).toBeNull();
  });

  it("returns null for unmapped keys", () => {
    expect(resolveToolShortcut({ key: "a" })).toBeNull();
    expect(resolveToolShortcut({ key: "Escape" })).toBeNull();
    expect(resolveToolShortcut({ key: " " })).toBeNull();
  });
});

describe("brush size shortcuts and clamping", () => {
  it("maps unmodified [ and ] to decrease and increase directions", () => {
    expect(resolveBrushShortcut({ key: "[" })).toBe(-1);
    expect(resolveBrushShortcut({ key: "]" })).toBe(1);
    expect(resolveBrushShortcut({ key: "[", ctrlKey: true })).toBeNull();
    expect(resolveBrushShortcut({ key: "]", metaKey: true })).toBeNull();
    expect(resolveBrushShortcut({ key: "]", altKey: true })).toBeNull();
    expect(resolveBrushShortcut({ key: "{" })).toBeNull();
    expect(resolveBrushShortcut({ key: "}" })).toBeNull();
  });

  it("steps brush size and clamps between 4 and 160 px", () => {
    expect(BRUSH_MIN_SIZE).toBe(4);
    expect(BRUSH_MAX_SIZE).toBe(160);
    expect(adjustBrushSize(32, 1)).toBe(36);
    expect(adjustBrushSize(32, -1)).toBe(28);
    expect(adjustBrushSize(4, -1)).toBe(4);
    expect(adjustBrushSize(6, -1)).toBe(4);
    expect(adjustBrushSize(160, 1)).toBe(160);
    expect(adjustBrushSize(158, 1)).toBe(160);
  });

  it("steps and clamps Cutout brush size between 4 and 128 px", () => {
    expect(CUTOUT_BRUSH_MAX_SIZE).toBe(128);
    expect(adjustBrushSize(24, 1, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)).toBe(28);
    expect(adjustBrushSize(24, -1, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)).toBe(20);
    expect(adjustBrushSize(4, -1, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)).toBe(4);
    expect(adjustBrushSize(6, -1, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)).toBe(4);
    expect(adjustBrushSize(128, 1, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)).toBe(128);
    expect(adjustBrushSize(126, 1, BRUSH_SIZE_STEP, BRUSH_MIN_SIZE, CUTOUT_BRUSH_MAX_SIZE)).toBe(128);
  });
});

describe("resolveZoomShortcut", () => {
  it("maps unmodified +, =, -, 0, and 1 to zoom actions", () => {
    expect(resolveZoomShortcut({ key: "+" })).toBe("in");
    expect(resolveZoomShortcut({ key: "=" })).toBe("in");
    expect(resolveZoomShortcut({ key: "-" })).toBe("out");
    expect(resolveZoomShortcut({ key: "0" })).toBe("fit");
    expect(resolveZoomShortcut({ key: "1" })).toBe("actual");
  });

  it("ignores modified zoom keys and unmapped keys", () => {
    expect(resolveZoomShortcut({ key: "+", ctrlKey: true })).toBeNull();
    expect(resolveZoomShortcut({ key: "=", metaKey: true })).toBeNull();
    expect(resolveZoomShortcut({ key: "-", altKey: true })).toBeNull();
    expect(resolveZoomShortcut({ key: "0", ctrlKey: true })).toBeNull();
    expect(resolveZoomShortcut({ key: "1", metaKey: true })).toBeNull();
    expect(resolveZoomShortcut({ key: "2" })).toBeNull();
  });
});

describe("resolveBeforeAfterShortcut", () => {
  it("matches unmodified backslash in default single mode and rejects modifiers or unrelated keys", () => {
    expect(resolveBeforeAfterShortcut({ key: "\\" })).toBe(true);
    expect(resolveBeforeAfterShortcut({ key: "\\" }, "single")).toBe(true);
    expect(resolveBeforeAfterShortcut({ key: "\\", ctrlKey: true })).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "\\", metaKey: true })).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "\\", altKey: true })).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "|", shiftKey: true })).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "/" })).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "b" })).toBe(false);
  });

  it("requires Alt+Shift in alt-shift mode and supports shifted pipe and Backslash code fallback", () => {
    expect(resolveBeforeAfterShortcut({ key: "\\", code: "Backslash" }, "alt-shift")).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "|", code: "Backslash", shiftKey: true }, "alt-shift")).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "\\", code: "Backslash", altKey: true }, "alt-shift")).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "\\", code: "Backslash", altKey: true, shiftKey: true, ctrlKey: true }, "alt-shift")).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "\\", code: "Backslash", altKey: true, shiftKey: true, metaKey: true }, "alt-shift")).toBe(false);

    expect(resolveBeforeAfterShortcut({ key: "\\", altKey: true, shiftKey: true }, "alt-shift")).toBe(true);
    expect(resolveBeforeAfterShortcut({ key: "|", altKey: true, shiftKey: true }, "alt-shift")).toBe(true);
    expect(resolveBeforeAfterShortcut({ key: "»", code: "Backslash", altKey: true, shiftKey: true }, "alt-shift")).toBe(true);
    expect(resolveBeforeAfterShortcut({ key: "a", code: "KeyA", altKey: true, shiftKey: true }, "alt-shift")).toBe(false);
  });

  it("blocks backslash shortcut in off mode", () => {
    expect(resolveBeforeAfterShortcut({ key: "\\" }, "off")).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "\\", code: "Backslash", altKey: true, shiftKey: true }, "off")).toBe(false);
    expect(resolveBeforeAfterShortcut({ key: "|", code: "Backslash", altKey: true, shiftKey: true }, "off")).toBe(false);
  });
});

describe("resolveEditCompareShortcut", () => {
  it("resolves Y and Shift+Y in single mode while rejecting Ctrl/Cmd/Alt modifiers", () => {
    expect(resolveEditCompareShortcut({ key: "y" })).toBe("toggle-live");
    expect(resolveEditCompareShortcut({ key: "y" }, "single")).toBe("toggle-live");
    expect(resolveEditCompareShortcut({ key: "Y", shiftKey: true }, "single")).toBe("cycle-layout");
    expect(resolveEditCompareShortcut({ key: "y", shiftKey: true }, "single")).toBe("cycle-layout");

    // Ctrl+Y and Cmd+Y must stay reserved for Redo
    expect(resolveEditCompareShortcut({ key: "y", ctrlKey: true }, "single")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "y", metaKey: true }, "single")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "Y", ctrlKey: true, shiftKey: true }, "single")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "Y", metaKey: true, shiftKey: true }, "single")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "y", altKey: true }, "single")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "x" }, "single")).toBeNull();
  });

  it("requires Alt+Shift in alt-shift mode and supports KeyY code fallback", () => {
    expect(resolveEditCompareShortcut({ key: "y", code: "KeyY" }, "alt-shift")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "Y", code: "KeyY", shiftKey: true }, "alt-shift")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "y", code: "KeyY", altKey: true }, "alt-shift")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "y", code: "KeyY", altKey: true, shiftKey: true, ctrlKey: true }, "alt-shift")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "y", code: "KeyY", altKey: true, shiftKey: true, metaKey: true }, "alt-shift")).toBeNull();

    expect(resolveEditCompareShortcut({ key: "Y", altKey: true, shiftKey: true }, "alt-shift")).toBe("toggle-live");
    expect(resolveEditCompareShortcut({ key: "Á", code: "KeyY", altKey: true, shiftKey: true }, "alt-shift")).toBe("toggle-live");
    expect(resolveEditCompareShortcut({ key: "a", code: "KeyA", altKey: true, shiftKey: true }, "alt-shift")).toBeNull();
  });

  it("blocks Y and Shift+Y shortcuts in off mode", () => {
    expect(resolveEditCompareShortcut({ key: "y" }, "off")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "Y", shiftKey: true }, "off")).toBeNull();
    expect(resolveEditCompareShortcut({ key: "Y", code: "KeyY", altKey: true, shiftKey: true }, "off")).toBeNull();
  });
});

describe("Edit compare mode transitions", () => {
  it("toggles live comparison mode on and off while remembering the last live layout", () => {
    expect(toggleLiveEditCompareMode("off", "split")).toBe("split");
    expect(toggleLiveEditCompareMode("off", "side")).toBe("side");
    expect(toggleLiveEditCompareMode("before", "side")).toBe("side");
    expect(toggleLiveEditCompareMode("split", "split")).toBe("off");
    expect(toggleLiveEditCompareMode("side", "side")).toBe("off");
  });

  it("cycles between split and side-by-side layouts", () => {
    expect(cycleLiveEditCompareLayout("off")).toBe("side");
    expect(cycleLiveEditCompareLayout("before")).toBe("side");
    expect(cycleLiveEditCompareLayout("split")).toBe("side");
    expect(cycleLiveEditCompareLayout("side")).toBe("split");
  });

  it("toggles full-frame before mode and restores prior non-before mode", () => {
    expect(toggleBeforeEditCompareMode("off", "off")).toBe("before");
    expect(toggleBeforeEditCompareMode("split", "split")).toBe("before");
    expect(toggleBeforeEditCompareMode("before", "off")).toBe("off");
    expect(toggleBeforeEditCompareMode("before", "split")).toBe("split");
    expect(toggleBeforeEditCompareMode("before", "side")).toBe("side");
  });
});

function createRoutingContext(overrides: Partial<UndoRedoRoutingContext> = {}): UndoRedoRoutingContext {
  return {
    workspace: "restore",
    busy: false,
    showExport: false,
    showResult: false,
    commandIdx: 0,
    commandCount: 0,
    docStateIdx: 0,
    docStateCount: 1,
    ...overrides
  };
}

describe("resolveUndoRedoAction", () => {
  it("routes undo and redo to mask history first in Restore when mask steps exist", () => {
    expect(
      resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", commandIdx: 2, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
    ).toBe("undo-mask");

    expect(
      resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", commandIdx: 1, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
    ).toBe("redo-mask");
  });

  it("does not fall through to document edit undo/redo in Restore when mask stack is exhausted", () => {
    expect(
      resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", commandIdx: 0, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
    ).toBe("none");

    expect(
      resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", commandIdx: 2, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
    ).toBe("none");
  });

  it("routes Ctrl+Alt+Z and Ctrl+Alt+Y to document edits in Restore even when mask steps exist", () => {
    expect(
      resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", altKey: true, commandIdx: 2, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
    ).toBe("undo-edit");

    expect(
      resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", altKey: true, commandIdx: 0, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
    ).toBe("redo-edit");

    expect(
      resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", altKey: true, commandIdx: 2, commandCount: 2, docStateIdx: 0, docStateCount: 1 }))
    ).toBe("none");

    expect(
      resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", altKey: true, commandIdx: 0, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
    ).toBe("none");
  });

  it("routes Ctrl+Z and Ctrl+Y directly to document edits in Restore for retouch tools even when mask steps exist", () => {
    for (const tool of ["clone", "heal", "dodge", "burn", "sponge"] as const) {
      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", tool, commandIdx: 2, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("undo-edit");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", tool, commandIdx: 0, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
      ).toBe("redo-edit");

      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", tool, altKey: true, commandIdx: 2, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("undo-edit");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", tool, altKey: true, commandIdx: 0, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
      ).toBe("redo-edit");
    }
  });

  it("returns none instead of falling back to mask history for retouch tools when edit history is exhausted", () => {
    for (const tool of ["clone", "heal", "dodge", "burn", "sponge"] as const) {
      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", tool, commandIdx: 2, commandCount: 2, docStateIdx: 0, docStateCount: 1 }))
      ).toBe("none");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", tool, commandIdx: 0, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("none");
    }
  });

  it("ignores retouch tool undo/redo in Restore when busy or when export/result overlays are open", () => {
    for (const tool of ["clone", "heal", "dodge", "burn", "sponge"] as const) {
      const activeRetouch = { workspace: "restore" as const, tool, commandIdx: 1, commandCount: 2, docStateIdx: 1, docStateCount: 2 };
      expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeRetouch, busy: true }))).toBe("none");
      expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeRetouch, busy: true }))).toBe("none");
      expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeRetouch, showExport: true }))).toBe("none");
      expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeRetouch, showExport: true }))).toBe("none");
      expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeRetouch, showResult: true }))).toBe("none");
      expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeRetouch, showResult: true }))).toBe("none");
    }
  });

  it("keeps mask tools routed to mask history in Restore", () => {
    for (const tool of ["object", "wand", "brush", "eraser", "box", "lasso", "colorRange", "hand"] as const) {
      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", tool, commandIdx: 1, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("undo-mask");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", tool, commandIdx: 1, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
      ).toBe("redo-mask");

      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", tool, commandIdx: 0, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("none");
    }
  });

  it("routes undo and redo directly to document edits in Edit, Outpaint, Enhance, and Cutout", () => {
    for (const workspace of ["edit", "expand", "enhance", "cutout"] as const) {
      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace, commandIdx: 2, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("undo-edit");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace, commandIdx: 0, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
      ).toBe("redo-edit");

      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace, altKey: true, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("none");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace, altKey: true, docStateIdx: 0, docStateCount: 2 }))
      ).toBe("none");
    }
  });

  it("ignores undo and redo in batch workspace, when busy, or when export/result overlays are open", () => {
    const activeStacks = { workspace: "restore" as const, commandIdx: 1, commandCount: 2, docStateIdx: 1, docStateCount: 2 };
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, workspace: "batch" }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, workspace: "batch" }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, altKey: true, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, altKey: true, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, altKey: true, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, showResult: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, showResult: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, altKey: true, showResult: true }))).toBe("none");
  });

  it("returns none when neither mask nor document history has a step available", () => {
    expect(resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", commandIdx: 0, commandCount: 0, docStateIdx: 0, docStateCount: 1 }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", commandIdx: 0, commandCount: 0, docStateIdx: 0, docStateCount: 1 }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ workspace: "edit", docStateIdx: -1, docStateCount: 0 }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ workspace: "edit", docStateIdx: -1, docStateCount: 0 }))).toBe("none");
  });

  it("routes undo and redo to cutout touch-up history when cutoutActive is true", () => {
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "cutout",
          cutoutActive: true,
          cutoutCommandIdx: 2,
          cutoutCommandCount: 3,
          docStateIdx: 1,
          docStateCount: 2
        })
      )
    ).toBe("undo-cutout");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "cutout",
          cutoutActive: true,
          cutoutCommandIdx: 2,
          cutoutCommandCount: 3,
          docStateIdx: 0,
          docStateCount: 2
        })
      )
    ).toBe("redo-cutout");
  });

  it("returns none instead of falling through to document edit history when cutoutActive is true and cutout stack is exhausted", () => {
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "cutout",
          cutoutActive: true,
          cutoutCommandIdx: 0,
          cutoutCommandCount: 2,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "cutout",
          cutoutActive: true,
          cutoutCommandIdx: 2,
          cutoutCommandCount: 2,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("none");
  });

  it("ignores cutout undo/redo when busy or when export/result overlays are open", () => {
    const activeCutout = {
      workspace: "cutout" as const,
      cutoutActive: true,
      cutoutCommandIdx: 1,
      cutoutCommandCount: 2,
      docStateIdx: 1,
      docStateCount: 2
    };
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeCutout, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeCutout, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeCutout, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeCutout, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeCutout, showResult: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeCutout, showResult: true }))).toBe("none");
  });

  it("routes Ctrl+Z and Ctrl+Y to Annotate and Redact stage history when active", () => {
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          annotateActive: true,
          annotateHistoryIdx: 2,
          annotateHistoryCount: 3,
          annotateHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-annotate");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          annotateActive: true,
          annotateHistoryIdx: 1,
          annotateHistoryCount: 3,
          annotateHasDrafts: true,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("redo-annotate");

    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          redactActive: true,
          redactHistoryIdx: 1,
          redactHistoryCount: 2,
          redactHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-redact");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          redactActive: true,
          redactHistoryIdx: 0,
          redactHistoryCount: 2,
          redactHasDrafts: false,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("redo-redact");
  });

  it("blocks fallback to undo-edit while unapplied Annotate or Redact drafts exist, but preserves document undo when none exist", () => {
    // At index 0 with drafts still present -> blocked
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          annotateActive: true,
          annotateHistoryIdx: 0,
          annotateHistoryCount: 1,
          annotateHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          redactActive: true,
          redactHistoryIdx: 0,
          redactHistoryCount: 1,
          redactHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // On another Edit section while unapplied Annotate/Redact drafts exist -> blocked
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          annotateActive: false,
          redactActive: false,
          annotateHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // At index 0 with NO unapplied drafts -> falls through to document undo-edit
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          annotateActive: true,
          annotateHistoryIdx: 0,
          annotateHistoryCount: 1,
          annotateHasDrafts: false,
          redactHasDrafts: false,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-edit");
  });

  it("routes Ctrl+Z and Ctrl+Y to Edit local mask history when tool, mask, or mask history is active", () => {
    // Active mask tool with mask commands
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: true,
          editMaskCommandIdx: 2,
          editMaskCommandCount: 3,
          editMaskHasMask: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-edit-mask");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: true,
          editMaskCommandIdx: 2,
          editMaskCommandCount: 3,
          editMaskHasMask: true,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("redo-edit-mask");

    // Mask tool closed (editMaskActive=false), but hasEditMask=true and commands exist
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: false,
          editMaskCommandIdx: 1,
          editMaskCommandCount: 2,
          editMaskHasMask: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-edit-mask");

    // Mask tool closed, hasEditMask=false (undid all strokes), but redoable mask history exists
    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: false,
          editMaskCommandIdx: 0,
          editMaskCommandCount: 2,
          editMaskHasMask: false,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("redo-edit-mask");
  });

  it("returns none instead of falling through to undo-edit at local mask index 0 or when local mask exists with tool closed", () => {
    // At index 0 with mask tool open -> blocked
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: true,
          editMaskCommandIdx: 0,
          editMaskCommandCount: 2,
          editMaskHasMask: false,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // At index 0 with mask tool closed and hasEditMask=true -> blocked
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: false,
          editMaskCommandIdx: 0,
          editMaskCommandCount: 0,
          editMaskHasMask: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // At end of mask history with redo -> blocked (never falls through to redo-edit)
    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: false,
          editMaskCommandIdx: 2,
          editMaskCommandCount: 2,
          editMaskHasMask: true,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // When mask tool is closed, no mask exists, and no mask history exists -> falls through to document undo/redo
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          editMaskActive: false,
          editMaskCommandIdx: 0,
          editMaskCommandCount: 0,
          editMaskHasMask: false,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-edit");
  });

  it("routes Ctrl+Z and Ctrl+Y to Image Overlay stage history when active", () => {
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: true,
          overlayHistoryIdx: 2,
          overlayHistoryCount: 3,
          overlayHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-overlay");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: true,
          overlayHistoryIdx: 1,
          overlayHistoryCount: 3,
          overlayHasDrafts: true,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("redo-overlay");

    // Allows undoing back to a deleted overlay even when current draft list is empty
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: true,
          overlayHistoryIdx: 1,
          overlayHistoryCount: 2,
          overlayHasDrafts: false,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-overlay");
  });

  it("blocks fallback to undo-edit while unapplied overlay drafts exist, but preserves document undo when none exist", () => {
    // Active overlay section at history index 0 with drafts still present -> blocked
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: true,
          overlayHistoryIdx: 0,
          overlayHistoryCount: 1,
          overlayHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    expect(
      resolveUndoRedoAction(
        "redo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: true,
          overlayHistoryIdx: 1,
          overlayHistoryCount: 2,
          overlayHasDrafts: true,
          docStateIdx: 0,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // On another Edit section while unapplied overlay drafts exist -> blocked
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: false,
          annotateActive: false,
          redactActive: false,
          overlayHasDrafts: true,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("none");

    // Active overlay section at index 0 with NO unapplied drafts -> falls through to document undo-edit
    expect(
      resolveUndoRedoAction(
        "undo",
        createRoutingContext({
          workspace: "edit",
          overlayActive: true,
          overlayHistoryIdx: 0,
          overlayHistoryCount: 1,
          overlayHasDrafts: false,
          annotateHasDrafts: false,
          redactHasDrafts: false,
          docStateIdx: 2,
          docStateCount: 3
        })
      )
    ).toBe("undo-edit");
  });
});

describe("formatEditHistoryTooltip", () => {
  it("formats undo and redo tooltips with edit labels and workspace-aware keyboard shortcuts", () => {
    expect(formatEditHistoryTooltip("undo", "Crop (800×600)")).toBe("Undo edit: Crop (800×600) (Ctrl+Z)");
    expect(formatEditHistoryTooltip("redo", "Rotate 90°")).toBe("Redo edit: Rotate 90° (Ctrl+Y)");
    expect(formatEditHistoryTooltip("undo", "Rotate 90°", "restore")).toBe("Undo edit: Rotate 90° (Ctrl+Alt+Z)");
    expect(formatEditHistoryTooltip("redo", "Rotate 90°", "restore")).toBe("Redo edit: Rotate 90° (Ctrl+Alt+Y)");
    for (const workspace of ["edit", "expand", "enhance", "cutout"] as const) {
      expect(formatEditHistoryTooltip("undo", "Crop (800×600)", workspace)).toBe("Undo edit: Crop (800×600) (Ctrl+Z)");
      expect(formatEditHistoryTooltip("redo", "Rotate 90°", workspace)).toBe("Redo edit: Rotate 90° (Ctrl+Y)");
    }
  });

  it("falls back to generic tooltips when no edit label is available", () => {
    expect(formatEditHistoryTooltip("undo", null)).toBe("Undo edit (Ctrl+Z)");
    expect(formatEditHistoryTooltip("redo", undefined)).toBe("Redo edit (Ctrl+Y)");
    expect(formatEditHistoryTooltip("undo", "   ")).toBe("Undo edit (Ctrl+Z)");
    expect(formatEditHistoryTooltip("undo", null, "restore")).toBe("Undo edit (Ctrl+Alt+Z)");
    expect(formatEditHistoryTooltip("redo", undefined, "restore")).toBe("Redo edit (Ctrl+Alt+Y)");
  });

  it("uses Ctrl+Z and Ctrl+Y in Restore when a retouch tool is active and keeps Ctrl+Alt+Z/Y for mask tools", () => {
    for (const tool of ["clone", "heal", "dodge", "burn", "sponge"] as const) {
      expect(formatEditHistoryTooltip("undo", "Clone Stamp", "restore", tool)).toBe("Undo edit: Clone Stamp (Ctrl+Z)");
      expect(formatEditHistoryTooltip("redo", "Healing Brush", "restore", tool)).toBe("Redo edit: Healing Brush (Ctrl+Y)");
      expect(formatEditHistoryTooltip("undo", null, "restore", tool)).toBe("Undo edit (Ctrl+Z)");
      expect(formatEditHistoryTooltip("redo", undefined, "restore", tool)).toBe("Redo edit (Ctrl+Y)");
    }
    for (const tool of ["object", "wand", "brush", "eraser", "box", "lasso", "colorRange", "hand"] as const) {
      expect(formatEditHistoryTooltip("undo", "Rotate 90°", "restore", tool)).toBe("Undo edit: Rotate 90° (Ctrl+Alt+Z)");
      expect(formatEditHistoryTooltip("redo", "Rotate 90°", "restore", tool)).toBe("Redo edit: Rotate 90° (Ctrl+Alt+Y)");
    }
  });
});

describe("SingleKeyShortcutMode persistence and formatting", () => {
  function createMemoryStorage(): ShortcutStorageLike & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value);
      }
    };
  }

  it("sanitizes valid modes and falls back to single for invalid values", () => {
    expect(DEFAULT_SINGLE_KEY_SHORTCUT_MODE).toBe("single");
    expect(sanitizeSingleKeyShortcutMode("single")).toBe("single");
    expect(sanitizeSingleKeyShortcutMode("alt-shift")).toBe("alt-shift");
    expect(sanitizeSingleKeyShortcutMode("off")).toBe("off");
    expect(sanitizeSingleKeyShortcutMode("invalid")).toBe("single");
    expect(sanitizeSingleKeyShortcutMode(null)).toBe("single");
    expect(sanitizeSingleKeyShortcutMode(undefined)).toBe("single");
    expect(sanitizeSingleKeyShortcutMode(123)).toBe("single");
  });

  it("persists and loads shortcut mode from storage and handles unavailable or throwing storage", () => {
    const store = createMemoryStorage();
    expect(loadSingleKeyShortcutMode(store)).toBe("single");

    saveSingleKeyShortcutMode("alt-shift", store);
    expect(store.map.get(SINGLE_KEY_SHORTCUT_MODE_STORAGE_KEY)).toBe("alt-shift");
    expect(loadSingleKeyShortcutMode(store)).toBe("alt-shift");

    saveSingleKeyShortcutMode("off", store);
    expect(loadSingleKeyShortcutMode(store)).toBe("off");

    store.map.set(SINGLE_KEY_SHORTCUT_MODE_STORAGE_KEY, "corrupted");
    expect(loadSingleKeyShortcutMode(store)).toBe("single");

    expect(loadSingleKeyShortcutMode(null)).toBe("single");
    expect(() => saveSingleKeyShortcutMode("off", null)).not.toThrow();

    const throwingStorage: ShortcutStorageLike = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      }
    };
    expect(loadSingleKeyShortcutMode(throwingStorage)).toBe("single");
    expect(() => saveSingleKeyShortcutMode("alt-shift", throwingStorage)).not.toThrow();
  });

  it("formats character shortcut hints, bar combos, and live announcements for all three modes", () => {
    expect(formatCharacterShortcutHint("B", "single")).toBe("B");
    expect(formatCharacterShortcutHint("B", "alt-shift")).toBe("Alt+Shift+B");
    expect(formatCharacterShortcutHint("B", "off")).toBeNull();

    expect(formatShortcutBarCombo("[ / ]", "single")).toBe("[ / ]");
    expect(formatShortcutBarCombo("[ / ]", "alt-shift")).toBe("Alt+Shift + [ / ]");
    expect(formatShortcutBarCombo("[ / ]", "off")).toBe("Off");

    expect(getSingleKeyShortcutModeAnnouncement("single")).toContain("enabled");
    expect(getSingleKeyShortcutModeAnnouncement("alt-shift")).toContain("Alt+Shift");
    expect(getSingleKeyShortcutModeAnnouncement("off")).toContain("off");
  });
});

describe("character shortcut modes (single, alt-shift, off) and macOS event.code fallback", () => {
  it("evaluates matchesCharacterShortcutMode for single, alt-shift, and off", () => {
    expect(matchesCharacterShortcutMode({}, "single")).toBe(true);
    expect(matchesCharacterShortcutMode({ shiftKey: true }, "single")).toBe(true);
    expect(matchesCharacterShortcutMode({ altKey: true }, "single")).toBe(false);
    expect(matchesCharacterShortcutMode({ ctrlKey: true }, "single")).toBe(false);
    expect(matchesCharacterShortcutMode({ metaKey: true }, "single")).toBe(false);

    expect(matchesCharacterShortcutMode({ altKey: true, shiftKey: true }, "alt-shift")).toBe(true);
    expect(matchesCharacterShortcutMode({ altKey: true, shiftKey: false }, "alt-shift")).toBe(false);
    expect(matchesCharacterShortcutMode({ altKey: false, shiftKey: true }, "alt-shift")).toBe(false);
    expect(matchesCharacterShortcutMode({ altKey: true, shiftKey: true, ctrlKey: true }, "alt-shift")).toBe(false);
    expect(matchesCharacterShortcutMode({ altKey: true, shiftKey: true, metaKey: true }, "alt-shift")).toBe(false);

    expect(matchesCharacterShortcutMode({}, "off")).toBe(false);
    expect(matchesCharacterShortcutMode({ altKey: true, shiftKey: true }, "off")).toBe(false);
  });

  it("blocks all 18 character shortcuts in off mode", () => {
    const toolKeys = ["o", "w", "b", "e", "m", "l", "c", "h", "s", "j", "g", "u", "p"];
    for (const key of toolKeys) {
      expect(resolveToolShortcut({ key }, "off")).toBeNull();
      expect(resolveToolShortcut({ key, altKey: true, shiftKey: true }, "off")).toBeNull();
    }
    for (const key of ["[", "]"]) {
      expect(resolveBrushShortcut({ key }, "off")).toBeNull();
      expect(resolveBrushShortcut({ key, altKey: true, shiftKey: true }, "off")).toBeNull();
    }
    for (const key of ["+", "=", "-", "0", "1"]) {
      expect(resolveZoomShortcut({ key }, "off")).toBeNull();
      expect(resolveZoomShortcut({ key, altKey: true, shiftKey: true }, "off")).toBeNull();
    }
    expect(resolveHelpShortcut({ key: "?" }, "off")).toBe(false);
    expect(resolveHelpShortcut({ key: "?", altKey: true, shiftKey: true, code: "Slash" }, "off")).toBe(false);
  });

  it("resolves ? help shortcut in single and alt-shift modes including macOS Option+Shift Slash fallback", () => {
    expect(resolveHelpShortcut({ key: "?", shiftKey: true }, "single")).toBe(true);
    expect(resolveHelpShortcut({ key: "?", ctrlKey: true }, "single")).toBe(false);
    expect(resolveHelpShortcut({ key: "?", altKey: true }, "single")).toBe(false);
    expect(resolveHelpShortcut({ key: "/" }, "single")).toBe(false);

    expect(resolveHelpShortcut({ key: "?" }, "alt-shift")).toBe(false);
    expect(resolveHelpShortcut({ key: "?", altKey: true, shiftKey: true }, "alt-shift")).toBe(true);
    expect(resolveHelpShortcut({ key: "¿", code: "Slash", altKey: true, shiftKey: true }, "alt-shift")).toBe(true);
    expect(resolveHelpShortcut({ key: "?", code: "Slash", altKey: true, shiftKey: true, ctrlKey: true }, "alt-shift")).toBe(false);
    expect(resolveHelpShortcut({ key: "?", code: "Slash", altKey: true, shiftKey: true, metaKey: true }, "alt-shift")).toBe(false);
  });

  it("requires Alt+Shift for all 10 tool shortcuts in alt-shift mode and supports macOS dead-key/symbol e.code fallback", () => {
    const cases: Array<{ key: string; macKey: string; code: string; tool: string }> = [
      { key: "O", macKey: "Ø", code: "KeyO", tool: "object" },
      { key: "W", macKey: "„", code: "KeyW", tool: "wand" },
      { key: "B", macKey: "ı", code: "KeyB", tool: "brush" },
      { key: "E", macKey: "Dead", code: "KeyE", tool: "eraser" },
      { key: "M", macKey: "Â", code: "KeyM", tool: "box" },
      { key: "L", macKey: "Ò", code: "KeyL", tool: "lasso" },
      { key: "C", macKey: "Ç", code: "KeyC", tool: "colorRange" },
      { key: "H", macKey: "Ó", code: "KeyH", tool: "hand" },
      { key: "S", macKey: "Í", code: "KeyS", tool: "clone" },
      { key: "J", macKey: "Ô", code: "KeyJ", tool: "heal" },
      { key: "G", macKey: "˝", code: "KeyG", tool: "dodge" },
      { key: "U", macKey: "¨", code: "KeyU", tool: "burn" },
      { key: "P", macKey: "∏", code: "KeyP", tool: "sponge" }
    ];

    for (const c of cases) {
      expect(resolveToolShortcut({ key: c.key, code: c.code }, "alt-shift")).toBeNull();
      expect(resolveToolShortcut({ key: c.key, code: c.code, altKey: true }, "alt-shift")).toBeNull();
      expect(resolveToolShortcut({ key: c.key, code: c.code, shiftKey: true }, "alt-shift")).toBeNull();
      expect(resolveToolShortcut({ key: c.key, code: c.code, altKey: true, shiftKey: true, ctrlKey: true }, "alt-shift")).toBeNull();
      expect(resolveToolShortcut({ key: c.key, code: c.code, altKey: true, shiftKey: true, metaKey: true }, "alt-shift")).toBeNull();

      expect(resolveToolShortcut({ key: c.key, code: c.code, altKey: true, shiftKey: true }, "alt-shift")).toBe(c.tool);
      expect(resolveToolShortcut({ key: c.macKey, code: c.code, altKey: true, shiftKey: true }, "alt-shift")).toBe(c.tool);
    }
  });

  it("requires Alt+Shift for brush and zoom shortcuts in alt-shift mode and supports shifted keys and macOS e.code fallback", () => {
    expect(resolveBrushShortcut({ key: "[" }, "alt-shift")).toBeNull();
    expect(resolveBrushShortcut({ key: "]" }, "alt-shift")).toBeNull();
    expect(resolveBrushShortcut({ key: "{", code: "BracketLeft", altKey: true, shiftKey: true }, "alt-shift")).toBe(-1);
    expect(resolveBrushShortcut({ key: "}", code: "BracketRight", altKey: true, shiftKey: true }, "alt-shift")).toBe(1);
    expect(resolveBrushShortcut({ key: "”", code: "BracketLeft", altKey: true, shiftKey: true }, "alt-shift")).toBe(-1);
    expect(resolveBrushShortcut({ key: "’", code: "BracketRight", altKey: true, shiftKey: true }, "alt-shift")).toBe(1);

    expect(resolveZoomShortcut({ key: "+" }, "alt-shift")).toBeNull();
    expect(resolveZoomShortcut({ key: "=" }, "alt-shift")).toBeNull();
    expect(resolveZoomShortcut({ key: "-" }, "alt-shift")).toBeNull();
    expect(resolveZoomShortcut({ key: "0" }, "alt-shift")).toBeNull();
    expect(resolveZoomShortcut({ key: "1" }, "alt-shift")).toBeNull();

    expect(resolveZoomShortcut({ key: "+", code: "Equal", altKey: true, shiftKey: true }, "alt-shift")).toBe("in");
    expect(resolveZoomShortcut({ key: "±", code: "Equal", altKey: true, shiftKey: true }, "alt-shift")).toBe("in");
    expect(resolveZoomShortcut({ key: "_", code: "Minus", altKey: true, shiftKey: true }, "alt-shift")).toBe("out");
    expect(resolveZoomShortcut({ key: "—", code: "Minus", altKey: true, shiftKey: true }, "alt-shift")).toBe("out");
    expect(resolveZoomShortcut({ key: ")", code: "Digit0", altKey: true, shiftKey: true }, "alt-shift")).toBe("fit");
    expect(resolveZoomShortcut({ key: "‚", code: "Digit0", altKey: true, shiftKey: true }, "alt-shift")).toBe("fit");
    expect(resolveZoomShortcut({ key: "!", code: "Digit1", altKey: true, shiftKey: true }, "alt-shift")).toBe("actual");
    expect(resolveZoomShortcut({ key: "⁄", code: "Digit1", altKey: true, shiftKey: true }, "alt-shift")).toBe("actual");
  });
});

describe("isExportShortcut", () => {
  it("matches Ctrl/Cmd+S, Ctrl/Cmd+Shift+S, and Ctrl/Cmd+Shift+E case-insensitively", () => {
    expect(isExportShortcut({ key: "s", ctrlKey: true })).toBe(true);
    expect(isExportShortcut({ key: "S", ctrlKey: true })).toBe(true);
    expect(isExportShortcut({ key: "s", metaKey: true })).toBe(true);
    expect(isExportShortcut({ key: "S", metaKey: true })).toBe(true);
    expect(isExportShortcut({ key: "s", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "S", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "s", metaKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "S", metaKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "e", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "E", ctrlKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "e", metaKey: true, shiftKey: true })).toBe(true);
    expect(isExportShortcut({ key: "E", metaKey: true, shiftKey: true })).toBe(true);
  });

  it("ignores unmodified S/E, Shift-only S/E, Ctrl/Cmd+E without Shift, Alt combinations, and unrelated keys", () => {
    expect(isExportShortcut({ key: "s" })).toBe(false);
    expect(isExportShortcut({ key: "S" })).toBe(false);
    expect(isExportShortcut({ key: "s", shiftKey: true })).toBe(false);
    expect(isExportShortcut({ key: "e" })).toBe(false);
    expect(isExportShortcut({ key: "E", shiftKey: true })).toBe(false);
    expect(isExportShortcut({ key: "e", ctrlKey: true })).toBe(false);
    expect(isExportShortcut({ key: "e", metaKey: true })).toBe(false);
    expect(isExportShortcut({ key: "s", ctrlKey: true, altKey: true })).toBe(false);
    expect(isExportShortcut({ key: "s", metaKey: true, altKey: true })).toBe(false);
    expect(isExportShortcut({ key: "s", ctrlKey: true, shiftKey: true, altKey: true })).toBe(false);
    expect(isExportShortcut({ key: "e", ctrlKey: true, shiftKey: true, altKey: true })).toBe(false);
    expect(isExportShortcut({ key: "e", metaKey: true, shiftKey: true, altKey: true })).toBe(false);
    expect(isExportShortcut({ key: "c", ctrlKey: true })).toBe(false);
    expect(isExportShortcut({ key: "z", metaKey: true, shiftKey: true })).toBe(false);
  });
});

function createExportContext(overrides: Partial<ExportShortcutContext> = {}): ExportShortcutContext {
  return {
    hasImage: true,
    workspace: "restore",
    busy: false,
    showExport: false,
    showProjectsDrawer: false,
    textActive: false,
    pendingSwitch: false,
    ...overrides
  };
}

describe("canTriggerExportShortcut", () => {
  it("allows export in single-image workspaces when an image is loaded and nothing is blocking", () => {
    for (const workspace of ["restore", "edit", "expand", "enhance", "cutout"] as const) {
      expect(canTriggerExportShortcut(createExportContext({ workspace }))).toBe(true);
    }
  });

  it("blocks export when no image is loaded, in batch mode, when busy, or when modals/text editing are active", () => {
    expect(canTriggerExportShortcut(createExportContext({ hasImage: false }))).toBe(false);
    expect(canTriggerExportShortcut(createExportContext({ workspace: "batch" }))).toBe(false);
    expect(canTriggerExportShortcut(createExportContext({ busy: true }))).toBe(false);
    expect(canTriggerExportShortcut(createExportContext({ showExport: true }))).toBe(false);
    expect(canTriggerExportShortcut(createExportContext({ showProjectsDrawer: true }))).toBe(false);
    expect(canTriggerExportShortcut(createExportContext({ textActive: true }))).toBe(false);
    expect(canTriggerExportShortcut(createExportContext({ pendingSwitch: true }))).toBe(false);
  });
});

describe("resolveCropShortcut", () => {
  it("handles X, O, Shift+O, and Ctrl/Cmd+O in single-key mode", () => {
    expect(resolveCropShortcut({ key: "x" }, "single")).toBe("swap-orientation");
    expect(resolveCropShortcut({ key: "X" }, "single")).toBe("swap-orientation");
    expect(resolveCropShortcut({ key: "o" }, "single")).toBe("cycle-guide-next");
    expect(resolveCropShortcut({ key: "O", shiftKey: true }, "single")).toBe("cycle-guide-prev");
    expect(resolveCropShortcut({ key: "o", ctrlKey: true }, "single")).toBe("toggle-guide");
    expect(resolveCropShortcut({ key: "o", metaKey: true }, "single")).toBe("toggle-guide");
    expect(resolveCropShortcut({ key: "O", ctrlKey: true, shiftKey: true }, "single")).toBeNull();
    expect(resolveCropShortcut({ key: "x", ctrlKey: true }, "single")).toBeNull();
    expect(resolveCropShortcut({ key: "b" }, "single")).toBeNull();
  });

  it("requires Alt+Shift for X and O in alt-shift mode while keeping Ctrl/Cmd+O active", () => {
    expect(resolveCropShortcut({ key: "x" }, "alt-shift")).toBeNull();
    expect(resolveCropShortcut({ key: "o" }, "alt-shift")).toBeNull();
    expect(resolveCropShortcut({ key: "X", altKey: true, shiftKey: true }, "alt-shift")).toBe("swap-orientation");
    expect(resolveCropShortcut({ key: "˛", code: "KeyX", altKey: true, shiftKey: true }, "alt-shift")).toBe("swap-orientation");
    expect(resolveCropShortcut({ key: "O", altKey: true, shiftKey: true }, "alt-shift")).toBe("cycle-guide-next");
    expect(resolveCropShortcut({ key: "Ø", code: "KeyO", altKey: true, shiftKey: true }, "alt-shift")).toBe("cycle-guide-next");
    expect(resolveCropShortcut({ key: "o", ctrlKey: true }, "alt-shift")).toBe("toggle-guide");
    expect(resolveCropShortcut({ key: "o", metaKey: true }, "alt-shift")).toBe("toggle-guide");
  });

  it("disables character shortcuts X and O in off mode while keeping Ctrl/Cmd+O active", () => {
    expect(resolveCropShortcut({ key: "x" }, "off")).toBeNull();
    expect(resolveCropShortcut({ key: "o" }, "off")).toBeNull();
    expect(resolveCropShortcut({ key: "X", altKey: true, shiftKey: true }, "off")).toBeNull();
    expect(resolveCropShortcut({ key: "O", altKey: true, shiftKey: true }, "off")).toBeNull();
    expect(resolveCropShortcut({ key: "o", ctrlKey: true }, "off")).toBe("toggle-guide");
    expect(resolveCropShortcut({ key: "o", metaKey: true }, "off")).toBe("toggle-guide");
  });
});

describe("resolveOverlayKeyboardAction", () => {
  it("resolves arrow nudging (1px / 10px with Shift), +/- scaling, and Delete/Backspace removal", () => {
    const buttonEl = createMockElement({ tagName: "BUTTON" });

    expect(resolveOverlayKeyboardAction({ key: "ArrowLeft" }, buttonEl)).toEqual({ type: "nudge", dx: -1, dy: 0 });
    expect(resolveOverlayKeyboardAction({ key: "ArrowRight", shiftKey: true }, buttonEl)).toEqual({ type: "nudge", dx: 10, dy: 0 });
    expect(resolveOverlayKeyboardAction({ key: "ArrowUp" }, buttonEl)).toEqual({ type: "nudge", dx: 0, dy: -1 });
    expect(resolveOverlayKeyboardAction({ key: "ArrowDown", shiftKey: true }, buttonEl)).toEqual({ type: "nudge", dx: 0, dy: 10 });

    expect(resolveOverlayKeyboardAction({ key: "+" }, buttonEl)).toEqual({ type: "scale", deltaPercent: OVERLAY_SCALE_STEP_PERCENT });
    expect(resolveOverlayKeyboardAction({ key: "=" }, buttonEl)).toEqual({ type: "scale", deltaPercent: OVERLAY_SCALE_STEP_PERCENT });
    expect(resolveOverlayKeyboardAction({ key: "-" }, buttonEl)).toEqual({ type: "scale", deltaPercent: -OVERLAY_SCALE_STEP_PERCENT });
    expect(resolveOverlayKeyboardAction({ key: "Delete" }, buttonEl)).toEqual({ type: "delete" });
    expect(resolveOverlayKeyboardAction({ key: "Backspace" }, buttonEl)).toEqual({ type: "delete" });
  });

  it("guards against editable targets (inputs, sliders, textareas, selects) and modifier keys", () => {
    const inputEl = createMockElement({ tagName: "INPUT" });
    const textareaEl = createMockElement({ tagName: "TEXTAREA" });
    const selectEl = createMockElement({ tagName: "SELECT" });
    const editableDiv = createMockElement({ tagName: "DIV", isContentEditable: true });
    const buttonEl = createMockElement({ tagName: "BUTTON" });

    expect(resolveOverlayKeyboardAction({ key: "ArrowLeft" }, inputEl)).toBeNull();
    expect(resolveOverlayKeyboardAction({ key: "+" }, inputEl)).toBeNull();
    expect(resolveOverlayKeyboardAction({ key: "-" }, textareaEl)).toBeNull();
    expect(resolveOverlayKeyboardAction({ key: "Backspace" }, selectEl)).toBeNull();
    expect(resolveOverlayKeyboardAction({ key: "Delete" }, editableDiv)).toBeNull();

    expect(resolveOverlayKeyboardAction({ key: "ArrowLeft", ctrlKey: true }, buttonEl)).toBeNull();
    expect(resolveOverlayKeyboardAction({ key: "+", metaKey: true }, buttonEl)).toBeNull();
    expect(resolveOverlayKeyboardAction({ key: "Delete", altKey: true }, buttonEl)).toBeNull();
  });
});

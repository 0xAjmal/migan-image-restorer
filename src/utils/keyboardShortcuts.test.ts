import { describe, expect, it } from "vitest";
import {
  formatEditHistoryTooltip,
  isEditableTarget,
  isInteractiveSpaceTarget,
  resolveUndoRedoAction,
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

  it("falls back to document edit undo/redo in Restore when mask stack is exhausted", () => {
    expect(
      resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", commandIdx: 0, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
    ).toBe("undo-edit");

    expect(
      resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", commandIdx: 2, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
    ).toBe("redo-edit");
  });

  it("routes undo and redo directly to document edits in Edit, Outpaint, Enhance, and Cutout", () => {
    for (const workspace of ["edit", "expand", "enhance", "cutout"] as const) {
      expect(
        resolveUndoRedoAction("undo", createRoutingContext({ workspace, commandIdx: 2, commandCount: 2, docStateIdx: 1, docStateCount: 2 }))
      ).toBe("undo-edit");

      expect(
        resolveUndoRedoAction("redo", createRoutingContext({ workspace, commandIdx: 0, commandCount: 2, docStateIdx: 0, docStateCount: 2 }))
      ).toBe("redo-edit");
    }
  });

  it("ignores undo and redo in batch workspace, when busy, or when export/result overlays are open", () => {
    const activeStacks = { workspace: "restore" as const, commandIdx: 1, commandCount: 2, docStateIdx: 1, docStateCount: 2 };
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, workspace: "batch" }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, workspace: "batch" }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, busy: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, showExport: true }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ ...activeStacks, showResult: true }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ ...activeStacks, showResult: true }))).toBe("none");
  });

  it("returns none when neither mask nor document history has a step available", () => {
    expect(resolveUndoRedoAction("undo", createRoutingContext({ workspace: "restore", commandIdx: 0, commandCount: 0, docStateIdx: 0, docStateCount: 1 }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ workspace: "restore", commandIdx: 0, commandCount: 0, docStateIdx: 0, docStateCount: 1 }))).toBe("none");
    expect(resolveUndoRedoAction("undo", createRoutingContext({ workspace: "edit", docStateIdx: -1, docStateCount: 0 }))).toBe("none");
    expect(resolveUndoRedoAction("redo", createRoutingContext({ workspace: "edit", docStateIdx: -1, docStateCount: 0 }))).toBe("none");
  });
});

describe("formatEditHistoryTooltip", () => {
  it("formats undo and redo tooltips with edit labels and keyboard shortcuts", () => {
    expect(formatEditHistoryTooltip("undo", "Crop (800×600)")).toBe("Undo edit: Crop (800×600) (Ctrl+Z)");
    expect(formatEditHistoryTooltip("redo", "Rotate 90°")).toBe("Redo edit: Rotate 90° (Ctrl+Y)");
  });

  it("falls back to generic tooltips when no edit label is available", () => {
    expect(formatEditHistoryTooltip("undo", null)).toBe("Undo edit (Ctrl+Z)");
    expect(formatEditHistoryTooltip("redo", undefined)).toBe("Redo edit (Ctrl+Y)");
    expect(formatEditHistoryTooltip("undo", "   ")).toBe("Undo edit (Ctrl+Z)");
  });
});

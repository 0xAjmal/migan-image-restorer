import { describe, expect, it } from "vitest";
import {
  getFocusableElements,
  getNextSliderValue,
  getNextTabIndex,
  isEditableTarget,
  isInteractiveSpaceTarget,
  resolveUndoTarget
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

describe("getNextTabIndex", () => {
  it("moves forward and wraps with ArrowRight", () => {
    expect(getNextTabIndex(0, 6, "ArrowRight")).toBe(1);
    expect(getNextTabIndex(5, 6, "ArrowRight")).toBe(0);
  });

  it("moves backward and wraps with ArrowLeft", () => {
    expect(getNextTabIndex(2, 6, "ArrowLeft")).toBe(1);
    expect(getNextTabIndex(0, 6, "ArrowLeft")).toBe(5);
  });

  it("jumps to first and last tabs with Home and End", () => {
    expect(getNextTabIndex(3, 6, "Home")).toBe(0);
    expect(getNextTabIndex(1, 6, "End")).toBe(5);
  });

  it("returns null for non-navigation keys or empty tab lists", () => {
    expect(getNextTabIndex(0, 6, "Enter")).toBeNull();
    expect(getNextTabIndex(0, 6, "Tab")).toBeNull();
    expect(getNextTabIndex(0, 0, "ArrowRight")).toBeNull();
  });
});

describe("getNextSliderValue", () => {
  it("steps left and right with Arrow keys and Shift+Arrow", () => {
    expect(getNextSliderValue(50, "ArrowLeft")).toBe(48);
    expect(getNextSliderValue(50, "ArrowRight")).toBe(52);
    expect(getNextSliderValue(50, "ArrowLeft", { shiftKey: true })).toBe(40);
    expect(getNextSliderValue(50, "ArrowRight", { shiftKey: true })).toBe(60);
    expect(getNextSliderValue(50, "ArrowDown")).toBe(48);
    expect(getNextSliderValue(50, "ArrowUp")).toBe(52);
  });

  it("clamps at min/max and handles Home/End", () => {
    expect(getNextSliderValue(1, "ArrowLeft")).toBe(0);
    expect(getNextSliderValue(99, "ArrowRight")).toBe(100);
    expect(getNextSliderValue(42, "Home")).toBe(0);
    expect(getNextSliderValue(42, "End")).toBe(100);
  });

  it("returns null for unrelated keys", () => {
    expect(getNextSliderValue(50, "Enter")).toBeNull();
    expect(getNextSliderValue(50, "Escape")).toBeNull();
  });
});

describe("resolveUndoTarget", () => {
  it("prefers mask history in restore workspace when mask history is active", () => {
    expect(
      resolveUndoTarget({
        workspace: "restore",
        direction: "undo",
        canUndoMask: true,
        canRedoMask: false,
        canUndoEdit: true,
        canRedoEdit: false
      })
    ).toBe("mask");

    expect(
      resolveUndoTarget({
        workspace: "restore",
        direction: "redo",
        canUndoMask: false,
        canRedoMask: true,
        canUndoEdit: false,
        canRedoEdit: true
      })
    ).toBe("mask");
  });

  it("falls back to edit history in restore workspace when mask history is empty or showing result", () => {
    expect(
      resolveUndoTarget({
        workspace: "restore",
        direction: "undo",
        canUndoMask: false,
        canRedoMask: false,
        canUndoEdit: true,
        canRedoEdit: false
      })
    ).toBe("edit");

    expect(
      resolveUndoTarget({
        workspace: "restore",
        direction: "undo",
        canUndoMask: true,
        canRedoMask: false,
        canUndoEdit: true,
        canRedoEdit: false,
        showResult: true
      })
    ).toBe("edit");
  });

  it("routes undo and redo to edit history in edit, expand, enhance, and cutout workspaces", () => {
    for (const workspace of ["edit", "expand", "enhance", "cutout"]) {
      expect(
        resolveUndoTarget({
          workspace,
          direction: "undo",
          canUndoMask: true,
          canRedoMask: true,
          canUndoEdit: true,
          canRedoEdit: false
        })
      ).toBe("edit");

      expect(
        resolveUndoTarget({
          workspace,
          direction: "redo",
          canUndoMask: true,
          canRedoMask: true,
          canUndoEdit: false,
          canRedoEdit: true
        })
      ).toBe("edit");
    }
  });

  it("returns none in batch workspace or when neither stack can undo/redo", () => {
    expect(
      resolveUndoTarget({
        workspace: "batch",
        direction: "undo",
        canUndoMask: true,
        canRedoMask: true,
        canUndoEdit: true,
        canRedoEdit: true
      })
    ).toBe("none");

    expect(
      resolveUndoTarget({
        workspace: "edit",
        direction: "undo",
        canUndoMask: true,
        canRedoMask: false,
        canUndoEdit: false,
        canRedoEdit: false
      })
    ).toBe("none");
  });
});

describe("getFocusableElements", () => {
  it("filters out disabled, hidden, and aria-hidden elements", () => {
    const makeItem = (attrs: Record<string, string> = {}) =>
      ({
        hasAttribute: (k: string) => Object.prototype.hasOwnProperty.call(attrs, k),
        getAttribute: (k: string) => attrs[k] ?? null
      }) as unknown as HTMLElement;

    const visibleBtn = makeItem();
    const disabledBtn = makeItem({ disabled: "" });
    const hiddenBtn = makeItem({ hidden: "" });
    const ariaHiddenBtn = makeItem({ "aria-hidden": "true" });

    const container = {
      querySelectorAll: () => [visibleBtn, disabledBtn, hiddenBtn, ariaHiddenBtn]
    } as unknown as HTMLElement;

    expect(getFocusableElements(container)).toEqual([visibleBtn]);
    expect(getFocusableElements(null)).toEqual([]);
  });
});

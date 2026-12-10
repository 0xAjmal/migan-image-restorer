import { describe, expect, it } from "vitest";
import {
  adjustBrushSize,
  BRUSH_MAX_SIZE,
  BRUSH_MIN_SIZE,
  hasShortcutModifier,
  isEditableTarget,
  isInteractiveSpaceTarget,
  resolveBrushShortcut,
  resolveToolShortcut,
  resolveZoomShortcut,
  TOOL_SHORTCUT_KEYS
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
  it("maps unmodified W, B, E, M, L, C keys case-insensitively to selection tools", () => {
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
    expect(TOOL_SHORTCUT_KEYS).toEqual({
      wand: "W",
      brush: "B",
      eraser: "E",
      box: "M",
      lasso: "L",
      colorRange: "C"
    });
  });

  it("ignores keys with Ctrl, Meta, or Alt modifiers (e.g. Ctrl+C / Cmd+C)", () => {
    expect(resolveToolShortcut({ key: "c", ctrlKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "c", metaKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "b", altKey: true })).toBeNull();
    expect(resolveToolShortcut({ key: "w", ctrlKey: true, altKey: true })).toBeNull();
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

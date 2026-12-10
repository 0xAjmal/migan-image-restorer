import { describe, expect, it } from "vitest";
import {
  isEditableTarget,
  isInteractiveSpaceTarget,
  resolveEscapeDismissTarget,
  resolveGlobalShortcut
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
    const roles = ["button", "checkbox", "radio", "slider", "switch", "tab", "menuitem", "option"];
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

describe("resolveGlobalShortcut", () => {
  it("resolves undo, redo, and shortcuts toggle when Export modal is closed", () => {
    expect(resolveGlobalShortcut({ key: "z", ctrlKey: true, metaKey: false, shiftKey: false }, { showExport: false })).toBe("undo");
    expect(resolveGlobalShortcut({ key: "Z", ctrlKey: false, metaKey: true, shiftKey: false }, { showExport: false })).toBe("undo");
    expect(resolveGlobalShortcut({ key: "z", ctrlKey: true, metaKey: false, shiftKey: true }, { showExport: false })).toBe("redo");
    expect(resolveGlobalShortcut({ key: "y", ctrlKey: true, metaKey: false, shiftKey: false }, { showExport: false })).toBe("redo");
    expect(resolveGlobalShortcut({ key: "?", ctrlKey: false, metaKey: false, shiftKey: true }, { showExport: false })).toBe("toggleShortcuts");
  });

  it("blocks Ctrl+Z, Ctrl+Y, and ? while Export modal is open", () => {
    expect(resolveGlobalShortcut({ key: "z", ctrlKey: true, metaKey: false, shiftKey: false }, { showExport: true })).toBeNull();
    expect(resolveGlobalShortcut({ key: "z", ctrlKey: true, metaKey: false, shiftKey: true }, { showExport: true })).toBeNull();
    expect(resolveGlobalShortcut({ key: "y", ctrlKey: true, metaKey: false, shiftKey: false }, { showExport: true })).toBeNull();
    expect(resolveGlobalShortcut({ key: "?", ctrlKey: false, metaKey: false, shiftKey: true }, { showExport: true })).toBeNull();
  });
});

describe("resolveEscapeDismissTarget", () => {
  it("returns null while Export modal is open", () => {
    expect(
      resolveEscapeDismissTarget({ showExport: true, showShortcuts: true, textActive: true, cropActive: true })
    ).toBeNull();
  });

  it("dismisses shortcuts bar, then text mode, then crop mode when Export modal is closed", () => {
    expect(
      resolveEscapeDismissTarget({ showExport: false, showShortcuts: true, textActive: true, cropActive: true })
    ).toBe("shortcuts");
    expect(
      resolveEscapeDismissTarget({ showExport: false, showShortcuts: false, textActive: true, cropActive: true })
    ).toBe("text");
    expect(
      resolveEscapeDismissTarget({ showExport: false, showShortcuts: false, textActive: false, cropActive: true })
    ).toBe("crop");
    expect(
      resolveEscapeDismissTarget({ showExport: false, showShortcuts: false, textActive: false, cropActive: false })
    ).toBeNull();
  });
});

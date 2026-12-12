import { describe, expect, it, vi } from "vitest";
import {
  acquireBodyScrollLock,
  getFocusableElements,
  handleModalKeyDown,
  isElementFocusable,
  resolveInitialFocusTarget,
  resolveReturnFocusTarget,
  trapFocusOnTab,
  type BodyScrollDocumentLike,
  type FocusContainerLike,
  type FocusableElementLike,
  type ModalKeyEventLike,
  type TabKeyEventLike
} from "./focusTrap";

interface MockFocusable extends FocusableElementLike {
  id: string;
  attrs: Record<string, string>;
  inHiddenOrInert: boolean;
  focus: ReturnType<typeof vi.fn<() => void>>;
}

function createMockFocusable(
  id: string,
  opts: {
    isConnected?: boolean;
    hidden?: boolean;
    disabled?: boolean;
    tabIndex?: number;
    attrs?: Record<string, string>;
    inHiddenOrInert?: boolean;
  } = {}
): MockFocusable {
  const attrs = opts.attrs ?? {};
  const inHiddenOrInert = Boolean(opts.inHiddenOrInert);
  return {
    id,
    attrs,
    inHiddenOrInert,
    isConnected: opts.isConnected ?? true,
    hidden: opts.hidden ?? false,
    disabled: opts.disabled ?? false,
    tabIndex: opts.tabIndex ?? 0,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
    closest(selector: string) {
      if (inHiddenOrInert && (selector.includes("[hidden]") || selector.includes("[inert]"))) {
        return {} as Element;
      }
      return null;
    },
    focus: vi.fn<() => void>()
  };
}

function createMockContainer(children: MockFocusable[]): FocusContainerLike & {
  focus: ReturnType<typeof vi.fn<() => void>>;
} {
  const focus = vi.fn<() => void>();
  const container: FocusContainerLike & { focus: ReturnType<typeof vi.fn<() => void>> } = {
    tabIndex: -1,
    isConnected: true,
    focus,
    querySelectorAll() {
      return children;
    },
    contains(node: Node | null) {
      return (node as unknown) === container || children.includes(node as unknown as MockFocusable);
    }
  };
  return container;
}

function createTabEvent(shiftKey = false, key = "Tab"): ModalKeyEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
  stopPropagation: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key,
    shiftKey,
    preventDefault: vi.fn<() => void>(),
    stopPropagation: vi.fn<() => void>()
  };
}

describe("isElementFocusable and getFocusableElements", () => {
  it("filters out disabled, hidden, negative tabindex, disconnected, and inert elements", () => {
    const enabledBtn = createMockFocusable("enabled");
    const disabledBtn = createMockFocusable("disabled", { disabled: true });
    const disabledAttrBtn = createMockFocusable("disabled-attr", { attrs: { disabled: "" } });
    const hiddenEl = createMockFocusable("hidden", { hidden: true });
    const negativeTabIndex = createMockFocusable("neg-tabindex", { tabIndex: -1 });
    const negativeTabIndexAttr = createMockFocusable("neg-tabindex-attr", {
      attrs: { tabindex: "-1" }
    });
    const inertDescendant = createMockFocusable("inert-child", { inHiddenOrInert: true });
    const disconnectedEl = createMockFocusable("disconnected", { isConnected: false });
    const customFocusable = createMockFocusable("custom-tabindex", {
      tabIndex: 0,
      attrs: { tabindex: "0" }
    });

    const container = createMockContainer([
      enabledBtn,
      disabledBtn,
      disabledAttrBtn,
      hiddenEl,
      negativeTabIndex,
      negativeTabIndexAttr,
      inertDescendant,
      disconnectedEl,
      customFocusable
    ]);

    expect(isElementFocusable(null)).toBe(false);
    expect(isElementFocusable(enabledBtn)).toBe(true);
    expect(getFocusableElements(null)).toEqual([]);
    expect(getFocusableElements(container)).toEqual([enabledBtn, customFocusable]);
  });
});

describe("trapFocusOnTab", () => {
  it("ignores non-Tab keys", () => {
    const first = createMockFocusable("first");
    const container = createMockContainer([first]);
    const event = createTabEvent(false, "Escape");

    expect(trapFocusOnTab(event, container, first)).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(first.focus).not.toHaveBeenCalled();
  });

  it("wraps forward Tab from the last focusable element to the first", () => {
    const first = createMockFocusable("first");
    const middle = createMockFocusable("middle");
    const last = createMockFocusable("last");
    const container = createMockContainer([first, middle, last]);
    const event = createTabEvent(false);

    expect(trapFocusOnTab(event, container, last)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.focus).toHaveBeenCalledTimes(1);
    expect(last.focus).not.toHaveBeenCalled();
  });

  it("wraps backward Shift+Tab from the first focusable element or container to the last", () => {
    const first = createMockFocusable("first");
    const last = createMockFocusable("last");
    const container = createMockContainer([first, last]);

    const fromFirst = createTabEvent(true);
    expect(trapFocusOnTab(fromFirst, container, first)).toBe(true);
    expect(fromFirst.preventDefault).toHaveBeenCalledTimes(1);
    expect(last.focus).toHaveBeenCalledTimes(1);

    const fromContainer = createTabEvent(true);
    expect(trapFocusOnTab(fromContainer, container, container)).toBe(true);
    expect(fromContainer.preventDefault).toHaveBeenCalledTimes(1);
    expect(last.focus).toHaveBeenCalledTimes(2);
  });

  it("allows native Tab movement between interior elements", () => {
    const first = createMockFocusable("first");
    const middle = createMockFocusable("middle");
    const last = createMockFocusable("last");
    const container = createMockContainer([first, middle, last]);

    const forwardFromFirst = createTabEvent(false);
    expect(trapFocusOnTab(forwardFromFirst, container, first)).toBe(false);
    expect(forwardFromFirst.preventDefault).not.toHaveBeenCalled();

    const backwardFromLast = createTabEvent(true);
    expect(trapFocusOnTab(backwardFromLast, container, last)).toBe(false);
    expect(backwardFromLast.preventDefault).not.toHaveBeenCalled();
  });

  it("pulls focus into the container when activeElement is outside", () => {
    const first = createMockFocusable("first");
    const last = createMockFocusable("last");
    const outside = createMockFocusable("outside");
    const container = createMockContainer([first, last]);

    const forward = createTabEvent(false);
    expect(trapFocusOnTab(forward, container, outside)).toBe(true);
    expect(forward.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.focus).toHaveBeenCalledTimes(1);

    const backward = createTabEvent(true);
    expect(trapFocusOnTab(backward, container, outside)).toBe(true);
    expect(backward.preventDefault).toHaveBeenCalledTimes(1);
    expect(last.focus).toHaveBeenCalledTimes(1);
  });

  it("focuses the container itself when there are no focusable descendants", () => {
    const disabledOnly = createMockFocusable("disabled-only", { disabled: true });
    const container = createMockContainer([disabledOnly]);
    const event = createTabEvent(false);

    expect(trapFocusOnTab(event, container, container)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(container.focus).toHaveBeenCalledTimes(1);
  });
});

describe("resolveReturnFocusTarget", () => {
  it("returns previousFocus when connected and focusable", () => {
    const opener = createMockFocusable("opener");
    const fallback = createMockFocusable("fallback");

    expect(resolveReturnFocusTarget(opener, fallback)).toBe(opener);
  });

  it("falls back when previousFocus is disconnected, disabled, or non-focusable", () => {
    const disconnectedOpener = createMockFocusable("disconnected-opener", { isConnected: false });
    const disabledOpener = createMockFocusable("disabled-opener", { disabled: true });
    const bodyLikeOpener = createMockFocusable("body", { tabIndex: -1 });
    const fallback = createMockFocusable("projects-toggle-btn");

    expect(resolveReturnFocusTarget(disconnectedOpener, fallback)).toBe(fallback);
    expect(resolveReturnFocusTarget(disabledOpener, fallback)).toBe(fallback);
    expect(resolveReturnFocusTarget(bodyLikeOpener, fallback)).toBe(fallback);
    expect(resolveReturnFocusTarget(null, fallback)).toBe(fallback);
  });

  it("returns null when neither target is connected and focusable", () => {
    const disconnectedOpener = createMockFocusable("opener", { isConnected: false });
    const disconnectedFallback = createMockFocusable("fallback", { isConnected: false });

    expect(resolveReturnFocusTarget(disconnectedOpener, disconnectedFallback)).toBeNull();
    expect(resolveReturnFocusTarget(null, null)).toBeNull();
  });
});

describe("resolveInitialFocusTarget", () => {
  it("prefers the requested initial focus target when connected and focusable", () => {
    const first = createMockFocusable("first");
    const preferred = createMockFocusable("preferred");
    const container = createMockContainer([first, preferred]);

    expect(resolveInitialFocusTarget(preferred, container)).toBe(preferred);
  });

  it("falls back to the first focusable descendant when preferred target is unavailable", () => {
    const first = createMockFocusable("first");
    const disabledPreferred = createMockFocusable("preferred", { disabled: true });
    const container = createMockContainer([first, disabledPreferred]);

    expect(resolveInitialFocusTarget(disabledPreferred, container)).toBe(first);
    expect(resolveInitialFocusTarget(null, container)).toBe(first);
  });

  it("falls back to the container when no focusable descendants exist", () => {
    const disabledOnly = createMockFocusable("disabled", { disabled: true });
    const container = createMockContainer([disabledOnly]);

    expect(resolveInitialFocusTarget(null, container)).toBe(container);
    expect(resolveInitialFocusTarget(null, null)).toBeNull();
  });
});

describe("handleModalKeyDown", () => {
  it("prevents default, stops propagation, and invokes onClose on Escape", () => {
    const first = createMockFocusable("first");
    const container = createMockContainer([first]);
    const onClose = vi.fn<() => void>();
    const onKeyDown = vi.fn<(event: ModalKeyEventLike) => void>();
    const event = createTabEvent(false, "Escape");

    expect(handleModalKeyDown(event, { container, onClose, onKeyDown, activeElement: first })).toBe(
      true
    );
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("traps Tab cycling within the container without invoking onClose or onKeyDown", () => {
    const first = createMockFocusable("first");
    const last = createMockFocusable("last");
    const container = createMockContainer([first, last]);
    const onClose = vi.fn<() => void>();
    const onKeyDown = vi.fn<(event: ModalKeyEventLike) => void>();
    const event = createTabEvent(false, "Tab");

    expect(handleModalKeyDown(event, { container, onClose, onKeyDown, activeElement: last })).toBe(
      true
    );
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(first.focus).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("delegates non-Escape, non-Tab keys to optional onKeyDown handler", () => {
    const first = createMockFocusable("first");
    const container = createMockContainer([first]);
    const onClose = vi.fn<() => void>();
    const onKeyDown = vi.fn<(event: ModalKeyEventLike) => void>();
    const event = createTabEvent(false, "Enter");

    expect(handleModalKeyDown(event, { container, onClose, onKeyDown, activeElement: first })).toBe(
      false
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(onKeyDown).toHaveBeenCalledWith(event);
  });
});

describe("acquireBodyScrollLock", () => {
  it("locks body overflow and restores prior overflow only when all locks are released", () => {
    const doc: BodyScrollDocumentLike = {
      body: { style: { overflow: "auto" } }
    };

    const releaseFirst = acquireBodyScrollLock(doc);
    expect(doc.body.style.overflow).toBe("hidden");

    const releaseSecond = acquireBodyScrollLock(doc);
    expect(doc.body.style.overflow).toBe("hidden");

    releaseFirst();
    expect(doc.body.style.overflow).toBe("hidden");

    // Releasing an already-released lock is a no-op
    releaseFirst();
    expect(doc.body.style.overflow).toBe("hidden");

    releaseSecond();
    expect(doc.body.style.overflow).toBe("auto");
  });
});

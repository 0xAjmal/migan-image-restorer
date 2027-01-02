import { describe, expect, it, vi } from "vitest";
import type { FocusContainerLike, FocusableElementLike } from "./focusTrap";
import {
  focusPopoverInitialTarget,
  handlePopoverKeyDown,
  handlePopoverOutsidePointerDown,
  resolvePopoverFocusTarget,
  type PopoverContainerLike,
  type PopoverKeyEventLike
} from "./usePopoverDismiss";

interface MockTrigger extends FocusableElementLike {
  focus: ReturnType<typeof vi.fn<() => void>>;
}

function createMockTrigger(
  opts: { isConnected?: boolean; disabled?: boolean; hidden?: boolean; tabIndex?: number } = {}
): MockTrigger {
  return {
    isConnected: opts.isConnected ?? true,
    disabled: opts.disabled ?? false,
    hidden: opts.hidden ?? false,
    tabIndex: opts.tabIndex ?? 0,
    focus: vi.fn<() => void>()
  };
}

function createKeyEvent(key: string): PopoverKeyEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
  stopPropagation: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key,
    preventDefault: vi.fn<() => void>(),
    stopPropagation: vi.fn<() => void>()
  };
}

function createMockContainer(insideTargets: unknown[]): PopoverContainerLike {
  return {
    contains(node: Node | null) {
      return insideTargets.includes(node);
    }
  };
}

describe("handlePopoverKeyDown", () => {
  it("ignores non-Escape keys", () => {
    const trigger = createMockTrigger();
    const onDismiss = vi.fn<() => void>();
    const event = createKeyEvent("Enter");

    expect(handlePopoverKeyDown(event, { trigger, onDismiss })).toBe(false);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopPropagation).not.toHaveBeenCalled();
    expect(onDismiss).not.toHaveBeenCalled();
    expect(trigger.focus).not.toHaveBeenCalled();
  });

  it("dismisses on Escape, stops propagation, and restores focus to trigger", () => {
    const trigger = createMockTrigger();
    const onDismiss = vi.fn<() => void>();
    const event = createKeyEvent("Escape");

    expect(handlePopoverKeyDown(event, { trigger, onDismiss })).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(trigger.focus).toHaveBeenCalledTimes(1);
  });

  it("intercepts Escape when onBeforeEscape returns true without closing or moving focus", () => {
    const trigger = createMockTrigger();
    const onDismiss = vi.fn<() => void>();
    const onBeforeEscape = vi.fn<() => boolean>(() => true);
    const event = createKeyEvent("Escape");

    expect(handlePopoverKeyDown(event, { trigger, onDismiss, onBeforeEscape })).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onBeforeEscape).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
    expect(trigger.focus).not.toHaveBeenCalled();
  });

  it("continues dismissal when onBeforeEscape returns false", () => {
    const trigger = createMockTrigger();
    const onDismiss = vi.fn<() => void>();
    const onBeforeEscape = vi.fn<() => boolean>(() => false);
    const event = createKeyEvent("Escape");

    expect(handlePopoverKeyDown(event, { trigger, onDismiss, onBeforeEscape })).toBe(true);
    expect(onBeforeEscape).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(trigger.focus).toHaveBeenCalledTimes(1);
  });

  it("skips focus restoration when trigger is disconnected, disabled, or null", () => {
    const disconnectedTrigger = createMockTrigger({ isConnected: false });
    const disabledTrigger = createMockTrigger({ disabled: true });
    const onDismiss = vi.fn<() => void>();

    expect(
      handlePopoverKeyDown(createKeyEvent("Escape"), { trigger: disconnectedTrigger, onDismiss })
    ).toBe(true);
    expect(disconnectedTrigger.focus).not.toHaveBeenCalled();

    expect(
      handlePopoverKeyDown(createKeyEvent("Escape"), { trigger: disabledTrigger, onDismiss })
    ).toBe(true);
    expect(disabledTrigger.focus).not.toHaveBeenCalled();

    expect(handlePopoverKeyDown(createKeyEvent("Escape"), { trigger: null, onDismiss })).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(3);
  });

  it("restores focus to fallbackTrigger when primary trigger is hidden or disconnected", () => {
    const hiddenTrigger = createMockTrigger({ hidden: true });
    const fallbackTrigger = createMockTrigger();
    const onDismiss = vi.fn<() => void>();

    expect(
      handlePopoverKeyDown(createKeyEvent("Escape"), {
        trigger: hiddenTrigger,
        fallbackTrigger,
        onDismiss
      })
    ).toBe(true);
    expect(hiddenTrigger.focus).not.toHaveBeenCalled();
    expect(fallbackTrigger.focus).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("focusPopoverInitialTarget", () => {
  function createMockFocusContainer(
    children: MockTrigger[],
    opts: { hidden?: boolean; isConnected?: boolean } = {}
  ): FocusContainerLike & { focus: ReturnType<typeof vi.fn<() => void>> } {
    const focus = vi.fn<() => void>();
    const container: FocusContainerLike & { focus: ReturnType<typeof vi.fn<() => void>> } = {
      isConnected: opts.isConnected ?? true,
      hidden: opts.hidden ?? false,
      tabIndex: -1,
      focus,
      querySelectorAll() {
        return children;
      },
      contains(node: Node | null) {
        return (node as unknown) === container || children.includes(node as unknown as MockTrigger);
      }
    };
    return container;
  }

  it("focuses initialFocus directly when it is tabbable", () => {
    const initialBtn = createMockTrigger();
    const containerBtn = createMockTrigger();
    const container = createMockFocusContainer([containerBtn]);

    expect(focusPopoverInitialTarget({ initialFocus: initialBtn, container })).toBe(initialBtn);
    expect(initialBtn.focus).toHaveBeenCalledTimes(1);
    expect(containerBtn.focus).not.toHaveBeenCalled();
  });

  it("focuses first focusable descendant when initialFocus is a dialog container (tabIndex=-1)", () => {
    const disabledSave = createMockTrigger({ disabled: true });
    const closeBtn = createMockTrigger();
    const dialog = createMockFocusContainer([disabledSave, closeBtn]);

    expect(focusPopoverInitialTarget({ initialFocus: dialog })).toBe(closeBtn);
    expect(disabledSave.focus).not.toHaveBeenCalled();
    expect(closeBtn.focus).toHaveBeenCalledTimes(1);
    expect(dialog.focus).not.toHaveBeenCalled();
  });

  it("falls back to focusing dialog container itself when it has no enabled focusable descendants", () => {
    const disabledBtn = createMockTrigger({ disabled: true });
    const dialog = createMockFocusContainer([disabledBtn]);

    expect(focusPopoverInitialTarget({ initialFocus: dialog })).toBe(dialog);
    expect(dialog.focus).toHaveBeenCalledTimes(1);
  });

  it("falls back to container when initialFocus is disabled or null", () => {
    const disabledInitial = createMockTrigger({ disabled: true });
    const firstInContainer = createMockTrigger();
    const container = createMockFocusContainer([firstInContainer]);

    expect(focusPopoverInitialTarget({ initialFocus: disabledInitial, container })).toBe(
      firstInContainer
    );
    expect(disabledInitial.focus).not.toHaveBeenCalled();
    expect(firstInContainer.focus).toHaveBeenCalledTimes(1);
  });

  it("focuses a programmatically focusable non-container element (tabIndex = -1)", () => {
    const dialog = createMockTrigger({ tabIndex: -1 });
    expect(focusPopoverInitialTarget({ initialFocus: dialog })).toBe(dialog);
    expect(dialog.focus).toHaveBeenCalledTimes(1);
  });

  it("skips disabled, hidden, disconnected, or null targets when no container fallback is available", () => {
    const disabled = createMockTrigger({ disabled: true });
    const hidden = createMockTrigger({ hidden: true });
    const disconnected = createMockTrigger({ isConnected: false });

    expect(focusPopoverInitialTarget({ initialFocus: disabled })).toBeNull();
    expect(focusPopoverInitialTarget({ initialFocus: hidden })).toBeNull();
    expect(focusPopoverInitialTarget({ initialFocus: disconnected })).toBeNull();
    expect(focusPopoverInitialTarget({ initialFocus: null })).toBeNull();
    expect(focusPopoverInitialTarget({})).toBeNull();

    expect(disabled.focus).not.toHaveBeenCalled();
    expect(hidden.focus).not.toHaveBeenCalled();
    expect(disconnected.focus).not.toHaveBeenCalled();
  });
});

describe("handlePopoverOutsidePointerDown", () => {
  it("dismisses on outside mousedown without focusing trigger", () => {
    const insideNode = {} as EventTarget;
    const outsideNode = {} as EventTarget;
    const container = createMockContainer([insideNode]);
    const onDismiss = vi.fn<() => void>();

    expect(
      handlePopoverOutsidePointerDown({ target: outsideNode }, { container, onDismiss })
    ).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("ignores mousedown inside container", () => {
    const insideNode = {} as EventTarget;
    const container = createMockContainer([insideNode]);
    const onDismiss = vi.fn<() => void>();

    expect(
      handlePopoverOutsidePointerDown({ target: insideNode }, { container, onDismiss })
    ).toBe(false);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("ignores mousedown when container is null", () => {
    const onDismiss = vi.fn<() => void>();

    expect(
      handlePopoverOutsidePointerDown({ target: {} as EventTarget }, { container: null, onDismiss })
    ).toBe(false);
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe("resolvePopoverFocusTarget", () => {
  it("returns primary focusable row control when available", () => {
    const rowBtn = createMockTrigger();
    const dialog = createMockTrigger({ tabIndex: -1 });
    expect(resolvePopoverFocusTarget(rowBtn, dialog)).toBe(rowBtn);
  });

  it("falls back to a tabIndex=-1 dialog container when primary control is disabled or disconnected", () => {
    const disabledBtn = createMockTrigger({ disabled: true });
    const disconnectedBtn = createMockTrigger({ isConnected: false });
    const dialog = createMockTrigger({ tabIndex: -1 });

    expect(resolvePopoverFocusTarget(disabledBtn, dialog)).toBe(dialog);
    expect(resolvePopoverFocusTarget(disconnectedBtn, dialog)).toBe(dialog);
    expect(resolvePopoverFocusTarget(null, dialog)).toBe(dialog);
  });

  it("returns null when neither primary nor fallback is focusable", () => {
    const disabledBtn = createMockTrigger({ disabled: true });
    const disconnectedDialog = createMockTrigger({ isConnected: false, tabIndex: -1 });
    expect(resolvePopoverFocusTarget(disabledBtn, disconnectedDialog)).toBeNull();
  });
});

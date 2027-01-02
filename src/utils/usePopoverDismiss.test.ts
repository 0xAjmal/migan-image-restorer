import { describe, expect, it, vi } from "vitest";
import type { FocusableElementLike } from "./focusTrap";
import {
  handlePopoverKeyDown,
  handlePopoverOutsidePointerDown,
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

  it("restores focus to fallbackTrigger when trigger is hidden or unavailable", () => {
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
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(hiddenTrigger.focus).not.toHaveBeenCalled();
    expect(fallbackTrigger.focus).toHaveBeenCalledTimes(1);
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

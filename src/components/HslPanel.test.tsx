import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultHsl, type HslAdjustment } from "../utils/imageOps";

const hookState: {
  states: unknown[];
  stateCursor: number;
} = {
  states: [],
  stateCursor: 0
};

function resetHooks() {
  hookState.states = [];
  hookState.stateCursor = 0;
}

function beginRender() {
  hookState.stateCursor = 0;
}

vi.mock("react", async importOriginal => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      const idx = hookState.stateCursor++;
      if (!(idx in hookState.states)) {
        hookState.states[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
      }
      const setState = (next: T | ((prev: T) => T)) => {
        hookState.states[idx] =
          typeof next === "function" ? (next as (prev: T) => T)(hookState.states[idx] as T) : next;
      };
      return [hookState.states[idx] as T, setState] as const;
    }
  };
});

import { HslPanel } from "./HslPanel";

type AnyElement = ReactElement<Record<string, unknown>>;

function collectElements(node: ReactNode, predicate: (el: AnyElement) => boolean, acc: AnyElement[] = []): AnyElement[] {
  if (Array.isArray(node)) {
    for (const child of node) {
      collectElements(child, predicate, acc);
    }
    return acc;
  }
  if (!isValidElement(node)) return acc;
  const el = node as AnyElement;
  if (predicate(el)) {
    acc.push(el);
  }
  if (el.props && "children" in el.props) {
    collectElements(el.props.children as ReactNode, predicate, acc);
  }
  return acc;
}

function findResetButton(tree: ReactNode): AnyElement {
  const buttons = collectElements(tree, el => el.type === "button" && el.props.children === "Reset");
  expect(buttons).toHaveLength(1);
  return buttons[0];
}

function findTabButton(tree: ReactNode, label: "Hue" | "Sat" | "Lum"): AnyElement {
  const tabs = collectElements(
    tree,
    el => el.type === "button" && el.props.role === "tab" && el.props.children === label
  );
  expect(tabs).toHaveLength(1);
  return tabs[0];
}

describe("HslPanel active-tab Reset state", () => {
  beforeEach(() => {
    resetHooks();
  });

  it("disables Reset when HSL is default or undefined", () => {
    beginRender();
    const defaultTree = HslPanel({ hsl: undefined, onHslChange: () => {} });
    expect(findTabButton(defaultTree, "Sat").props["aria-selected"]).toBe(true);
    expect(findResetButton(defaultTree).props.disabled).toBe(true);
  });

  it("disables Reset on untouched Hue and Lum tabs when only Sat has edits", () => {
    const hsl: HslAdjustment = createDefaultHsl();
    hsl.red = { ...hsl.red, s: 40 };

    const renderPanel = () => {
      beginRender();
      return HslPanel({ hsl, onHslChange: () => {} });
    };

    // Active tab defaults to Sat, where Red Sat is +40
    const satTree = renderPanel();
    expect(findTabButton(satTree, "Sat").props["aria-selected"]).toBe(true);
    expect(findResetButton(satTree).props.disabled).toBe(false);

    // Switch to untouched Hue tab -> Reset must be disabled
    (findTabButton(satTree, "Hue").props.onClick as () => void)();
    const hueTree = renderPanel();
    expect(findTabButton(hueTree, "Hue").props["aria-selected"]).toBe(true);
    expect(findResetButton(hueTree).props.disabled).toBe(true);

    // Switch to untouched Lum tab -> Reset must be disabled
    (findTabButton(hueTree, "Lum").props.onClick as () => void)();
    const lumTree = renderPanel();
    expect(findTabButton(lumTree, "Lum").props["aria-selected"]).toBe(true);
    expect(findResetButton(lumTree).props.disabled).toBe(true);

    // Switch back to Sat tab -> Reset is enabled again
    (findTabButton(lumTree, "Sat").props.onClick as () => void)();
    const backToSatTree = renderPanel();
    expect(findTabButton(backToSatTree, "Sat").props["aria-selected"]).toBe(true);
    expect(findResetButton(backToSatTree).props.disabled).toBe(false);
  });

  it("resets only the active tab property and preserves edits on other tabs", () => {
    let hsl: HslAdjustment = createDefaultHsl();
    hsl.red = { ...hsl.red, s: 40 };
    hsl.blue = { ...hsl.blue, h: -25 };

    const onHslChange = vi.fn((next: HslAdjustment) => {
      hsl = next;
    });

    const renderPanel = () => {
      beginRender();
      return HslPanel({ hsl, onHslChange });
    };

    // Reset Sat tab
    const satTree = renderPanel();
    const satResetBtn = findResetButton(satTree);
    expect(satResetBtn.props.disabled).toBe(false);
    (satResetBtn.props.onClick as () => void)();

    expect(onHslChange).toHaveBeenCalledTimes(1);
    expect(hsl.red.s).toBe(0);
    expect(hsl.blue.h).toBe(-25);

    // After resetting Sat, Reset is disabled on Sat
    const satAfterReset = renderPanel();
    expect(findResetButton(satAfterReset).props.disabled).toBe(true);

    // Hue tab still has Blue Hue = -25 so Reset is enabled there
    (findTabButton(satAfterReset, "Hue").props.onClick as () => void)();
    const hueTree = renderPanel();
    expect(findResetButton(hueTree).props.disabled).toBe(false);
  });
});

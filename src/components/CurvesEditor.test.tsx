import { isValidElement, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultCurves, type CurvesAdjustment } from "../utils/imageOps";

const hookState: {
  states: unknown[];
  refs: { current: unknown }[];
  stateCursor: number;
  refCursor: number;
} = {
  states: [],
  refs: [],
  stateCursor: 0,
  refCursor: 0
};

function resetHooks() {
  hookState.states = [];
  hookState.refs = [];
  hookState.stateCursor = 0;
  hookState.refCursor = 0;
}

function beginRender() {
  hookState.stateCursor = 0;
  hookState.refCursor = 0;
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
    },
    useRef<T>(initial: T) {
      const idx = hookState.refCursor++;
      if (!(idx in hookState.refs)) {
        hookState.refs[idx] = { current: initial };
      }
      return hookState.refs[idx] as { current: T };
    },
    useMemo<T>(factory: () => T) {
      return factory();
    }
  };
});

import { CurvesEditor } from "./CurvesEditor";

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

function createKeyEvent(key: string, shiftKey = false) {
  const preventDefault = vi.fn();
  return {
    event: { key, shiftKey, preventDefault } as unknown as KeyboardEvent<SVGGElement>,
    preventDefault
  };
}

describe("CurvesEditor knot key stability and keyboard nudges", () => {
  beforeEach(() => {
    resetHooks();
  });

  it("keeps stable React keys on curve knots across ArrowRight and ArrowLeft nudges", () => {
    let curves: CurvesAdjustment = {
      ...createDefaultCurves(),
      rgb: [
        { x: 0, y: 0 },
        { x: 64, y: 50 },
        { x: 128, y: 128 },
        { x: 192, y: 206 },
        { x: 255, y: 255 }
      ]
    };

    const onCurvesChange = vi.fn((next: CurvesAdjustment) => {
      curves = next;
    });

    const renderEditor = () => {
      beginRender();
      return CurvesEditor({
        data: null,
        curves,
        activeChannel: "rgb",
        onChannelChange: () => {},
        onCurvesChange
      });
    };

    const getKnots = (tree: ReactNode) =>
      collectElements(tree, el => el.type === "g" && el.props["data-curve-knot"] === "true");

    const initialKnots = getKnots(renderEditor());
    expect(initialKnots.map(k => k.key)).toEqual(["0", "1", "2", "3", "4"]);

    // Focus knot 1 and nudge horizontally with ArrowRight
    (initialKnots[1].props.onFocus as () => void)();
    const rightEv = createKeyEvent("ArrowRight");
    (initialKnots[1].props.onKeyDown as (e: KeyboardEvent<SVGGElement>) => void)(rightEv.event);

    expect(rightEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(curves.rgb[1]).toEqual({ x: 65, y: 50 });

    const afterRightKnots = getKnots(renderEditor());
    expect(afterRightKnots[1].key).toBe(initialKnots[1].key);
    expect(afterRightKnots.map(k => k.key)).toEqual(["0", "1", "2", "3", "4"]);
    expect(afterRightKnots[1].props["aria-label"]).toBe("RGB curve point 2: Input 65, Output 50");

    // Nudge left with Shift+ArrowLeft (step 10) and verify key stays identical
    const shiftLeftEv = createKeyEvent("ArrowLeft", true);
    (afterRightKnots[1].props.onKeyDown as (e: KeyboardEvent<SVGGElement>) => void)(shiftLeftEv.event);

    expect(shiftLeftEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(curves.rgb[1]).toEqual({ x: 55, y: 50 });

    const afterLeftKnots = getKnots(renderEditor());
    expect(afterLeftKnots[1].key).toBe(initialKnots[1].key);
    expect(afterLeftKnots[1].props["aria-label"]).toBe("RGB curve point 2: Input 55, Output 50");
  });

  it("supports vertical nudges and interior knot deletion with safe selection fallback", () => {
    let curves: CurvesAdjustment = {
      ...createDefaultCurves(),
      rgb: [
        { x: 0, y: 0 },
        { x: 64, y: 50 },
        { x: 255, y: 255 }
      ]
    };

    const onCurvesChange = vi.fn((next: CurvesAdjustment) => {
      curves = next;
    });

    const renderEditor = () => {
      beginRender();
      return CurvesEditor({
        data: null,
        curves,
        activeChannel: "rgb",
        onChannelChange: () => {},
        onCurvesChange
      });
    };

    const getKnots = (tree: ReactNode) =>
      collectElements(tree, el => el.type === "g" && el.props["data-curve-knot"] === "true");

    const knots = getKnots(renderEditor());
    (knots[1].props.onFocus as () => void)();

    const upEv = createKeyEvent("ArrowUp");
    (knots[1].props.onKeyDown as (e: KeyboardEvent<SVGGElement>) => void)(upEv.event);
    expect(curves.rgb[1]).toEqual({ x: 64, y: 51 });

    // Deleting an interior knot removes it and moves selection to idx - 1
    const afterUpKnots = getKnots(renderEditor());
    expect(afterUpKnots[1].key).toBe("1");

    const deleteEv = createKeyEvent("Delete");
    (afterUpKnots[1].props.onKeyDown as (e: KeyboardEvent<SVGGElement>) => void)(deleteEv.event);
    expect(deleteEv.preventDefault).toHaveBeenCalledTimes(1);
    expect(curves.rgb).toEqual([
      { x: 0, y: 0 },
      { x: 255, y: 255 }
    ]);

    const afterDeleteTree = renderEditor();
    const afterDeleteKnots = getKnots(afterDeleteTree);
    expect(afterDeleteKnots.map(k => k.key)).toEqual(["0", "1"]);

    // Endpoint knots cannot be deleted
    const endpointDeleteEv = createKeyEvent("Backspace");
    (afterDeleteKnots[0].props.onKeyDown as (e: KeyboardEvent<SVGGElement>) => void)(endpointDeleteEv.event);
    expect(curves.rgb).toHaveLength(2);
  });
});

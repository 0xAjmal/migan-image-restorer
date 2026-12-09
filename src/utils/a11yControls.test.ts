import { describe, expect, it } from "vitest";
import {
  clampRegionRect,
  clampSplit,
  clampTextPct,
  defaultRegionRect,
  nextPanFromKey,
  nextSplitFromKey,
  nextTextPosFromKey
} from "./a11yControls";

describe("a11yControls", () => {
  it("clamps comparison split and computes keyboard steps", () => {
    expect(clampSplit(-10)).toBe(0);
    expect(clampSplit(145)).toBe(100);
    expect(nextSplitFromKey(50, "ArrowLeft", false)).toBe(49);
    expect(nextSplitFromKey(50, "ArrowRight", false)).toBe(51);
    expect(nextSplitFromKey(50, "ArrowLeft", true)).toBe(40);
    expect(nextSplitFromKey(50, "ArrowRight", true)).toBe(60);
    expect(nextSplitFromKey(50, "Home", false)).toBe(0);
    expect(nextSplitFromKey(50, "End", false)).toBe(100);
    expect(nextSplitFromKey(50, "Enter", false)).toBeNull();
  });

  it("clamps region coordinates within active image bounds", () => {
    expect(clampRegionRect({ x: -20, y: 10, w: 500, h: 400 }, 300, 200, 16)).toEqual({
      x: 0,
      y: 10,
      w: 300,
      h: 190
    });
    expect(clampRegionRect({ x: 295, y: 195, w: 4, h: 4 }, 300, 200, 16)).toEqual({
      x: 284,
      y: 184,
      w: 16,
      h: 16
    });
    const def = defaultRegionRect(800, 600, 16);
    expect(def.x).toBeGreaterThanOrEqual(0);
    expect(def.y).toBeGreaterThanOrEqual(0);
    expect(def.x + def.w).toBeLessThanOrEqual(800);
    expect(def.y + def.h).toBeLessThanOrEqual(600);
  });

  it("clamps text overlay position to [2, 98] and nudges with arrows", () => {
    expect(clampTextPct(-5)).toBe(2);
    expect(clampTextPct(105)).toBe(98);
    expect(nextTextPosFromKey({ x: 50, y: 50 }, "ArrowLeft", false)).toEqual({ x: 49, y: 50 });
    expect(nextTextPosFromKey({ x: 50, y: 50 }, "ArrowRight", true)).toEqual({ x: 55, y: 50 });
    expect(nextTextPosFromKey({ x: 3, y: 97 }, "ArrowUp", true)).toEqual({ x: 3, y: 92 });
    expect(nextTextPosFromKey({ x: 3, y: 97 }, "ArrowDown", true)).toEqual({ x: 3, y: 98 });
  });

  it("computes keyboard pan steps for focused canvas", () => {
    expect(nextPanFromKey({ x: 0, y: 0 }, "ArrowLeft", false)).toEqual({ x: -32, y: 0 });
    expect(nextPanFromKey({ x: 0, y: 0 }, "ArrowRight", true)).toEqual({ x: 80, y: 0 });
    expect(nextPanFromKey({ x: 10, y: 20 }, "ArrowUp", false)).toEqual({ x: 10, y: -12 });
    expect(nextPanFromKey({ x: 10, y: 20 }, "ArrowDown", true)).toEqual({ x: 10, y: 100 });
    expect(nextPanFromKey({ x: 0, y: 0 }, "Tab", false)).toBeNull();
  });
});

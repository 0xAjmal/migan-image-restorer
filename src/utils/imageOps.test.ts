import { describe, expect, it } from "vitest";
import { applyPixelAdjustments, DEFAULT_ADJUSTMENTS } from "./imageOps";

describe("applyPixelAdjustments", () => {
  it("converts to grayscale while preserving alpha", () => {
    const src = new Uint8ClampedArray([200, 100, 50, 140]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, grayscale: true });
    expect(out[0]).toBe(out[1]);
    expect(out[1]).toBe(out[2]);
    expect(out[3]).toBe(140);
  });

  it("applies selective adjustments only to masked pixels", () => {
    const src = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 255
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // untouched
      0, 0, 0, 255 // adjusted
    ]);
    const out = applyPixelAdjustments(src, 2, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 50 }, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[4]).toBeGreaterThan(200);
  });

  it("pixelates blocks cleanly", () => {
    const src = new Uint8ClampedArray([
      10, 10, 10, 255, 200, 200, 200, 255,
      10, 10, 10, 255, 200, 200, 200, 255
    ]);
    const out = applyPixelAdjustments(src, 2, 2, { ...DEFAULT_ADJUSTMENTS, pixelate: 2 });
    // Center sample (1,1) is 200 across the whole 2x2 block
    expect(out[0]).toBe(200);
    expect(out[4]).toBe(200);
  });

  it("applies +40 brightness accurately without blowing out", () => {
    const src = new Uint8ClampedArray([140, 110, 80, 255]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 40 });
    expect(Array.from(out)).toEqual([242, 212, 182, 255]);
  });
});

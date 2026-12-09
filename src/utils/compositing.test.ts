import { describe, expect, it } from "vitest";
import { applySharpenAndGrain, compositeMaskedRegion } from "./compositing";

describe("compositeMaskedRegion", () => {
  it("preserves untouched alpha and makes repaired transparent pixels opaque", () => {
    const orig = new Uint8ClampedArray([10, 20, 30, 0, 40, 50, 60, 0]);
    const repaired = new Uint8ClampedArray([200, 210, 220, 255, 100, 110, 120, 255]);
    const mask = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]); // px0 preserve, px1 repair

    const out = compositeMaskedRegion(orig, repaired, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([10, 20, 30, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([100, 110, 120, 255]);
  });

  it("blends feathered boundary pixels proportionally", () => {
    const orig = new Uint8ClampedArray([0, 0, 0, 255]);
    const repaired = new Uint8ClampedArray([255, 255, 255, 255]);
    const mask = new Uint8ClampedArray([128, 128, 128, 255]);

    const out = compositeMaskedRegion(orig, repaired, mask);
    expect(out[0]).toBeGreaterThan(120);
    expect(out[0]).toBeLessThan(135);
    expect(out[3]).toBe(255);
  });

  it("returns an exclusively owned ArrayBuffer-backed array with byteOffset 0", () => {
    const orig = new Uint8ClampedArray([10, 20, 30, 255]);
    const repaired = new Uint8ClampedArray([200, 210, 220, 255]);
    const mask = new Uint8ClampedArray([0, 0, 0, 255]);

    const out = compositeMaskedRegion(orig, repaired, mask);
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(orig.buffer);
    expect(out.buffer).not.toBe(repaired.buffer);
    expect(out.buffer).not.toBe(mask.buffer);
  });
});

describe("applySharpenAndGrain", () => {
  it("only modifies masked pixels when maskRgba is provided", () => {
    const src = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 180
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // preserved
      0, 0, 0, 255 // enhanced
    ]);

    const out = applySharpenAndGrain(src, 2, 1, 50, 50, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[7]).toBe(180); // alpha preserved
  });

  it("returns an exclusively owned ArrayBuffer-backed array with byteOffset 0", () => {
    const src = new Uint8ClampedArray([100, 120, 140, 255, 80, 90, 100, 200]);

    const out = applySharpenAndGrain(src, 2, 1, 30, 10);
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(src.buffer);
  });
});

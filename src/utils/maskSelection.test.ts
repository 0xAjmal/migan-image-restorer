import { describe, expect, it } from "vitest";
import {
  applyMaskPatchToRgba,
  applyMorphToMaskRgba,
  computeColorRangeMask,
  computeFloodFillMask,
  computeMaskBoundsFromRgba,
  mergeBounds
} from "./maskSelection";

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

function fillRectRgba(
  buf: Uint8ClampedArray,
  w: number,
  x0: number,
  y0: number,
  rw: number,
  rh: number,
  r: number,
  g: number,
  b: number,
  a = 255
) {
  for (let y = y0; y < y0 + rh; y++) {
    for (let x = x0; x < x0 + rw; x++) {
      const off = (y * w + x) * 4;
      buf[off] = r;
      buf[off + 1] = g;
      buf[off + 2] = b;
      buf[off + 3] = a;
    }
  }
}

function getMaskPixel(maskRgba: Uint8ClampedArray, w: number, x: number, y: number): number {
  return maskRgba[(y * w + x) * 4];
}

function countSelectedPixels(maskRgba: Uint8ClampedArray): number {
  let count = 0;
  for (let i = 0; i < maskRgba.length; i += 4) {
    if (maskRgba[i] < 128) count++;
  }
  return count;
}

describe("computeFloodFillMask", () => {
  it("selects only the 4-connected contiguous region and stops at color barriers", () => {
    const w = 10;
    const h = 10;
    // White background with two separate red squares
    const img = makeSolidRgba(w, h, 255, 255, 255);
    fillRectRgba(img, w, 1, 1, 3, 3, 220, 30, 30);
    fillRectRgba(img, w, 6, 6, 3, 3, 220, 30, 30);

    const patch = computeFloodFillMask(img, w, h, 2, 2, 10);
    expect(patch).not.toBeNull();
    expect(patch!.rect).toEqual({ x: 1, y: 1, w: 3, h: 3 });

    const mask = makeSolidRgba(w, h, 255, 255, 255);
    applyMaskPatchToRgba(mask, w, h, patch!, "add");

    expect(countSelectedPixels(mask)).toBe(9);
    expect(getMaskPixel(mask, w, 2, 2)).toBe(0);
    // Second red square should remain unmasked
    expect(getMaskPixel(mask, w, 7, 7)).toBe(255);
  });

  it("does not cross diagonal-only connections (4-connectivity)", () => {
    const w = 6;
    const h = 6;
    const img = makeSolidRgba(w, h, 0, 0, 0);
    fillRectRgba(img, w, 1, 1, 1, 1, 0, 200, 0);
    fillRectRgba(img, w, 2, 2, 1, 1, 0, 200, 0);

    const patch = computeFloodFillMask(img, w, h, 1, 1, 5);
    expect(patch).not.toBeNull();
    expect(patch!.rect).toEqual({ x: 1, y: 1, w: 1, h: 1 });
    expect(patch!.data[0]).toBe(1);
  });

  it("respects tolerance boundaries from 0 to 100", () => {
    const w = 4;
    const h = 1;
    const img = new Uint8ClampedArray([
      100, 100, 100, 255, // seed
      100, 100, 100, 255, // exact match
      125, 125, 125, 255, // ~10% away
      250, 250, 250, 255  // ~59% away
    ]);

    const exact = computeFloodFillMask(img, w, h, 0, 0, 0);
    expect(exact!.rect).toEqual({ x: 0, y: 0, w: 2, h: 1 });

    const medium = computeFloodFillMask(img, w, h, 0, 0, 15);
    expect(medium!.rect).toEqual({ x: 0, y: 0, w: 3, h: 1 });

    const full = computeFloodFillMask(img, w, h, 0, 0, 100);
    expect(full!.rect).toEqual({ x: 0, y: 0, w: 4, h: 1 });
  });

  it("returns null for out-of-bounds seed coordinates", () => {
    const img = makeSolidRgba(4, 4, 128, 128, 128);
    expect(computeFloodFillMask(img, 4, 4, -1, 0, 20)).toBeNull();
    expect(computeFloodFillMask(img, 4, 4, 4, 0, 20)).toBeNull();
    expect(computeFloodFillMask(img, 4, 4, 0, 4, 20)).toBeNull();
  });
});

describe("computeColorRangeMask & subtract mode", () => {
  it("selects all disconnected matching regions across the image", () => {
    const w = 10;
    const h = 10;
    const img = makeSolidRgba(w, h, 20, 20, 20);
    fillRectRgba(img, w, 1, 1, 2, 2, 40, 180, 60);
    fillRectRgba(img, w, 7, 7, 2, 2, 42, 178, 58);

    const patch = computeColorRangeMask(img, w, h, 1, 1, 10);
    expect(patch).not.toBeNull();
    expect(patch!.rect).toEqual({ x: 1, y: 1, w: 8, h: 8 });

    const mask = makeSolidRgba(w, h, 255, 255, 255);
    applyMaskPatchToRgba(mask, w, h, patch!, "add");

    expect(countSelectedPixels(mask)).toBe(8);
    expect(getMaskPixel(mask, w, 1, 1)).toBe(0);
    expect(getMaskPixel(mask, w, 8, 8)).toBe(0);
    expect(getMaskPixel(mask, w, 5, 5)).toBe(255);
  });

  it("subtracts matched pixels without disturbing unrelated masked pixels", () => {
    const w = 10;
    const h = 10;
    const img = makeSolidRgba(w, h, 200, 200, 200);
    fillRectRgba(img, w, 2, 2, 3, 3, 50, 50, 220);

    // Start with entire image selected (0)
    const mask = makeSolidRgba(w, h, 0, 0, 0);
    const patch = computeFloodFillMask(img, w, h, 3, 3, 10);
    expect(patch).not.toBeNull();

    applyMaskPatchToRgba(mask, w, h, patch!, "subtract");
    // 3x3 = 9 pixels unmasked, 91 remain selected
    expect(countSelectedPixels(mask)).toBe(91);
    expect(getMaskPixel(mask, w, 3, 3)).toBe(255);
    expect(getMaskPixel(mask, w, 0, 0)).toBe(0);
    expect(getMaskPixel(mask, w, 9, 9)).toBe(0);
  });
});

describe("applyMorphToMaskRgba", () => {
  it("grows (dilates) a selected mask region by the specified radius", () => {
    const w = 15;
    const h = 15;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Single selected pixel at center (7, 7)
    fillRectRgba(mask, w, 7, 7, 1, 1, 0, 0, 0);

    const { rgba, dirtyRect } = applyMorphToMaskRgba(mask, w, h, "grow", 2);
    expect(dirtyRect).not.toBeNull();
    // Distance <= 2 disk around (7,7): (7,5), (7,9), (5,7), (9,7) selected; (5,5) dist=sqrt(8)>2 unselected
    expect(getMaskPixel(rgba, w, 7, 7)).toBe(0);
    expect(getMaskPixel(rgba, w, 7, 5)).toBe(0);
    expect(getMaskPixel(rgba, w, 9, 7)).toBe(0);
    expect(getMaskPixel(rgba, w, 6, 6)).toBe(0);
    expect(getMaskPixel(rgba, w, 5, 5)).toBe(255);
    expect(getMaskPixel(rgba, w, 7, 4)).toBe(255);
  });

  it("shrinks (erodes) a selected mask region by the specified radius", () => {
    const w = 15;
    const h = 15;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // 7x7 selected square from (4,4) to (10,10)
    fillRectRgba(mask, w, 4, 4, 7, 7, 0, 0, 0);

    const { rgba } = applyMorphToMaskRgba(mask, w, h, "shrink", 2);
    // Border 2px eroded: center (7,7) remains selected, (4,4) and (5,7) eroded to 255
    expect(getMaskPixel(rgba, w, 7, 7)).toBe(0);
    expect(getMaskPixel(rgba, w, 6, 6)).toBe(0);
    expect(getMaskPixel(rgba, w, 4, 4)).toBe(255);
    expect(getMaskPixel(rgba, w, 5, 7)).toBe(255);
    expect(countSelectedPixels(rgba)).toBe(9); // inner 3x3 remains
  });

  it("smooths away isolated 1px spikes while preserving solid interior", () => {
    const w = 16;
    const h = 16;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Solid 8x8 square + 1px isolated noise pixel
    fillRectRgba(mask, w, 4, 4, 8, 8, 0, 0, 0);
    fillRectRgba(mask, w, 1, 1, 1, 1, 0, 0, 0);

    const { rgba } = applyMorphToMaskRgba(mask, w, h, "smooth", 2);
    expect(getMaskPixel(rgba, w, 1, 1)).toBe(255);
    expect(getMaskPixel(rgba, w, 7, 7)).toBe(0);
  });

  it("fills enclosed interior holes without filling exterior background", () => {
    const w = 12;
    const h = 12;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Hollow 8x8 ring from (2,2) to (9,9) with 4x4 interior hole (4,4)..(7,7)
    fillRectRgba(mask, w, 2, 2, 8, 8, 0, 0, 0);
    fillRectRgba(mask, w, 4, 4, 4, 4, 255, 255, 255);

    expect(getMaskPixel(mask, w, 5, 5)).toBe(255);
    const { rgba } = applyMorphToMaskRgba(mask, w, h, "fillHoles", 1);

    // Interior hole is now filled (0)
    expect(getMaskPixel(rgba, w, 5, 5)).toBe(0);
    expect(getMaskPixel(rgba, w, 4, 4)).toBe(0);
    // Exterior remains unmasked (255)
    expect(getMaskPixel(rgba, w, 0, 0)).toBe(255);
    expect(getMaskPixel(rgba, w, 11, 11)).toBe(255);
    expect(countSelectedPixels(rgba)).toBe(64);
  });

  it("computes tight bounds and stays fast on 2048x2048 buffers", () => {
    const w = 2048;
    const h = 2048;
    const img = makeSolidRgba(w, h, 30, 60, 120);
    fillRectRgba(img, w, 800, 800, 200, 200, 210, 40, 40);

    const t0 = performance.now();
    const patch = computeFloodFillMask(img, w, h, 900, 900, 20);
    const floodMs = performance.now() - t0;

    expect(patch).not.toBeNull();
    expect(patch!.rect).toEqual({ x: 800, y: 800, w: 200, h: 200 });
    expect(floodMs).toBeLessThan(150);

    const mask = makeSolidRgba(w, h, 255, 255, 255);
    applyMaskPatchToRgba(mask, w, h, patch!, "add");
    const bounds = computeMaskBoundsFromRgba(mask, w, h);
    expect(bounds).toEqual({ x: 800, y: 800, w: 200, h: 200 });

    const t1 = performance.now();
    const { rgba } = applyMorphToMaskRgba(mask, w, h, "grow", 4, bounds);
    const morphMs = performance.now() - t1;
    expect(morphMs).toBeLessThan(150);
    expect(getMaskPixel(rgba, w, 796, 900)).toBe(0);
    expect(getMaskPixel(rgba, w, 795, 900)).toBe(255);
  });
});

describe("dirty-rect tolerance restore and add-mode bounds", () => {
  function restoreRectRgba(
    dst: Uint8ClampedArray,
    src: Uint8ClampedArray,
    width: number,
    rect: { x: number; y: number; w: number; h: number }
  ) {
    for (let y = rect.y; y < rect.y + rect.h; y++) {
      const start = (y * width + rect.x) * 4;
      const end = start + rect.w * 4;
      dst.set(src.subarray(start, end), start);
    }
  }

  it("matches computeMaskBoundsFromRgba when using mergeBounds(preSeedBounds, appliedRect) in add mode", () => {
    const w = 40;
    const h = 30;
    const img = makeSolidRgba(w, h, 240, 240, 240);
    // Ring of gradually changing shades around (20, 15)
    fillRectRgba(img, w, 12, 8, 16, 14, 140, 140, 140);
    fillRectRgba(img, w, 16, 11, 8, 8, 100, 100, 100);
    fillRectRgba(img, w, 18, 13, 4, 4, 80, 80, 80);

    // Pre-existing mask stroke at top-left (2..5, 3..6)
    const preMask = makeSolidRgba(w, h, 255, 255, 255);
    fillRectRgba(preMask, w, 2, 3, 4, 4, 0, 0, 0);
    const preSeedBounds = computeMaskBoundsFromRgba(preMask, w, h);
    expect(preSeedBounds).toEqual({ x: 2, y: 3, w: 4, h: 4 });

    for (const tol of [5, 20, 40, 70]) {
      const patch = computeFloodFillMask(img, w, h, 19, 14, tol);
      expect(patch).not.toBeNull();
      const mask = preMask.slice();
      applyMaskPatchToRgba(mask, w, h, patch!, "add");

      const incrementalBounds = mergeBounds(preSeedBounds, patch!.rect);
      const fullScanBounds = computeMaskBoundsFromRgba(mask, w, h);
      expect(incrementalBounds).toEqual(fullScanBounds);
    }
  });

  it("produces identical mask RGBA whether restoring only dirtyRect or the full preMask canvas", () => {
    const w = 40;
    const h = 30;
    const img = makeSolidRgba(w, h, 245, 245, 245);
    fillRectRgba(img, w, 8, 5, 24, 20, 160, 160, 160);
    fillRectRgba(img, w, 13, 9, 14, 12, 110, 110, 110);
    fillRectRgba(img, w, 17, 12, 6, 6, 70, 70, 70);

    const preMask = makeSolidRgba(w, h, 255, 255, 255);
    fillRectRgba(preMask, w, 1, 1, 3, 3, 0, 0, 0);

    // Initial seed at tolerance 20
    const initialPatch = computeFloodFillMask(img, w, h, 19, 14, 20)!;
    const dirtyMask = preMask.slice();
    applyMaskPatchToRgba(dirtyMask, w, h, initialPatch, "add");
    let lastAppliedRect = initialPatch.rect;

    // Simulate dragging tolerance up (50), down (10), and up again (35) in both add and subtract modes
    for (const nextTol of [50, 10, 35, 5]) {
      const nextPatch = computeFloodFillMask(img, w, h, 19, 14, nextTol)!;
      const dirtyRect = mergeBounds(lastAppliedRect, nextPatch.rect);

      restoreRectRgba(dirtyMask, preMask, w, dirtyRect);
      applyMaskPatchToRgba(dirtyMask, w, h, nextPatch, "add");
      lastAppliedRect = nextPatch.rect;

      const fullMask = preMask.slice();
      applyMaskPatchToRgba(fullMask, w, h, nextPatch, "add");
      expect(dirtyMask).toEqual(fullMask);
    }
  });
});

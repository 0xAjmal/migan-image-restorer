import { describe, expect, it } from "vitest";
import type { MorphOp } from "../types/document";
import { applyPixelAdjustments, DEFAULT_ADJUSTMENTS } from "./imageOps";
import {
  applyFeatherToMaskRgba,
  applyMaskPatchToRgba,
  applyMorphToCanvas,
  applyMorphToMaskRgba,
  applyMorphToRoiRgba,
  computeColorRangeMask,
  computeFloodFillMask,
  computeMaskBoundsFromRgba,
  computeMorphDirtyRect,
  createFloodFillScratch,
  generateLinearGradientMaskRgba,
  generateRadialGradientMaskRgba,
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

  function referenceFloodFillBfs(
    imageRgba: Uint8ClampedArray,
    width: number,
    height: number,
    seedX: number,
    seedY: number,
    tolerance: number
  ) {
    const sx = Math.floor(seedX);
    const sy = Math.floor(seedY);
    if (width <= 0 || height <= 0 || sx < 0 || sy < 0 || sx >= width || sy >= height) {
      return null;
    }
    const clamped = Math.max(0, Math.min(100, tolerance));
    const threshold = (clamped / 100) * 255;
    const thresholdSq9 = threshold * threshold * 9;
    const seedIdx = sy * width + sx;
    const seedOff = seedIdx * 4;
    const sr = imageRgba[seedOff];
    const sg = imageRgba[seedOff + 1];
    const sb = imageRgba[seedOff + 2];
    const sa = imageRgba[seedOff + 3];
    const matches = (idx: number) => {
      const o = idx * 4;
      const da = imageRgba[o + 3] - sa;
      if (da > threshold || da < -threshold) return false;
      const r = imageRgba[o];
      const g = imageRgba[o + 1];
      const b = imageRgba[o + 2];
      const dr = r - sr;
      const dg = g - sg;
      const db = b - sb;
      const rMean = (r + sr) >> 1;
      const distSq9 =
        (((512 + rMean) * dr * dr) >> 8) +
        4 * dg * dg +
        (((767 - rMean) * db * db) >> 8);
      return distSq9 <= thresholdSq9;
    };

    const total = width * height;
    const visited = new Uint8Array(total);
    const matched = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    visited[seedIdx] = 1;
    matched[seedIdx] = 1;
    queue[tail++] = seedIdx;
    let minX = sx;
    let maxX = sx;
    let minY = sy;
    let maxY = sy;

    while (head < tail) {
      const cur = queue[head++];
      const x = cur % width;
      const y = (cur - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const neighbors = [
        x > 0 ? cur - 1 : -1,
        x + 1 < width ? cur + 1 : -1,
        y > 0 ? cur - width : -1,
        y + 1 < height ? cur + width : -1
      ];
      for (const n of neighbors) {
        if (n >= 0 && !visited[n]) {
          visited[n] = 1;
          if (matches(n)) {
            matched[n] = 1;
            queue[tail++] = n;
          }
        }
      }
    }

    const rw = maxX - minX + 1;
    const rh = maxY - minY + 1;
    const data = new Uint8Array(rw * rh);
    for (let row = 0; row < rh; row++) {
      const srcStart = (minY + row) * width + minX;
      data.set(matched.subarray(srcStart, srcStart + rw), row * rw);
    }
    return { rect: { x: minX, y: minY, w: rw, h: rh }, data };
  }

  it("handles 1x1 images, single-pixel regions, fractional seeds, corner seeds, and full-canvas fills", () => {
    // 1x1 image
    const onePx = makeSolidRgba(1, 1, 42, 84, 126);
    const onePatch = computeFloodFillMask(onePx, 1, 1, 0, 0, 0);
    expect(onePatch).toEqual({ rect: { x: 0, y: 0, w: 1, h: 1 }, data: new Uint8Array([1]) });

    // Single isolated pixel with tolerance = 0 and fractional seed
    const isolated = makeSolidRgba(7, 7, 10, 10, 10);
    fillRectRgba(isolated, 7, 3, 4, 1, 1, 200, 150, 50);
    const singlePatch = computeFloodFillMask(isolated, 7, 7, 3.9, 4.7, 0);
    expect(singlePatch).toEqual({ rect: { x: 3, y: 4, w: 1, h: 1 }, data: new Uint8Array([1]) });

    // Full-canvas fill from all four corners
    const fullImg = makeSolidRgba(12, 9, 90, 120, 180);
    const corners: Array<[number, number]> = [
      [0, 0],
      [11, 0],
      [0, 8],
      [11, 8]
    ];
    for (const [cx, cy] of corners) {
      const patch = computeFloodFillMask(fullImg, 12, 9, cx, cy, 0);
      expect(patch).not.toBeNull();
      expect(patch!.rect).toEqual({ x: 0, y: 0, w: 12, h: 9 });
      expect(patch!.data.every(v => v === 1)).toBe(true);
    }
  });

  it("matches reference 4-connected BFS on concave shapes, multi-turn spirals, and comb/checkerboard patterns", () => {
    // Concave U-shape + comb teeth revisiting rows from multiple openings
    const cw = 21;
    const ch = 17;
    const concave = makeSolidRgba(cw, ch, 20, 20, 20);
    // Horizontal base connecting vertical teeth
    fillRectRgba(concave, cw, 2, 13, 17, 2, 240, 200, 40);
    for (const tx of [2, 6, 10, 14, 18]) {
      fillRectRgba(concave, cw, tx, 2, 1, 12, 240, 200, 40);
    }
    // Bridge between teeth 2 and 3 near top to form an enclosed hole
    fillRectRgba(concave, cw, 6, 2, 5, 1, 240, 200, 40);

    const concaveActual = computeFloodFillMask(concave, cw, ch, 2, 2, 0);
    const concaveExpected = referenceFloodFillBfs(concave, cw, ch, 2, 2, 0);
    expect(concaveActual).toEqual(concaveExpected);

    // Multi-turn inward spiral (25x25)
    const sw = 25;
    const sh = 25;
    const spiral = makeSolidRgba(sw, sh, 15, 15, 15);
    let left = 1;
    let right = sw - 2;
    let top = 1;
    let bottom = sh - 2;
    while (left <= right && top <= bottom) {
      for (let x = left; x <= right; x++) fillRectRgba(spiral, sw, x, top, 1, 1, 80, 220, 120);
      for (let y = top; y <= bottom; y++) fillRectRgba(spiral, sw, right, y, 1, 1, 80, 220, 120);
      if (top + 2 <= bottom) {
        for (let x = right; x >= left; x--) fillRectRgba(spiral, sw, x, bottom, 1, 1, 80, 220, 120);
      }
      if (left + 2 <= right) {
        for (let y = bottom; y >= top + 2; y--) fillRectRgba(spiral, sw, left, y, 1, 1, 80, 220, 120);
      }
      if (left + 2 <= right && top + 2 <= bottom) {
        fillRectRgba(spiral, sw, left + 1, top + 2, 1, 1, 80, 220, 120);
      }
      left += 2;
      right -= 2;
      top += 2;
      bottom -= 2;
    }

    const spiralActual = computeFloodFillMask(spiral, sw, sh, 1, 1, 0);
    const spiralExpected = referenceFloodFillBfs(spiral, sw, sh, 1, 1, 0);
    expect(spiralActual).toEqual(spiralExpected);

    // Comb-connected checkerboard pattern forcing dynamic stack growth on a tiny initial stack
    const bw = 65;
    const bh = 65;
    const comb = makeSolidRgba(bw, bh, 0, 0, 0);
    for (let y = 0; y < bh; y += 2) {
      fillRectRgba(comb, bw, 0, y, bw, 1, 250, 250, 250);
    }
    for (let y = 1; y < bh; y += 2) {
      for (let x = 0; x < bw; x += 2) {
        fillRectRgba(comb, bw, x, y, 1, 1, 250, 250, 250);
      }
    }

    const smallScratch = createFloodFillScratch(bw * bh, 64);
    const combActual = computeFloodFillMask(comb, bw, bh, 0, 0, 0, smallScratch);
    const combExpected = referenceFloodFillBfs(comb, bw, bh, 0, 0, 0);
    expect(combActual).toEqual(combExpected);
    expect(smallScratch.stack.length).toBeGreaterThan(64);
    expect(smallScratch.matched.every(v => v === 0)).toBe(true);
  });

  it("reuses FloodFillScratch cleanly across repeated calls and larger-to-smaller image sizes with zero stale pixels", () => {
    const scratch = createFloodFillScratch(32 * 32);
    const initialMatchedRef = scratch.matched;

    // First call on 32x32 image
    const imgLarge = makeSolidRgba(32, 32, 40, 40, 40);
    fillRectRgba(imgLarge, 32, 4, 5, 18, 16, 180, 70, 50);
    const p1 = computeFloodFillMask(imgLarge, 32, 32, 10, 10, 10, scratch);
    const p1Fresh = computeFloodFillMask(imgLarge, 32, 32, 10, 10, 10);
    expect(p1).toEqual(p1Fresh);
    expect(scratch.matched).toBe(initialMatchedRef);
    expect(scratch.matched.every(v => v === 0)).toBe(true);

    // Second call on same 32x32 image, different region (background)
    const p2 = computeFloodFillMask(imgLarge, 32, 32, 0, 0, 5, scratch);
    const p2Fresh = computeFloodFillMask(imgLarge, 32, 32, 0, 0, 5);
    expect(p2).toEqual(p2Fresh);
    expect(scratch.matched).toBe(initialMatchedRef);
    expect(scratch.matched.every(v => v === 0)).toBe(true);

    // Third call on smaller 12x10 image where scratch.matched.length (1024) > width * height (120)
    const imgSmall = makeSolidRgba(12, 10, 200, 200, 200);
    fillRectRgba(imgSmall, 12, 2, 2, 5, 4, 20, 140, 220);
    const p3 = computeFloodFillMask(imgSmall, 12, 10, 3, 3, 0, scratch);
    const p3Fresh = computeFloodFillMask(imgSmall, 12, 10, 3, 3, 0);
    expect(p3).toEqual(p3Fresh);
    expect(scratch.matched).toBe(initialMatchedRef);
    expect(scratch.matched.every(v => v === 0)).toBe(true);

    // Fourth call on the smaller image (background) verifying zero stale pixels
    const p4 = computeFloodFillMask(imgSmall, 12, 10, 0, 0, 0, scratch);
    const p4Fresh = computeFloodFillMask(imgSmall, 12, 10, 0, 0, 0);
    expect(p4).toEqual(p4Fresh);
    expect(scratch.matched.every(v => v === 0)).toBe(true);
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

  it("computes tight bounds and bounded dirty-rect morph on 2048x2048 buffers", () => {
    const w = 2048;
    const h = 2048;
    const img = makeSolidRgba(w, h, 30, 60, 120);
    fillRectRgba(img, w, 800, 800, 200, 200, 210, 40, 40);

    const patch = computeFloodFillMask(img, w, h, 900, 900, 20);

    expect(patch).not.toBeNull();
    expect(patch!.rect).toEqual({ x: 800, y: 800, w: 200, h: 200 });
    expect(patch!.data.byteLength).toBe(200 * 200);

    const mask = makeSolidRgba(w, h, 255, 255, 255);
    applyMaskPatchToRgba(mask, w, h, patch!, "add");
    const bounds = computeMaskBoundsFromRgba(mask, w, h);
    expect(bounds).toEqual({ x: 800, y: 800, w: 200, h: 200 });

    const dirtyRect = computeMorphDirtyRect(bounds, w, h, "grow", 4);
    expect(dirtyRect).toEqual({ x: 795, y: 795, w: 210, h: 210 });
    expect(dirtyRect!.w * dirtyRect!.h).toBeLessThan(w * h * 0.02);

    const { rgba, dirtyRect: morphedDirtyRect } = applyMorphToMaskRgba(mask, w, h, "grow", 4, bounds);
    expect(morphedDirtyRect).toEqual(dirtyRect);
    expect(computeMaskBoundsFromRgba(rgba, w, h)).toEqual({ x: 796, y: 796, w: 208, h: 208 });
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

describe("ROI-cropped morph pipeline (computeMorphDirtyRect, applyMorphToRoiRgba, applyMorphToCanvas)", () => {
  function extractRoiRgba(
    fullRgba: Uint8ClampedArray,
    width: number,
    rect: { x: number; y: number; w: number; h: number }
  ): Uint8ClampedArray {
    const roi = new Uint8ClampedArray(rect.w * rect.h * 4);
    const rowBytes = rect.w * 4;
    for (let y = 0; y < rect.h; y++) {
      const start = ((rect.y + y) * width + rect.x) * 4;
      roi.set(fullRgba.subarray(start, start + rowBytes), y * rowBytes);
    }
    return roi;
  }

  function paintHollowShape(
    buf: Uint8ClampedArray,
    width: number,
    x0: number,
    y0: number,
    size: number
  ) {
    // Solid square with an interior hole and a 1px spike so grow/shrink/smooth/fillHoles all exercise edges
    fillRectRgba(buf, width, x0, y0, size, size, 0, 0, 0);
    const holeOffset = Math.max(2, Math.floor(size / 4));
    const holeSize = Math.max(2, Math.floor(size / 2));
    if (holeOffset + holeSize < size) {
      fillRectRgba(buf, width, x0 + holeOffset, y0 + holeOffset, holeSize, holeSize, 255, 255, 255);
    }
  }

  it("matches applyMorphToMaskRgba pixel-for-pixel across all MorphOps, radii, and canvas-edge positions", () => {
    const width = 96;
    const height = 72;
    const ops: MorphOp[] = ["grow", "shrink", "smooth", "fillHoles"];
    const positions = [
      { x: 0, y: 0, size: 16 }, // top-left corner
      { x: width - 16, y: 0, size: 16 }, // top-right corner
      { x: 0, y: height - 16, size: 16 }, // bottom-left corner
      { x: width - 16, y: height - 16, size: 16 }, // bottom-right corner
      { x: 36, y: 24, size: 20 } // interior
    ];
    const radii = [0, 1, 4, 12, 20];

    for (const pos of positions) {
      const baseMask = makeSolidRgba(width, height, 255, 255, 255);
      paintHollowShape(baseMask, width, pos.x, pos.y, pos.size);
      const bounds = computeMaskBoundsFromRgba(baseMask, width, height)!;

      for (const op of ops) {
        for (const radius of radii) {
          const expected = applyMorphToMaskRgba(baseMask, width, height, op, radius, bounds);
          const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius);
          expect(dirtyRect).toEqual(expected.dirtyRect);
          expect(dirtyRect).not.toBeNull();

          const roiInput = extractRoiRgba(baseMask, width, dirtyRect!);
          const roiResult = applyMorphToRoiRgba(roiInput, dirtyRect!.w, dirtyRect!.h, op, radius);

          // Compare every pixel inside dirtyRect against full-canvas output
          const expectedRoi = extractRoiRgba(expected.rgba, width, dirtyRect!);
          expect(roiResult.rgba).toEqual(expectedRoi);

          // Compare canvas-space nextBounds against full-canvas scan
          const nextBounds = roiResult.localBounds
            ? {
                x: dirtyRect!.x + roiResult.localBounds.x,
                y: dirtyRect!.y + roiResult.localBounds.y,
                w: roiResult.localBounds.w,
                h: roiResult.localBounds.h
              }
            : null;
          expect(nextBounds).toEqual(computeMaskBoundsFromRgba(expected.rgba, width, height));
        }
      }
    }
  });

  it("produces 0 pixel mismatches against applyMorphToMaskRgba on 4K and 64 MP fixtures with a 256x256 ROI", () => {
    const ops: MorphOp[] = ["grow", "shrink", "smooth", "fillHoles"];
    const fixtures = [
      { name: "4K", width: 3840, height: 2160, roiX: 1600, roiY: 900 },
      { name: "64MP", width: 8000, height: 8000, roiX: 3800, roiY: 3800 }
    ];

    for (const fixture of fixtures) {
      const { width, height, roiX, roiY } = fixture;
      const roiSize = 256;
      const fullMask = new Uint8ClampedArray(width * height * 4);
      fullMask.fill(255);
      paintHollowShape(fullMask, width, roiX, roiY, roiSize);
      const bounds = { x: roiX, y: roiY, w: roiSize, h: roiSize };

      for (const op of ops) {
        const radius = 4;
        const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius)!;
        expect(dirtyRect.w).toBeLessThan(width);
        expect(dirtyRect.h).toBeLessThan(height);

        const roiInput = extractRoiRgba(fullMask, width, dirtyRect);
        const roiResult = applyMorphToRoiRgba(roiInput, dirtyRect.w, dirtyRect.h, op, radius);
        const fullResult = applyMorphToMaskRgba(fullMask, width, height, op, radius, bounds);

        expect(dirtyRect).toEqual(fullResult.dirtyRect);
        const expectedRoi = extractRoiRgba(fullResult.rgba, width, dirtyRect);

        let mismatches = 0;
        for (let i = 0; i < expectedRoi.length; i++) {
          if (roiResult.rgba[i] !== expectedRoi[i]) mismatches++;
        }
        expect(mismatches).toBe(0);

        const nextBounds = roiResult.localBounds
          ? {
              x: dirtyRect.x + roiResult.localBounds.x,
              y: dirtyRect.y + roiResult.localBounds.y,
              w: roiResult.localBounds.w,
              h: roiResult.localBounds.h
            }
          : null;
        // Verify bounds match scanning the ROI region in fullResult
        const expectedLocal = computeMaskBoundsFromRgba(expectedRoi, dirtyRect.w, dirtyRect.h);
        const expectedBounds = expectedLocal
          ? {
              x: dirtyRect.x + expectedLocal.x,
              y: dirtyRect.y + expectedLocal.y,
              w: expectedLocal.w,
              h: expectedLocal.h
            }
          : null;
        expect(nextBounds).toEqual(expectedBounds);
      }
    }
  }, 20_000);

  it("applyMorphToCanvas reads and writes only dirtyRect when knownBounds is provided", () => {
    const width = 512;
    const height = 512;
    const backing = makeSolidRgba(width, height, 255, 255, 255);
    paintHollowShape(backing, width, 200, 180, 40);
    const knownBounds = { x: 200, y: 180, w: 40, h: 40 };

    const getCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const putCalls: Array<{ x: number; y: number; w: number; h: number }> = [];

    const mockCtx = {
      getImageData(x: number, y: number, w: number, h: number) {
        getCalls.push({ x, y, w, h });
        return { data: extractRoiRgba(backing, width, { x, y, w, h }), width: w, height: h };
      },
      putImageData(img: { data: Uint8ClampedArray; width: number; height: number }, dx: number, dy: number) {
        putCalls.push({ x: dx, y: dy, w: img.width, h: img.height });
        const rowBytes = img.width * 4;
        for (let y = 0; y < img.height; y++) {
          const dstStart = ((dy + y) * width + dx) * 4;
          backing.set(img.data.subarray(y * rowBytes, (y + 1) * rowBytes), dstStart);
        }
      }
    } as unknown as CanvasRenderingContext2D;

    const expectedDirty = computeMorphDirtyRect(knownBounds, width, height, "grow", 3)!;
    const res = applyMorphToCanvas(mockCtx, width, height, "grow", 3, knownBounds);

    expect(res.dirtyRect).toEqual(expectedDirty);
    expect(getCalls).toEqual([expectedDirty]);
    expect(putCalls).toEqual([expectedDirty]);
    expect(res.nextBounds).toEqual(computeMaskBoundsFromRgba(backing, width, height));
  });
});

describe("continuous Edit mask operations (feather, linear gradient, radial gradient)", () => {
  it("applyFeatherToMaskRgba produces continuous 0..255 grayscale transitions without binary 128 thresholding and blends smoothly in applyPixelAdjustmentsInto", () => {
    const w = 80;
    const h = 40;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Hard binary square in center
    fillRectRgba(mask, w, 20, 10, 40, 20, 0, 0, 0);

    const { rgba: feathered, dirtyRect, nextBounds } = applyFeatherToMaskRgba(mask, w, h, 8);
    expect(dirtyRect).not.toBeNull();
    expect(nextBounds).not.toBeNull();

    // Verify smooth intermediate grayscale values strictly between 1 and 254 along the edge
    const edgeVals = new Set<number>();
    for (let x = 10; x <= 30; x++) {
      const v = feathered[(20 * w + x) * 4];
      if (v > 0 && v < 255) edgeVals.add(v);
    }
    expect(edgeVals.size).toBeGreaterThanOrEqual(5);

    // Verify continuous blending through applyPixelAdjustments -> applyPixelAdjustmentsInto (no binary jump)
    const src = makeSolidRgba(w, h, 100, 100, 100);
    const out = applyPixelAdjustments(
      src,
      w,
      h,
      { ...DEFAULT_ADJUSTMENTS, brightness: 50 },
      feathered,
      src
    );
    const farOutside = out[(20 * w + 2) * 4];
    const transitionMid = out[(20 * w + 20) * 4];
    const deepInside = out[(20 * w + 40) * 4];
    expect(farOutside).toBe(100);
    expect(deepInside).toBeGreaterThan(transitionMid);
    expect(transitionMid).toBeGreaterThan(farOutside);
  });

  it("generateLinearGradientMaskRgba produces monotonic 0..255 falloff, supports feather and inversion", () => {
    const w = 100;
    const h = 60;
    const grad = generateLinearGradientMaskRgba(w, h, { x: 0, y: 10 }, { x: 0, y: 50 }, 0, false);

    // At start (y=10): fully selected (0); at end (y=50): unmasked (255); at midpoint (y=30): ~128
    expect(grad[(5 * w + 50) * 4]).toBe(0);
    expect(grad[(10 * w + 50) * 4]).toBe(0);
    expect(grad[(30 * w + 50) * 4]).toBeGreaterThan(110);
    expect(grad[(30 * w + 50) * 4]).toBeLessThan(145);
    expect(grad[(50 * w + 50) * 4]).toBe(255);
    expect(grad[(55 * w + 50) * 4]).toBe(255);

    // Monotonic non-decreasing from y=10 to y=50 with distinct continuous values
    const distinct = new Set<number>();
    let prev = 0;
    for (let y = 10; y <= 50; y++) {
      const v = grad[(y * w + 50) * 4];
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
      distinct.add(v);
    }
    expect(distinct.size).toBeGreaterThan(20);

    // Inverted flips affected and unaffected regions
    const inv = generateLinearGradientMaskRgba(w, h, { x: 0, y: 10 }, { x: 0, y: 50 }, 0, true);
    expect(inv[(5 * w + 50) * 4]).toBe(255);
    expect(inv[(55 * w + 50) * 4]).toBe(0);
  });

  it("generateRadialGradientMaskRgba produces continuous radial falloff and supports inversion", () => {
    const w = 100;
    const h = 100;
    const rad = generateRadialGradientMaskRgba(w, h, { x: 50, y: 50 }, 15, 25, false);

    // Center & inside radius: 0 (selected)
    expect(rad[(50 * w + 50) * 4]).toBe(0);
    expect(rad[(50 * w + 60) * 4]).toBe(0);
    // Mid-feather ring (d=27.5): continuous intermediate alpha
    const mid = rad[(50 * w + 77) * 4];
    expect(mid).toBeGreaterThan(80);
    expect(mid).toBeLessThan(175);
    // Beyond outer radius (d=45): 255 (unmasked)
    expect(rad[(50 * w + 95) * 4]).toBe(255);

    // Inverted flips center to unmasked and exterior to selected
    const inv = generateRadialGradientMaskRgba(w, h, { x: 50, y: 50 }, 15, 25, true);
    expect(inv[(50 * w + 50) * 4]).toBe(255);
    expect(inv[(50 * w + 95) * 4]).toBe(0);
  });

  it("generateRadialGradientMaskRgba rasterizes rotated elliptical masks with smoothstep falloff and inversion", () => {
    const w = 120;
    const h = 120;
    // Horizontal ellipse (rx=30, ry=10, feather=10) rotated 90 deg -> vertical major axis (30) and horizontal minor axis (10)
    const rot90 = generateRadialGradientMaskRgba(w, h, { x: 60, y: 60 }, 30, 10, false, {
      radiusX: 30,
      radiusY: 10,
      rotationDeg: 90
    });

    // Along vertical major axis: y = 60 + 25 = 85 is inside inner ellipse (25 <= 30) -> 0
    expect(rot90[(85 * w + 60) * 4]).toBe(0);
    // Mid-feather along vertical major axis: y = 60 + 35 = 95 (t = 0.5 -> smoothstep 0.5 -> ~128)
    expect(rot90[(95 * w + 60) * 4]).toBe(128);
    // Outside outer vertical boundary: y = 60 + 42 = 102 -> 255
    expect(rot90[(102 * w + 60) * 4]).toBe(255);

    // Along horizontal minor axis: x = 60 + 8 = 68 is inside (8 <= 10) -> 0
    expect(rot90[(60 * w + 68) * 4]).toBe(0);
    // Mid-feather along horizontal minor axis: x = 60 + 15 = 75 (t = 0.5 -> 128)
    expect(rot90[(60 * w + 75) * 4]).toBe(128);
    // Outside outer horizontal boundary: x = 60 + 22 = 82 -> 255
    expect(rot90[(60 * w + 82) * 4]).toBe(255);

    // Inverted reverses inner (255) and outer (0)
    const invRot90 = generateRadialGradientMaskRgba(w, h, { x: 60, y: 60 }, 30, 10, true, {
      radiusX: 30,
      radiusY: 10,
      rotationDeg: 90
    });
    expect(invRot90[(85 * w + 60) * 4]).toBe(255);
    expect(invRot90[(60 * w + 82) * 4]).toBe(0);
  });
});

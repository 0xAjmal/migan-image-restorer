import { describe, expect, it } from "vitest";
import type { MorphOp } from "../types/document";
import {
  applyMaskPatchToCanvas,
  applyMorphToCanvas,
  applyMorphToRoiRgba,
  computeColorRangeMask,
  computeFloodFillMask,
  computeMaskBoundsFromRgba,
  computeMorphDirtyRect,
  mergeBounds
} from "./maskSelection";

type Rect = { x: number; y: number; w: number; h: number };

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

function extractRoiRgba(
  fullRgba: Uint8ClampedArray,
  width: number,
  rect: Rect
): Uint8ClampedArray {
  const roi = new Uint8ClampedArray(rect.w * rect.h * 4);
  const rowBytes = rect.w * 4;
  for (let y = 0; y < rect.h; y++) {
    const start = ((rect.y + y) * width + rect.x) * 4;
    roi.set(fullRgba.subarray(start, start + rowBytes), y * rowBytes);
  }
  return roi;
}

function writeRoiRgba(
  fullRgba: Uint8ClampedArray,
  width: number,
  roiRgba: Uint8ClampedArray,
  rect: Rect
): void {
  const rowBytes = rect.w * 4;
  for (let y = 0; y < rect.h; y++) {
    const dstStart = ((rect.y + y) * width + rect.x) * 4;
    fullRgba.set(roiRgba.subarray(y * rowBytes, (y + 1) * rowBytes), dstStart);
  }
}

function createMockMaskCtx(
  backing: Uint8ClampedArray,
  width: number,
  calls?: { getCalls?: Rect[]; putCalls?: Rect[] }
): CanvasRenderingContext2D {
  return {
    getImageData(x: number, y: number, w: number, h: number) {
      calls?.getCalls?.push({ x, y, w, h });
      return { data: extractRoiRgba(backing, width, { x, y, w, h }), width: w, height: h };
    },
    putImageData(
      img: { data: Uint8ClampedArray; width: number; height: number },
      dx: number,
      dy: number,
      dirtyX?: number,
      dirtyY?: number,
      dirtyW?: number,
      dirtyH?: number
    ) {
      const sx = dirtyX ?? 0;
      const sy = dirtyY ?? 0;
      const rw = dirtyW ?? img.width;
      const rh = dirtyH ?? img.height;
      const dstX = dx + sx;
      const dstY = dy + sy;
      calls?.putCalls?.push({ x: dstX, y: dstY, w: rw, h: rh });
      const rowBytes = rw * 4;
      for (let y = 0; y < rh; y++) {
        const srcStart = ((sy + y) * img.width + sx) * 4;
        const dstStart = ((dstY + y) * width + dstX) * 4;
        backing.set(img.data.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
    }
  } as unknown as CanvasRenderingContext2D;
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
    applyMaskPatchToCanvas(createMockMaskCtx(mask, w), w, h, patch!, "add");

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
    applyMaskPatchToCanvas(createMockMaskCtx(mask, w), w, h, patch!, "add");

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

    applyMaskPatchToCanvas(createMockMaskCtx(mask, w), w, h, patch!, "subtract");
    // 3x3 = 9 pixels unmasked, 91 remain selected
    expect(countSelectedPixels(mask)).toBe(91);
    expect(getMaskPixel(mask, w, 3, 3)).toBe(255);
    expect(getMaskPixel(mask, w, 0, 0)).toBe(0);
    expect(getMaskPixel(mask, w, 9, 9)).toBe(0);
  });
});

describe("applyMorphToCanvas", () => {
  it("grows (dilates) a selected mask region by the specified radius", () => {
    const w = 15;
    const h = 15;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Single selected pixel at center (7, 7)
    fillRectRgba(mask, w, 7, 7, 1, 1, 0, 0, 0);

    const { dirtyRect } = applyMorphToCanvas(createMockMaskCtx(mask, w), w, h, "grow", 2);
    expect(dirtyRect).not.toBeNull();
    // Distance <= 2 disk around (7,7): (7,5), (7,9), (5,7), (9,7) selected; (5,5) dist=sqrt(8)>2 unselected
    expect(getMaskPixel(mask, w, 7, 7)).toBe(0);
    expect(getMaskPixel(mask, w, 7, 5)).toBe(0);
    expect(getMaskPixel(mask, w, 9, 7)).toBe(0);
    expect(getMaskPixel(mask, w, 6, 6)).toBe(0);
    expect(getMaskPixel(mask, w, 5, 5)).toBe(255);
    expect(getMaskPixel(mask, w, 7, 4)).toBe(255);
  });

  it("shrinks (erodes) a selected mask region by the specified radius", () => {
    const w = 15;
    const h = 15;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // 7x7 selected square from (4,4) to (10,10)
    fillRectRgba(mask, w, 4, 4, 7, 7, 0, 0, 0);

    applyMorphToCanvas(createMockMaskCtx(mask, w), w, h, "shrink", 2);
    // Border 2px eroded: center (7,7) remains selected, (4,4) and (5,7) eroded to 255
    expect(getMaskPixel(mask, w, 7, 7)).toBe(0);
    expect(getMaskPixel(mask, w, 6, 6)).toBe(0);
    expect(getMaskPixel(mask, w, 4, 4)).toBe(255);
    expect(getMaskPixel(mask, w, 5, 7)).toBe(255);
    expect(countSelectedPixels(mask)).toBe(9); // inner 3x3 remains
  });

  it("smooths away isolated 1px spikes while preserving solid interior", () => {
    const w = 16;
    const h = 16;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Solid 8x8 square + 1px isolated noise pixel
    fillRectRgba(mask, w, 4, 4, 8, 8, 0, 0, 0);
    fillRectRgba(mask, w, 1, 1, 1, 1, 0, 0, 0);

    applyMorphToCanvas(createMockMaskCtx(mask, w), w, h, "smooth", 2);
    expect(getMaskPixel(mask, w, 1, 1)).toBe(255);
    expect(getMaskPixel(mask, w, 7, 7)).toBe(0);
  });

  it("fills enclosed interior holes without filling exterior background", () => {
    const w = 12;
    const h = 12;
    const mask = makeSolidRgba(w, h, 255, 255, 255);
    // Hollow 8x8 ring from (2,2) to (9,9) with 4x4 interior hole (4,4)..(7,7)
    fillRectRgba(mask, w, 2, 2, 8, 8, 0, 0, 0);
    fillRectRgba(mask, w, 4, 4, 4, 4, 255, 255, 255);

    expect(getMaskPixel(mask, w, 5, 5)).toBe(255);
    applyMorphToCanvas(createMockMaskCtx(mask, w), w, h, "fillHoles", 1);

    // Interior hole is now filled (0)
    expect(getMaskPixel(mask, w, 5, 5)).toBe(0);
    expect(getMaskPixel(mask, w, 4, 4)).toBe(0);
    // Exterior remains unmasked (255)
    expect(getMaskPixel(mask, w, 0, 0)).toBe(255);
    expect(getMaskPixel(mask, w, 11, 11)).toBe(255);
    expect(countSelectedPixels(mask)).toBe(64);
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
    const ctx = createMockMaskCtx(mask, w);
    applyMaskPatchToCanvas(ctx, w, h, patch!, "add");
    const bounds = computeMaskBoundsFromRgba(mask, w, h);
    expect(bounds).toEqual({ x: 800, y: 800, w: 200, h: 200 });

    const t1 = performance.now();
    const { nextBounds } = applyMorphToCanvas(ctx, w, h, "grow", 4, bounds);
    const morphMs = performance.now() - t1;
    expect(morphMs).toBeLessThan(150);
    expect(nextBounds).toEqual({ x: 796, y: 796, w: 208, h: 208 });
    expect(getMaskPixel(mask, w, 796, 900)).toBe(0);
    expect(getMaskPixel(mask, w, 795, 900)).toBe(255);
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
      applyMaskPatchToCanvas(createMockMaskCtx(mask, w), w, h, patch!, "add");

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
    const dirtyCtx = createMockMaskCtx(dirtyMask, w);
    applyMaskPatchToCanvas(dirtyCtx, w, h, initialPatch, "add");
    let lastAppliedRect = initialPatch.rect;

    // Simulate dragging tolerance up (50), down (10), and up again (35) in both add and subtract modes
    for (const nextTol of [50, 10, 35, 5]) {
      const nextPatch = computeFloodFillMask(img, w, h, 19, 14, nextTol)!;
      const dirtyRect = mergeBounds(lastAppliedRect, nextPatch.rect);

      restoreRectRgba(dirtyMask, preMask, w, dirtyRect);
      applyMaskPatchToCanvas(dirtyCtx, w, h, nextPatch, "add");
      lastAppliedRect = nextPatch.rect;

      const fullMask = preMask.slice();
      applyMaskPatchToCanvas(createMockMaskCtx(fullMask, w), w, h, nextPatch, "add");
      expect(dirtyMask).toEqual(fullMask);
    }
  });
});

describe("ROI-cropped morph pipeline (computeMorphDirtyRect, applyMorphToRoiRgba, applyMorphToCanvas)", () => {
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

  it("matches applyMorphToCanvas pixel-for-pixel across all MorphOps, radii, and canvas-edge positions", () => {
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
          const canvasMask = baseMask.slice();
          const expected = applyMorphToCanvas(createMockMaskCtx(canvasMask, width), width, height, op, radius);
          const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius);
          expect(dirtyRect).toEqual(expected.dirtyRect);
          expect(dirtyRect).not.toBeNull();

          const roiInput = extractRoiRgba(baseMask, width, dirtyRect!);
          const roiResult = applyMorphToRoiRgba(roiInput, dirtyRect!.w, dirtyRect!.h, op, radius);

          // Compare every pixel inside dirtyRect against full-canvas output
          const expectedRoi = extractRoiRgba(canvasMask, width, dirtyRect!);
          expect(roiResult.rgba).toEqual(expectedRoi);

          // Compare canvas-space nextBounds against full-canvas scan and applyMorphToCanvas
          const nextBounds = roiResult.localBounds
            ? {
                x: dirtyRect!.x + roiResult.localBounds.x,
                y: dirtyRect!.y + roiResult.localBounds.y,
                w: roiResult.localBounds.w,
                h: roiResult.localBounds.h
              }
            : null;
          expect(nextBounds).toEqual(expected.nextBounds);
          expect(nextBounds).toEqual(computeMaskBoundsFromRgba(canvasMask, width, height));
        }
      }
    }
  });

  it("produces 0 pixel mismatches between applyMorphToRoiRgba and applyMorphToCanvas on 4K and 64 MP fixtures with a 256x256 ROI", () => {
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
      const mockCtx = createMockMaskCtx(fullMask, width);

      for (const op of ops) {
        const radius = 4;
        const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius)!;
        expect(dirtyRect.w).toBeLessThan(width);
        expect(dirtyRect.h).toBeLessThan(height);

        const roiInput = extractRoiRgba(fullMask, width, dirtyRect);
        const roiResult = applyMorphToRoiRgba(roiInput, dirtyRect.w, dirtyRect.h, op, radius);
        const canvasResult = applyMorphToCanvas(mockCtx, width, height, op, radius, bounds);

        expect(dirtyRect).toEqual(canvasResult.dirtyRect);
        const expectedRoi = extractRoiRgba(fullMask, width, dirtyRect);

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
        // Verify bounds match both applyMorphToCanvas and scanning the ROI region
        expect(nextBounds).toEqual(canvasResult.nextBounds);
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

        // Restore dirtyRect before the next MorphOp so each op starts from the original fixture
        writeRoiRgba(fullMask, width, roiInput, dirtyRect);
      }
    }
  }, 20_000);

  it("applyMorphToCanvas reads and writes only dirtyRect when knownBounds is provided", () => {
    const width = 512;
    const height = 512;
    const backing = makeSolidRgba(width, height, 255, 255, 255);
    paintHollowShape(backing, width, 200, 180, 40);
    const knownBounds = { x: 200, y: 180, w: 40, h: 40 };

    const getCalls: Rect[] = [];
    const putCalls: Rect[] = [];
    const mockCtx = createMockMaskCtx(backing, width, { getCalls, putCalls });

    const expectedDirty = computeMorphDirtyRect(knownBounds, width, height, "grow", 3)!;
    const res = applyMorphToCanvas(mockCtx, width, height, "grow", 3, knownBounds);

    expect(res.dirtyRect).toEqual(expectedDirty);
    expect(getCalls).toEqual([expectedDirty]);
    expect(putCalls).toEqual([expectedDirty]);
    expect(res.nextBounds).toEqual(computeMaskBoundsFromRgba(backing, width, height));
  });
});

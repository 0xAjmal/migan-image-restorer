import { describe, expect, it } from "vitest";
import {
  clampCropRect,
  computeHandleHitRadius,
  createCropRectFromDrag,
  createInitialCropRect,
  cursorForCropTarget,
  findMatchingPreset,
  hitTestCrop,
  MIN_CROP_SIZE,
  MIN_HANDLE_HIT_SCREEN_PX,
  moveCropRect,
  nudgeCropRect,
  resizeCropRect,
  resolvePresetRatio,
  swapCropOrientation,
  updateCropDimension
} from "./cropGeometry";

describe("cropGeometry", () => {
  const sampleRect = { x: 200, y: 150, w: 400, h: 300 };

  describe("computeHandleHitRadius & hitTestCrop", () => {
    it("scales handle hit radius inversely with rendered canvas scale so targets stay >= 12 screen px wide", () => {
      for (const scale of [0.25, 0.5, 1, 2, 4]) {
        const radius = computeHandleHitRadius(scale, MIN_HANDLE_HIT_SCREEN_PX);
        const screenWidth = radius * 2 * scale;
        expect(screenWidth).toBeGreaterThanOrEqual(12);
      }
      expect(computeHandleHitRadius(0.5)).toBeGreaterThan(computeHandleHitRadius(1));
      expect(computeHandleHitRadius(4)).toBeLessThan(computeHandleHitRadius(1));
    });

    it("detects all 4 corners, 4 edges, interior, and exterior accurately", () => {
      // Scale = 1 -> hit radius is 7px
      expect(hitTestCrop({ x: 200, y: 150 }, sampleRect, 1)).toBe("nw");
      expect(hitTestCrop({ x: 600, y: 150 }, sampleRect, 1)).toBe("ne");
      expect(hitTestCrop({ x: 600, y: 450 }, sampleRect, 1)).toBe("se");
      expect(hitTestCrop({ x: 200, y: 450 }, sampleRect, 1)).toBe("sw");

      expect(hitTestCrop({ x: 400, y: 150 }, sampleRect, 1)).toBe("n");
      expect(hitTestCrop({ x: 400, y: 450 }, sampleRect, 1)).toBe("s");
      expect(hitTestCrop({ x: 200, y: 300 }, sampleRect, 1)).toBe("w");
      expect(hitTestCrop({ x: 600, y: 300 }, sampleRect, 1)).toBe("e");

      expect(hitTestCrop({ x: 400, y: 300 }, sampleRect, 1)).toBe("move");
      expect(hitTestCrop({ x: 50, y: 50 }, sampleRect, 1)).toBe("outside");
      expect(hitTestCrop({ x: 400, y: 300 }, null, 1)).toBe("outside");
    });

    it("maintains grab-ability when zoomed out (0.25x) and precision when zoomed in (4x)", () => {
      // At 0.25x scale, 6 screen px away = 24 image px away -> still hits nw handle
      expect(hitTestCrop({ x: 224, y: 174 }, sampleRect, 0.25)).toBe("nw");
      // At 4x scale, 24 image px away = 96 screen px away -> interior move, not corner
      expect(hitTestCrop({ x: 224, y: 174 }, sampleRect, 4)).toBe("move");
    });

    it("returns appropriate cursors for every hit target", () => {
      expect(cursorForCropTarget("nw")).toBe("nwse-resize");
      expect(cursorForCropTarget("se")).toBe("nwse-resize");
      expect(cursorForCropTarget("ne")).toBe("nesw-resize");
      expect(cursorForCropTarget("sw")).toBe("nesw-resize");
      expect(cursorForCropTarget("n")).toBe("ns-resize");
      expect(cursorForCropTarget("s")).toBe("ns-resize");
      expect(cursorForCropTarget("e")).toBe("ew-resize");
      expect(cursorForCropTarget("w")).toBe("ew-resize");
      expect(cursorForCropTarget("move", false)).toBe("move");
      expect(cursorForCropTarget("move", true)).toBe("grabbing");
      expect(cursorForCropTarget("outside")).toBe("crosshair");
    });
  });

  describe("freeform resizing & minimum size bounds", () => {
    it("resizes only the dragged edge without moving opposite edges", () => {
      const rightDragged = resizeCropRect(sampleRect, "e", { x: 520, y: 300 }, 1000, 800, null);
      expect(rightDragged).toEqual({ x: 200, y: 150, w: 320, h: 300 });

      const leftDragged = resizeCropRect(sampleRect, "w", { x: 250, y: 300 }, 1000, 800, null);
      expect(leftDragged).toEqual({ x: 250, y: 150, w: 350, h: 300 });

      const topDragged = resizeCropRect(sampleRect, "n", { x: 400, y: 200 }, 1000, 800, null);
      expect(topDragged).toEqual({ x: 200, y: 200, w: 400, h: 250 });

      const bottomDragged = resizeCropRect(sampleRect, "s", { x: 400, y: 600 }, 1000, 800, null);
      expect(bottomDragged).toEqual({ x: 200, y: 150, w: 400, h: 450 });
    });

    it("enforces minimum 16x16 size and image bounds on resize", () => {
      const tooSmall = resizeCropRect(sampleRect, "se", { x: 202, y: 152 }, 1000, 800, null);
      expect(tooSmall.w).toBe(MIN_CROP_SIZE);
      expect(tooSmall.h).toBe(MIN_CROP_SIZE);
      expect(tooSmall.x).toBe(200);
      expect(tooSmall.y).toBe(150);

      const pastRightBottom = resizeCropRect(sampleRect, "se", { x: 1400, y: 1200 }, 1000, 800, null);
      expect(pastRightBottom).toEqual({ x: 200, y: 150, w: 800, h: 650 });

      const pastTopLeft = resizeCropRect(sampleRect, "nw", { x: -100, y: -50 }, 1000, 800, null);
      expect(pastTopLeft).toEqual({ x: 0, y: 0, w: 600, h: 450 });
    });
  });

  describe("ratio-locked resizing", () => {
    it("preserves 4:5 ratio on corner drag and clamps to image bounds", () => {
      const start = { x: 448, y: 0, w: 1024, h: 1280 };
      const resized = resizeCropRect(start, "se", { x: 1248, y: 1000 }, 1920, 1280, 4 / 5);
      expect(resized.x).toBe(448);
      expect(resized.y).toBe(0);
      expect(resized.w / resized.h).toBeCloseTo(4 / 5, 2);
      expect(resized.x + resized.w).toBeLessThanOrEqual(1920);
      expect(resized.y + resized.h).toBeLessThanOrEqual(1280);
    });

    it("preserves 16:9 ratio when dragging corner toward image boundary", () => {
      const start = { x: 100, y: 100, w: 320, h: 180 };
      const resized = resizeCropRect(start, "se", { x: 2000, y: 2000 }, 1000, 600, 16 / 9);
      expect(resized.x).toBe(100);
      expect(resized.y).toBe(100);
      expect(resized.x + resized.w).toBeLessThanOrEqual(1000);
      expect(resized.y + resized.h).toBeLessThanOrEqual(600);
      expect(resized.w / resized.h).toBeCloseTo(16 / 9, 2);
    });

    it("preserves 1:1 ratio when dragging an edge handle", () => {
      const start = { x: 200, y: 200, w: 200, h: 200 };
      const resized = resizeCropRect(start, "e", { x: 500, y: 300 }, 1000, 800, 1);
      expect(resized.x).toBe(200);
      expect(resized.w).toBe(300);
      expect(resized.h).toBe(300);
      expect(resized.y).toBe(150);
    });

    it("never shrinks below 16px on either axis when ratio-locked", () => {
      const start = { x: 200, y: 200, w: 320, h: 180 };
      const tiny = resizeCropRect(start, "se", { x: 201, y: 201 }, 1000, 800, 16 / 9);
      expect(tiny.h).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
      expect(tiny.w).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
      expect(tiny.w / tiny.h).toBeCloseTo(16 / 9, 1);
    });
  });

  describe("interior move, nudge, and clamping", () => {
    it("moves the crop box without changing width or height and clamps to image bounds", () => {
      const moved = moveCropRect(sampleRect, 50, -30, 1000, 800);
      expect(moved).toEqual({ x: 250, y: 120, w: 400, h: 300 });

      const clampedRightBottom = moveCropRect(sampleRect, 900, 900, 1000, 800);
      expect(clampedRightBottom).toEqual({ x: 600, y: 500, w: 400, h: 300 });

      const clampedTopLeft = moveCropRect(sampleRect, -500, -500, 1000, 800);
      expect(clampedTopLeft).toEqual({ x: 0, y: 0, w: 400, h: 300 });
    });

    it("nudges by 1px and 10px while respecting image edges", () => {
      expect(nudgeCropRect({ x: 0, y: 10, w: 100, h: 100 }, -1, 0, 500, 500)).toEqual({
        x: 0,
        y: 10,
        w: 100,
        h: 100
      });
      expect(nudgeCropRect({ x: 10, y: 10, w: 100, h: 100 }, 10, 10, 500, 500)).toEqual({
        x: 20,
        y: 20,
        w: 100,
        h: 100
      });
    });

    it("clamps arbitrary rects cleanly", () => {
      expect(clampCropRect({ x: -10, y: -10, w: 5, h: 5 }, 500, 400)).toEqual({
        x: 0,
        y: 0,
        w: 16,
        h: 16
      });
    });
  });

  describe("presets, drag-create, swap, and numeric W/H edits", () => {
    it("creates a full-image rect for Free and centered proportional rects for locked presets", () => {
      expect(createInitialCropRect(1920, 1280, null)).toEqual({ x: 0, y: 0, w: 1920, h: 1280 });

      const fourByFive = createInitialCropRect(1920, 1280, resolvePresetRatio("4:5", 1920, 1280));
      expect(fourByFive).toEqual({ x: 448, y: 0, w: 1024, h: 1280 });

      const square = createInitialCropRect(1920, 1280, resolvePresetRatio("1:1", 1920, 1280));
      expect(square).toEqual({ x: 320, y: 0, w: 1280, h: 1280 });

      const sixteenNine = createInitialCropRect(1920, 1280, resolvePresetRatio("16:9", 1920, 1280));
      expect(sixteenNine).toEqual({ x: 0, y: 100, w: 1920, h: 1080 });
    });

    it("creates ratio-constrained crop rects when dragging outside", () => {
      const rect = createCropRectFromDrag({ x: 100, y: 100 }, { x: 300, y: 200 }, 1000, 800, 1);
      expect(rect.x).toBe(100);
      expect(rect.y).toBe(100);
      expect(rect.w).toBe(200);
      expect(rect.h).toBe(200);
    });

    it("swaps orientation and inverts locked ratio", () => {
      const start = { x: 448, y: 0, w: 1024, h: 1280 };
      const swapped = swapCropOrientation(start, 1920, 1280, 4 / 5);
      expect(swapped.ratio).toBeCloseTo(5 / 4, 4);
      expect(swapped.rect.w).toBe(1280);
      expect(swapped.rect.h).toBe(1024);
      expect(swapped.rect.x).toBeGreaterThanOrEqual(0);
      expect(swapped.rect.y).toBeGreaterThanOrEqual(0);
      expect(swapped.rect.x + swapped.rect.w).toBeLessThanOrEqual(1920);
      expect(swapped.rect.y + swapped.rect.h).toBeLessThanOrEqual(1280);

      expect(findMatchingPreset(9 / 16, 1920, 1280)).toBe("9:16");
      expect(findMatchingPreset(16 / 9, 1920, 1280)).toBe("16:9");
    });

    it("updates numeric width/height without moving opposite edge and respects ratio lock", () => {
      const freeUpdated = updateCropDimension(sampleRect, "w", 350, 1000, 800, null);
      expect(freeUpdated).toEqual({ x: 200, y: 150, w: 350, h: 300 });

      const lockedUpdated = updateCropDimension({ x: 100, y: 100, w: 400, h: 500 }, "w", 320, 1000, 800, 4 / 5);
      expect(lockedUpdated).toEqual({ x: 100, y: 100, w: 320, h: 400 });
    });
  });
});

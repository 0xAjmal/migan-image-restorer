import { describe, expect, it } from "vitest";
import {
  computeBrushRingDiameter,
  computeOutpaintDelta,
  createCropRectFromDrag,
  fitCropRectToAspect,
  getAspectRatio,
  hitTestCropHandle,
  resizeCropRect,
  stepBrushSize
} from "./canvasInteraction";

describe("canvasInteraction helpers", () => {
  const bounds = { width: 1000, height: 800 };

  describe("hitTestCropHandle", () => {
    const rect = { x: 100, y: 100, w: 400, h: 300 };

    it("detects all four corners with priority over edges", () => {
      expect(hitTestCropHandle({ x: 100, y: 100 }, rect, 12)).toBe("nw");
      expect(hitTestCropHandle({ x: 500, y: 100 }, rect, 12)).toBe("ne");
      expect(hitTestCropHandle({ x: 500, y: 400 }, rect, 12)).toBe("se");
      expect(hitTestCropHandle({ x: 100, y: 400 }, rect, 12)).toBe("sw");
    });

    it("detects all four edge midpoints", () => {
      expect(hitTestCropHandle({ x: 300, y: 100 }, rect, 12)).toBe("n");
      expect(hitTestCropHandle({ x: 300, y: 400 }, rect, 12)).toBe("s");
      expect(hitTestCropHandle({ x: 100, y: 250 }, rect, 12)).toBe("w");
      expect(hitTestCropHandle({ x: 500, y: 250 }, rect, 12)).toBe("e");
    });

    it("detects interior move region and outside misses", () => {
      expect(hitTestCropHandle({ x: 250, y: 250 }, rect, 12)).toBe("move");
      expect(hitTestCropHandle({ x: 20, y: 20 }, rect, 12)).toBeNull();
    });
  });

  describe("createCropRectFromDrag", () => {
    it("creates a free-aspect rect regardless of drag direction", () => {
      const r = createCropRectFromDrag({ x: 300, y: 300 }, { x: 100, y: 150 }, bounds, null);
      expect(r).toEqual({ x: 100, y: 150, w: 200, h: 150 });
    });

    it("locks to 16:9 aspect ratio and clamps inside bounds", () => {
      const ratio = getAspectRatio("16:9")!;
      const r = createCropRectFromDrag({ x: 200, y: 200 }, { x: 520, y: 350 }, bounds, ratio);
      expect(r.x).toBe(200);
      expect(r.y).toBe(200);
      expect(Math.abs(r.w / r.h - ratio)).toBeLessThan(0.02);
      expect(r.x + r.w).toBeLessThanOrEqual(bounds.width);
      expect(r.y + r.h).toBeLessThanOrEqual(bounds.height);
    });
  });

  describe("resizeCropRect", () => {
    const initial = { x: 200, y: 200, w: 320, h: 180 };

    it("moves interior while clamping to image bounds", () => {
      expect(resizeCropRect(initial, "move", { x: 50, y: -30 }, bounds, null)).toEqual({
        x: 250,
        y: 170,
        w: 320,
        h: 180
      });
      expect(resizeCropRect(initial, "move", { x: 900, y: 900 }, bounds, null)).toEqual({
        x: 680,
        y: 620,
        w: 320,
        h: 180
      });
    });

    it("resizes freely from corners and edges with minimum size enforcement", () => {
      expect(resizeCropRect(initial, "se", { x: 80, y: 40 }, bounds, null)).toEqual({
        x: 200,
        y: 200,
        w: 400,
        h: 220
      });
      const shrunk = resizeCropRect(initial, "nw", { x: 500, y: 500 }, bounds, null);
      expect(shrunk.w).toBe(16);
      expect(shrunk.h).toBe(16);
      expect(shrunk.x + shrunk.w).toBe(initial.x + initial.w);
      expect(shrunk.y + shrunk.h).toBe(initial.y + initial.h);
    });

    it("preserves 16:9 aspect ratio on corner and edge handle drags", () => {
      const ratio = 16 / 9;
      const se = resizeCropRect(initial, "se", { x: 160, y: 20 }, bounds, ratio);
      expect(Math.abs(se.w / se.h - ratio)).toBeLessThan(0.02);
      expect(se.x).toBe(initial.x);
      expect(se.y).toBe(initial.y);

      const nw = resizeCropRect(initial, "nw", { x: -80, y: -20 }, bounds, ratio);
      expect(Math.abs(nw.w / nw.h - ratio)).toBeLessThan(0.02);
      expect(nw.x + nw.w).toBe(initial.x + initial.w);
      expect(nw.y + nw.h).toBe(initial.y + initial.h);

      const east = resizeCropRect(initial, "e", { x: 160, y: 0 }, bounds, ratio);
      expect(Math.abs(east.w / east.h - ratio)).toBeLessThan(0.02);
      expect(east.x).toBe(initial.x);

      const south = resizeCropRect(initial, "s", { x: 0, y: 90 }, bounds, ratio);
      expect(Math.abs(south.w / south.h - ratio)).toBeLessThan(0.02);
      expect(south.y).toBe(initial.y);
    });
  });

  describe("fitCropRectToAspect", () => {
    it("fits an existing crop rect to 1:1 while preserving center inside bounds", () => {
      const fitted = fitCropRectToAspect({ x: 200, y: 100, w: 400, h: 200 }, 1, bounds);
      expect(fitted.w).toBe(200);
      expect(fitted.h).toBe(200);
      expect(fitted.x).toBe(300);
      expect(fitted.y).toBe(100);
    });
  });

  describe("computeOutpaintDelta", () => {
    const empty = { left: 0, right: 0, top: 0, bottom: 0 };

    it("expands outward for all four edges and clamps negative values to 0", () => {
      expect(computeOutpaintDelta("right", 0, 120, 1000, 800, empty, 64_000_000)).toBe(120);
      expect(computeOutpaintDelta("left", 0, -120, 1000, 800, empty, 64_000_000)).toBe(120);
      expect(computeOutpaintDelta("bottom", 40, 60, 1000, 800, empty, 64_000_000)).toBe(100);
      expect(computeOutpaintDelta("top", 40, -60, 1000, 800, empty, 64_000_000)).toBe(100);
      expect(computeOutpaintDelta("right", 20, -100, 1000, 800, empty, 64_000_000)).toBe(0);
    });

    it("enforces MAX_SOURCE_PIXELS limit", () => {
      // 8000 x 8000 = 64_000_000; with height 8000 and srcWidth 7900, max right border is 100
      expect(computeOutpaintDelta("right", 0, 500, 7900, 8000, empty, 64_000_000)).toBe(100);
    });
  });

  describe("stepBrushSize and computeBrushRingDiameter", () => {
    it("steps brush size within [4, 160]", () => {
      expect(stepBrushSize(32, 1)).toBe(40);
      expect(stepBrushSize(32, -1)).toBe(24);
      expect(stepBrushSize(4, -1)).toBe(4);
      expect(stepBrushSize(160, 1)).toBe(160);
    });

    it("scales brush ring diameter accurately across 50%, 100%, and 300% zoom", () => {
      // Intrinsic 1000px canvas, base rendered width 500px -> ratio 0.5 at 100% zoom
      expect(computeBrushRingDiameter(40, 250, 1000)).toBeCloseTo(10, 4); // 50% zoom
      expect(computeBrushRingDiameter(40, 500, 1000)).toBeCloseTo(20, 4); // 100% zoom
      expect(computeBrushRingDiameter(40, 1500, 1000)).toBeCloseTo(60, 4); // 300% zoom
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  applyBlackoutRgba,
  applyBlockAveragedPixelateRgba,
  applyRedactionsToRgba,
  applyRegionClippedBlurRgba,
  buildRedactionMask,
  compositeAnnotateAndRedactOnCanvas,
  computeBrushBounds,
  computeRedactionRegionBounds,
  constrainSquarePoint,
  DEFAULT_BLACKOUT_RGB,
  faceToRedactionRegion,
  getToggleBadgeCenter,
  hitTestAnnotation,
  hitTestRedaction,
  mergeRedactionBounds,
  MIN_SHAPE_SIZE,
  moveAnnotation,
  moveRedaction,
  normalizeBox,
  resizeAnnotation,
  resizeRedaction,
  scaleRedactionRegionsForProxy,
  scaleRedactStrengthForProxy,
  snapAnglePoint,
  type AnnotationItem,
  type RedactionRegion
} from "./annotateRedact";
import type { DetectedFace } from "./faceRestore";

function makeCheckerRgba(width: number, height: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const hi = ((x + y) & 1) === 0;
      data[idx] = hi ? 240 : 20;
      data[idx + 1] = hi ? 180 : 40;
      data[idx + 2] = hi ? 120 : 60;
      data[idx + 3] = 255;
    }
  }
  return data;
}

describe("annotateRedact geometry helpers", () => {
  it("normalizes and clamps bounding boxes", () => {
    expect(normalizeBox({ x: 50, y: 80 }, { x: 10, y: 20 }, 100, 100)).toEqual({
      x: 10,
      y: 20,
      w: 40,
      h: 60
    });
    expect(normalizeBox({ x: -10, y: -5 }, { x: 150, y: 120 }, 100, 100)).toEqual({
      x: 0,
      y: 0,
      w: 100,
      h: 100
    });
  });

  it("hit-tests, moves, and resizes annotations cleanly", () => {
    const rectItem: AnnotationItem = {
      id: "a1",
      kind: "rect",
      x1: 20,
      y1: 30,
      x2: 120,
      y2: 90,
      strokeColor: "#70dfb9",
      fillColor: "#70dfb9",
      fillEnabled: false,
      strokeWidth: 4,
      opacity: 100
    };
    const arrowItem: AnnotationItem = {
      id: "a2",
      kind: "arrow",
      x1: 10,
      y1: 10,
      x2: 80,
      y2: 10,
      strokeColor: "#ff5965",
      fillColor: "#ff5965",
      fillEnabled: false,
      strokeWidth: 4,
      opacity: 100
    };

    expect(hitTestAnnotation({ x: 120, y: 90 }, [rectItem], 1, "a1")).toEqual({
      id: "a1",
      handle: "se"
    });
    expect(hitTestAnnotation({ x: 60, y: 60 }, [rectItem], 1, null)).toEqual({
      id: "a1",
      handle: "move"
    });
    expect(hitTestAnnotation({ x: 80, y: 10 }, [arrowItem], 1, "a2")).toEqual({
      id: "a2",
      handle: "end"
    });

    const moved = moveAnnotation(rectItem, 100, 50, 180, 160);
    expect(moved.x1).toBe(80);
    expect(moved.x2).toBe(180);
    expect(moved.y1).toBe(80);
    expect(moved.y2).toBe(140);

    const resized = resizeAnnotation(rectItem, "se", { x: 150, y: 110 }, 200, 200);
    expect(resized.x2).toBe(150);
    expect(resized.y2).toBe(110);
  });

  it("hit-tests redaction toggle badges before body or handles and clamps move/resize", () => {
    const region: RedactionRegion = {
      id: "face-1",
      kind: "box",
      rect: { x: 40, y: 40, w: 60, h: 80 },
      active: true,
      source: "face"
    };
    const badge = getToggleBadgeCenter(region.rect);
    expect(hitTestRedaction(badge, [region], 1, "face-1")).toEqual({
      id: "face-1",
      handle: "toggle"
    });
    expect(hitTestRedaction({ x: 100, y: 120 }, [region], 1, "face-1")).toEqual({
      id: "face-1",
      handle: "se"
    });
    expect(hitTestRedaction({ x: 70, y: 80 }, [region], 1, null)).toEqual({
      id: "face-1",
      handle: "move"
    });

    const moved = moveRedaction(region, 200, -100, 160, 160);
    expect(moved.rect).toEqual({ x: 100, y: 0, w: 60, h: 80 });

    const resized = resizeRedaction(region, "nw", { x: 20, y: 10 }, 160, 160);
    expect(resized.rect).toEqual({ x: 20, y: 10, w: 80, h: 110 });
  });

  it("converts a YuNet DetectedFace into a padded, clamped active RedactionRegion", () => {
    const face: DetectedFace = {
      x1: 100,
      y1: 50,
      x2: 200,
      y2: 150,
      score: 0.96,
      landmarks: [
        { x: 130, y: 80 },
        { x: 170, y: 80 },
        { x: 150, y: 105 },
        { x: 135, y: 130 },
        { x: 165, y: 130 }
      ]
    };
    const region = faceToRedactionRegion(face, 0, 300, 300);
    expect(region.id).toBe("face-1");
    expect(region.active).toBe(true);
    expect(region.source).toBe("face");
    expect(region.rect.x).toBe(92);
    expect(region.rect.y).toBe(42);
    expect(region.rect.w).toBe(116);
    expect(region.rect.h).toBe(116);
  });

  it("snaps lines and arrows to 15-degree increments and clamps along the ray at canvas edges", () => {
    const anchor = { x: 100, y: 100 };

    // Near horizontal (0°) -> exact y === anchor.y
    const horiz = snapAnglePoint(anchor, { x: 180, y: 106 }, 300, 300);
    expect(horiz.y).toBe(100);
    expect(horiz.x).toBeGreaterThan(179);

    // Near 45° -> exact 45° diagonal
    const diag = snapAnglePoint(anchor, { x: 170, y: 162 }, 300, 300);
    expect(diag.x - anchor.x).toBeCloseTo(diag.y - anchor.y, 6);

    // Near 15° -> snapped to 15°
    const deg15 = snapAnglePoint(anchor, { x: 200, y: 130 }, 300, 300);
    const angleDeg = (Math.atan2(deg15.y - anchor.y, deg15.x - anchor.x) * 180) / Math.PI;
    expect(angleDeg).toBeCloseTo(15, 6);

    // Negative / third quadrant (-135°)
    const negDiag = snapAnglePoint(anchor, { x: 40, y: 46 }, 300, 300);
    const negAngle = (Math.atan2(negDiag.y - anchor.y, negDiag.x - anchor.x) * 180) / Math.PI;
    expect(negAngle).toBeCloseTo(-135, 6);

    // Canvas-edge ray clamping preserves the snapped 45° angle instead of bending
    const clamped = snapAnglePoint({ x: 80, y: 50 }, { x: 180, y: 150 }, 100, 200);
    expect(clamped.x).toBeCloseTo(100, 6);
    expect(clamped.y).toBeCloseTo(70, 6);

    // Zero-length drag returns anchor cleanly with no NaN
    const zero = snapAnglePoint(anchor, { x: 100, y: 100 }, 300, 300);
    expect(zero).toEqual(anchor);
    expect(Number.isNaN(zero.x)).toBe(false);
    expect(Number.isNaN(zero.y)).toBe(false);
  });

  it("constrains square creation across all four quadrants and preserves 1:1 ratio at canvas edges", () => {
    const anchor = { x: 100, y: 100 };

    // SE quadrant
    expect(constrainSquarePoint(anchor, { x: 160, y: 130 }, 300, 300)).toEqual({ x: 160, y: 160 });
    // SW quadrant
    expect(constrainSquarePoint(anchor, { x: 40, y: 120 }, 300, 300)).toEqual({ x: 40, y: 160 });
    // NE quadrant
    expect(constrainSquarePoint(anchor, { x: 130, y: 30 }, 300, 300)).toEqual({ x: 170, y: 30 });
    // NW quadrant
    expect(constrainSquarePoint(anchor, { x: 50, y: 80 }, 300, 300)).toEqual({ x: 50, y: 50 });

    // Canvas-edge clamping: availX = 20, availY = 50 -> clamps both sides to 20 (1:1)
    const edgePt = constrainSquarePoint({ x: 80, y: 50 }, { x: 150, y: 150 }, 100, 100);
    expect(edgePt).toEqual({ x: 100, y: 70 });

    // normalizeBox with constrain=true matches 1:1 in all quadrants and at canvas edges
    expect(normalizeBox({ x: 80, y: 50 }, { x: 150, y: 150 }, 100, 100, true)).toEqual({
      x: 80,
      y: 50,
      w: 20,
      h: 20
    });
    expect(normalizeBox({ x: 80, y: 50 }, { x: 10, y: -20 }, 100, 100, true)).toEqual({
      x: 30,
      y: 0,
      w: 50,
      h: 50
    });

    // Zero-length drag produces 0x0 without NaN
    expect(normalizeBox({ x: 50, y: 50 }, { x: 50, y: 50 }, 100, 100, true)).toEqual({
      x: 50,
      y: 50,
      w: 0,
      h: 0
    });

    // Default unconstrained behavior remains unchanged
    expect(normalizeBox({ x: 20, y: 30 }, { x: 80, y: 60 }, 100, 100)).toEqual({
      x: 20,
      y: 30,
      w: 60,
      h: 30
    });
  });

  it("applies Shift constraints during annotation endpoint and corner resizes with edge and minimum-size clamping", () => {
    const arrowItem: AnnotationItem = {
      id: "a-arrow",
      kind: "arrow",
      x1: 50,
      y1: 50,
      x2: 150,
      y2: 50,
      strokeColor: "#ff5965",
      fillColor: "#ff5965",
      fillEnabled: false,
      strokeWidth: 4,
      opacity: 100
    };

    // Constrained end handle snaps to 45° relative to start (50, 50)
    const snappedEnd = resizeAnnotation(arrowItem, "end", { x: 130, y: 122 }, 200, 200, true);
    expect(snappedEnd.x2 - snappedEnd.x1).toBeCloseTo(snappedEnd.y2 - snappedEnd.y1, 6);

    // Constrained start handle snaps to 90° (vertical) relative to end (150, 50)
    const snappedStart = resizeAnnotation(arrowItem, "start", { x: 154, y: 130 }, 200, 200, true);
    expect(snappedStart.x1).toBeCloseTo(150, 6);
    expect(snappedStart.y1).toBeGreaterThan(129);

    // Unconstrained endpoint resize remains raw
    const freeEnd = resizeAnnotation(arrowItem, "end", { x: 130, y: 122 }, 200, 200);
    expect(freeEnd.x2).toBe(130);
    expect(freeEnd.y2).toBe(122);

    const rectItem: AnnotationItem = {
      id: "a-rect",
      kind: "rect",
      x1: 40,
      y1: 40,
      x2: 100,
      y2: 80,
      strokeColor: "#70dfb9",
      fillColor: "#70dfb9",
      fillEnabled: false,
      strokeWidth: 4,
      opacity: 100
    };

    // Constrained SE resize locks 1:1 from NW anchor (40, 40)
    const seSq = resizeAnnotation(rectItem, "se", { x: 140, y: 90 }, 200, 200, true);
    expect({ x1: seSq.x1, y1: seSq.y1, x2: seSq.x2, y2: seSq.y2 }).toEqual({
      x1: 40,
      y1: 40,
      x2: 140,
      y2: 140
    });

    // Constrained NW resize hitting top edge clamps to 1:1 (maxSide = min(100, 80) = 80)
    const nwEdge = resizeAnnotation(rectItem, "nw", { x: 0, y: -50 }, 200, 200, true);
    expect(nwEdge.x2 - nwEdge.x1).toBe(80);
    expect(nwEdge.y2 - nwEdge.y1).toBe(80);
    expect(nwEdge.x1).toBe(20);
    expect(nwEdge.y1).toBe(0);

    // Constrained NE and SW resizes
    const neSq = resizeAnnotation(rectItem, "ne", { x: 90, y: 20 }, 200, 200, true);
    expect(neSq.x2 - neSq.x1).toBe(60);
    expect(neSq.y2 - neSq.y1).toBe(60);
    expect(neSq.x1).toBe(40);
    expect(neSq.y2).toBe(80);

    const swSq = resizeAnnotation(rectItem, "sw", { x: 20, y: 110 }, 200, 200, true);
    expect(swSq.x2 - swSq.x1).toBe(80);
    expect(swSq.y2 - swSq.y1).toBe(80);
    expect(swSq.x2).toBe(100);
    expect(swSq.y1).toBe(40);

    // Resize below MIN_SHAPE_SIZE preserves minimum 1:1 size
    const minSq = resizeAnnotation(rectItem, "se", { x: 10, y: 10 }, 200, 200, true);
    expect(minSq.x2 - minSq.x1).toBe(MIN_SHAPE_SIZE);
    expect(minSq.y2 - minSq.y1).toBe(MIN_SHAPE_SIZE);
  });

  it("applies Shift 1:1 constraints during redaction box and ellipse resizes without affecting brush or unconstrained mode", () => {
    const boxRegion: RedactionRegion = {
      id: "r-box",
      kind: "box",
      rect: { x: 40, y: 40, w: 60, h: 80 },
      active: true,
      source: "manual"
    };

    // Constrained NW resize hitting left edge clamps to 1:1 (maxSide = min(100, 120) = 100)
    const nwEdge = resizeRedaction(boxRegion, "nw", { x: -20, y: 10 }, 160, 160, true);
    expect(nwEdge.rect).toEqual({ x: 0, y: 20, w: 100, h: 100 });

    // Constrained SE resize locks 1:1 from NW anchor (40, 40)
    const seSq = resizeRedaction(boxRegion, "se", { x: 130, y: 90 }, 160, 160, true);
    expect(seSq.rect).toEqual({ x: 40, y: 40, w: 90, h: 90 });

    // Constrained ellipse SW resize below MIN_SHAPE_SIZE preserves MIN_SHAPE_SIZE
    const ellipseRegion: RedactionRegion = {
      id: "r-ellipse",
      kind: "ellipse",
      rect: { x: 40, y: 40, w: 60, h: 60 },
      active: true,
      source: "manual"
    };
    const minEllipse = resizeRedaction(ellipseRegion, "sw", { x: 150, y: 10 }, 160, 160, true);
    expect(minEllipse.rect).toEqual({
      x: 100 - MIN_SHAPE_SIZE,
      y: 40,
      w: MIN_SHAPE_SIZE,
      h: MIN_SHAPE_SIZE
    });

    // Unconstrained resize remains unchanged
    const freeNw = resizeRedaction(boxRegion, "nw", { x: 20, y: 10 }, 160, 160);
    expect(freeNw.rect).toEqual({ x: 20, y: 10, w: 80, h: 110 });

    // Brush redaction remains a no-op
    const brushRegion: RedactionRegion = {
      id: "r-brush",
      kind: "brush",
      rect: { x: 10, y: 10, w: 20, h: 20 },
      points: [{ x: 20, y: 20 }],
      brushSize: 12,
      active: true,
      source: "manual"
    };
    expect(resizeRedaction(brushRegion, "se", { x: 80, y: 80 }, 160, 160, true)).toBe(brushRegion);
  });
});

describe("annotateRedact pixel-level redaction", () => {
  it("computes true block-averaged pixelation strictly inside active regions", () => {
    const w = 16;
    const h = 16;
    const src = makeCheckerRgba(w, h);
    const region: RedactionRegion = {
      id: "r1",
      kind: "box",
      rect: { x: 4, y: 4, w: 8, h: 8 },
      active: true,
      source: "manual"
    };
    const mask = buildRedactionMask(w, h, [region]);
    const out = applyBlockAveragedPixelateRgba(src, w, h, 4, mask);

    // Every pixel inside the 4..11 x 4..11 box is a 4x4 block containing 8 hi + 8 lo pixels:
    // average R = (240+20)/2 = 130, G = (180+40)/2 = 110, B = (120+60)/2 = 90
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const inside = x >= 4 && x < 12 && y >= 4 && y < 12;
        if (inside) {
          expect(out[idx]).toBe(130);
          expect(out[idx + 1]).toBe(110);
          expect(out[idx + 2]).toBe(90);
          expect(out[idx + 3]).toBe(255);
        } else {
          expect(out[idx]).toBe(src[idx]);
          expect(out[idx + 1]).toBe(src[idx + 1]);
          expect(out[idx + 2]).toBe(src[idx + 2]);
          expect(out[idx + 3]).toBe(src[idx + 3]);
        }
      }
    }
  });

  it("applies region-clipped blur without altering a single pixel outside the region", () => {
    const w = 32;
    const h = 32;
    const src = makeCheckerRgba(w, h);
    const region: RedactionRegion = {
      id: "r-blur",
      kind: "box",
      rect: { x: 8, y: 8, w: 16, h: 16 },
      active: true,
      source: "manual"
    };
    const mask = buildRedactionMask(w, h, [region]);
    const out = applyRegionClippedBlurRgba(src, w, h, 6, mask);

    let interiorModified = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const inside = x >= 8 && x < 24 && y >= 8 && y < 24;
        if (!inside) {
          expect(out[idx]).toBe(src[idx]);
          expect(out[idx + 1]).toBe(src[idx + 1]);
          expect(out[idx + 2]).toBe(src[idx + 2]);
          expect(out[idx + 3]).toBe(src[idx + 3]);
        } else {
          // Checkerboard extremes (240 / 20) should converge strongly toward the mean (~130)
          if (Math.abs(out[idx] - src[idx]) > 40) interiorModified++;
        }
      }
    }
    expect(interiorModified).toBeGreaterThan(200);
  });

  it("applies solid blackout strictly inside ellipse and brush regions and skips inactive regions", () => {
    const w = 32;
    const h = 32;
    const src = makeCheckerRgba(w, h);
    const regions: RedactionRegion[] = [
      {
        id: "ellipse-1",
        kind: "ellipse",
        rect: { x: 4, y: 4, w: 12, h: 12 },
        active: true,
        source: "manual"
      },
      {
        id: "inactive-box",
        kind: "box",
        rect: { x: 20, y: 20, w: 10, h: 10 },
        active: false,
        source: "face"
      },
      {
        id: "brush-1",
        kind: "brush",
        rect: computeBrushBounds([{ x: 24, y: 8 }, { x: 28, y: 8 }], 6, w, h),
        points: [{ x: 24, y: 8 }, { x: 28, y: 8 }],
        brushSize: 6,
        active: true,
        source: "manual"
      }
    ];
    const out = applyRedactionsToRgba(src, w, h, regions, "blackout", 18);

    // Center of ellipse (10, 10) must be blacked out
    const ellipseCenterIdx = (10 * w + 10) * 4;
    expect([out[ellipseCenterIdx], out[ellipseCenterIdx + 1], out[ellipseCenterIdx + 2]]).toEqual([
      DEFAULT_BLACKOUT_RGB[0],
      DEFAULT_BLACKOUT_RGB[1],
      DEFAULT_BLACKOUT_RGB[2]
    ]);

    // Corner of ellipse bounding box (4, 4) lies outside the inscribed ellipse -> untouched
    const ellipseCornerIdx = (4 * w + 4) * 4;
    expect(out[ellipseCornerIdx]).toBe(src[ellipseCornerIdx]);

    // Brush stroke center (26, 8) must be blacked out
    const brushIdx = (8 * w + 26) * 4;
    expect(out[brushIdx]).toBe(DEFAULT_BLACKOUT_RGB[0]);

    // Inactive face region (25, 25) must remain completely untouched
    const inactiveIdx = (25 * w + 25) * 4;
    expect(out[inactiveIdx]).toBe(src[inactiveIdx]);
    expect(out[inactiveIdx + 1]).toBe(src[inactiveIdx + 1]);
    expect(out[inactiveIdx + 2]).toBe(src[inactiveIdx + 2]);
  });

  it("applyBlackoutRgba respects custom RGB fill", () => {
    const src = new Uint8ClampedArray([200, 100, 50, 255, 200, 100, 50, 255]);
    const mask = new Uint8Array([255, 0]);
    const out = applyBlackoutRgba(src, 2, 1, mask, [0, 0, 0]);
    expect(Array.from(out)).toEqual([0, 0, 0, 255, 200, 100, 50, 255]);
  });

  it("compositeAnnotateAndRedactOnCanvas composites active redactions and annotations without mutating source", () => {
    const w = 16;
    const h = 16;
    const srcPixels = new Uint8ClampedArray(w * h * 4);
    srcPixels.fill(200);

    const makeMockCanvas = (initialPixels?: Uint8ClampedArray) => {
      let pixels = initialPixels ? new Uint8ClampedArray(initialPixels) : new Uint8ClampedArray(w * h * 4);
      const calls: string[] = [];
      const ctx = {
        save: () => calls.push("save"),
        restore: () => calls.push("restore"),
        beginPath: () => calls.push("beginPath"),
        closePath: () => calls.push("closePath"),
        moveTo: () => calls.push("moveTo"),
        lineTo: () => calls.push("lineTo"),
        rect: () => calls.push("rect"),
        strokeRect: () => calls.push("strokeRect"),
        fillRect: () => calls.push("fillRect"),
        stroke: () => calls.push("stroke"),
        fill: () => calls.push("fill"),
        setLineDash: () => calls.push("setLineDash"),
        drawImage: () => calls.push("drawImage"),
        getImageData: () => ({ data: new Uint8ClampedArray(pixels), width: w, height: h }),
        putImageData: (imgData: { data: Uint8ClampedArray }) => {
          calls.push("putImageData");
          pixels = new Uint8ClampedArray(imgData.data);
        }
      };
      return {
        width: w,
        height: h,
        calls,
        getPixels: () => pixels,
        getContext: () => ctx
      };
    };

    const origDocument = globalThis.document;
    const origImageData = globalThis.ImageData;
    const createdCanvases: Array<ReturnType<typeof makeMockCanvas>> = [];

    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => {
        const c = makeMockCanvas();
        createdCanvases.push(c);
        return c;
      }
    };
    (globalThis as unknown as { ImageData: unknown }).ImageData = class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    };

    try {
      const source = makeMockCanvas(srcPixels);
      // No active redactions or annotations -> returns source unchanged
      const passthrough = compositeAnnotateAndRedactOnCanvas(
        source as unknown as HTMLCanvasElement,
        {
          redactRegions: [
            { id: "r0", kind: "box", rect: { x: 0, y: 0, w: 8, h: 8 }, active: false, source: "face" }
          ],
          redactStyle: "blackout",
          redactStrength: 16,
          annotateItems: []
        }
      );
      expect(passthrough).toBe(source);
      expect(createdCanvases).toHaveLength(0);

      // Active redaction + annotation -> creates new canvas, applies redaction then renders annotation
      const out = compositeAnnotateAndRedactOnCanvas(
        source as unknown as HTMLCanvasElement,
        {
          redactRegions: [
            { id: "r1", kind: "box", rect: { x: 2, y: 2, w: 6, h: 6 }, active: true, source: "manual" }
          ],
          redactStyle: "blackout",
          redactStrength: 16,
          annotateItems: [
            {
              id: "a1",
              kind: "rect",
              x1: 8,
              y1: 8,
              x2: 14,
              y2: 14,
              strokeColor: "#ff0000",
              fillColor: "#ff0000",
              fillEnabled: false,
              strokeWidth: 2,
              opacity: 100
            }
          ]
        }
      );
      expect(out).not.toBe(source);
      expect(createdCanvases).toHaveLength(1);
      const outMock = createdCanvases[0];
      expect(outMock.calls).toContain("putImageData");
      expect(outMock.calls).toContain("strokeRect");
      // Pixel inside redacted box (4, 4) is blacked out
      const redactedIdx = (4 * w + 4) * 4;
      expect(outMock.getPixels()[redactedIdx]).toBe(DEFAULT_BLACKOUT_RGB[0]);
      // Pixel outside redacted box (0, 0) remains original
      expect(outMock.getPixels()[0]).toBe(200);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDocument;
      (globalThis as unknown as { ImageData: unknown }).ImageData = origImageData;
    }
  });

  it("extracts per-region bounds for active box, ellipse, and brush regions and merges overlapping/padded clusters", () => {
    const regions: RedactionRegion[] = [
      { id: "b1", kind: "box", rect: { x: 10, y: 20, w: 30, h: 40 }, active: true, source: "manual" },
      { id: "inactive", kind: "box", rect: { x: 100, y: 100, w: 50, h: 50 }, active: false, source: "face" },
      { id: "e1", kind: "ellipse", rect: { x: 35, y: 40, w: 25, h: 30 }, active: true, source: "manual" },
      {
        id: "br1",
        kind: "brush",
        rect: { x: 0, y: 0, w: 0, h: 0 },
        points: [{ x: 200, y: 210 }, { x: 220, y: 210 }],
        brushSize: 10,
        active: true,
        source: "manual"
      }
    ];
    const bounds = computeRedactionRegionBounds(regions, 300, 300);
    expect(bounds).toEqual([
      { x: 10, y: 20, w: 30, h: 40 },
      { x: 35, y: 40, w: 25, h: 30 },
      { x: 195, y: 205, w: 30, h: 10 }
    ]);

    // b1 and e1 overlap directly; br1 stays disjoint
    const mergedDirect = mergeRedactionBounds(bounds, 300, 300, 0);
    expect(mergedDirect).toEqual([
      { x: 10, y: 20, w: 50, h: 50 },
      { x: 195, y: 205, w: 30, h: 10 }
    ]);

    // Transitive merge with blur padding: A and C don't overlap each other, but B bridges them
    const chain = [
      { x: 10, y: 10, w: 20, h: 20 },
      { x: 45, y: 10, w: 20, h: 20 },
      { x: 80, y: 10, w: 20, h: 20 }
    ];
    expect(mergeRedactionBounds(chain, 200, 200, 10)).toEqual([
      { x: 10, y: 10, w: 90, h: 20 }
    ]);
  });

  it("produces bit-for-bit identical output for overlapping and disjoint regions across blur, pixelate, and blackout", () => {
    const w = 160;
    const h = 120;
    const src = makeCheckerRgba(w, h);
    const overlappingRegions: RedactionRegion[] = [
      { id: "r1", kind: "box", rect: { x: 20, y: 20, w: 28, h: 28 }, active: true, source: "face" },
      { id: "r2", kind: "ellipse", rect: { x: 36, y: 30, w: 28, h: 28 }, active: true, source: "manual" },
      {
        id: "r3",
        kind: "brush",
        rect: computeBrushBounds([{ x: 120, y: 80 }, { x: 136, y: 92 }], 12, w, h),
        points: [{ x: 120, y: 80 }, { x: 136, y: 92 }],
        brushSize: 12,
        active: true,
        source: "manual"
      }
    ];

    const mask = buildRedactionMask(w, h, overlappingRegions);

    // Compare per-cluster applyRedactionsToRgba against baseline single-union-box calls
    const baselineBlur = applyRegionClippedBlurRgba(src, w, h, 6, mask);
    const clusteredBlur = applyRedactionsToRgba(src, w, h, overlappingRegions, "blur", 6);
    expect(clusteredBlur).toEqual(baselineBlur);

    const baselinePixelate = applyBlockAveragedPixelateRgba(src, w, h, 8, mask);
    const clusteredPixelate = applyRedactionsToRgba(src, w, h, overlappingRegions, "pixelate", 8);
    expect(clusteredPixelate).toEqual(baselinePixelate);

    const baselineBlackout = applyBlackoutRgba(src, w, h, mask);
    const clusteredBlackout = applyRedactionsToRgba(src, w, h, overlappingRegions, "blackout", 8);
    expect(clusteredBlackout).toEqual(baselineBlackout);
  });

  it("allocates Float32Array blur buffers only for individual padded bounds on disjoint 4K regions", () => {
    const w = 3840;
    const h = 2160;
    const src = new Uint8ClampedArray(w * h * 4);
    const regions: RedactionRegion[] = [
      { id: "f1", kind: "box", rect: { x: 180, y: 140, w: 300, h: 360 }, active: true, source: "face" },
      { id: "f2", kind: "box", rect: { x: 3360, y: 1660, w: 300, h: 360 }, active: true, source: "face" }
    ];

    const OrigFloat32Array = globalThis.Float32Array;
    const allocatedByteLengths: number[] = [];
    globalThis.Float32Array = new Proxy(OrigFloat32Array, {
      construct(target, args, newTarget) {
        const arr = Reflect.construct(target, args, newTarget) as Float32Array;
        allocatedByteLengths.push(arr.byteLength);
        return arr;
      }
    });

    try {
      applyRedactionsToRgba(src, w, h, regions, "blur", 18);
    } finally {
      globalThis.Float32Array = OrigFloat32Array;
    }

    // Each 300x360 region padded by pad = 18 * 2 = 36 -> 372 x 432 x 4 floats x 4 bytes = 2,571,264 bytes
    const expectedSingleBytes = (300 + 72) * (360 + 72) * 4 * 4;
    expect(allocatedByteLengths).toEqual([
      expectedSingleBytes,
      expectedSingleBytes,
      expectedSingleBytes,
      expectedSingleBytes
    ]);
  });

  it("scales redaction regions and strength for proxy preview with safe minimums", () => {
    const regions: RedactionRegion[] = [
      { id: "box-1", kind: "box", rect: { x: 300, y: 600, w: 900, h: 300 }, active: true, source: "face" },
      { id: "tiny", kind: "ellipse", rect: { x: 10, y: 10, w: 2, h: 2 }, active: true, source: "manual" },
      {
        id: "brush-1",
        kind: "brush",
        rect: { x: 280, y: 280, w: 80, h: 40 },
        points: [{ x: 300, y: 300 }, { x: 360, y: 300 }],
        brushSize: 30,
        active: true,
        source: "manual"
      }
    ];

    const scale = 1 / 3;
    const scaled = scaleRedactionRegionsForProxy(regions, scale, scale, 1280, 720);
    expect(scaled[0].rect).toEqual({ x: 100, y: 200, w: 300, h: 100 });
    expect(scaled[1].rect.w).toBeGreaterThanOrEqual(1);
    expect(scaled[1].rect.h).toBeGreaterThanOrEqual(1);
    expect(scaled[2].points).toEqual([{ x: 100, y: 100 }, { x: 120, y: 100 }]);
    expect(scaled[2].brushSize).toBeCloseTo(10, 5);
    expect(scaled[2].rect).toEqual(computeBrushBounds(scaled[2].points!, scaled[2].brushSize!, 1280, 720));

    // Normal scaling
    expect(scaleRedactStrengthForProxy("blur", 18, 1 / 3)).toBe(6);
    expect(scaleRedactStrengthForProxy("pixelate", 18, 1 / 3)).toBe(6);
    expect(scaleRedactStrengthForProxy("blackout", 18, 1 / 3)).toBe(18);

    // Safe minimums at very small proxy scales
    expect(scaleRedactStrengthForProxy("blur", 4, 0.05)).toBe(1);
    expect(scaleRedactStrengthForProxy("pixelate", 4, 0.05)).toBe(2);
  });
});

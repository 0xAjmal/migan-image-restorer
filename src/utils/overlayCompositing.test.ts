import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  MIN_OVERLAY_SIZE,
  centerOverlayItem,
  computeOverlayMetrics,
  computeOverlayProxyDimensions,
  createInitialOverlayPlacement,
  getOverlayBounds,
  getOverlayScalePercent,
  getOverlayScaleRange,
  hitTestOverlay,
  mapBlendModeToCompositeOp,
  moveOverlayItem,
  normalizeRotationDeg,
  renderOverlaySelectionHandles,
  renderOverlaysToContext,
  renderTransformSelectionHandles,
  reorderOverlayItem,
  resetOverlaySize,
  resizeOverlayItem,
  rotateOverlayItem,
  scaleOverlayItem,
  setOverlayPosition,
  type OverlayItem
} from "./overlayCompositing";

function makeOverlay(overrides: Partial<OverlayItem> = {}): OverlayItem {
  return {
    id: "ov-1",
    name: "kroma-labs-logo.png",
    x: 400,
    y: 300,
    width: 200,
    height: 100,
    naturalWidth: 400,
    naturalHeight: 200,
    rotationDeg: 0,
    opacity: 85,
    blendMode: "normal",
    flipH: false,
    flipV: false,
    ...overrides
  };
}

describe("overlayCompositing", () => {
  it("computes bounded proxy dimensions within maxDim and MAX_SOURCE_PIXELS", () => {
    const small = computeOverlayProxyDimensions(400, 200, 1024);
    expect(small.width).toBe(400);
    expect(small.height).toBe(200);
    expect(small.scale).toBe(1);

    const large = computeOverlayProxyDimensions(4000, 2000, 1024);
    expect(large.width).toBe(1024);
    expect(large.height).toBe(512);

    const huge = computeOverlayProxyDimensions(16000, 12000, 16000, MAX_SOURCE_PIXELS);
    expect(huge.width * huge.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
  });

  it("places new overlays centered with aspect ratio preserved and staggers multiples", () => {
    const first = createInitialOverlayPlacement(800, 400, 1000, 800, 0);
    expect(first.width).toBe(420);
    expect(first.height).toBe(210);
    expect(first.x).toBe(500);
    expect(first.y).toBe(400);

    const second = createInitialOverlayPlacement(800, 400, 1000, 800, 1);
    expect(second.x).toBeGreaterThan(first.x);
    expect(second.y).toBeGreaterThan(first.y);
  });

  it("computes rotated corner and rotation-handle metrics and hit-tests handles & body", () => {
    const item = makeOverlay({ x: 500, y: 400, width: 200, height: 100, rotationDeg: 90 });
    const metrics = computeOverlayMetrics(item, 1);

    // At +90 deg clockwise, local top-mid (0, -50) rotates to (+50, 0) => (550, 400)
    expect(metrics.topMid.x).toBeCloseTo(550, 3);
    expect(metrics.topMid.y).toBeCloseTo(400, 3);
    expect(metrics.rotHandle.x).toBeGreaterThan(metrics.topMid.x);
    expect(metrics.rotHandle.y).toBeCloseTo(400, 3);

    // Hit-test rotation handle
    expect(hitTestOverlay(metrics.rotHandle, [item], 1, item.id)).toEqual({
      id: item.id,
      handle: "rotate"
    });
    // Hit-test corners
    expect(hitTestOverlay(metrics.tl, [item], 1, item.id)).toEqual({ id: item.id, handle: "nw" });
    expect(hitTestOverlay(metrics.br, [item], 1, item.id)).toEqual({ id: item.id, handle: "se" });
    // Hit-test body center
    expect(hitTestOverlay({ x: 500, y: 400 }, [item], 1, item.id)).toEqual({
      id: item.id,
      handle: "move"
    });
    // Miss far outside
    expect(hitTestOverlay({ x: 50, y: 50 }, [item], 1, item.id)).toBeNull();
  });

  it("hit-tests top-most overlay first when two overlays overlap", () => {
    const bottom = makeOverlay({ id: "bottom", x: 300, y: 300 });
    const top = makeOverlay({ id: "top", x: 300, y: 300 });
    expect(hitTestOverlay({ x: 300, y: 300 }, [bottom, top], 1, null)).toEqual({
      id: "top",
      handle: "move"
    });
  });

  it("moves, resizes with aspect ratio preservation, and rotates overlays", () => {
    const orig = makeOverlay({ x: 400, y: 300, width: 200, height: 100, rotationDeg: 0 });

    const moved = moveOverlayItem(orig, 50, -30, 1000, 800);
    expect(moved.x).toBe(450);
    expect(moved.y).toBe(270);

    // Drag SE corner outward by +100x, +50y (keeps NW corner at (300, 250) anchored)
    const resized = resizeOverlayItem(orig, "se", { x: 600, y: 400 }, 1000, 800);
    expect(resized.width).toBeCloseTo(300, 1);
    expect(resized.height).toBeCloseTo(150, 1);
    expect(resized.x - resized.width / 2).toBeCloseTo(300, 1);
    expect(resized.y - resized.height / 2).toBeCloseTo(250, 1);

    // Minimum size clamp
    const tiny = resizeOverlayItem(orig, "se", { x: 302, y: 251 }, 1000, 800);
    expect(tiny.width).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);
    expect(tiny.height).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);

    // Rotate 90 degrees clockwise around center (400, 300)
    const rotated = rotateOverlayItem(orig, { x: 400, y: 200 }, { x: 500, y: 300 });
    expect(rotated.rotationDeg).toBeCloseTo(90, 1);
    expect(normalizeRotationDeg(270)).toBe(-90);
  });

  it("snaps rotation to 15-degree increments when Shift snapping is enabled, including across quadrant boundaries", () => {
    const center = { x: 400, y: 300 };
    const startTop = { x: 400, y: 200 }; // -90 deg in screen space
    const pointerAtDelta = (deltaDeg: number) => {
      const rad = ((-90 + deltaDeg) * Math.PI) / 180;
      return { x: center.x + Math.cos(rad) * 100, y: center.y + Math.sin(rad) * 100 };
    };

    const orig = makeOverlay({ x: center.x, y: center.y, rotationDeg: 0 });
    // Small positive rotation rounds to 15 deg (8 deg -> 15 deg) and 0 deg (7 deg -> 0 deg)
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(8), true).rotationDeg).toBe(15);
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(7), true).rotationDeg).toBe(0);
    // Negative rotation rounds to -15 deg (-10 deg -> -15 deg)
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(-10), true).rotationDeg).toBe(-15);
    // Without snap flag, preserves fractional/un-snapped angle
    expect(rotateOverlayItem(orig, startTop, pointerAtDelta(8), false).rotationDeg).toBeCloseTo(8, 1);

    // Quadrant boundary wrap-around: 175 deg + 10 deg = 185 deg -> snaps to 180 deg
    const nearPos180 = makeOverlay({ x: center.x, y: center.y, rotationDeg: 175 });
    expect(rotateOverlayItem(nearPos180, startTop, pointerAtDelta(10), true).rotationDeg).toBe(180);
    // 175 deg + 15 deg = 190 deg -> snaps to 195 deg -> normalized to -165 deg
    expect(rotateOverlayItem(nearPos180, startTop, pointerAtDelta(15), true).rotationDeg).toBe(-165);

    // Negative quadrant boundary wrap-around: -175 deg - 15 deg = -190 deg -> snaps to -195 deg -> normalized to 165 deg
    const nearNeg180 = makeOverlay({ x: center.x, y: center.y, rotationDeg: -175 });
    expect(rotateOverlayItem(nearNeg180, startTop, pointerAtDelta(-15), true).rotationDeg).toBe(165);
    // -175 deg - 5 deg = -180 deg -> normalized to 180 deg
    expect(rotateOverlayItem(nearNeg180, startTop, pointerAtDelta(-5), true).rotationDeg).toBe(180);
  });

  it("reorders overlays in z-order cleanly", () => {
    const a = makeOverlay({ id: "a" });
    const b = makeOverlay({ id: "b" });
    const c = makeOverlay({ id: "c" });

    expect(reorderOverlayItem([a, b, c], "a", "up").map(i => i.id)).toEqual(["b", "a", "c"]);
    expect(reorderOverlayItem([a, b, c], "c", "down").map(i => i.id)).toEqual(["a", "c", "b"]);
    expect(reorderOverlayItem([a, b, c], "c", "up").map(i => i.id)).toEqual(["a", "b", "c"]);
    expect(reorderOverlayItem([a, b, c], "a", "down").map(i => i.id)).toEqual(["a", "b", "c"]);
  });

  it("maps blend modes and renders transforms, flips, opacity, and blend mode to 2D context", () => {
    expect(mapBlendModeToCompositeOp("normal")).toBe("source-over");
    expect(mapBlendModeToCompositeOp("multiply")).toBe("multiply");
    expect(mapBlendModeToCompositeOp("screen")).toBe("screen");
    expect(mapBlendModeToCompositeOp("overlay")).toBe("overlay");

    const ops: string[] = [];
    const alphas: number[] = [];
    const ctx = {
      globalAlpha: 1,
      globalCompositeOperation: "source-over" as GlobalCompositeOperation,
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      rotate: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(() => {
        ops.push(ctx.globalCompositeOperation);
        alphas.push(ctx.globalAlpha);
      })
    };

    const items = [
      makeOverlay({ id: "1", opacity: 85, blendMode: "screen", rotationDeg: -8, flipH: true, flipV: false }),
      makeOverlay({ id: "2", opacity: 50, blendMode: "multiply", rotationDeg: 0, flipH: false, flipV: true })
    ];
    const fakeSource = {} as CanvasImageSource;
    renderOverlaysToContext(ctx as unknown as CanvasRenderingContext2D, items, () => fakeSource);

    expect(ctx.drawImage).toHaveBeenCalledTimes(2);
    expect(ops).toEqual(["screen", "multiply"]);
    expect(alphas[0]).toBeCloseTo(0.85, 4);
    expect(alphas[1]).toBeCloseTo(0.5, 4);
    expect(ctx.scale).toHaveBeenNthCalledWith(1, -1, 1);
    expect(ctx.scale).toHaveBeenNthCalledWith(2, 1, -1);
    expect(ctx.rotate).toHaveBeenCalledTimes(1);
    expect(ctx.save).toHaveBeenCalledTimes(2);
    expect(ctx.restore).toHaveBeenCalledTimes(2);
  });

  it("sets position with clamping, scales preserving aspect ratio, centers, and resets size", () => {
    const orig = makeOverlay({
      x: 400,
      y: 300,
      width: 200,
      height: 100,
      naturalWidth: 400,
      naturalHeight: 200
    });

    expect(getOverlayScalePercent(orig)).toBe(50);

    const bounds = getOverlayBounds(orig, 1000, 800);
    expect(bounds.minX).toBeLessThan(0);
    expect(bounds.maxX).toBeGreaterThan(1000);

    const positioned = setOverlayPosition(orig, 120, 90, 1000, 800);
    expect(positioned.x).toBe(120);
    expect(positioned.y).toBe(90);

    const clampedPos = setOverlayPosition(orig, -9999, 9999, 1000, 800);
    expect(clampedPos.x).toBeGreaterThanOrEqual(bounds.minX);
    expect(clampedPos.y).toBeLessThanOrEqual(bounds.maxY);

    const scaledUp = scaleOverlayItem(orig, 100, 1000, 800);
    expect(scaledUp.width).toBe(400);
    expect(scaledUp.height).toBe(200);
    expect(scaledUp.width / scaledUp.height).toBeCloseTo(2, 2);

    const scaledMin = scaleOverlayItem(orig, 1, 1000, 800);
    expect(scaledMin.width).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);
    expect(scaledMin.height).toBeGreaterThanOrEqual(MIN_OVERLAY_SIZE);
    expect(scaledMin.width / scaledMin.height).toBeCloseTo(2, 2);

    const range = getOverlayScaleRange(orig, 1000, 800);
    expect(range.min).toBeGreaterThanOrEqual(1);
    expect(range.max).toBeGreaterThanOrEqual(range.min);

    const centered = centerOverlayItem(positioned, 1000, 800);
    expect(centered.x).toBe(500);
    expect(centered.y).toBe(400);

    const reset = resetOverlaySize(scaledUp, 1000, 800);
    const initial = createInitialOverlayPlacement(400, 200, 1000, 800, 0);
    expect(reset.width).toBe(initial.width);
    expect(reset.height).toBe(initial.height);
  });

  it("renders transform selection handles with default colors, exact geometry, and context state restoration", () => {
    const strokeColors: string[] = [];
    const fillColors: string[] = [];
    const lineWidths: number[] = [];
    const ctx = {
      strokeStyle: "#000000",
      fillStyle: "#000000",
      lineWidth: 1,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      stroke: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      }),
      fillRect: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      strokeRect: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      })
    };

    const geometry = {
      corners: [
        { x: 100, y: 50 },
        { x: 300, y: 50 },
        { x: 300, y: 150 },
        { x: 100, y: 150 }
      ] as const,
      topMid: { x: 200, y: 50 },
      rotHandle: { x: 200, y: 24 }
    };

    renderTransformSelectionHandles(ctx as unknown as CanvasRenderingContext2D, geometry, 1);

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.moveTo).toHaveBeenNthCalledWith(1, 100, 50);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(1, 300, 50);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(2, 300, 150);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(3, 100, 150);
    expect(ctx.closePath).toHaveBeenCalledTimes(1);
    expect(ctx.moveTo).toHaveBeenNthCalledWith(2, 200, 50);
    expect(ctx.lineTo).toHaveBeenNthCalledWith(4, 200, 24);
    expect(ctx.arc).toHaveBeenCalledWith(200, 24, 5.5, 0, Math.PI * 2);
    expect(ctx.fillRect).toHaveBeenCalledTimes(4);
    expect(ctx.strokeRect).toHaveBeenCalledTimes(4);
    expect(ctx.fillRect).toHaveBeenNthCalledWith(1, 100 - 4.5, 50 - 4.5, 9, 9);
    expect(ctx.strokeRect).toHaveBeenNthCalledWith(4, 100 - 4.5, 150 - 4.5, 9, 9);

    // 3 stroke() calls (box, stem, rot knob) + 4 strokeRect() calls (corners)
    expect(strokeColors).toEqual([
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9",
      "#70dfb9"
    ]);
    // 1 fill() call (rot knob) + 4 fillRect() calls (corners)
    expect(fillColors).toEqual(["#f4f4f5", "#f4f4f5", "#f4f4f5", "#f4f4f5", "#f4f4f5"]);
    expect(lineWidths).toEqual([1.5, 1.5, 2, 1.5, 1.5, 1.5, 1.5]);
  });

  it("supports custom stroke/fill styles and clamps displayScale to 0.05", () => {
    const strokeColors: string[] = [];
    const fillColors: string[] = [];
    const lineWidths: number[] = [];
    const ctx = {
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      stroke: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      }),
      fillRect: vi.fn(() => {
        fillColors.push(ctx.fillStyle);
      }),
      strokeRect: vi.fn(() => {
        strokeColors.push(ctx.strokeStyle);
        lineWidths.push(ctx.lineWidth);
      })
    };

    const geometry = {
      corners: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 }
      ],
      topMid: { x: 50, y: 0 },
      rotHandle: { x: 50, y: -520 }
    };

    // Scale 0.01 clamps to 0.05 => invScale = 20
    renderTransformSelectionHandles(ctx as unknown as CanvasRenderingContext2D, geometry, 0.01, {
      strokeColor: "#10b981",
      fillColor: "#ffffff"
    });

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.arc).toHaveBeenCalledWith(50, -520, 5.5 * 20, 0, Math.PI * 2);
    expect(ctx.fillRect).toHaveBeenNthCalledWith(1, -4.5 * 20, -4.5 * 20, 9 * 20, 9 * 20);
    expect(strokeColors.every(c => c === "#10b981")).toBe(true);
    expect(fillColors.every(c => c === "#ffffff")).toBe(true);
    expect(lineWidths).toEqual([30, 30, 40, 30, 30, 30, 30]);
  });

  it("delegates renderOverlaySelectionHandles to renderTransformSelectionHandles and ignores null items", () => {
    const ctx = {
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn()
    };

    renderOverlaySelectionHandles(ctx as unknown as CanvasRenderingContext2D, null, 1);
    renderOverlaySelectionHandles(ctx as unknown as CanvasRenderingContext2D, undefined, 1);
    expect(ctx.save).not.toHaveBeenCalled();

    const item = makeOverlay({ x: 400, y: 300, width: 200, height: 100, rotationDeg: 0 });
    renderOverlaySelectionHandles(ctx as unknown as CanvasRenderingContext2D, item, 2);

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.strokeStyle).toBe("#70dfb9");
    expect(ctx.fillStyle).toBe("#f4f4f5");
    // At displayScale = 2, invScale = 0.5 => rotRadius = 2.75, stemPx = 13 => rotHandle = (400, 237)
    expect(ctx.arc).toHaveBeenCalledWith(400, 237, 2.75, 0, Math.PI * 2);
    expect(ctx.fillRect).toHaveBeenCalledTimes(4);
    expect(ctx.strokeRect).toHaveBeenCalledTimes(4);
  });
});

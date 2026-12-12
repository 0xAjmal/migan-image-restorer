import { describe, expect, it, vi } from "vitest";
import {
  computeComparisonCanvasDimensions,
  drawComparisonCanvas,
  MAX_COMPARISON_CANVAS_EDGE,
  MAX_COMPARISON_CANVAS_PIXELS
} from "./comparisonCanvas";

function createMockCanvas(width: number, height: number) {
  const clearRect = vi.fn();
  const drawImage = vi.fn();
  const toBlob = vi.fn();
  const ctx = {
    clearRect,
    drawImage,
    imageSmoothingEnabled: false,
    imageSmoothingQuality: "low" as ImageSmoothingQuality
  };
  const canvas = {
    width,
    height,
    toBlob,
    getContext: vi.fn(() => ctx)
  } as unknown as HTMLCanvasElement;
  return { canvas, ctx, clearRect, drawImage, toBlob };
}

describe("computeComparisonCanvasDimensions", () => {
  it("caps 4K source to viewport * dpr at 1x zoom while preserving 16:9 aspect ratio", () => {
    const dims = computeComparisonCanvasDimensions(3840, 2160, 900, 540, 1, 1);
    expect(dims).toEqual({ width: 900, height: 506 });
    expect(Math.abs(dims.width / dims.height - 3840 / 2160)).toBeLessThan(0.01);
  });

  it("scales up backing dimensions with devicePixelRatio and zoom up to source size", () => {
    const at2xDpr = computeComparisonCanvasDimensions(3840, 2160, 900, 540, 2, 1);
    expect(at2xDpr).toEqual({ width: 1800, height: 1013 });

    const atActualPixels = computeComparisonCanvasDimensions(3840, 2160, 900, 540, 1, 4.267);
    expect(atActualPixels).toEqual({ width: 3840, height: 2160 });
  });

  it("never upscales beyond source dimensions on small images or extreme zoom", () => {
    const small = computeComparisonCanvasDimensions(640, 480, 1200, 800, 2, 1);
    expect(small).toEqual({ width: 640, height: 480 });

    const zoomed = computeComparisonCanvasDimensions(1920, 1080, 900, 540, 2, 6);
    expect(zoomed).toEqual({ width: 1920, height: 1080 });
  });

  it("keeps zoom < 1 at zoom=1 backing dimensions so CSS layout does not double-shrink", () => {
    const zoom1 = computeComparisonCanvasDimensions(3840, 2160, 900, 540, 1, 1);
    const zoomOut = computeComparisonCanvasDimensions(3840, 2160, 900, 540, 1, 0.25);
    expect(zoomOut).toEqual(zoom1);
  });

  it("enforces texture edge and total pixel caps on huge images at extreme zoom", () => {
    const wide = computeComparisonCanvasDimensions(16000, 4000, 1600, 900, 2, 6);
    expect(Math.max(wide.width, wide.height)).toBeLessThanOrEqual(MAX_COMPARISON_CANVAS_EDGE);
    expect(wide.width * wide.height).toBeLessThanOrEqual(MAX_COMPARISON_CANVAS_PIXELS);

    const hugeSquare = computeComparisonCanvasDimensions(10000, 10000, 2000, 2000, 2, 6);
    expect(Math.max(hugeSquare.width, hugeSquare.height)).toBeLessThanOrEqual(MAX_COMPARISON_CANVAS_EDGE);
    expect(hugeSquare.width * hugeSquare.height).toBeLessThanOrEqual(MAX_COMPARISON_CANVAS_PIXELS);
  });

  it("handles 8K (4x upscaled 1080p) at 1:1 native pixels within texture limits", () => {
    const dims = computeComparisonCanvasDimensions(7680, 4320, 1600, 900, 1, 6);
    expect(dims).toEqual({ width: 7680, height: 4320 });
  });

  it("returns zero dimensions for invalid or zero-sized sources", () => {
    expect(computeComparisonCanvasDimensions(0, 1080, 900, 540, 1, 1)).toEqual({ width: 0, height: 0 });
    expect(computeComparisonCanvasDimensions(1920, 0, 900, 540, 1, 1)).toEqual({ width: 0, height: 0 });
    expect(computeComparisonCanvasDimensions(-10, 100, 900, 540, 1, 1)).toEqual({ width: 0, height: 0 });
    expect(computeComparisonCanvasDimensions(Number.NaN, 100, 900, 540, 1, 1)).toEqual({ width: 0, height: 0 });
  });
});

describe("drawComparisonCanvas", () => {
  it("blits source directly onto target via drawImage without calling toBlob", () => {
    const src = createMockCanvas(3840, 2160);
    const dst = createMockCanvas(300, 150);

    const ok = drawComparisonCanvas(src.canvas, dst.canvas, 900, 540, 1, 1);

    expect(ok).toBe(true);
    expect(dst.canvas.width).toBe(900);
    expect(dst.canvas.height).toBe(506);
    expect(dst.clearRect).toHaveBeenCalledWith(0, 0, 900, 506);
    expect(dst.ctx.imageSmoothingEnabled).toBe(true);
    expect(dst.ctx.imageSmoothingQuality).toBe("medium");
    expect(dst.drawImage).toHaveBeenCalledWith(src.canvas, 0, 0, 3840, 2160, 0, 0, 900, 506);
    expect(src.toBlob).not.toHaveBeenCalled();
    expect(dst.toBlob).not.toHaveBeenCalled();
  });

  it("guards against null refs, zero-dimension canvases, and missing 2d context", () => {
    const valid = createMockCanvas(1920, 1080);
    const zero = createMockCanvas(0, 1080);
    const noCtx = {
      width: 300,
      height: 150,
      getContext: vi.fn(() => null)
    } as unknown as HTMLCanvasElement;

    expect(drawComparisonCanvas(null, valid.canvas, 900, 540, 1, 1)).toBe(false);
    expect(drawComparisonCanvas(valid.canvas, null, 900, 540, 1, 1)).toBe(false);
    expect(drawComparisonCanvas(zero.canvas, valid.canvas, 900, 540, 1, 1)).toBe(false);
    expect(drawComparisonCanvas(valid.canvas, noCtx, 900, 540, 1, 1)).toBe(false);
    expect(valid.drawImage).not.toHaveBeenCalled();
  });
});

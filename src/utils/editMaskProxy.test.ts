import { describe, expect, it } from "vitest";
import { computePreviewProxyDimensions } from "./imageOps";
import type { Rect } from "./maskRoi";
import {
  applyFeatherToCanvas,
  applyLinearGradientToCanvas,
  applyRadialGradientToCanvas,
  computeFeatherDirtyRect,
  computeMaskBoundsFromRgba,
  generateLinearGradientMaskRgba,
  generateRadialGradientMaskRgba
} from "./maskSelection";
import {
  renderFeatheredMaskProxy,
  renderLinearGradientMaskProxy,
  renderRadialGradientMaskProxy,
  scalePointToProxy,
  scaleRadiusToProxy,
  scaleRectToNative,
  scaleRectToProxy,
  tintMaskRgbaToOverlay
} from "./editMaskProxy";

interface MockMaskCanvas {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  getImageDataCalls: Rect[];
  ctx: CanvasRenderingContext2D;
}

function createMockMaskCanvas(width: number, height: number): MockMaskCanvas {
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);
  const getImageDataCalls: Rect[] = [];

  let currentFillStyle = "white";

  const ctx = {
    imageSmoothingEnabled: true,
    imageSmoothingQuality: "high",
    get fillStyle() {
      return currentFillStyle;
    },
    set fillStyle(v: string) {
      currentFillStyle = v;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      const val = currentFillStyle === "black" ? 0 : 255;
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
          const off = (py * width + px) * 4;
          data[off] = val;
          data[off + 1] = val;
          data[off + 2] = val;
          data[off + 3] = 255;
        }
      }
    },
    drawImage(src: { width: number; height: number; data?: Uint8ClampedArray }, _dx: number, _dy: number) {
      if (!src.data) return;
      if (src.width === width && src.height === height) {
        data.set(src.data);
        return;
      }
      for (let y = 0; y < height; y++) {
        const sy = Math.min(src.height - 1, Math.floor((y * src.height) / height));
        for (let x = 0; x < width; x++) {
          const sx = Math.min(src.width - 1, Math.floor((x * src.width) / width));
          const sOff = (sy * src.width + sx) * 4;
          const dOff = (y * width + x) * 4;
          data[dOff] = src.data[sOff];
          data[dOff + 1] = src.data[sOff + 1];
          data[dOff + 2] = src.data[sOff + 2];
          data[dOff + 3] = src.data[sOff + 3];
        }
      }
    },
    createImageData(w: number, h: number) {
      return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
    },
    getImageData(x: number, y: number, w: number, h: number) {
      getImageDataCalls.push({ x, y, w, h });
      const out = new Uint8ClampedArray(w * h * 4);
      const rowBytes = w * 4;
      for (let py = 0; py < h; py++) {
        const start = ((y + py) * width + x) * 4;
        out.set(data.subarray(start, start + rowBytes), py * rowBytes);
      }
      return { data: out, width: w, height: h };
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
      const sw = dirtyW ?? img.width;
      const sh = dirtyH ?? img.height;
      const rowBytes = sw * 4;
      for (let py = 0; py < sh; py++) {
        const srcStart = ((sy + py) * img.width + sx) * 4;
        const dstStart = ((dy + sy + py) * width + (dx + sx)) * 4;
        data.set(img.data.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
    }
  } as unknown as CanvasRenderingContext2D;

  return { width, height, data, getImageDataCalls, ctx };
}

describe("Edit local mask proxy preview, cached bounds, and full-res commit parity", () => {
  it("computes inline gradient bounds identically to computeMaskBoundsFromRgba", () => {
    const w = 160;
    const h = 120;

    // Linear gradient (normal, feathered, inverted, and degenerate zero-length)
    const linCases = [
      { start: { x: 20, y: 15 }, end: { x: 130, y: 95 }, feather: 12, inverted: false },
      { start: { x: 20, y: 15 }, end: { x: 130, y: 95 }, feather: 0, inverted: true },
      { start: { x: 50, y: 50 }, end: { x: 50, y: 50 }, feather: 0, inverted: false },
      { start: { x: 50, y: 50 }, end: { x: 50, y: 50 }, feather: 0, inverted: true }
    ];
    for (const tc of linCases) {
      const canvas = createMockMaskCanvas(w, h);
      const res = applyLinearGradientToCanvas(canvas.ctx, w, h, tc.start, tc.end, tc.feather, tc.inverted);
      const expectedRgba = generateLinearGradientMaskRgba(w, h, tc.start, tc.end, tc.feather, tc.inverted);
      expect(canvas.data).toEqual(expectedRgba);
      expect(res.nextBounds).toEqual(computeMaskBoundsFromRgba(expectedRgba, w, h));
    }

    // Radial gradient (interior, feathered, inverted)
    const radCases = [
      { center: { x: 80, y: 60 }, radius: 22, feather: 16, inverted: false },
      { center: { x: 80, y: 60 }, radius: 22, feather: 16, inverted: true },
      { center: { x: 10, y: 10 }, radius: 0, feather: 0, inverted: false }
    ];
    for (const tc of radCases) {
      const canvas = createMockMaskCanvas(w, h);
      const res = applyRadialGradientToCanvas(canvas.ctx, w, h, tc.center, tc.radius, tc.feather, tc.inverted);
      const expectedRgba = generateRadialGradientMaskRgba(w, h, tc.center, tc.radius, tc.feather, tc.inverted);
      expect(canvas.data).toEqual(expectedRgba);
      expect(res.nextBounds).toEqual(computeMaskBoundsFromRgba(expectedRgba, w, h));
    }
  });

  it("aligns proxy linear and radial gradient previews geometrically with full-resolution commits", () => {
    const nativeW = 640;
    const nativeH = 360;
    const { width: proxyW, height: proxyH } = computePreviewProxyDimensions(nativeW, nativeH, 160, 90, 1);
    expect(proxyW).toBe(160);
    expect(proxyH).toBe(90);

    // Linear gradient preview vs full-res commit
    const start = { x: 120, y: 60 };
    const end = { x: 520, y: 300 };
    const feather = 24;
    const linProxy = createMockMaskCanvas(proxyW, proxyH);
    const linFull = createMockMaskCanvas(nativeW, nativeH);

    const linProxyRes = renderLinearGradientMaskProxy(
      linProxy.ctx,
      nativeW,
      nativeH,
      proxyW,
      proxyH,
      start,
      end,
      feather,
      false
    );
    const linFullRes = applyLinearGradientToCanvas(linFull.ctx, nativeW, nativeH, start, end, feather, false);

    expect(linProxyRes.nativeBounds).not.toBeNull();
    expect(linFullRes.nextBounds).not.toBeNull();

    // Sample corresponding proxy and native pixels along the gradient axis
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      const nx = Math.round(start.x + (end.x - start.x) * frac);
      const ny = Math.round(start.y + (end.y - start.y) * frac);
      const px = Math.min(proxyW - 1, Math.round((nx * proxyW) / nativeW));
      const py = Math.min(proxyH - 1, Math.round((ny * proxyH) / nativeH));
      const fullVal = linFull.data[(ny * nativeW + nx) * 4];
      const proxyVal = linProxy.data[(py * proxyW + px) * 4];
      expect(Math.abs(fullVal - proxyVal)).toBeLessThanOrEqual(4);
    }

    // Radial gradient preview vs full-res commit
    const center = { x: 320, y: 180 };
    const radius = 80;
    const radFeather = 40;
    const radProxy = createMockMaskCanvas(proxyW, proxyH);
    const radFull = createMockMaskCanvas(nativeW, nativeH);

    const radProxyRes = renderRadialGradientMaskProxy(
      radProxy.ctx,
      nativeW,
      nativeH,
      proxyW,
      proxyH,
      center,
      radius,
      radFeather,
      false
    );
    const radFullRes = applyRadialGradientToCanvas(
      radFull.ctx,
      nativeW,
      nativeH,
      center,
      radius,
      radFeather,
      false
    );

    expect(radProxyRes.nativeBounds).not.toBeNull();
    expect(radFullRes.nextBounds).not.toBeNull();
    // Center is fully selected (0), mid-feather is intermediate, far corner is unmasked (255)
    expect(radProxy.data[(45 * proxyW + 80) * 4]).toBe(0);
    expect(radFull.data[(180 * nativeW + 320) * 4]).toBe(0);
    expect(radProxy.data[(0 * proxyW + 0) * 4]).toBe(255);
    expect(radFull.data[(0 * nativeW + 0) * 4]).toBe(255);
    // Mid-feather ring (x = 320 + 100 = 420 in full, x = 80 + 25 = 105 in proxy)
    const fullMid = radFull.data[(180 * nativeW + 420) * 4];
    const proxyMid = radProxy.data[(45 * proxyW + 105) * 4];
    expect(Math.abs(fullMid - proxyMid)).toBeLessThanOrEqual(4);

    // Elliptical rotated radial gradient preview vs full-res commit
    const ellipse = { radiusX: 120, radiusY: 40, rotationDeg: 90 };
    const ellProxy = createMockMaskCanvas(proxyW, proxyH);
    const ellFull = createMockMaskCanvas(nativeW, nativeH);
    renderRadialGradientMaskProxy(
      ellProxy.ctx,
      nativeW,
      nativeH,
      proxyW,
      proxyH,
      center,
      120,
      20,
      false,
      ellipse
    );
    applyRadialGradientToCanvas(ellFull.ctx, nativeW, nativeH, center, 120, 20, false, ellipse);
    // At 90deg rotation, the long axis (120px native = 30px proxy) is vertical and short axis (40px native = 10px proxy) is horizontal
    // Point 80px above center (y=100 native, y=25 proxy) is inside the rotated long axis -> selected (0)
    expect(ellFull.data[(100 * nativeW + 320) * 4]).toBe(0);
    expect(ellProxy.data[(25 * proxyW + 80) * 4]).toBe(0);
    // Point 80px right of center (x=400 native, x=100 proxy) is outside the rotated short axis + feather (40 + 20 = 60) -> unmasked (255)
    expect(ellFull.data[(180 * nativeW + 400) * 4]).toBe(255);
    expect(ellProxy.data[(45 * proxyW + 100) * 4]).toBe(255);
  });

  it("uses cached base bounds to prevent full-canvas readback in applyFeatherToCanvas during proxy and full-res feathering", () => {
    const nativeW = 800;
    const nativeH = 600;
    const proxyW = 200;
    const proxyH = 150;
    const baseBounds: Rect = { x: 240, y: 180, w: 120, h: 100 };

    // Paint a brush mask block on full-res base and proxy base
    const fullBase = createMockMaskCanvas(nativeW, nativeH);
    fullBase.ctx.fillStyle = "black";
    fullBase.ctx.fillRect(baseBounds.x, baseBounds.y, baseBounds.w, baseBounds.h);

    const proxyBase = createMockMaskCanvas(proxyW, proxyH);
    proxyBase.ctx.drawImage(fullBase as unknown as CanvasImageSource, 0, 0);

    // 1. Proxy feather drag reads only the scaled ROI, never the full proxy canvas
    const proxyOut = createMockMaskCanvas(proxyW, proxyH);
    const proxyRes = renderFeatheredMaskProxy(
      proxyBase as unknown as HTMLCanvasElement,
      proxyOut.ctx,
      nativeW,
      nativeH,
      proxyW,
      proxyH,
      20,
      baseBounds
    );
    expect(proxyRes.proxyBounds).not.toBeNull();
    expect(proxyRes.nativeBounds).not.toBeNull();
    expect(proxyOut.getImageDataCalls).toHaveLength(1);
    expect(proxyOut.getImageDataCalls[0].w).toBeLessThan(proxyW);
    expect(proxyOut.getImageDataCalls[0].h).toBeLessThan(proxyH);

    // 2. Deferred full-res commit feathering with cached baseBounds reads ONLY computeFeatherDirtyRect
    const fullOut = createMockMaskCanvas(nativeW, nativeH);
    fullOut.ctx.drawImage(fullBase as unknown as CanvasImageSource, 0, 0);
    const commitRes = applyFeatherToCanvas(fullOut.ctx, nativeW, nativeH, 20, baseBounds);
    const expectedDirty = computeFeatherDirtyRect(baseBounds, nativeW, nativeH, 20)!;
    expect(fullOut.getImageDataCalls).toEqual([expectedDirty]);
    expect(fullOut.getImageDataCalls[0].w).toBeLessThan(nativeW);
    expect(fullOut.getImageDataCalls[0].h).toBeLessThan(nativeH);
    expect(commitRes.nextBounds).toEqual(computeMaskBoundsFromRgba(fullOut.data, nativeW, nativeH));
  });

  it("tints grayscale mask pixels to exact rgba(255, 65, 75, alpha) and clears stale overlay pixels on reuse", () => {
    const src = new Uint8ClampedArray([
      0, 0, 0, 255,       // fully selected -> strength 255 -> alpha 125
      127, 127, 127, 255, // half selected -> strength 128 -> alpha round(128/255 * 125) = 63
      254, 254, 254, 255, // strength 1 (<= 1) -> transparent
      255, 255, 255, 255  // unmasked -> transparent
    ]);
    // Pre-fill dst with stale non-zero data to ensure buffer reuse clears unselected pixels
    const dst = new Uint8ClampedArray(src.length).fill(99);
    tintMaskRgbaToOverlay(src, dst);

    expect(Array.from(dst.slice(0, 4))).toEqual([255, 65, 75, 125]);
    expect(Array.from(dst.slice(4, 8))).toEqual([255, 65, 75, Math.round((128 / 255) * 125)]);
    expect(Array.from(dst.slice(8, 12))).toEqual([0, 0, 0, 0]);
    expect(Array.from(dst.slice(12, 16))).toEqual([0, 0, 0, 0]);
  });

  it("scales points, radii, and bounds accurately between native and proxy space", () => {
    expect(scalePointToProxy({ x: 3840, y: 2160 }, 3840, 2160, 960, 540)).toEqual({ x: 960, y: 540 });
    expect(scaleRadiusToProxy(40, 3840, 2160, 960, 540)).toBeCloseTo(10, 5);
    const proxyRect = scaleRectToProxy({ x: 400, y: 200, w: 800, h: 400 }, 3840, 2160, 960, 540);
    expect(proxyRect).toEqual({ x: 100, y: 50, w: 200, h: 100 });
    expect(scaleRectToNative(proxyRect, 3840, 2160, 960, 540)).toEqual({ x: 400, y: 200, w: 800, h: 400 });
  });
});

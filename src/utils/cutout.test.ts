import { describe, expect, it } from "vitest";
import {
  applyAlphaMatteToRgba,
  applyAlphaMatteToRgbaInto,
  blurRgba,
  blurRgbaInto,
  boxBlurAlphaInto,
  boxBlurRgbaPassInto,
  clampCutoutCanvasDimensions,
  compositeCutoutResult,
  compositeCutoutRgba,
  compositeCutoutRgbaInto,
  computeCenterTransform,
  computeFitTransform,
  computeMatteBounds,
  computeMatteDistanceFieldInto,
  computeTransformedSubjectCorners,
  computeTrimRect,
  createCutoutPreviewContext,
  createDropShadowAlpha,
  createDropShadowAlphaInto,
  createOutlineAlphaInto,
  DEFAULT_CUTOUT_TRANSFORM,
  decontaminateForegroundRgba,
  decontaminateForegroundRgbaInto,
  generateGradientBackdrop,
  hasTransparency,
  isIdentityCutoutTransform,
  mapPointToCutoutCanvas,
  mapPointToCutoutSource,
  MARKETPLACE_CANVAS_PRESETS,
  matteToMaskCanvasRgba,
  MAX_CUTOUT_CANVAS_EDGE,
  MIN_CUTOUT_CANVAS_EDGE,
  morphShiftAlphaInto,
  parseHexColor,
  refineAlphaMatte,
  refineAlphaMatteInto,
  resizeAlphaFloat32ToUint8,
  resizeAlphaUint8,
  resizeRgbaToRgbNchwFloat32,
  resolveStandardRatioDimensions,
  sampleUpscaledAlpha,
  scaleFeatherForProxy,
  scaleShiftEdgeForProxy,
  thresholdOutlineDistanceFieldInto,
  type CompositeCutoutScratch
} from "./cutout";
import { computePreviewProxyDimensions, MAX_PREVIEW_PROXY_EDGE } from "./imageOps";

interface MockCanvasMetrics {
  canvasesCreated: number;
  getImageDataCalls: number;
  createImageDataCalls: number;
  putImageDataCalls: number;
  drawImageCalls: number;
  createdCanvases?: HTMLCanvasElement[];
  lastDrawImageArgs?: unknown[];
}

function createMockCanvasFactory(metrics: MockCanvasMetrics) {
  return () => {
    metrics.canvasesCreated += 1;
    let width = 0;
    let height = 0;
    let pixels = new Uint8ClampedArray(0);

    const ctx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      clearRect() {
        pixels.fill(0);
      },
      drawImage(src: { width: number; height: number; __pixels?: Uint8ClampedArray }, ...args: unknown[]) {
        metrics.drawImageCalls += 1;
        metrics.lastDrawImageArgs = [src, ...args];
        const srcPixels = src.__pixels;
        if (!srcPixels || width === 0 || height === 0) return;
        for (let y = 0; y < height; y++) {
          const sy = Math.min(src.height - 1, Math.floor((y * src.height) / height));
          for (let x = 0; x < width; x++) {
            const sx = Math.min(src.width - 1, Math.floor((x * src.width) / width));
            const sIdx = (sy * src.width + sx) * 4;
            const dIdx = (y * width + x) * 4;
            pixels[dIdx] = srcPixels[sIdx];
            pixels[dIdx + 1] = srcPixels[sIdx + 1];
            pixels[dIdx + 2] = srcPixels[sIdx + 2];
            pixels[dIdx + 3] = srcPixels[sIdx + 3];
          }
        }
      },
      getImageData() {
        metrics.getImageDataCalls += 1;
        return { width, height, data: new Uint8ClampedArray(pixels) };
      },
      createImageData(w: number, h: number) {
        metrics.createImageDataCalls += 1;
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
      },
      putImageData(imgData: { data: Uint8ClampedArray }) {
        metrics.putImageDataCalls += 1;
        pixels.set(imgData.data);
      }
    };

    const canvas = {
      get width() {
        return width;
      },
      set width(w: number) {
        width = w;
        pixels = new Uint8ClampedArray(width * height * 4);
      },
      get height() {
        return height;
      },
      set height(h: number) {
        height = h;
        pixels = new Uint8ClampedArray(width * height * 4);
      },
      get __pixels() {
        return pixels;
      },
      getContext: () => ctx
    } as unknown as HTMLCanvasElement;
    metrics.createdCanvases?.push(canvas);
    return canvas;
  };
}

function createPixelCanvas(w: number, h: number, data: Uint8ClampedArray): HTMLCanvasElement {
  return {
    width: w,
    height: h,
    __pixels: data
  } as unknown as HTMLCanvasElement;
}

describe("cutout utilities", () => {
  it("resizes RGBA into normalized NCHW float32 RGB", () => {
    const rgba = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 255, 255
    ]);
    const tensor = resizeRgbaToRgbNchwFloat32(rgba, 2, 2, 2, 2);
    expect(tensor.length).toBe(12);
    expect(tensor[0]).toBeCloseTo(1, 5); // R(0,0)
    expect(tensor[4 + 1]).toBeCloseTo(1, 5); // G(1,0)
    expect(tensor[8 + 2]).toBeCloseTo(1, 5); // B(0,1)
    expect(tensor[3]).toBeCloseTo(1, 5); // R(1,1)
  });

  it("resizes float32 alpha matte back to full-resolution uint8", () => {
    const src = new Float32Array([0, 1, 0, 1]);
    const dst = resizeAlphaFloat32ToUint8(src, 2, 2, 4, 2);
    expect(dst.length).toBe(8);
    expect(dst[0]).toBe(0);
    expect(dst[3]).toBe(255);
    expect(dst[1]).toBeGreaterThan(0);
    expect(dst[1]).toBeLessThan(255);
  });

  it("refines alpha matte with identity at 50%/0px, threshold choke/expand, feather, and Keep/Remove touch-ups", () => {
    const raw = new Uint8ClampedArray([0, 64, 128, 192, 255]);

    const identity = refineAlphaMatte(raw, 5, 1, 50, 0);
    expect(Array.from(identity)).toEqual([0, 64, 128, 192, 255]);

    const choked = refineAlphaMatte(raw, 5, 1, 75, 0);
    expect(choked[0]).toBe(0);
    expect(choked[1]).toBe(0);
    expect(choked[2]).toBeLessThan(128);
    expect(choked[4]).toBe(255);

    const expanded = refineAlphaMatte(raw, 5, 1, 25, 0);
    expect(expanded[0]).toBe(0);
    expect(expanded[2]).toBeGreaterThan(128);
    expect(expanded[3]).toBe(255);
    expect(expanded[4]).toBe(255);

    const feathered = refineAlphaMatte(new Uint8ClampedArray([0, 0, 255, 255, 255]), 5, 1, 50, 2);
    expect(feathered[1]).toBeGreaterThan(0);
    expect(feathered[2]).toBeLessThan(255);

    // Touch-up: keep pixel 0 (R=255, A=255), remove pixel 4 (R=0, A=255)
    const touchup = new Uint8ClampedArray(5 * 4);
    touchup[0] = 255; touchup[3] = 255;
    touchup[16] = 0; touchup[19] = 255;
    const touched = refineAlphaMatte(raw, 5, 1, 50, 0, touchup);
    expect(touched[0]).toBe(255);
    expect(touched[4]).toBe(0);
    expect(touched[2]).toBe(128);
  });

  it("applies matte to RGBA while preserving RGB and multiplying source alpha", () => {
    const src = new Uint8ClampedArray([
      10, 20, 30, 255,
      40, 50, 60, 128
    ]);
    const matte = new Uint8ClampedArray([0, 255]);
    const out = applyAlphaMatteToRgba(src, matte);
    expect(Array.from(out.slice(0, 4))).toEqual([10, 20, 30, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([40, 50, 60, 128]);
  });

  it("detects transparency and scales alpha cleanly for 2x and 4x upscaling", () => {
    const opaque = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]);
    expect(hasTransparency(opaque)).toBe(false);

    const cutout = new Uint8ClampedArray([
      10, 20, 30, 0,
      40, 50, 60, 255
    ]);
    expect(hasTransparency(cutout)).toBe(true);

    // 2x upscale of 2x1 -> 4x2: left edge stays 0, right edge stays 255, interior interpolates
    expect(sampleUpscaledAlpha(cutout, 2, 1, 0, 0, 2)).toBe(0);
    expect(sampleUpscaledAlpha(cutout, 2, 1, 3, 0, 2)).toBe(255);
    const midLeft = sampleUpscaledAlpha(cutout, 2, 1, 1, 0, 2);
    const midRight = sampleUpscaledAlpha(cutout, 2, 1, 2, 0, 2);
    expect(midLeft).toBeGreaterThan(0);
    expect(midLeft).toBeLessThan(midRight);
    expect(midRight).toBeLessThan(255);

    // 4x upscale preserves 0 at outer left and 255 at outer right
    expect(sampleUpscaledAlpha(cutout, 2, 1, 0, 0, 4)).toBe(0);
    expect(sampleUpscaledAlpha(cutout, 2, 1, 7, 0, 4)).toBe(255);
  });

  it("matches refineAlphaMatte and applyAlphaMatteToRgba bit-for-bit with Into helpers", () => {
    const w = 6;
    const h = 4;
    const total = w * h;
    const raw = new Uint8ClampedArray(total);
    const srcRgba = new Uint8ClampedArray(total * 4);
    const touchup = new Uint8ClampedArray(total * 4);

    for (let i = 0; i < total; i++) {
      raw[i] = Math.round(((i % w) / (w - 1)) * 255);
      srcRgba[i * 4] = (i * 17) % 256;
      srcRgba[i * 4 + 1] = (i * 31) % 256;
      srcRgba[i * 4 + 2] = (i * 47) % 256;
      srcRgba[i * 4 + 3] = i % 3 === 0 ? 180 : 255;
    }
    // Keep pixel 0, partial remove pixel 7, full remove pixel 23
    touchup[0] = 255; touchup[3] = 255;
    touchup[7 * 4] = 0; touchup[7 * 4 + 3] = 128;
    touchup[23 * 4] = 0; touchup[23 * 4 + 3] = 255;

    const outMatte = new Uint8ClampedArray(total);
    const blurTmp = new Uint8ClampedArray(total);
    const blurDst = new Uint8ClampedArray(total);
    const outRgba = new Uint8ClampedArray(total * 4);

    const cases: Array<{ label: string; threshold: number; feather: number; useTouchup: boolean }> = [
      { label: "identity", threshold: 50, feather: 0, useTouchup: false },
      { label: "choke", threshold: 78, feather: 0, useTouchup: false },
      { label: "expand", threshold: 22, feather: 0, useTouchup: false },
      { label: "feather", threshold: 50, feather: 4, useTouchup: false },
      { label: "choke+feather+touchup", threshold: 68, feather: 3, useTouchup: true },
      { label: "expand+feather+touchup", threshold: 30, feather: 5, useTouchup: true }
    ];

    for (const c of cases) {
      const tu = c.useTouchup ? touchup : undefined;
      const expectedMatte = refineAlphaMatte(raw, w, h, c.threshold, c.feather, tu);
      const actualMatte = refineAlphaMatteInto(raw, outMatte, w, h, c.threshold, c.feather, tu, {
        blurTmp,
        blurDst
      });
      expect(actualMatte, c.label).toBe(outMatte);
      expect(Array.from(actualMatte), c.label).toEqual(Array.from(expectedMatte));

      const expectedRgba = applyAlphaMatteToRgba(srcRgba, expectedMatte);
      const actualRgba = applyAlphaMatteToRgbaInto(srcRgba, actualMatte, outRgba);
      expect(actualRgba, c.label).toBe(outRgba);
      expect(Array.from(actualRgba), c.label).toEqual(Array.from(expectedRgba));
    }

    // boxBlurAlphaInto radius <= 0 copies input cleanly
    const copied = boxBlurAlphaInto(raw, blurTmp, blurDst, w, h, 0);
    expect(copied).toBe(blurDst);
    expect(Array.from(copied)).toEqual(Array.from(raw));
  });

  it("returns an exclusively owned ArrayBuffer-backed array from applyAlphaMatteToRgba", () => {
    const src = new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 128]);
    const matte = new Uint8ClampedArray([128, 255]);
    const out = applyAlphaMatteToRgba(src, matte);
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(src.buffer);
  });

  it("scales feather radius for proxy previews while keeping subtle feather visible", () => {
    expect(scaleFeatherForProxy(0, 0.25)).toBe(0);
    expect(scaleFeatherForProxy(-2, 0.5)).toBe(0);
    expect(scaleFeatherForProxy(6, 1)).toBe(6);
    expect(scaleFeatherForProxy(12, 1 / 3)).toBeCloseTo(4, 6);
    expect(scaleFeatherForProxy(1, 0.2)).toBe(1);
    expect(scaleFeatherForProxy(2, 0.25)).toBe(1);
  });

  it("resizes single-channel uint8 alpha mattes cleanly", () => {
    const src = new Uint8ClampedArray([
      0, 255,
      0, 255
    ]);
    const same = resizeAlphaUint8(src, 2, 2, 2, 2);
    expect(Array.from(same)).toEqual([0, 255, 0, 255]);
    expect(same).not.toBe(src);

    const src4x2 = new Uint8ClampedArray([
      0, 0, 255, 255,
      0, 0, 255, 255
    ]);
    const down = resizeAlphaUint8(src4x2, 4, 2, 2, 1);
    expect(Array.from(down)).toEqual([0, 255]);
  });
});

describe("createCutoutPreviewContext", () => {
  it("caps 4K proxy at 1280px and reuses canvases and buffers with zero per-render reallocations", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });
    const proxyDims = computePreviewProxyDimensions(3840, 2160, 1920, 1080, 2);
    expect(proxyDims.width).toBe(MAX_PREVIEW_PROXY_EDGE);
    expect(proxyDims.height).toBe(720);

    // Use lightweight dimensions scaled down by 16x to keep unit test fast while testing exact proxy reuse semantics
    const srcW = 16;
    const srcH = 9;
    const srcPixels = new Uint8ClampedArray(srcW * srcH * 4).fill(200);
    const rawAlpha = new Uint8ClampedArray(srcW * srcH).fill(180);
    const srcCanvas = createPixelCanvas(srcW, srcH, srcPixels);

    ctx.syncSource(srcCanvas, rawAlpha, 8, 4);
    expect(ctx.width).toBe(8);
    expect(ctx.height).toBe(4);
    expect(ctx.scale).toBeCloseTo(0.5, 6);
    expect(ctx.proxyRawAlpha).not.toBe(rawAlpha);

    const outCanvas1 = ctx.render(4, 50, null);
    const outBuffer1 = ctx.outputBuffer;
    const canvasesAfterInit = metrics.canvasesCreated;
    const createImageDataAfterInit = metrics.createImageDataCalls;
    const getImageDataAfterInit = metrics.getImageDataCalls;

    // Repeated slider ticks with no touch-up reuse all canvases and buffers and skip touch-up reads
    const outCanvas2 = ctx.render(6, 65, null);
    const outCanvas3 = ctx.render(2, 35, undefined);
    expect(outCanvas2).toBe(outCanvas1);
    expect(outCanvas3).toBe(outCanvas1);
    expect(ctx.outputBuffer).toBe(outBuffer1);
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterInit);
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterInit);

    // Re-syncing identical source + dimensions is a no-op
    ctx.syncSource(srcCanvas, rawAlpha, 8, 4);
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterInit);

    // Dispose releases canvases and resets state
    ctx.dispose();
    expect(ctx.width).toBe(0);
    expect(ctx.height).toBe(0);
    expect(ctx.outputCanvas).toBeNull();
    expect(ctx.outputBuffer).toBeNull();
    expect(ctx.proxyRawAlpha).toBeNull();
  });

  it("reuses rawAlpha directly at scale=1 and caches/invalidates touch-up strokes", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    const srcPixels = new Uint8ClampedArray([
      10, 20, 30, 255,
      40, 50, 60, 255,
      70, 80, 90, 255,
      100, 110, 120, 255
    ]);
    const rawAlpha = new Uint8ClampedArray([0, 64, 192, 255]);
    const touchupPixels = new Uint8ClampedArray(4 * 4);
    // Keep pixel 0 (R=255, A=255)
    touchupPixels[0] = 255;
    touchupPixels[3] = 255;

    const srcCanvas = createPixelCanvas(4, 1, srcPixels);
    const touchupCanvas = createPixelCanvas(4, 1, touchupPixels);

    ctx.syncSource(srcCanvas, rawAlpha, 4, 1);
    expect(ctx.scale).toBe(1);
    expect(ctx.proxyRawAlpha).toBe(rawAlpha);

    // Render without touch-up: skips touch-up canvas creation and readback
    const readsAfterSync = metrics.getImageDataCalls;
    ctx.render(0, 50, null);
    expect(metrics.getImageDataCalls).toBe(readsAfterSync);
    const expectedNoTouchup = applyAlphaMatteToRgba(srcPixels, refineAlphaMatte(rawAlpha, 4, 1, 50, 0));
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedNoTouchup));

    // Render with touch-up: reads touch-up once and caches it
    ctx.render(0, 50, touchupCanvas);
    expect(metrics.getImageDataCalls).toBe(readsAfterSync + 1);
    const expectedWithTouchup = applyAlphaMatteToRgba(
      srcPixels,
      refineAlphaMatte(rawAlpha, 4, 1, 50, 0, touchupPixels)
    );
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedWithTouchup));

    // Second render with same touchupCanvas reuses cached pixels
    ctx.render(0, 60, touchupCanvas);
    expect(metrics.getImageDataCalls).toBe(readsAfterSync + 1);

    // Mutate touch-up and invalidate: re-reads touch-up canvas and updates output
    touchupPixels[3 * 4] = 0;
    touchupPixels[3 * 4 + 3] = 255; // Remove pixel 3
    ctx.invalidateTouchup();
    ctx.render(0, 50, touchupCanvas);
    expect(metrics.getImageDataCalls).toBe(readsAfterSync + 2);
    const expectedAfterInvalidation = applyAlphaMatteToRgba(
      srcPixels,
      refineAlphaMatte(rawAlpha, 4, 1, 50, 0, touchupPixels)
    );
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedAfterInvalidation));
  });

  it("parses 3-digit and 6-digit hex colors with safe fallback", () => {
    expect(parseHexColor("#fff")).toEqual([255, 255, 255]);
    expect(parseHexColor("#0f8")).toEqual([0, 255, 136]);
    expect(parseHexColor("#1e293b")).toEqual([30, 41, 59]);
    expect(parseHexColor("invalid", [12, 34, 56])).toEqual([12, 34, 56]);
  });

  it("keeps transparent backdrop without drop shadow identical to applyAlphaMatteToRgba", () => {
    const src = new Uint8ClampedArray([
      200, 100, 50, 255,
      10, 20, 30, 200,
      90, 80, 70, 255,
      15, 25, 35, 128
    ]);
    const matte = new Uint8ClampedArray([0, 128, 255, 64]);
    const expected = applyAlphaMatteToRgba(src, matte);
    const actual = compositeCutoutRgba(src, matte, 2, 2, {
      backdrop: { mode: "transparent" },
      shadow: { enabled: false, opacity: 35, blur: 8, offsetX: 0, offsetY: 8 }
    });
    expect(Array.from(actual)).toEqual(Array.from(expected));
  });

  it("composites subject over solid white, black, and custom color backdrops", () => {
    const src = new Uint8ClampedArray([
      255, 0, 0, 255, // subject pixel
      0, 255, 0, 255  // background pixel
    ]);
    const matte = new Uint8ClampedArray([255, 0]);

    const overWhite = compositeCutoutRgba(src, matte, 2, 1, {
      backdrop: { mode: "solid", solidColor: "#ffffff" }
    });
    expect(Array.from(overWhite.slice(0, 4))).toEqual([255, 0, 0, 255]);
    expect(Array.from(overWhite.slice(4, 8))).toEqual([255, 255, 255, 255]);

    const overBlack = compositeCutoutRgba(src, matte, 2, 1, {
      backdrop: { mode: "solid", solidColor: "#000000" }
    });
    expect(Array.from(overBlack.slice(4, 8))).toEqual([0, 0, 0, 255]);

    const overCustom = compositeCutoutRgba(src, matte, 2, 1, {
      backdrop: { mode: "solid", solidColor: "#102030" }
    });
    expect(Array.from(overCustom.slice(4, 8))).toEqual([16, 32, 48, 255]);
  });

  it("generates and composites linear and radial gradient backdrops", () => {
    const linear = generateGradientBackdrop(3, 1, "#000000", "#ffffff", "linear", 90);
    expect(Array.from(linear.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(linear[4]).toBeGreaterThan(100);
    expect(linear[4]).toBeLessThan(155);
    expect(Array.from(linear.slice(8, 12))).toEqual([255, 255, 255, 255]);

    const radial = generateGradientBackdrop(3, 3, "#ff0000", "#0000ff", "radial", 0);
    // Center pixel (1,1) = index 4 should be start color (#ff0000)
    expect(Array.from(radial.slice(16, 20))).toEqual([255, 0, 0, 255]);
    // Corner pixel (0,0) = index 0 should be end color (#0000ff)
    expect(Array.from(radial.slice(0, 4))).toEqual([0, 0, 255, 255]);

    const src = new Uint8ClampedArray(3 * 4).fill(255);
    const matte = new Uint8ClampedArray([0, 255, 0]);
    const comp = compositeCutoutRgba(src, matte, 3, 1, {
      backdrop: { mode: "gradient", gradientType: "linear", gradientStart: "#000000", gradientEnd: "#ffffff", gradientAngle: 90 }
    });
    expect(Array.from(comp.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(comp.slice(4, 8))).toEqual([255, 255, 255, 255]);
    expect(Array.from(comp.slice(8, 12))).toEqual([255, 255, 255, 255]);
  });

  it("composites subject over uploaded background image and blurred-original bokeh", () => {
    // 4x1 image: bright red subject at x=1, blue background elsewhere
    const src = new Uint8ClampedArray([
      0, 0, 200, 255,
      240, 20, 20, 255,
      0, 0, 200, 255,
      0, 0, 200, 255
    ]);
    const matte = new Uint8ClampedArray([0, 255, 0, 0]);
    const bgImg = new Uint8ClampedArray([
      10, 20, 30, 255,
      40, 50, 60, 255,
      70, 80, 90, 255,
      100, 110, 120, 255
    ]);

    const overImage = compositeCutoutRgba(src, matte, 4, 1, {
      backdrop: { mode: "image", backgroundRgba: bgImg }
    });
    expect(Array.from(overImage.slice(0, 4))).toEqual([10, 20, 30, 255]);
    expect(Array.from(overImage.slice(4, 8))).toEqual([240, 20, 20, 255]);
    expect(Array.from(overImage.slice(12, 16))).toEqual([100, 110, 120, 255]);

    const blurred = blurRgba(src, 4, 1, 2);
    expect(blurred[0]).toBeGreaterThan(0); // red bled into neighbor
    const overBokeh = compositeCutoutRgba(src, matte, 4, 1, {
      backdrop: { mode: "blur", blurRadius: 2 }
    });
    // Subject stays crisp red, background pixel (x=0) gets blurred original
    expect(Array.from(overBokeh.slice(4, 8))).toEqual([240, 20, 20, 255]);
    expect(overBokeh[0]).toBeGreaterThan(0);
    expect(overBokeh[3]).toBe(255);
  });

  it("renders offset blurred drop shadow behind subject on both transparent and opaque backdrops", () => {
    // 5x5 canvas with single subject pixel at (1, 1)
    const w = 5;
    const h = 5;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 255;
      src[i * 4 + 1] = 255;
      src[i * 4 + 2] = 255;
      src[i * 4 + 3] = 255;
    }
    const matte = new Uint8ClampedArray(w * h);
    matte[1 * w + 1] = 255;

    const shadow = { enabled: true, opacity: 50, blur: 0, offsetX: 2, offsetY: 1, color: "#000000" };
    const shadowAlpha = createDropShadowAlpha(matte, w, h, shadow);
    // Offset (+2, +1) moves (1,1) to (3,2)
    expect(shadowAlpha[2 * w + 3]).toBe(128);
    expect(shadowAlpha[1 * w + 1]).toBe(0);

    // Transparent backdrop with drop shadow
    const onTransparent = compositeCutoutRgba(src, matte, w, h, {
      backdrop: { mode: "transparent" },
      shadow
    });
    // Subject pixel remains white & opaque
    expect(Array.from(onTransparent.slice((1 * w + 1) * 4, (1 * w + 1) * 4 + 4))).toEqual([255, 255, 255, 255]);
    // Shadow pixel at (3,2) is semi-transparent black
    expect(Array.from(onTransparent.slice((2 * w + 3) * 4, (2 * w + 3) * 4 + 4))).toEqual([0, 0, 0, 128]);

    // Opaque white backdrop with drop shadow
    const onWhite = compositeCutoutRgba(src, matte, w, h, {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      shadow
    });
    // Shadow pixel at (3,2) darkens white backdrop to ~127 while staying fully opaque
    const shIdx = (2 * w + 3) * 4;
    expect(onWhite[shIdx]).toBeLessThan(140);
    expect(onWhite[shIdx]).toBeGreaterThan(115);
    expect(onWhite[shIdx + 3]).toBe(255);
  });

  it("converts refined matte into black-and-white maskCanvas convention for subject and background", () => {
    const matte = new Uint8ClampedArray([255, 128, 0]);

    const subjectMask = matteToMaskCanvasRgba(matte, "subject");
    // Subject (255) -> black (0,0,0,255); feathered (128) -> (127,127,127,255); background (0) -> white (255,255,255,255)
    expect(Array.from(subjectMask.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(subjectMask.slice(4, 8))).toEqual([127, 127, 127, 255]);
    expect(Array.from(subjectMask.slice(8, 12))).toEqual([255, 255, 255, 255]);

    const bgMask = matteToMaskCanvasRgba(matte, "background");
    // Subject (255) -> white (255,255,255,255); feathered (128) -> (128,128,128,255); background (0) -> black (0,0,0,255)
    expect(Array.from(bgMask.slice(0, 4))).toEqual([255, 255, 255, 255]);
    expect(Array.from(bgMask.slice(4, 8))).toEqual([128, 128, 128, 255]);
    expect(Array.from(bgMask.slice(8, 12))).toEqual([0, 0, 0, 255]);
  });

  it("matches compositeCutoutRgba bit-for-bit in compositeCutoutRgbaInto while reusing scratch buffers", () => {
    const w = 6;
    const h = 5;
    const total = w * h;
    const src = new Uint8ClampedArray(total * 4);
    const matte = new Uint8ClampedArray(total);
    const bgRgba = new Uint8ClampedArray(total * 4);

    for (let i = 0; i < total; i++) {
      src[i * 4] = (i * 23) % 256;
      src[i * 4 + 1] = (i * 41) % 256;
      src[i * 4 + 2] = (i * 67) % 256;
      src[i * 4 + 3] = i % 4 === 0 ? 190 : 255;
      matte[i] = i >= 7 && i <= 16 ? 255 : i === 6 ? 128 : 0;
      bgRgba[i * 4] = (i * 11) % 256;
      bgRgba[i * 4 + 1] = (i * 29) % 256;
      bgRgba[i * 4 + 2] = (i * 53) % 256;
      bgRgba[i * 4 + 3] = 255;
    }

    const out = new Uint8ClampedArray(total * 4);
    const scratch = {
      shadowAlpha: new Uint8ClampedArray(total),
      blurTmp: new Uint8ClampedArray(total),
      blurDst: new Uint8ClampedArray(total)
    };

    const cases = [
      {
        label: "transparent no shadow",
        options: { backdrop: { mode: "transparent" as const } }
      },
      {
        label: "transparent zero-opacity shadow",
        options: {
          backdrop: { mode: "transparent" as const },
          shadow: { enabled: true, opacity: 0, blur: 4, offsetX: 1, offsetY: 1, color: "#000000" }
        }
      },
      {
        label: "transparent active blurred shadow",
        options: {
          backdrop: { mode: "transparent" as const },
          shadow: { enabled: true, opacity: 45, blur: 3, offsetX: 2, offsetY: 1, color: "#112233" }
        }
      },
      {
        label: "solid with shadow",
        options: {
          backdrop: { mode: "solid" as const, solidColor: "#f4e6d4" },
          shadow: { enabled: true, opacity: 35, blur: 2, offsetX: -1, offsetY: 2, color: "#000000" }
        }
      },
      {
        label: "linear gradient with shadow",
        options: {
          backdrop: {
            mode: "gradient" as const,
            gradientType: "linear" as const,
            gradientStart: "#f4e6d4",
            gradientEnd: "#c86d51",
            gradientAngle: 135
          },
          shadow: { enabled: true, opacity: 40, blur: 2, offsetX: 0, offsetY: 2, color: "#000000" }
        }
      },
      {
        label: "radial gradient without shadow",
        options: {
          backdrop: {
            mode: "gradient" as const,
            gradientType: "radial" as const,
            gradientStart: "#ffffff",
            gradientEnd: "#1e293b",
            gradientAngle: 0
          },
          shadow: { enabled: false, opacity: 50, blur: 4, offsetX: 2, offsetY: 2 }
        }
      },
      {
        label: "blur backdrop with shadow",
        options: {
          backdrop: { mode: "blur" as const, blurRadius: 3 },
          shadow: { enabled: true, opacity: 30, blur: 1, offsetX: 1, offsetY: 1 }
        }
      },
      {
        label: "image backdrop with shadow",
        options: {
          backdrop: { mode: "image" as const, backgroundRgba: bgRgba },
          shadow: { enabled: true, opacity: 55, blur: 0, offsetX: 1, offsetY: 2 }
        }
      }
    ];

    for (const c of cases) {
      const expected = compositeCutoutRgba(src, matte, w, h, c.options);
      const actual = compositeCutoutRgbaInto(src, matte, out, w, h, c.options, scratch);
      expect(actual, c.label).toBe(out);
      expect(Array.from(actual), c.label).toEqual(Array.from(expected));
    }

    // createDropShadowAlphaInto clears stale shadow pixels when reused
    const shadow = { enabled: true, opacity: 60, blur: 2, offsetX: 1, offsetY: 1 };
    const expectedShadow = createDropShadowAlpha(matte, w, h, shadow);
    scratch.shadowAlpha.fill(255);
    const actualShadow = createDropShadowAlphaInto(matte, scratch.shadowAlpha, w, h, shadow, scratch);
    expect(actualShadow).toBe(scratch.shadowAlpha);
    expect(Array.from(actualShadow)).toEqual(Array.from(expectedShadow));
  });

  it("composites all five backdrop modes, scales blur & shadow by proxy scale, caches buffers, and cleans up on dispose", () => {
    const createdCanvases: HTMLCanvasElement[] = [];
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0,
      createdCanvases
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    // 10x10 full-res source synced to 5x5 proxy (scale = 0.5)
    const srcW = 10;
    const srcH = 10;
    const srcPixels = new Uint8ClampedArray(srcW * srcH * 4);
    const rawAlpha = new Uint8ClampedArray(srcW * srcH);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const p = y * srcW + x;
        const isSubject = x >= 2 && x <= 3 && y >= 2 && y <= 3;
        srcPixels[p * 4] = isSubject ? 240 : 20;
        srcPixels[p * 4 + 1] = isSubject ? 40 : 180;
        srcPixels[p * 4 + 2] = isSubject ? 30 : 220;
        srcPixels[p * 4 + 3] = 255;
        rawAlpha[p] = isSubject ? 255 : 0;
      }
    }
    const srcCanvas = createPixelCanvas(srcW, srcH, srcPixels);
    ctx.syncSource(srcCanvas, rawAlpha, 5, 5);
    expect(ctx.scale).toBeCloseTo(0.5, 6);

    // 1. Transparent with disabled shadow preserves transparency (checkerboard)
    const out1 = ctx.render(0, 50, null, {
      backdrop: { mode: "transparent" },
      shadow: { enabled: false, opacity: 40, blur: 8, offsetX: 4, offsetY: 4 }
    });
    const outBuffer = ctx.outputBuffer!;
    expect(out1).not.toBeNull();
    // Background pixel (0,0) is transparent; subject pixel (1,1) is opaque
    expect(outBuffer[3]).toBe(0);
    expect(outBuffer[(1 * 5 + 1) * 4 + 3]).toBe(255);

    // Transparent with zero-opacity enabled shadow also preserves transparency
    ctx.render(0, 50, null, {
      backdrop: { mode: "transparent" },
      shadow: { enabled: true, opacity: 0, blur: 8, offsetX: 4, offsetY: 4 }
    });
    expect(outBuffer[3]).toBe(0);

    const canvasesBeforeBackdrops = metrics.canvasesCreated;
    const createImageDataBefore = metrics.createImageDataCalls;
    const getImageDataBefore = metrics.getImageDataCalls;

    // 2. Solid backdrop updates live with zero allocations
    ctx.render(0, 50, null, {
      backdrop: { mode: "solid", solidColor: "#102030" },
      shadow: { enabled: false, opacity: 35, blur: 16, offsetX: 0, offsetY: 12 }
    });
    expect(Array.from(outBuffer.slice(0, 4))).toEqual([16, 32, 48, 255]);
    expect(ctx.outputBuffer).toBe(outBuffer);
    expect(metrics.canvasesCreated).toBe(canvasesBeforeBackdrops);
    expect(metrics.createImageDataCalls).toBe(createImageDataBefore);
    expect(metrics.getImageDataCalls).toBe(getImageDataBefore);

    // 3. Gradient backdrop (linear & radial) updates live with zero allocations
    ctx.render(0, 50, null, {
      backdrop: {
        mode: "gradient",
        gradientType: "linear",
        gradientStart: "#000000",
        gradientEnd: "#ffffff",
        gradientAngle: 90
      }
    });
    expect(Array.from(outBuffer.slice(0, 4))).toEqual([0, 0, 0, 255]);
    expect(Array.from(outBuffer.slice(4 * 4, 4 * 4 + 4))).toEqual([255, 255, 255, 255]);
    expect(metrics.canvasesCreated).toBe(canvasesBeforeBackdrops);

    // 4. Blur backdrop scales blurRadius by proxy scale (0.5)
    ctx.render(0, 50, null, {
      backdrop: { mode: "blur", blurRadius: 4 }
    });
    // Subject at (1,1) stays crisp red; neighbor (0,1) receives blurred red bleed
    expect(outBuffer[(1 * 5 + 1) * 4]).toBe(240);
    expect(outBuffer[(1 * 5 + 0) * 4]).toBeGreaterThan(20);
    expect(outBuffer[(1 * 5 + 0) * 4 + 3]).toBe(255);

    // 5. Drop shadow scales offsetX/offsetY and blur by proxy scale (0.5)
    // Full-res offset (+4, +2) -> proxy offset (+2, +1), moving subject at (1,1) to shadow at (3,2)
    ctx.render(0, 50, null, {
      backdrop: { mode: "transparent" },
      shadow: { enabled: true, opacity: 50, blur: 0, offsetX: 4, offsetY: 2, color: "#000000" }
    });
    expect(Array.from(outBuffer.slice((2 * 5 + 3) * 4, (2 * 5 + 3) * 4 + 4))).toEqual([0, 0, 0, 128]);
    // Full-res position (5,3) isn't even inside 5x5, and (2,1) has no shadow
    expect(outBuffer[(1 * 5 + 2) * 4 + 3]).toBe(0);
    expect(metrics.canvasesCreated).toBe(canvasesBeforeBackdrops);
    expect(metrics.createImageDataCalls).toBe(createImageDataBefore);
    expect(metrics.getImageDataCalls).toBe(getImageDataBefore);

    // 6. Image backdrop cover-fits uploaded background canvas and caches it
    const bgPixels = new Uint8ClampedArray(20 * 10 * 4);
    for (let i = 0; i < 20 * 10; i++) {
      bgPixels[i * 4] = 80;
      bgPixels[i * 4 + 1] = 120;
      bgPixels[i * 4 + 2] = 160;
      bgPixels[i * 4 + 3] = 255;
    }
    const bgCanvas = createPixelCanvas(20, 10, bgPixels);
    const readsBeforeBg = metrics.getImageDataCalls;
    ctx.render(0, 50, null, { backdrop: { mode: "image" } }, bgCanvas);
    expect(metrics.getImageDataCalls).toBe(readsBeforeBg + 1);
    expect(Array.from(outBuffer.slice(0, 4))).toEqual([80, 120, 160, 255]);
    // Verify cover-fit drawImage arguments for 20x10 bg into 5x5 proxy: scale=0.5, drawW=10, drawH=5, dx=-2.5, dy=0
    expect(metrics.lastDrawImageArgs).toEqual([bgCanvas, -2.5, 0, 10, 5]);

    // Second render with same bgCanvas reuses cached buffer (no extra getImageData)
    ctx.render(
      0,
      50,
      null,
      {
        backdrop: { mode: "image" },
        shadow: { enabled: true, opacity: 30, blur: 4, offsetX: 2, offsetY: 2 }
      },
      bgCanvas
    );
    expect(metrics.getImageDataCalls).toBe(readsBeforeBg + 1);

    // Clearing bgCanvas falls back to transparent
    ctx.render(0, 50, null, { backdrop: { mode: "image" } }, null);
    expect(outBuffer[3]).toBe(0);

    // 7. Dispose releases all proxy canvases including bgProxyCanvas
    ctx.dispose();
    expect(ctx.width).toBe(0);
    expect(ctx.height).toBe(0);
    expect(ctx.outputCanvas).toBeNull();
    expect(ctx.outputBuffer).toBeNull();
    expect(ctx.proxyRawAlpha).toBeNull();
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
  });

  it("caches refined proxy matte across backdrop and shadow drags and invalidates on edge or touch-up changes", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    const srcPixels = new Uint8ClampedArray([
      255, 0, 0, 255,
      0, 255, 0, 255
    ]);
    const rawAlpha = new Uint8ClampedArray([255, 0]);
    const srcCanvas = createPixelCanvas(2, 1, srcPixels);

    // At scale=1, proxyRawAlpha aliases rawAlpha directly
    ctx.syncSource(srcCanvas, rawAlpha, 2, 1);
    ctx.render(0, 50, null, { backdrop: { mode: "solid", solidColor: "#ffffff" } });
    expect(Array.from(ctx.outputBuffer!.slice(4, 8))).toEqual([255, 255, 255, 255]);

    // Mutate rawAlpha in-place: because feather/threshold/touchup are unchanged, cached matte is reused
    rawAlpha[1] = 255;
    ctx.render(0, 50, null, { backdrop: { mode: "solid", solidColor: "#112233" } });
    // Pixel 1 still uses cached matte (0), showing the new solid backdrop color
    expect(Array.from(ctx.outputBuffer!.slice(4, 8))).toEqual([17, 34, 51, 255]);

    // Changing threshold invalidates cached matte and picks up updated alpha
    ctx.render(0, 51, null, { backdrop: { mode: "solid", solidColor: "#112233" } });
    expect(Array.from(ctx.outputBuffer!.slice(4, 8))).toEqual([0, 255, 0, 255]);
  });

  it("maps points forward and backward accurately across translation, scale, rotation, and flip", () => {
    const t = {
      offsetX: 18,
      offsetY: -12,
      scale: 1.35,
      rotationDeg: -27,
      flipH: true,
      flipV: false
    };
    expect(isIdentityCutoutTransform(DEFAULT_CUTOUT_TRANSFORM)).toBe(true);
    expect(isIdentityCutoutTransform(t)).toBe(false);

    const w = 200;
    const h = 150;
    const srcPt = { x: 64, y: 102 };
    const canvasPt = mapPointToCutoutCanvas(srcPt, w, h, t);
    const roundTrip = mapPointToCutoutSource(canvasPt, w, h, t);
    expect(roundTrip.x).toBeCloseTo(srcPt.x, 5);
    expect(roundTrip.y).toBeCloseTo(srcPt.y, 5);

    // Center & Fit helpers center an off-center subject onto canvas center
    const offCenterBounds = { x: 10, y: 20, width: 40, height: 30 };
    const centered = computeCenterTransform(offCenterBounds, w, h, { ...DEFAULT_CUTOUT_TRANSFORM, scale: 1.5 });
    const mappedCenter = mapPointToCutoutCanvas(
      { x: offCenterBounds.x + offCenterBounds.width / 2, y: offCenterBounds.y + offCenterBounds.height / 2 },
      w,
      h,
      centered
    );
    expect(Math.abs(mappedCenter.x - w / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(mappedCenter.y - h / 2)).toBeLessThanOrEqual(1);

    const fitted = computeFitTransform(offCenterBounds, w, h, DEFAULT_CUTOUT_TRANSFORM, 0.8);
    expect(fitted.scale).toBeGreaterThan(1);
    const fittedCenter = mapPointToCutoutCanvas(
      { x: offCenterBounds.x + offCenterBounds.width / 2, y: offCenterBounds.y + offCenterBounds.height / 2 },
      w,
      h,
      fitted
    );
    expect(Math.abs(fittedCenter.x - w / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(fittedCenter.y - h / 2)).toBeLessThanOrEqual(1);
  });

  it("transforms subject pixels with translation and flip while preserving identity parity", () => {
    const w = 10;
    const h = 10;
    const srcRgba = new Uint8ClampedArray(w * h * 4);
    const matte = new Uint8ClampedArray(w * h);
    // 2x2 red square at (2, 2)
    for (let y = 2; y <= 3; y++) {
      for (let x = 2; x <= 3; x++) {
        const p = y * w + x;
        matte[p] = 255;
        srcRgba[p * 4] = 220;
        srcRgba[p * 4 + 1] = 40;
        srcRgba[p * 4 + 2] = 60;
        srcRgba[p * 4 + 3] = 255;
      }
    }

    // Identity matches applyAlphaMatteToRgba bit-for-bit
    const identityOut = compositeCutoutRgba(srcRgba, matte, w, h, {
      backdrop: { mode: "transparent" },
      transform: DEFAULT_CUTOUT_TRANSFORM,
      outline: { enabled: false, width: 10, color: "#ffffff", opacity: 100 }
    });
    expect(Array.from(identityOut)).toEqual(Array.from(applyAlphaMatteToRgba(srcRgba, matte)));

    // Translate +3px right, +2px down -> square moves to (5, 4)
    const moved = compositeCutoutRgba(srcRgba, matte, w, h, {
      backdrop: { mode: "transparent" },
      transform: { ...DEFAULT_CUTOUT_TRANSFORM, offsetX: 3, offsetY: 2 }
    });
    expect(moved[(2 * w + 2) * 4 + 3]).toBe(0);
    expect(moved[(4 * w + 5) * 4]).toBe(220);
    expect(moved[(4 * w + 5) * 4 + 3]).toBe(255);

    // Horizontal flip mirrors (2,2)-(3,3) around center x=5 to (6,2)-(7,3)
    const flipped = compositeCutoutRgba(srcRgba, matte, w, h, {
      backdrop: { mode: "transparent" },
      transform: { ...DEFAULT_CUTOUT_TRANSFORM, flipH: true }
    });
    expect(flipped[(2 * w + 2) * 4 + 3]).toBe(0);
    expect(flipped[(2 * w + 7) * 4]).toBe(220);
    expect(flipped[(2 * w + 7) * 4 + 3]).toBe(255);
  });

  it("renders smooth circular sticker outline behind subject and above drop shadow", () => {
    const w = 21;
    const h = 21;
    const srcRgba = new Uint8ClampedArray(w * h * 4);
    const matte = new Uint8ClampedArray(w * h);
    // 3x3 green square centered at (10, 10)
    for (let y = 9; y <= 11; y++) {
      for (let x = 9; x <= 11; x++) {
        const p = y * w + x;
        matte[p] = 255;
        srcRgba[p * 4] = 20;
        srcRgba[p * 4 + 1] = 200;
        srcRgba[p * 4 + 2] = 80;
        srcRgba[p * 4 + 3] = 255;
      }
    }

    const outlineBuf = new Uint8ClampedArray(w * h);
    createOutlineAlphaInto(matte, outlineBuf, w, h, 3);
    // 2px outside subject is solid outline
    expect(outlineBuf[10 * w + 13]).toBe(255);
    // Far corner is 0
    expect(outlineBuf[0]).toBe(0);

    // Composite white outline + black drop shadow offset right by +4px
    const out = compositeCutoutRgba(srcRgba, matte, w, h, {
      backdrop: { mode: "transparent" },
      outline: { enabled: true, width: 3, color: "#ffffff", opacity: 100 },
      shadow: { enabled: true, opacity: 80, blur: 0, offsetX: 4, offsetY: 0, color: "#000000" }
    });

    // Center pixel is subject green (above outline)
    const centerIdx = (10 * w + 10) * 4;
    expect(out[centerIdx]).toBe(20);
    expect(out[centerIdx + 1]).toBe(200);
    expect(out[centerIdx + 2]).toBe(80);
    expect(out[centerIdx + 3]).toBe(255);

    // Pixel 2px to the right of subject (x=13) is pure white outline (above shadow)
    const outlineIdx = (10 * w + 13) * 4;
    expect(out[outlineIdx]).toBe(255);
    expect(out[outlineIdx + 1]).toBe(255);
    expect(out[outlineIdx + 2]).toBe(255);
    expect(out[outlineIdx + 3]).toBe(255);

    // Pixel at x=17 (4px right of outline edge at x=14) has drop shadow following the outlined silhouette
    const shadowIdx = (10 * w + 17) * 4;
    expect(out[shadowIdx]).toBe(0);
    expect(out[shadowIdx + 3]).toBeGreaterThan(150);
  });

  it("trims to subject bounds with padding (padded on transparent, clamped on opaque, safe on empty matte)", () => {
    const w = 20;
    const h = 20;
    const srcRgba = new Uint8ClampedArray(w * h * 4);
    const matte = new Uint8ClampedArray(w * h);
    // Subject at x=1..4, y=2..5 (4x4)
    for (let y = 2; y <= 5; y++) {
      for (let x = 1; x <= 4; x++) {
        const p = y * w + x;
        matte[p] = 255;
        srcRgba[p * 4] = 100;
        srcRgba[p * 4 + 1] = 150;
        srcRgba[p * 4 + 2] = 200;
        srcRgba[p * 4 + 3] = 255;
      }
    }

    // Transparent backdrop with 4px padding: extends beyond left edge cleanly -> 4 + 8 = 12x12
    const trimmedTrans = compositeCutoutResult(srcRgba, matte, w, h, {
      backdrop: { mode: "transparent" },
      trim: { enabled: true, padding: 4 }
    });
    expect(trimmedTrans.width).toBe(12);
    expect(trimmedTrans.height).toBe(12);
    // Top-left padding pixel is transparent, subject starts at (4, 4)
    expect(trimmedTrans.rgba[3]).toBe(0);
    expect(trimmedTrans.rgba[(4 * 12 + 4) * 4]).toBe(100);
    expect(trimmedTrans.rgba[(4 * 12 + 4) * 4 + 3]).toBe(255);

    // Solid backdrop with 4px padding: clamped to [0..20, 0..20] -> x=0..9 (width 9), y=0..10 (height 10)
    const trimmedSolid = compositeCutoutResult(srcRgba, matte, w, h, {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      trim: { enabled: true, padding: 4 }
    });
    expect(trimmedSolid.width).toBe(9);
    expect(trimmedSolid.height).toBe(10);
    expect(trimmedSolid.rgba[0]).toBe(255);
    expect(trimmedSolid.rgba[3]).toBe(255);

    // Empty matte: skips cropping and keeps original dimensions safely
    const emptyMatte = new Uint8ClampedArray(w * h);
    const emptyTrimRect = computeTrimRect(emptyMatte, w, h, 10, false);
    expect(emptyTrimRect).toEqual({ x: 0, y: 0, width: w, height: h });
    const emptyRes = compositeCutoutResult(srcRgba, emptyMatte, w, h, {
      backdrop: { mode: "transparent" },
      trim: { enabled: true, padding: 10 }
    });
    expect(emptyRes.width).toBe(w);
    expect(emptyRes.height).toBe(h);
    expect(computeMatteBounds(emptyMatte, w, h)).toBeNull();
  });

  it("reuses preallocated buffers in createCutoutPreviewContext across transform and outline scrubs", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });
    const w = 12;
    const h = 12;
    const srcPixels = new Uint8ClampedArray(w * h * 4);
    const rawAlpha = new Uint8ClampedArray(w * h);
    for (let y = 4; y <= 7; y++) {
      for (let x = 4; x <= 7; x++) {
        const p = y * w + x;
        rawAlpha[p] = 255;
        srcPixels[p * 4] = 200;
        srcPixels[p * 4 + 1] = 80;
        srcPixels[p * 4 + 2] = 40;
        srcPixels[p * 4 + 3] = 255;
      }
    }
    const srcCanvas = createPixelCanvas(w, h, srcPixels);
    ctx.syncSource(srcCanvas, rawAlpha, w, h);

    const canvasesAfterSync = metrics.canvasesCreated;
    const createImageDataAfterSync = metrics.createImageDataCalls;

    for (let step = 1; step <= 5; step++) {
      ctx.render(0, 50, null, {
        backdrop: { mode: "solid", solidColor: "#222222" },
        transform: { ...DEFAULT_CUTOUT_TRANSFORM, offsetX: step, scale: 1 + step * 0.05 },
        outline: { enabled: true, width: step, color: "#ffffff", opacity: 100 },
        shadow: { enabled: true, opacity: 40, blur: 2, offsetX: 1, offsetY: 2 }
      });
    }

    expect(metrics.canvasesCreated).toBe(canvasesAfterSync);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterSync);
    expect(ctx.getSourceMatteBounds()).toEqual({ x: 4, y: 4, width: 4, height: 4 });
  });

  it("erodes and dilates binary and soft alpha masks symmetrically via morphShiftAlphaInto and refineAlphaMatte", () => {
    // 7x7 binary square: 3x3 foreground block at x in [2..4], y in [2..4]
    const w = 7;
    const h = 7;
    const binary = new Uint8ClampedArray(w * h);
    for (let y = 2; y <= 4; y++) {
      for (let x = 2; x <= 4; x++) {
        binary[y * w + x] = 255;
      }
    }

    // Shift = 0 is bit-for-bit identity
    const identity = refineAlphaMatte(binary, w, h, 50, 0, undefined, 0);
    expect(Array.from(identity)).toEqual(Array.from(binary));

    // Shift = -1 shrinks 3x3 square to 1x1 center pixel (3,3)
    const eroded1 = refineAlphaMatte(binary, w, h, 50, 0, undefined, -1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const expected = x === 3 && y === 3 ? 255 : 0;
        expect(eroded1[y * w + x], `erode -1 at (${x},${y})`).toBe(expected);
      }
    }

    // Shift = +1 expands 3x3 square symmetrically to 5x5 block at [1..5]x[1..5]
    const dilated1 = refineAlphaMatte(binary, w, h, 50, 0, undefined, 1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const expected = x >= 1 && x <= 5 && y >= 1 && y <= 5 ? 255 : 0;
        expect(dilated1[y * w + x], `dilate +1 at (${x},${y})`).toBe(expected);
      }
    }

    // Shift = +2 expands 3x3 square to full 7x7 block
    const dilated2 = refineAlphaMatte(binary, w, h, 50, 0, undefined, 2);
    expect(Array.from(dilated2).every(v => v === 255)).toBe(true);

    // Soft 1D alpha ramp: [0, 64, 128, 192, 255, 192, 128, 64, 0]
    const soft = new Uint8ClampedArray([0, 64, 128, 192, 255, 192, 128, 64, 0]);
    const softErode = refineAlphaMatte(soft, 9, 1, 50, 0, undefined, -1);
    expect(Array.from(softErode)).toEqual([0, 0, 64, 128, 192, 128, 64, 0, 0]);
    const softDilate = refineAlphaMatte(soft, 9, 1, 50, 0, undefined, 1);
    expect(Array.from(softDilate)).toEqual([64, 128, 192, 255, 255, 255, 192, 128, 64]);

    // Shift edge runs before feather and touch-up overlay:
    // Touch-up Keep at (0,0) survives a -1px erosion because touch-up is applied last.
    const touchup = new Uint8ClampedArray(w * h * 4);
    touchup[0] = 255;
    touchup[3] = 255;
    const erodedWithTouchup = refineAlphaMatte(binary, w, h, 50, 0, touchup, -1);
    expect(erodedWithTouchup[0]).toBe(255);
    expect(erodedWithTouchup[3 * w + 3]).toBe(255);
    expect(erodedWithTouchup[2 * w + 2]).toBe(0);

    // Scratch-buffer morphShiftAlphaInto and refineAlphaMatteInto match bit-for-bit
    const outMatte = new Uint8ClampedArray(w * h);
    const blurTmp = new Uint8ClampedArray(w * h);
    const blurDst = new Uint8ClampedArray(w * h);
    const morphDeque = new Int32Array(Math.max(w, h));
    refineAlphaMatteInto(binary, outMatte, w, h, 50, 2, touchup, { blurTmp, blurDst, morphDeque }, 1);
    const expectedCombined = refineAlphaMatte(binary, w, h, 50, 2, touchup, 1);
    expect(Array.from(outMatte)).toEqual(Array.from(expectedCombined));

    // Direct morphShiftAlphaInto radius 0 copies cleanly
    const copyDst = new Uint8ClampedArray(w * h);
    morphShiftAlphaInto(binary, blurTmp, copyDst, w, h, 0, morphDeque);
    expect(Array.from(copyDst)).toEqual(Array.from(binary));
  });

  it("scales signed shift edge for proxy previews while preserving sign and visibility", () => {
    expect(scaleShiftEdgeForProxy(0, 0.25)).toBe(0);
    expect(scaleShiftEdgeForProxy(-6, 1)).toBe(-6);
    expect(scaleShiftEdgeForProxy(6, 1)).toBe(6);
    expect(scaleShiftEdgeForProxy(-8, 0.5)).toBeCloseTo(-4, 6);
    expect(scaleShiftEdgeForProxy(8, 0.5)).toBeCloseTo(4, 6);
    expect(scaleShiftEdgeForProxy(-1, 0.25)).toBe(-1);
    expect(scaleShiftEdgeForProxy(1, 0.25)).toBe(1);
  });

  it("decontaminates semi-transparent foreground RGB while leaving opaque interior and transparent pixels unchanged", () => {
    // 5x1 synthetic hair edge:
    // x=0,1: opaque dark hair (20, 20, 20, 255), matte=255
    // x=2: semi-transparent edge mixed 50% with white backdrop -> (138, 138, 138, 255), matte=128
    // x=3,4: white background (255, 255, 255, 255), matte=0
    const w = 5;
    const h = 1;
    const src = new Uint8ClampedArray([
      20, 20, 20, 255,
      20, 20, 20, 255,
      138, 138, 138, 255,
      255, 255, 255, 255,
      255, 255, 255, 255
    ]);
    const matte = new Uint8ClampedArray([255, 255, 128, 0, 0]);

    // 0% amount is bit-for-bit identity
    const zero = decontaminateForegroundRgba(src, matte, w, h, 0, 4);
    expect(Array.from(zero)).toEqual(Array.from(src));

    // 50% and 100% progressively pull edge pixel (x=2) toward dark hair color (20, 20, 20)
    const half = decontaminateForegroundRgba(src, matte, w, h, 50, 4);
    const full = decontaminateForegroundRgba(src, matte, w, h, 100, 4);

    expect(half[2 * 4]).toBeLessThan(src[2 * 4]);
    expect(full[2 * 4]).toBeLessThan(half[2 * 4]);
    expect(full[2 * 4]).toBeLessThan(40);
    expect(full[2 * 4 + 1]).toBeLessThan(40);
    expect(full[2 * 4 + 2]).toBeLessThan(40);
    expect(full[2 * 4 + 3]).toBe(255);

    // Fully opaque interior pixels (x=0,1) and fully transparent pixels (x=3,4) are strictly untouched
    expect(Array.from(full.slice(0, 8))).toEqual(Array.from(src.slice(0, 8)));
    expect(Array.from(full.slice(12, 20))).toEqual(Array.from(src.slice(12, 20)));

    // Scratch-buffer decontaminateForegroundRgbaInto matches allocating wrapper bit-for-bit
    const out = new Uint8ClampedArray(w * h * 4);
    const accumTmp = new Int32Array(w * h * 4);
    const actual = decontaminateForegroundRgbaInto(src, matte, out, w, h, 100, 4, { accumTmp });
    expect(actual).toBe(out);
    expect(Array.from(actual)).toEqual(Array.from(full));

    // Compositing over a dark backdrop shows markedly less white halo when decontaminated
    const rawComp = compositeCutoutRgba(src, matte, w, h, {
      backdrop: { mode: "solid", solidColor: "#0a0a0a" }
    });
    const cleanComp = compositeCutoutRgba(full, matte, w, h, {
      backdrop: { mode: "solid", solidColor: "#0a0a0a" }
    });
    expect(cleanComp[2 * 4]).toBeLessThan(rawComp[2 * 4] - 40);
  });

  it("caches matte and decontaminated RGB in createCutoutPreviewContext and invalidates selectively with zero per-render allocations", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    // 5x1 image at scale=1
    const srcPixels = new Uint8ClampedArray([
      20, 20, 20, 255,
      20, 20, 20, 255,
      140, 140, 140, 255,
      255, 255, 255, 255,
      255, 255, 255, 255
    ]);
    const rawAlpha = new Uint8ClampedArray([255, 255, 128, 0, 0]);
    const srcCanvas = createPixelCanvas(5, 1, srcPixels);

    ctx.syncSource(srcCanvas, rawAlpha, 5, 1);

    // Baseline render (shift=0, decontaminate=0) matches applyAlphaMatteToRgba bit-for-bit
    ctx.render(0, 50, null, undefined, null, 0, 0);
    const expectedBaseline = applyAlphaMatteToRgba(srcPixels, rawAlpha);
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedBaseline));

    const canvasesAfterInit = metrics.canvasesCreated;
    const createImageDataAfterInit = metrics.createImageDataCalls;
    const getImageDataAfterInit = metrics.getImageDataCalls;

    // Increasing decontaminate cleans the semi-transparent edge pixel (x=2) with zero allocations
    ctx.render(0, 50, null, undefined, null, 0, 100);
    const decontamEdgeR = ctx.outputBuffer![2 * 4];
    expect(decontamEdgeR).toBeLessThan(40);
    expect(ctx.outputBuffer![2 * 4 + 3]).toBe(128);
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterInit);
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterInit);

    // Changing only backdrop reuses both cached matte and cached decontaminated RGB
    ctx.render(0, 50, null, { backdrop: { mode: "solid", solidColor: "#000000" } }, null, 0, 100);
    expect(ctx.outputBuffer![2 * 4]).toBeLessThan(25);
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);

    // Changing shiftEdge invalidates cached matte (positive +1px dilates matte[3] from 0 to 128)
    ctx.render(0, 50, null, undefined, null, 1, 0);
    expect(ctx.outputBuffer![3 * 4 + 3]).toBe(128);
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);

    // Negative -1px erodes matte[2] from 128 to 0
    ctx.render(0, 50, null, undefined, null, -1, 0);
    expect(ctx.outputBuffer![2 * 4 + 3]).toBe(0);

    // Dispose releases all scratch buffers and canvases
    ctx.dispose();
    expect(ctx.outputBuffer).toBeNull();
    expect(ctx.outputCanvas).toBeNull();
  });

  it("matches createOutlineAlphaInto bit-for-bit across split EDT, width changes, soft mattes, and empty mattes", () => {
    const w = 21;
    const h = 21;
    const total = w * h;
    const maxDim = Math.max(w, h);
    const scratch = {
      edtGrid: new Float32Array(total),
      edtTmp: new Float32Array(total),
      edtV: new Int32Array(maxDim),
      edtZ: new Float32Array(maxDim + 1)
    };

    // Standard matte with soft anti-aliased border around a 3x3 solid core
    const matte = new Uint8ClampedArray(total);
    for (let y = 8; y <= 12; y++) {
      for (let x = 8; x <= 12; x++) {
        const isCore = x >= 9 && x <= 11 && y >= 9 && y <= 11;
        matte[y * w + x] = isCore ? 255 : 96;
      }
    }

    const distSq = new Float32Array(total);
    expect(computeMatteDistanceFieldInto(matte, distSq, w, h, scratch)).toBe(true);

    // Reusing the same outAlpha buffer across growing and shrinking widths (including 0) matches bit-for-bit
    const splitOut = new Uint8ClampedArray(total);
    const refOut = new Uint8ClampedArray(total);
    for (const widthPx of [6, 2, 4, 0, 1]) {
      thresholdOutlineDistanceFieldInto(distSq, matte, splitOut, w, h, widthPx);
      createOutlineAlphaInto(matte, refOut, w, h, widthPx);
      expect(Array.from(splitOut)).toEqual(Array.from(refOut));
    }

    // Soft matte fallback (max alpha < 128)
    const softMatte = new Uint8ClampedArray(total);
    softMatte[10 * w + 10] = 64;
    softMatte[10 * w + 11] = 40;
    const softDistSq = new Float32Array(total);
    expect(computeMatteDistanceFieldInto(softMatte, softDistSq, w, h, scratch)).toBe(true);
    thresholdOutlineDistanceFieldInto(softDistSq, softMatte, splitOut, w, h, 3);
    createOutlineAlphaInto(softMatte, refOut, w, h, 3);
    expect(Array.from(splitOut)).toEqual(Array.from(refOut));
    expect(splitOut[10 * w + 12]).toBe(255);

    // Completely empty matte
    const emptyMatte = new Uint8ClampedArray(total);
    const emptyDistSq = new Float32Array(total);
    expect(computeMatteDistanceFieldInto(emptyMatte, emptyDistSq, w, h, scratch)).toBe(false);
    thresholdOutlineDistanceFieldInto(emptyDistSq, emptyMatte, splitOut, w, h, 4);
    createOutlineAlphaInto(emptyMatte, refOut, w, h, 4);
    expect(Array.from(splitOut)).toEqual(Array.from(refOut));
    expect(splitOut.every(v => v === 0)).toBe(true);
  });

  it("reuses cached edtGrid/outlineAlpha flags in compositeCutoutRgbaInto and scratch buffers in full-res compositors", () => {
    const w = 15;
    const h = 15;
    const total = w * h;
    const maxDim = Math.max(w, h);
    const srcRgba = new Uint8ClampedArray(total * 4);
    const matteA = new Uint8ClampedArray(total);
    const matteB = new Uint8ClampedArray(total);

    for (let y = 6; y <= 8; y++) {
      for (let x = 6; x <= 8; x++) {
        const p = y * w + x;
        matteA[p] = 255;
        srcRgba[p * 4] = 30;
        srcRgba[p * 4 + 1] = 180;
        srcRgba[p * 4 + 2] = 90;
        srcRgba[p * 4 + 3] = 255;
      }
    }
    for (let y = 2; y <= 4; y++) {
      for (let x = 2; x <= 4; x++) {
        const p = y * w + x;
        matteB[p] = 255;
        srcRgba[p * 4] = 200;
        srcRgba[p * 4 + 1] = 60;
        srcRgba[p * 4 + 2] = 40;
        srcRgba[p * 4 + 3] = 255;
      }
    }

    const scratch: CompositeCutoutScratch = {
      edtGrid: new Float32Array(total),
      edtTmp: new Float32Array(total),
      edtV: new Int32Array(maxDim),
      edtZ: new Float32Array(maxDim + 1),
      outlineAlpha: new Uint8ClampedArray(total),
      shadowAlpha: new Uint8ClampedArray(total),
      blurTmp: new Uint8ClampedArray(total),
      blurDst: new Uint8ClampedArray(total),
      silhouetteMatte: new Uint8ClampedArray(total),
      transformedRgba: new Uint8ClampedArray(total * 4),
      transformedMatte: new Uint8ClampedArray(total)
    };

    // 1. Verify edtGridValid skips recomputing edtGrid (sentinel pixel at (0,0) has distSq=0)
    const sentinelGrid = new Float32Array(total).fill(1e20);
    sentinelGrid[0] = 0;
    const out1 = new Uint8ClampedArray(total * 4);
    compositeCutoutRgbaInto(
      srcRgba,
      matteA,
      out1,
      w,
      h,
      {
        backdrop: { mode: "transparent" },
        outline: { enabled: true, width: 2, color: "#ff0000", opacity: 100 }
      },
      { ...scratch, edtGrid: sentinelGrid, edtGridValid: true, outlineAlphaValid: false }
    );
    expect(out1[0]).toBe(255);
    expect(out1[1]).toBe(0);
    expect(out1[3]).toBe(255);
    expect(sentinelGrid[0]).toBe(0);

    // 2. Verify outlineAlphaValid skips both EDT and thresholding
    const sentinelOutline = new Uint8ClampedArray(total);
    sentinelOutline[1] = 255;
    const out2 = new Uint8ClampedArray(total * 4);
    compositeCutoutRgbaInto(
      srcRgba,
      matteA,
      out2,
      w,
      h,
      {
        backdrop: { mode: "transparent" },
        outline: { enabled: true, width: 2, color: "#00ff00", opacity: 100 }
      },
      { ...scratch, outlineAlpha: sentinelOutline, edtGridValid: true, outlineAlphaValid: true }
    );
    expect(out2[0 + 3]).toBe(0);
    expect(out2[4]).toBe(0);
    expect(out2[5]).toBe(255);
    expect(out2[7]).toBe(255);

    // 3. compositeCutoutRgba and compositeCutoutResult (trimmed & untrimmed) reuse scratch cleanly across different mattes
    const optsUntrimmed = {
      backdrop: { mode: "solid" as const, solidColor: "#101010" },
      outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 },
      shadow: { enabled: true, opacity: 60, blur: 1, offsetX: 2, offsetY: 2, color: "#000000" }
    };
    const resA = compositeCutoutRgba(srcRgba, matteA, w, h, optsUntrimmed, scratch);
    const refA = compositeCutoutRgba(srcRgba, matteA, w, h, optsUntrimmed);
    expect(Array.from(resA)).toEqual(Array.from(refA));

    // Reusing the same scratch on a different matte must not return stale outline data
    const resB = compositeCutoutRgba(srcRgba, matteB, w, h, optsUntrimmed, scratch);
    const refB = compositeCutoutRgba(srcRgba, matteB, w, h, optsUntrimmed);
    expect(Array.from(resB)).toEqual(Array.from(refB));

    // Trimmed compositeCutoutResult with scratch matches uncached output bit-for-bit
    const optsTrimmed = {
      ...optsUntrimmed,
      backdrop: { mode: "transparent" as const },
      transform: { ...DEFAULT_CUTOUT_TRANSFORM, offsetX: 1, offsetY: -1 },
      trim: { enabled: true, padding: 2 }
    };
    const trimmedWithScratch = compositeCutoutResult(srcRgba, matteA, w, h, optsTrimmed, scratch);
    const trimmedRef = compositeCutoutResult(srcRgba, matteA, w, h, optsTrimmed);
    expect(trimmedWithScratch.width).toBe(trimmedRef.width);
    expect(trimmedWithScratch.height).toBe(trimmedRef.height);
    expect(trimmedWithScratch.trimRect).toEqual(trimmedRef.trimRect);
    expect(Array.from(trimmedWithScratch.rgba)).toEqual(Array.from(trimmedRef.rgba));
  });

  it("caches outline EDT and alpha in createCutoutPreviewContext and invalidates on matte, touchup, transform, and source updates", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    const w = 17;
    const h = 17;
    const total = w * h;
    const srcPixels = new Uint8ClampedArray(total * 4);
    const rawAlpha = new Uint8ClampedArray(total);
    for (let y = 7; y <= 9; y++) {
      for (let x = 7; x <= 9; x++) {
        const p = y * w + x;
        rawAlpha[p] = 255;
        srcPixels[p * 4] = 40;
        srcPixels[p * 4 + 1] = 170;
        srcPixels[p * 4 + 2] = 220;
        srcPixels[p * 4 + 3] = 255;
      }
    }
    const srcCanvas = createPixelCanvas(w, h, srcPixels);
    ctx.syncSource(srcCanvas, rawAlpha, w, h);

    const assertMatchesComposite = (
      opts: Parameters<typeof compositeCutoutRgba>[4],
      feather = 0,
      threshold = 50,
      shiftEdge = 0,
      touchupCanvas: HTMLCanvasElement | null = null,
      touchupRgba?: Uint8ClampedArray
    ) => {
      ctx.render(feather, threshold, touchupCanvas, opts, null, shiftEdge, 0);
      const expectedMatte = refineAlphaMatte(rawAlpha, w, h, threshold, feather, touchupRgba, shiftEdge);
      const expected = compositeCutoutRgba(srcPixels, expectedMatte, w, h, opts);
      expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expected));
    };

    // Initial render with outline enabled
    assertMatchesComposite({
      backdrop: { mode: "transparent" },
      outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
    });

    const canvasesAfterInit = metrics.canvasesCreated;
    const createImageDataAfterInit = metrics.createImageDataCalls;
    const getImageDataAfterInit = metrics.getImageDataCalls;

    // Width edits (grow then shrink) reuse cached EDT with zero allocations
    assertMatchesComposite({
      backdrop: { mode: "transparent" },
      outline: { enabled: true, width: 4, color: "#ffffff", opacity: 100 }
    });
    assertMatchesComposite({
      backdrop: { mode: "transparent" },
      outline: { enabled: true, width: 1, color: "#ffffff", opacity: 100 }
    });

    // Color, opacity, shadow, and backdrop edits reuse cached outlineAlpha with zero allocations
    assertMatchesComposite({
      backdrop: { mode: "solid", solidColor: "#112233" },
      outline: { enabled: true, width: 1, color: "#ff5500", opacity: 75 },
      shadow: { enabled: true, opacity: 50, blur: 1, offsetX: 2, offsetY: 1, color: "#000000" }
    });

    // Toggling outline off and back on stays exact
    assertMatchesComposite({
      backdrop: { mode: "solid", solidColor: "#112233" },
      outline: { enabled: false, width: 1, color: "#ff5500", opacity: 75 }
    });
    assertMatchesComposite({
      backdrop: { mode: "solid", solidColor: "#112233" },
      outline: { enabled: true, width: 1, color: "#ff5500", opacity: 75 }
    });

    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterInit);
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterInit);

    // Matte refinement (shiftEdge) invalidates cached EDT
    assertMatchesComposite(
      {
        backdrop: { mode: "transparent" },
        outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
      },
      0,
      50,
      1
    );

    // Transform changes (offset, flip) invalidate cached EDT
    assertMatchesComposite({
      backdrop: { mode: "transparent" },
      transform: { ...DEFAULT_CUTOUT_TRANSFORM, offsetX: 3, offsetY: -2 },
      outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
    });
    assertMatchesComposite({
      backdrop: { mode: "transparent" },
      transform: { ...DEFAULT_CUTOUT_TRANSFORM, offsetX: 3, offsetY: -2, flipH: true },
      outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
    });

    // Touchup invalidation updates outline around newly kept pixel
    const touchupPixels = new Uint8ClampedArray(total * 4);
    const keepIdx = (2 * w + 2) * 4;
    touchupPixels[keepIdx] = 255;
    touchupPixels[keepIdx + 3] = 255;
    const touchupCanvas = createPixelCanvas(w, h, touchupPixels);
    ctx.invalidateTouchup();
    assertMatchesComposite(
      {
        backdrop: { mode: "transparent" },
        outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
      },
      0,
      50,
      0,
      touchupCanvas,
      touchupPixels
    );

    // syncSource with a new matte invalidates cached EDT
    const rawAlpha2 = new Uint8ClampedArray(total);
    rawAlpha2[13 * w + 13] = 255;
    ctx.syncSource(srcCanvas, rawAlpha2, w, h);
    const optsAfterSync = {
      backdrop: { mode: "transparent" as const },
      outline: { enabled: true, width: 2, color: "#ffffff", opacity: 100 }
    };
    ctx.render(0, 50, null, optsAfterSync, null, 0, 0);
    const expectedAfterSync = compositeCutoutRgba(srcPixels, rawAlpha2, w, h, optsAfterSync);
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedAfterSync));

    ctx.dispose();
    expect(ctx.outputBuffer).toBeNull();
  });

  it("matches reference 2-pass box blur bit-for-bit across interior, border, and small dimensions while reusing buffers", () => {
    function referenceBoxBlurPass(src: Uint8ClampedArray, w: number, h: number, r: number): Uint8ClampedArray {
      const windowSize = r * 2 + 1;
      const tmp = new Uint8ClampedArray(w * h * 4);
      const dst = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sr = 0, sg = 0, sb = 0, sa = 0;
          for (let k = -r; k <= r; k++) {
            const cx = Math.max(0, Math.min(w - 1, x + k));
            const idx = (y * w + cx) * 4;
            sr += src[idx];
            sg += src[idx + 1];
            sb += src[idx + 2];
            sa += src[idx + 3];
          }
          const outIdx = (y * w + x) * 4;
          tmp[outIdx] = Math.round(sr / windowSize);
          tmp[outIdx + 1] = Math.round(sg / windowSize);
          tmp[outIdx + 2] = Math.round(sb / windowSize);
          tmp[outIdx + 3] = Math.round(sa / windowSize);
        }
      }
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          let sr = 0, sg = 0, sb = 0, sa = 0;
          for (let k = -r; k <= r; k++) {
            const cy = Math.max(0, Math.min(h - 1, y + k));
            const idx = (cy * w + x) * 4;
            sr += tmp[idx];
            sg += tmp[idx + 1];
            sb += tmp[idx + 2];
            sa += tmp[idx + 3];
          }
          const outIdx = (y * w + x) * 4;
          dst[outIdx] = Math.round(sr / windowSize);
          dst[outIdx + 1] = Math.round(sg / windowSize);
          dst[outIdx + 2] = Math.round(sb / windowSize);
          dst[outIdx + 3] = Math.round(sa / windowSize);
        }
      }
      return dst;
    }

    function referenceBlurRgba(src: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
      const passRadius = Math.max(1, Math.round(radius * 0.65));
      return referenceBoxBlurPass(referenceBoxBlurPass(src, w, h, passRadius), w, h, passRadius);
    }

    function makePattern(w: number, h: number): Uint8ClampedArray {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < buf.length; i++) {
        buf[i] = (i * 73 + 19) & 255;
      }
      return buf;
    }

    // Covers interior+border split (w > 2r+1, h > 2r+1), exact threshold (w === 2r+1, 2r+2),
    // and narrow/short images (w <= 2r+1 or h <= 2r+1)
    const cases: Array<[number, number, number]> = [
      [17, 13, 2],
      [17, 13, 5],
      [7, 7, 5], // passRadius = 3, windowSize = 7 === w === h
      [8, 8, 5], // passRadius = 3, windowSize = 7 < w === h
      [4, 1, 2],
      [1, 4, 2],
      [1, 1, 6],
      [3, 5, 10]
    ];

    for (const [w, h, radius] of cases) {
      const src = makePattern(w, h);
      const srcCopy = new Uint8ClampedArray(src);
      const expected = referenceBlurRgba(src, w, h, radius);

      // blurRgba parity
      const actual = blurRgba(src, w, h, radius);
      expect(Array.from(actual), `blurRgba ${w}x${h} r=${radius}`).toEqual(Array.from(expected));
      expect(Array.from(src)).toEqual(Array.from(srcCopy));

      // blurRgbaInto with caller-provided scratch buffer
      const out = new Uint8ClampedArray(w * h * 4);
      const tmp = new Uint8ClampedArray(w * h * 4);
      const returned = blurRgbaInto(src, out, w, h, radius, tmp);
      expect(returned).toBe(out);
      expect(Array.from(out), `blurRgbaInto ${w}x${h} r=${radius}`).toEqual(Array.from(expected));
      expect(Array.from(src)).toEqual(Array.from(srcCopy));
    }

    // Single-pass boxBlurRgbaPassInto parity
    const passSrc = makePattern(11, 9);
    const passTmp = new Uint8ClampedArray(11 * 9 * 4);
    const passDst = new Uint8ClampedArray(11 * 9 * 4);
    expect(boxBlurRgbaPassInto(passSrc, passTmp, passDst, 11, 9, 2)).toBe(passDst);
    expect(Array.from(passDst)).toEqual(Array.from(referenceBoxBlurPass(passSrc, 11, 9, 2)));

    // Fallback when tmp is omitted, undersized, or aliased to out/src
    const smallSrc = makePattern(9, 7);
    const expectedSmall = referenceBlurRgba(smallSrc, 9, 7, 3);
    const outOmitted = new Uint8ClampedArray(9 * 7 * 4);
    blurRgbaInto(smallSrc, outOmitted, 9, 7, 3);
    expect(Array.from(outOmitted)).toEqual(Array.from(expectedSmall));

    const outUndersized = new Uint8ClampedArray(9 * 7 * 4);
    blurRgbaInto(smallSrc, outUndersized, 9, 7, 3, new Uint8ClampedArray(4));
    expect(Array.from(outUndersized)).toEqual(Array.from(expectedSmall));

    const outAliasedTmp = new Uint8ClampedArray(9 * 7 * 4);
    blurRgbaInto(smallSrc, outAliasedTmp, 9, 7, 3, outAliasedTmp);
    expect(Array.from(outAliasedTmp)).toEqual(Array.from(expectedSmall));

    // In-place blurRgbaInto (out === srcRgba)
    const inPlace = new Uint8ClampedArray(smallSrc);
    blurRgbaInto(inPlace, inPlace, 9, 7, 3, new Uint8ClampedArray(9 * 7 * 4));
    expect(Array.from(inPlace)).toEqual(Array.from(expectedSmall));

    // radius <= 0 and non-finite copy src into out without modifying src
    const zeroOut = new Uint8ClampedArray(smallSrc.length);
    expect(blurRgbaInto(smallSrc, zeroOut, 9, 7, 0)).toBe(zeroOut);
    expect(Array.from(zeroOut)).toEqual(Array.from(smallSrc));

    const negOut = new Uint8ClampedArray(smallSrc.length);
    blurRgbaInto(smallSrc, negOut, 9, 7, -4);
    expect(Array.from(negOut)).toEqual(Array.from(smallSrc));

    const nanOut = new Uint8ClampedArray(smallSrc.length);
    blurRgbaInto(smallSrc, nanOut, 9, 7, Number.NaN);
    expect(Array.from(nanOut)).toEqual(Array.from(smallSrc));
  });

  it("caches blurred source by effective passRadius and reuses scratch buffers in createCutoutPreviewContext", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    const w = 12;
    const h = 8;
    const srcPixelsA = new Uint8ClampedArray(w * h * 4);
    const srcPixelsB = new Uint8ClampedArray(w * h * 4);
    const rawAlpha = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const p = i * 4;
        const isSubject = x >= 4 && x <= 7 && y >= 2 && y <= 5;
        rawAlpha[i] = isSubject ? 255 : 0;
        srcPixelsA[p] = x === 0 ? 240 : 20;
        srcPixelsA[p + 1] = y * 30;
        srcPixelsA[p + 2] = 180;
        srcPixelsA[p + 3] = 255;

        srcPixelsB[p] = 10;
        srcPixelsB[p + 1] = 220;
        srcPixelsB[p + 2] = 40;
        srcPixelsB[p + 3] = 255;
      }
    }

    const srcCanvasA = createPixelCanvas(w, h, srcPixelsA);
    const srcCanvasB = createPixelCanvas(w, h, srcPixelsB);
    ctx.syncSource(srcCanvasA, rawAlpha, w, h);

    // First blur render at radius 3 (passRadius = Math.round(3 * 0.65) = 2)
    ctx.render(0, 50, null, { backdrop: { mode: "blur", blurRadius: 3 } });
    const expectedR3 = compositeCutoutRgba(srcPixelsA, rawAlpha, w, h, {
      backdrop: { mode: "blur", blurRadius: 3 }
    });
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedR3));

    const canvasesAfterInit = metrics.canvasesCreated;
    const createImageDataAfterInit = metrics.createImageDataCalls;

    // Distinct blurRadius (3.5) with identical effective passRadius (Math.round(3.5 * 0.65) = 2) hits cache
    ctx.render(0, 50, null, { backdrop: { mode: "blur", blurRadius: 3.5 } });
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedR3));
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterInit);

    // Changing to a radius with a different passRadius (8 -> passRadius 5) recomputes into reused buffers
    ctx.render(0, 50, null, { backdrop: { mode: "blur", blurRadius: 8 } });
    const expectedR8 = compositeCutoutRgba(srcPixelsA, rawAlpha, w, h, {
      backdrop: { mode: "blur", blurRadius: 8 }
    });
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedR8));
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterInit);

    // Syncing a new source at the same dimensions invalidates the cached blur
    ctx.syncSource(srcCanvasB, rawAlpha, w, h);
    ctx.render(0, 50, null, { backdrop: { mode: "blur", blurRadius: 8 } });
    const expectedB = compositeCutoutRgba(srcPixelsB, rawAlpha, w, h, {
      backdrop: { mode: "blur", blurRadius: 8 }
    });
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedB));

    // Dispose releases all state cleanly
    ctx.dispose();
    expect(ctx.outputBuffer).toBeNull();
    expect(ctx.outputCanvas).toBeNull();
  });
});

describe("Cutout canvas presets and output canvas sizing", () => {
  it("clamps custom canvas dimensions to [1..4096] per side and within maxPixels", () => {
    expect(clampCutoutCanvasDimensions(2000, 2000)).toEqual({ width: 2000, height: 2000, clamped: false });
    expect(clampCutoutCanvasDimensions(0, -50)).toEqual({
      width: MIN_CUTOUT_CANVAS_EDGE,
      height: MIN_CUTOUT_CANVAS_EDGE,
      clamped: true
    });
    expect(clampCutoutCanvasDimensions(9000, 5000)).toEqual({
      width: MAX_CUTOUT_CANVAS_EDGE,
      height: MAX_CUTOUT_CANVAS_EDGE,
      clamped: true
    });
    const budgetClamped = clampCutoutCanvasDimensions(4000, 4000, 1_000_000);
    expect(budgetClamped.clamped).toBe(true);
    expect(budgetClamped.width * budgetClamped.height).toBeLessThanOrEqual(1_000_000);
    expect(budgetClamped.width).toBeGreaterThanOrEqual(MIN_CUTOUT_CANVAS_EDGE);
    expect(budgetClamped.height).toBeGreaterThanOrEqual(MIN_CUTOUT_CANVAS_EDGE);
  });

  it("resolves standard aspect ratio presets from source dimensions", () => {
    expect(resolveStandardRatioDimensions(1, 1, 800, 600)).toEqual({ width: 800, height: 800 });
    expect(resolveStandardRatioDimensions(4, 5, 800, 600)).toEqual({ width: 640, height: 800 });
    expect(resolveStandardRatioDimensions(16, 9, 800, 600)).toEqual({ width: 800, height: 450 });
  });

  it("maps coordinates round-trip between source matte and non-square target canvas", () => {
    const srcW = 800;
    const srcH = 600;
    const outW = 1080;
    const outH = 1350;
    const transform = {
      offsetX: 45,
      offsetY: -30,
      scale: 1.35,
      rotationDeg: 27,
      flipH: true,
      flipV: false
    };

    const pts = [
      { x: 0, y: 0 },
      { x: 400, y: 300 },
      { x: 185, y: 412 },
      { x: 799, y: 599 }
    ];

    for (const pt of pts) {
      const onCanvas = mapPointToCutoutCanvas(pt, srcW, srcH, transform, outW, outH);
      const backToSrc = mapPointToCutoutSource(onCanvas, srcW, srcH, transform, outW, outH);
      expect(backToSrc.x).toBeCloseTo(pt.x, 5);
      expect(backToSrc.y).toBeCloseTo(pt.y, 5);
    }

    // Identity transform still centers source inside target output canvas
    const centerOnCanvas = mapPointToCutoutCanvas({ x: 400, y: 300 }, srcW, srcH, DEFAULT_CUTOUT_TRANSFORM, outW, outH);
    expect(centerOnCanvas.x).toBeCloseTo(outW / 2, 5);
    expect(centerOnCanvas.y).toBeCloseTo(outH / 2, 5);
  });

  it("centers and fits subject bounds relative to target output canvas dimensions", () => {
    const srcW = 100;
    const srcH = 60;
    const outW = 200;
    const outH = 240;
    const bounds = { x: 10, y: 10, width: 30, height: 20 };

    const centered = computeCenterTransform(bounds, srcW, srcH, DEFAULT_CUTOUT_TRANSFORM, outW, outH);
    const centeredSubjectMid = mapPointToCutoutCanvas(
      { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      srcW,
      srcH,
      centered,
      outW,
      outH
    );
    expect(Math.abs(centeredSubjectMid.x - outW / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(centeredSubjectMid.y - outH / 2)).toBeLessThanOrEqual(1);

    const fitted = computeFitTransform(bounds, srcW, srcH, DEFAULT_CUTOUT_TRANSFORM, 0.8, outW, outH);
    // Target width = 200 * 0.8 = 160 -> 160 / 30 = 5.33 (clamped to 4.0)
    expect(fitted.scale).toBe(4);
    const corners = computeTransformedSubjectCorners(bounds, srcW, srcH, fitted, outW, outH);
    const midX = (corners[0].x + corners[2].x) / 2;
    const midY = (corners[0].y + corners[2].y) / 2;
    expect(Math.abs(midX - outW / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(midY - outH / 2)).toBeLessThanOrEqual(1);
  });

  it("preserves exact Original-mode fast-path parity when output dimensions match source or are omitted", () => {
    const w = 12;
    const h = 8;
    const srcRgba = new Uint8ClampedArray(w * h * 4);
    const matte = new Uint8ClampedArray(w * h);
    for (let i = 0; i < w * h; i++) {
      srcRgba[i * 4] = (i * 19) % 256;
      srcRgba[i * 4 + 1] = (i * 37) % 256;
      srcRgba[i * 4 + 2] = (i * 53) % 256;
      srcRgba[i * 4 + 3] = 255;
      matte[i] = i % 3 === 0 ? 255 : i % 3 === 1 ? 128 : 0;
    }

    const baseline = applyAlphaMatteToRgba(srcRgba, matte);
    const omitted = compositeCutoutRgba(srcRgba, matte, w, h, { backdrop: { mode: "transparent" } });
    const explicitSame = compositeCutoutRgba(srcRgba, matte, w, h, {
      backdrop: { mode: "transparent" },
      outputWidth: w,
      outputHeight: h
    });

    expect(Array.from(omitted)).toEqual(Array.from(baseline));
    expect(Array.from(explicitSame)).toEqual(Array.from(baseline));
  });

  it("composites non-square output canvases natively with solid, gradient, blur backdrops, outline, and drop shadow", () => {
    const srcW = 16;
    const srcH = 12;
    const outW = 32;
    const outH = 24;
    const srcRgba = new Uint8ClampedArray(srcW * srcH * 4);
    const matte = new Uint8ClampedArray(srcW * srcH);

    // Paint distinct background (blue) and centered subject (red 6x6 box)
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const p = y * srcW + x;
        const isSubject = x >= 5 && x < 11 && y >= 3 && y < 9;
        srcRgba[p * 4] = isSubject ? 220 : 30;
        srcRgba[p * 4 + 1] = isSubject ? 40 : 80;
        srcRgba[p * 4 + 2] = isSubject ? 40 : 200;
        srcRgba[p * 4 + 3] = 255;
        matte[p] = isSubject ? 255 : 0;
      }
    }

    // 1. Solid white backdrop + drop shadow + sticker outline on 32x24 canvas
    const solidResult = compositeCutoutResult(srcRgba, matte, srcW, srcH, {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      shadow: { enabled: true, opacity: 50, blur: 2, offsetX: 3, offsetY: 3, color: "#000000" },
      outline: { enabled: true, width: 2, color: "#00ff00", opacity: 100 },
      outputWidth: outW,
      outputHeight: outH
    });
    expect(solidResult.width).toBe(outW);
    expect(solidResult.height).toBe(outH);
    expect(solidResult.rgba.length).toBe(outW * outH * 4);

    // Outer corner fills pure white without letterboxing
    expect([solidResult.rgba[0], solidResult.rgba[1], solidResult.rgba[2], solidResult.rgba[3]]).toEqual([
      255, 255, 255, 255
    ]);
    // Bottom-right corner also pure white
    const brIdx = ((outH - 1) * outW + (outW - 1)) * 4;
    expect([solidResult.rgba[brIdx], solidResult.rgba[brIdx + 1], solidResult.rgba[brIdx + 2], solidResult.rgba[brIdx + 3]]).toEqual([
      255, 255, 255, 255
    ]);
    // Center pixel is the red subject
    const centerIdx = (Math.floor(outH / 2) * outW + Math.floor(outW / 2)) * 4;
    expect(solidResult.rgba[centerIdx]).toBeGreaterThan(200);
    expect(solidResult.rgba[centerIdx + 1]).toBeLessThan(60);

    // Verify green sticker outline pixel exists around subject edge (x=12, y=12 is 1px left of subject [13..18])
    const outlineIdx = (12 * outW + 12) * 4;
    expect(solidResult.rgba[outlineIdx + 1]).toBeGreaterThan(200);
    expect(solidResult.rgba[outlineIdx]).toBeLessThan(50);

    // 2. Blur backdrop covers full 32x24 canvas with opaque pixels (no outer bars)
    const blurOut = compositeCutoutRgba(srcRgba, matte, srcW, srcH, {
      backdrop: { mode: "blur", blurRadius: 3 },
      outputWidth: outW,
      outputHeight: outH
    });
    expect(blurOut.length).toBe(outW * outH * 4);
    expect(blurOut[3]).toBe(255);
    expect(blurOut[brIdx + 3]).toBe(255);
    expect(blurOut[2]).toBeGreaterThan(100); // blurred blue background at corner

    // 3. Gradient backdrop spans full 32x24 canvas
    const gradOut = compositeCutoutRgba(srcRgba, matte, srcW, srcH, {
      backdrop: {
        mode: "gradient",
        gradientType: "linear",
        gradientStart: "#102030",
        gradientEnd: "#e0d0c0",
        gradientAngle: 90
      },
      outputWidth: outW,
      outputHeight: outH
    });
    expect(gradOut[0]).toBeLessThan(40);
    expect(gradOut[brIdx]).toBeGreaterThan(200);
  });

  it("renders createCutoutPreviewContext natively at target canvas dimensions while preserving touch-up matte", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    const srcW = 20;
    const srcH = 12;
    const srcPixels = new Uint8ClampedArray(srcW * srcH * 4);
    const rawAlpha = new Uint8ClampedArray(srcW * srcH);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const p = y * srcW + x;
        srcPixels[p * 4] = 200;
        srcPixels[p * 4 + 1] = 60;
        srcPixels[p * 4 + 2] = 60;
        srcPixels[p * 4 + 3] = 255;
        rawAlpha[p] = x >= 6 && x < 14 && y >= 3 && y < 9 ? 255 : 0;
      }
    }

    const srcCanvas = createPixelCanvas(srcW, srcH, srcPixels);
    ctx.syncSource(srcCanvas, rawAlpha, srcW, srcH);

    // Render into a 24x24 square marketplace-style canvas with white backdrop
    const outCanvas = ctx.render(0, 50, null, {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      outputWidth: 24,
      outputHeight: 24
    });

    expect(outCanvas).not.toBeNull();
    expect(outCanvas!.width).toBe(24);
    expect(outCanvas!.height).toBe(24);
    expect(ctx.outputBuffer!.length).toBe(24 * 24 * 4);
    // Corner pixel is solid white
    expect(Array.from(ctx.outputBuffer!.slice(0, 4))).toEqual([255, 255, 255, 255]);
    // Center pixel is subject red
    const centerIdx = (12 * 24 + 12) * 4;
    expect(ctx.outputBuffer![centerIdx]).toBeGreaterThan(180);
    expect(ctx.outputBuffer![centerIdx + 1]).toBeLessThan(80);

    // Switching back to Original dimensions restores source dimensions cleanly
    const origCanvas = ctx.render(0, 50, null, {
      backdrop: { mode: "transparent" }
    });
    expect(origCanvas!.width).toBe(srcW);
    expect(origCanvas!.height).toBe(srcH);

    expect(MARKETPLACE_CANVAS_PRESETS.map(p => p.id)).toEqual([
      "amazon-square",
      "shopify-square",
      "ebay-square",
      "depop-square"
    ]);
    ctx.dispose();
  });

  it("places grounded soft and hard floor shadow alpha near the matte base rather than the top silhouette", () => {
    const w = 80;
    const h = 80;
    const matte = new Uint8ClampedArray(w * h);
    // Tall subject occupying x in [24..55], y in [10..44] (base row maxY = 44)
    for (let y = 10; y <= 44; y++) {
      for (let x = 24; x <= 55; x++) {
        matte[y * w + x] = 255;
      }
    }

    // Omitted style defaults to "drop" bit-for-bit
    const legacy = createDropShadowAlpha(matte, w, h, {
      enabled: true,
      opacity: 45,
      blur: 4,
      offsetX: 3,
      offsetY: 5
    });
    const explicitDrop = createDropShadowAlpha(matte, w, h, {
      enabled: true,
      style: "drop",
      opacity: 45,
      blur: 4,
      offsetX: 3,
      offsetY: 5
    });
    expect(Array.from(legacy)).toEqual(Array.from(explicitDrop));

    // Soft grounded floor shadow concentrates around maxY (44) and is absent near minY (10)
    const soft = createDropShadowAlpha(matte, w, h, {
      enabled: true,
      style: "soft",
      opacity: 60,
      blur: 4,
      offsetX: 0,
      offsetY: 0,
      spread: 4
    });
    expect(soft[12 * w + 40]).toBe(0);
    expect(soft[20 * w + 40]).toBe(0);
    expect(soft[44 * w + 40]).toBeGreaterThan(60);
    expect(soft[46 * w + 40]).toBeGreaterThan(10);

    // Hard grounded floor shadow stays tighter than soft below the base
    const hard = createDropShadowAlpha(matte, w, h, {
      enabled: true,
      style: "hard",
      opacity: 60,
      blur: 3,
      offsetX: 0,
      offsetY: 0,
      spread: 0
    });
    expect(hard[12 * w + 40]).toBe(0);
    expect(hard[44 * w + 40]).toBeGreaterThan(70);
    // Further below the base, soft penumbra extends further than hard
    expect(soft[51 * w + 40]).toBeGreaterThanOrEqual(hard[51 * w + 40]);
  });

  it("offsets floating floor shadow downward by elevation with a detached gap beneath the subject base", () => {
    const w = 80;
    const h = 96;
    const matte = new Uint8ClampedArray(w * h);
    // Subject occupying x in [24..55], y in [10..40] (base row maxY = 40)
    for (let y = 10; y <= 40; y++) {
      for (let x = 24; x <= 55; x++) {
        matte[y * w + x] = 255;
      }
    }

    const elevation = 22;
    const floating = createDropShadowAlpha(matte, w, h, {
      enabled: true,
      style: "floating",
      opacity: 70,
      blur: 4,
      offsetX: 0,
      offsetY: 0,
      elevation,
      spread: -2
    });

    // Peak row along center column (x = 40) should sit near maxY + elevation = 62
    let peakY = 0;
    let peakVal = 0;
    for (let y = 0; y < h; y++) {
      const v = floating[y * w + 40];
      if (v > peakVal) {
        peakVal = v;
        peakY = y;
      }
    }
    expect(peakVal).toBeGreaterThan(40);
    expect(Math.abs(peakY - (40 + elevation))).toBeLessThanOrEqual(2);
    // Detached gap immediately under base (y = 40) is much weaker than the elevated floor shadow peak
    expect(floating[40 * w + 40]).toBeLessThan(peakVal * 0.25);
  });

  it("applies custom shadow color tint and reuses scratch buffers bit-for-bit for grounded presets", () => {
    const w = 48;
    const h = 48;
    const total = w * h;
    const src = new Uint8ClampedArray(total * 4);
    const matte = new Uint8ClampedArray(total);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        src[p * 4] = 220;
        src[p * 4 + 1] = 220;
        src[p * 4 + 2] = 220;
        src[p * 4 + 3] = 255;
        if (x >= 14 && x <= 33 && y >= 8 && y <= 26) {
          matte[p] = 255;
        }
      }
    }

    const scratch = {
      shadowAlpha: new Uint8ClampedArray(total),
      blurTmp: new Uint8ClampedArray(total),
      blurDst: new Uint8ClampedArray(total)
    };
    const out = new Uint8ClampedArray(total * 4);

    for (const style of ["soft", "hard", "floating"] as const) {
      const shadow = {
        enabled: true,
        style,
        opacity: 65,
        blur: 4,
        offsetX: 0,
        offsetY: 0,
        elevation: style === "floating" ? 10 : 0,
        spread: style === "floating" ? -2 : 3,
        color: "#3B2820"
      };

      // Poison scratch buffers to confirm stale bytes are cleared before reuse
      scratch.shadowAlpha.fill(255);
      scratch.blurTmp.fill(200);
      scratch.blurDst.fill(180);

      const expectedAlpha = createDropShadowAlpha(matte, w, h, shadow);
      const actualAlpha = createDropShadowAlphaInto(matte, scratch.shadowAlpha, w, h, shadow, scratch);
      expect(actualAlpha, style).toBe(scratch.shadowAlpha);
      expect(Array.from(actualAlpha), style).toEqual(Array.from(expectedAlpha));

      const opts = {
        backdrop: { mode: "solid" as const, solidColor: "#ffffff" },
        shadow
      };
      const expectedComp = compositeCutoutRgba(src, matte, w, h, opts);
      const actualComp = compositeCutoutRgbaInto(src, matte, out, w, h, opts, scratch);
      expect(actualComp, style).toBe(out);
      expect(Array.from(actualComp), style).toEqual(Array.from(expectedComp));

      // Verify warm shadow tint (#3B2820 => R > G > B) appears in the floor shadow beneath subject base (y > 26)
      const sampleY = style === "floating" ? 36 : 28;
      const idx = (sampleY * w + 24) * 4;
      expect(actualComp[idx], `${style} R darkened`).toBeLessThan(255);
      expect(actualComp[idx], `${style} warm R > B`).toBeGreaterThan(actualComp[idx + 2]);
      expect(actualComp[idx + 3], `${style} opaque white backdrop`).toBe(255);
    }
  });

  it("scales floating shadow elevation and spread proportionally in proxy preview rendering", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0,
      createdCanvases: []
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    // 40x40 full-res source synced to 20x20 proxy (scale = 0.5)
    const srcW = 40;
    const srcH = 40;
    const srcPixels = new Uint8ClampedArray(srcW * srcH * 4);
    const rawAlpha = new Uint8ClampedArray(srcW * srcH);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const p = y * srcW + x;
        srcPixels[p * 4] = 240;
        srcPixels[p * 4 + 1] = 240;
        srcPixels[p * 4 + 2] = 240;
        srcPixels[p * 4 + 3] = 255;
        // Subject occupies x in [12..27], y in [4..19] (proxy base row maxY ≈ 9)
        if (x >= 12 && x <= 27 && y >= 4 && y <= 19) {
          rawAlpha[p] = 255;
        }
      }
    }

    const srcCanvas = createPixelCanvas(srcW, srcH, srcPixels);
    ctx.syncSource(srcCanvas, rawAlpha, 20, 20);
    expect(ctx.scale).toBeCloseTo(0.5, 6);
    expect(ctx.width).toBe(20);
    expect(ctx.height).toBe(20);

    // Full-res elevation = 12px => proxy elevation = 6px => floor shadow peaks near y = 9 + 6 = 15 (not clamped off-canvas at y = 21)
    ctx.render(0, 50, null, {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      shadow: {
        enabled: true,
        style: "floating",
        opacity: 80,
        blur: 4,
        offsetX: 0,
        offsetY: 0,
        elevation: 12,
        spread: 4,
        color: "#000000"
      }
    });

    const buf = ctx.outputBuffer!;
    // Find darkest row below subject base (y in [10..19]) along center x = 10
    let darkestY = 10;
    let darkestLuma = 255;
    for (let y = 10; y < 20; y++) {
      const luma = buf[(y * 20 + 10) * 4];
      if (luma < darkestLuma) {
        darkestLuma = luma;
        darkestY = y;
      }
    }
    expect(darkestLuma).toBeLessThan(230);
    expect(darkestY).toBeGreaterThanOrEqual(13);
    expect(darkestY).toBeLessThanOrEqual(17);
    ctx.dispose();
  });
});


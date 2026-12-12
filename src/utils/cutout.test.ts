import { describe, expect, it } from "vitest";
import {
  applyAlphaMatteToRgba,
  applyAlphaMatteToRgbaInto,
  blurRgba,
  boxBlurAlphaInto,
  compositeCutoutRgba,
  compositeCutoutRgbaInto,
  createCutoutPreviewContext,
  createDropShadowAlpha,
  createDropShadowAlphaInto,
  decontaminateForegroundRgba,
  decontaminateForegroundRgbaInto,
  generateGradientBackdrop,
  hasTransparency,
  matteToMaskCanvasRgba,
  morphShiftAlphaInto,
  parseHexColor,
  refineAlphaMatte,
  refineAlphaMatteInto,
  resizeAlphaFloat32ToUint8,
  resizeAlphaUint8,
  resizeRgbaToRgbNchwFloat32,
  sampleUpscaledAlpha,
  scaleFeatherForProxy,
  scaleShiftEdgeForProxy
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
});

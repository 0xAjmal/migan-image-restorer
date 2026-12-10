import { describe, expect, it } from "vitest";
import {
  applyAlphaMatteToRgba,
  applyAlphaMatteToRgbaInto,
  blurRgba,
  blurRgbaInto,
  boxBlurAlphaInto,
  compositeCutoutRgba,
  compositeCutoutRgbaInto,
  createCutoutPreviewContext,
  createDropShadowAlpha,
  createDropShadowAlphaInto,
  generateGradientBackdrop,
  generateGradientBackdropInto,
  hasTransparency,
  matteToMaskCanvasRgba,
  parseHexColor,
  refineAlphaMatte,
  refineAlphaMatteInto,
  resizeAlphaFloat32ToUint8,
  resizeAlphaUint8,
  resizeRgbaToRgbNchwFloat32,
  sampleUpscaledAlpha,
  scaleCompositeOptionsForProxy,
  scaleFeatherForProxy,
  type CutoutCompositeOptions
} from "./cutout";
import { computePreviewProxyDimensions, MAX_PREVIEW_PROXY_EDGE } from "./imageOps";

interface MockCanvasMetrics {
  canvasesCreated: number;
  getImageDataCalls: number;
  createImageDataCalls: number;
  putImageDataCalls: number;
  drawImageCalls: number;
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
      drawImage(src: { width: number; height: number; __pixels?: Uint8ClampedArray }) {
        metrics.drawImageCalls += 1;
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

    return {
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

  it("matches blurRgba, generateGradientBackdrop, createDropShadowAlpha, and compositeCutoutRgba bit-for-bit with Into helpers", () => {
    const w = 8;
    const h = 6;
    const total = w * h;
    const src = new Uint8ClampedArray(total * 4);
    const matte = new Uint8ClampedArray(total);
    for (let i = 0; i < total; i++) {
      src[i * 4] = (i * 23) % 256;
      src[i * 4 + 1] = (i * 41) % 256;
      src[i * 4 + 2] = (i * 59) % 256;
      src[i * 4 + 3] = 255;
      const x = i % w;
      const y = Math.floor(i / w);
      matte[i] = x >= 2 && x <= 5 && y >= 1 && y <= 4 ? 255 : 0;
    }

    const tmpRgba = new Uint8ClampedArray(total * 4);
    const dstRgba = new Uint8ClampedArray(total * 4);
    const expectedBlur = blurRgba(src, w, h, 3);
    const actualBlur = blurRgbaInto(src, tmpRgba, dstRgba, w, h, 3);
    expect(actualBlur).toBe(dstRgba);
    expect(Array.from(actualBlur)).toEqual(Array.from(expectedBlur));

    const gradBuf = new Uint8ClampedArray(total * 4);
    const expectedGrad = generateGradientBackdrop(w, h, "#112233", "#ddeeff", "linear", 120);
    const actualGrad = generateGradientBackdropInto(gradBuf, w, h, "#112233", "#ddeeff", "linear", 120);
    expect(actualGrad).toBe(gradBuf);
    expect(Array.from(actualGrad)).toEqual(Array.from(expectedGrad));

    const shadowOpts = { enabled: true, opacity: 45, blur: 3, offsetX: 2, offsetY: 1, color: "#101010" };
    const shadowBuf = new Uint8ClampedArray(total);
    const alphaTmp = new Uint8ClampedArray(total);
    const alphaDst = new Uint8ClampedArray(total);
    const expectedShadow = createDropShadowAlpha(matte, w, h, shadowOpts);
    const actualShadow = createDropShadowAlphaInto(matte, shadowBuf, w, h, shadowOpts, {
      blurTmp: alphaTmp,
      blurDst: alphaDst
    });
    expect(actualShadow).toBe(shadowBuf);
    expect(Array.from(actualShadow)).toEqual(Array.from(expectedShadow));

    const outBuf = new Uint8ClampedArray(total * 4);
    const modes: CutoutCompositeOptions[] = [
      { backdrop: { mode: "transparent" } },
      { backdrop: { mode: "solid", solidColor: "#336699" }, shadow: shadowOpts },
      {
        backdrop: { mode: "gradient", gradientType: "radial", gradientStart: "#ff0000", gradientEnd: "#00ff00" },
        shadow: shadowOpts
      },
      { backdrop: { mode: "blur", blurRadius: 3 }, shadow: shadowOpts }
    ];

    for (const opts of modes) {
      const expected = compositeCutoutRgba(src, matte, w, h, opts);
      expect(expected.buffer).toBeInstanceOf(ArrayBuffer);
      expect(expected.byteOffset).toBe(0);
      expect(expected.byteLength).toBe(expected.buffer.byteLength);

      const actual = compositeCutoutRgbaInto(src, matte, outBuf, w, h, opts, {
        blurRgbaTmp: tmpRgba,
        blurBackdropRgba: dstRgba,
        gradientBackdropRgba: gradBuf,
        shadowAlpha: shadowBuf,
        alphaBlurTmp: alphaTmp,
        alphaBlurDst: alphaDst
      });
      expect(actual).toBe(outBuf);
      expect(Array.from(actual)).toEqual(Array.from(expected));
    }
  });

  it("scales composite options for proxy space while preserving positive blur radii", () => {
    const scaled = scaleCompositeOptionsForProxy(
      {
        backdrop: { mode: "blur", blurRadius: 18 },
        shadow: { enabled: true, opacity: 40, blur: 12, offsetX: -9, offsetY: 15, color: "#000000" }
      },
      1 / 3
    );
    expect(scaled.backdrop.blurRadius).toBeCloseTo(6, 6);
    expect(scaled.shadow?.blur).toBeCloseTo(4, 6);
    expect(scaled.shadow?.offsetX).toBeCloseTo(-3, 6);
    expect(scaled.shadow?.offsetY).toBeCloseTo(5, 6);

    const tiny = scaleCompositeOptionsForProxy(
      {
        backdrop: { mode: "blur", blurRadius: 2 },
        shadow: { enabled: true, opacity: 40, blur: 1, offsetX: 0, offsetY: 0 }
      },
      0.25
    );
    expect(tiny.backdrop.blurRadius).toBe(1);
    expect(tiny.shadow?.blur).toBe(1);
  });

  it("renders proxy composites matching full-res color, backdrop, and shadow geometry while reusing scratch buffers and caching matte", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0
    };
    const ctx = createCutoutPreviewContext({ createCanvas: createMockCanvasFactory(metrics) });

    // 16x16 source with solid red 6x6 subject square at (4..9, 4..9) on blue background
    const srcW = 16;
    const srcH = 16;
    const srcPixels = new Uint8ClampedArray(srcW * srcH * 4);
    const rawAlpha = new Uint8ClampedArray(srcW * srcH);
    const bgPixels = new Uint8ClampedArray(srcW * srcH * 4);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const p = y * srcW + x;
        const isSubject = x >= 4 && x < 10 && y >= 4 && y < 10;
        srcPixels[p * 4] = isSubject ? 220 : 20;
        srcPixels[p * 4 + 1] = isSubject ? 40 : 60;
        srcPixels[p * 4 + 2] = isSubject ? 30 : 210;
        srcPixels[p * 4 + 3] = 255;
        rawAlpha[p] = isSubject ? 255 : 0;

        bgPixels[p * 4] = 30;
        bgPixels[p * 4 + 1] = 180;
        bgPixels[p * 4 + 2] = 90;
        bgPixels[p * 4 + 3] = 255;
      }
    }

    const srcCanvas = createPixelCanvas(srcW, srcH, srcPixels);
    const bgCanvas = createPixelCanvas(srcW, srcH, bgPixels);

    // Downscale 2x -> 8x8 proxy (scale = 0.5)
    ctx.syncSource(srcCanvas, rawAlpha, 8, 8);
    expect(ctx.scale).toBeCloseTo(0.5, 6);

    const outBuf0 = ctx.outputBuffer;
    const matteBuf0 = ctx.matteBuffer;
    const blurBuf0 = ctx.blurBackdropBuffer;
    const gradBuf0 = ctx.gradientBackdropBuffer;
    const shadowBuf0 = ctx.shadowAlphaBuffer;
    expect(outBuf0).not.toBeNull();
    expect(matteBuf0).not.toBeNull();
    expect(blurBuf0).not.toBeNull();
    expect(gradBuf0).not.toBeNull();
    expect(shadowBuf0).not.toBeNull();

    const canvasesAfterSync = metrics.canvasesCreated;
    const createImageDataAfterSync = metrics.createImageDataCalls;

    // 1. Solid backdrop + drop shadow (offset +4, +2 in full-res -> +2, +1 in 0.5x proxy)
    const solidShadowOpts: CutoutCompositeOptions = {
      backdrop: { mode: "solid", solidColor: "#ffffff" },
      shadow: { enabled: true, opacity: 50, blur: 0, offsetX: 4, offsetY: 2, color: "#000000" }
    };
    const canvas1 = ctx.renderComposite(0, 50, solidShadowOpts);
    expect(canvas1).toBe(ctx.outputCanvas);
    expect(ctx.matteRefineCount).toBe(1);

    const fullMatte = refineAlphaMatte(rawAlpha, srcW, srcH, 50, 0);
    const fullSolidShadow = compositeCutoutRgba(srcPixels, fullMatte, srcW, srcH, solidShadowOpts);

    // Subject center pixel: full-res (6,6) -> proxy (3,3) matches exact red
    const proxySubIdx = (3 * 8 + 3) * 4;
    const fullSubIdx = (6 * 16 + 6) * 4;
    expect(Array.from(ctx.outputBuffer!.slice(proxySubIdx, proxySubIdx + 4))).toEqual(
      Array.from(fullSolidShadow.slice(fullSubIdx, fullSubIdx + 4))
    );

    // Shadow-only region: subject in proxy is (2..4, 2..4); offset (+2,+1) places shadow at (6, 4) -> full-res (12, 8)
    const proxyShIdx = (4 * 8 + 6) * 4;
    const fullShIdx = (8 * 16 + 12) * 4;
    expect(Math.abs(ctx.outputBuffer![proxyShIdx] - fullSolidShadow[fullShIdx])).toBeLessThanOrEqual(2);
    expect(ctx.outputBuffer![proxyShIdx]).toBeLessThan(140);

    // Background corner (0,0) is pure white
    expect(Array.from(ctx.outputBuffer!.slice(0, 4))).toEqual([255, 255, 255, 255]);

    // 2. Changing only backdrop/shadow options hits matte cache (matteRefineCount stays 1) and reuses all buffers
    ctx.renderComposite(0, 50, {
      backdrop: { mode: "gradient", gradientType: "linear", gradientStart: "#102030", gradientEnd: "#f0e0d0", gradientAngle: 90 },
      shadow: { enabled: false, opacity: 35, blur: 8, offsetX: 0, offsetY: 8 }
    });
    expect(ctx.matteRefineCount).toBe(1);
    expect(Math.abs(ctx.outputBuffer![0] - 16)).toBeLessThanOrEqual(2);
    expect(Math.abs(ctx.outputBuffer![(0 * 8 + 7) * 4] - 240)).toBeLessThanOrEqual(2);

    // 3. Blur backdrop mode reuses buffers and keeps matte cached
    ctx.renderComposite(0, 50, {
      backdrop: { mode: "blur", blurRadius: 4 },
      shadow: { enabled: false, opacity: 35, blur: 8, offsetX: 0, offsetY: 8 }
    });
    expect(ctx.matteRefineCount).toBe(1);
    // Subject center stays crisp red
    expect(Array.from(ctx.outputBuffer!.slice(proxySubIdx, proxySubIdx + 4))).toEqual([220, 40, 30, 255]);

    // 4. Transparent backdrop with shadow disabled
    ctx.renderComposite(0, 50, {
      backdrop: { mode: "transparent" },
      shadow: { enabled: false, opacity: 0, blur: 0, offsetX: 0, offsetY: 0 }
    });
    expect(ctx.matteRefineCount).toBe(1);
    expect(ctx.outputBuffer![3]).toBe(0);
    expect(ctx.outputBuffer![proxySubIdx + 3]).toBe(255);

    // 5. Image backdrop mode with bgSourceCanvas
    ctx.renderComposite(0, 50, { backdrop: { mode: "image" } }, null, bgCanvas);
    expect(ctx.matteRefineCount).toBe(1);
    expect(Array.from(ctx.outputBuffer!.slice(0, 4))).toEqual([30, 180, 90, 255]);
    expect(Array.from(ctx.outputBuffer!.slice(proxySubIdx, proxySubIdx + 4))).toEqual([220, 40, 30, 255]);

    // All scratch buffers stayed identical references with zero ImageData reallocations
    expect(ctx.outputBuffer).toBe(outBuf0);
    expect(ctx.matteBuffer).toBe(matteBuf0);
    expect(ctx.blurBackdropBuffer).toBe(blurBuf0);
    expect(ctx.gradientBackdropBuffer).toBe(gradBuf0);
    expect(ctx.shadowAlphaBuffer).toBe(shadowBuf0);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterSync);
    // Only 1 extra canvas created lazily for bgProxyCanvas
    expect(metrics.canvasesCreated).toBe(canvasesAfterSync + 1);

    // 6. Changing feather or threshold invalidates matte cache and increments matteRefineCount
    ctx.renderComposite(4, 60, solidShadowOpts);
    expect(ctx.matteRefineCount).toBe(2);

    ctx.dispose();
    expect(ctx.matteBuffer).toBeNull();
    expect(ctx.blurBackdropBuffer).toBeNull();
    expect(ctx.gradientBackdropBuffer).toBeNull();
    expect(ctx.shadowAlphaBuffer).toBeNull();
  });
});

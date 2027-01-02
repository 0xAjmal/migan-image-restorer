import { describe, expect, it, vi } from "vitest";
import {
  applyCanvasAdjustments,
  applyPixelAdjustments,
  buildCurveLut,
  buildLevelsLut,
  computeAutoTone,
  computeAutoWhiteBalance,
  computeHistogram,
  computePreviewProxyDimensions,
  computeTextLinePositions,
  computeWhiteBalanceFromSample,
  countModifiedAdjustments,
  createDefaultCurves,
  createDefaultHsl,
  createDefaultLevels,
  createPreviewAdjustmentContext,
  DEFAULT_ADJUSTMENTS,
  drawTextOnCanvas,
  evaluateMonotoneCurve,
  expandCanvasForOutpaint,
  fillTransparentForInpaint,
  getDefaultAdjustmentValue,
  isDefaultAdjustments,
  MAX_PREVIEW_PROXY_EDGE,
  NUMERIC_ADJUSTMENT_KEYS,
  rgbToHex,
  scaleAdjustmentsForProxy,
  TEXT_LINE_HEIGHT_MULTIPLIER
} from "./imageOps";
import {
  adjustmentsEqual,
  createCustomPreset,
  findMatchingPresetId,
  loadCustomPresets,
  sanitizeAdjustments,
  saveCustomPresets,
  type StorageLike
} from "./colorPresets";

interface MockCanvasMetrics {
  canvasesCreated: number;
  getImageDataCalls: number;
  createImageDataCalls: number;
  putImageDataCalls: number;
  drawImageCalls: number;
  lastFilter: string;
}

function createMockCanvasFactory(metrics: MockCanvasMetrics) {
  return () => {
    metrics.canvasesCreated += 1;
    let width = 0;
    let height = 0;
    let pixels = new Uint8ClampedArray(0);
    let filter = "none";
    let fillStyle = "transparent";

    const ctx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      get filter() {
        return filter;
      },
      set filter(v: string) {
        filter = v;
        if (v !== "none") metrics.lastFilter = v;
      },
      get fillStyle() {
        return fillStyle;
      },
      set fillStyle(v: string) {
        fillStyle = v;
      },
      clearRect() {
        pixels.fill(0);
      },
      fillRect() {
        const v = fillStyle === "white" ? 255 : 0;
        for (let i = 0; i < pixels.length; i += 4) {
          pixels[i] = v;
          pixels[i + 1] = v;
          pixels[i + 2] = v;
          pixels[i + 3] = 255;
        }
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

describe("applyPixelAdjustments", () => {
  it("converts to grayscale while preserving alpha", () => {
    const src = new Uint8ClampedArray([200, 100, 50, 140]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, grayscale: true });
    expect(out[0]).toBe(out[1]);
    expect(out[1]).toBe(out[2]);
    expect(out[3]).toBe(140);
  });

  it("applies selective adjustments only to masked pixels", () => {
    const src = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 255
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // untouched
      0, 0, 0, 255 // adjusted
    ]);
    const out = applyPixelAdjustments(src, 2, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 50 }, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[4]).toBeGreaterThan(200);
  });

  it("pixelates blocks cleanly", () => {
    const src = new Uint8ClampedArray([
      10, 10, 10, 255, 200, 200, 200, 255,
      10, 10, 10, 255, 200, 200, 200, 255
    ]);
    const out = applyPixelAdjustments(src, 2, 2, { ...DEFAULT_ADJUSTMENTS, pixelate: 2 });
    // Center sample (1,1) is 200 across the whole 2x2 block
    expect(out[0]).toBe(200);
    expect(out[4]).toBe(200);
  });

  it("returns an exclusively owned ArrayBuffer-backed array with byteOffset 0", () => {
    const src = new Uint8ClampedArray([120, 80, 40, 255]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 10 });
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(src.buffer);
  });
});

describe("applyCanvasAdjustments", () => {
  it("preserves pixel output and wraps adjusted buffer in ImageData without extra cloning", () => {
    const srcPixels = new Uint8ClampedArray([200, 100, 50, 140, 20, 40, 60, 255]);
    const adj = { ...DEFAULT_ADJUSTMENTS, grayscale: true };
    const expected = applyPixelAdjustments(srcPixels, 2, 1, adj);

    const OriginalUint8ClampedArray = globalThis.Uint8ClampedArray;
    const allocated: Uint8ClampedArray[] = [];
    const TrackingUint8ClampedArray = new Proxy(OriginalUint8ClampedArray, {
      construct(target, args, newTarget) {
        const instance = Reflect.construct(target, args, newTarget) as Uint8ClampedArray;
        allocated.push(instance);
        return instance;
      }
    });

    let putData: { data: Uint8ClampedArray; width: number; height: number } | null = null;
    class FakeImageData {
      data: Uint8ClampedArray<ArrayBuffer>;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }

    const createFakeCanvas = () => {
      const ctx = {
        filter: "none",
        drawImage: vi.fn(),
        getImageData: vi.fn(() => ({ data: srcPixels, width: 2, height: 1 })),
        putImageData: vi.fn((imgData: FakeImageData) => {
          putData = imgData;
        })
      };
      return {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ctx)
      };
    };

    vi.stubGlobal("Uint8ClampedArray", TrackingUint8ClampedArray);
    vi.stubGlobal("ImageData", FakeImageData);
    vi.stubGlobal("document", {
      createElement: vi.fn(() => createFakeCanvas())
    });

    try {
      const srcCanvas = { width: 2, height: 1 } as unknown as HTMLCanvasElement;
      applyCanvasAdjustments(srcCanvas, adj);

      expect(allocated).toHaveLength(1);
      expect(putData).not.toBeNull();
      expect(putData!.data).toBe(allocated[0]);
      expect(putData!.data.buffer).toBeInstanceOf(ArrayBuffer);
      expect(putData!.data.byteOffset).toBe(0);
      expect(Array.from(putData!.data)).toEqual(Array.from(expected));
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("computePreviewProxyDimensions", () => {
  it("caps 4K and 64 MP images at 1280px longest edge when viewport * dpr exceeds cap", () => {
    const proxy4k = computePreviewProxyDimensions(3840, 2160, 900, 540, 2);
    expect(proxy4k.width).toBe(MAX_PREVIEW_PROXY_EDGE);
    expect(proxy4k.height).toBe(720);
    expect(proxy4k.scale).toBeCloseTo(1280 / 3840, 6);

    const proxy64mp = computePreviewProxyDimensions(10667, 6000, 900, 540, 2);
    expect(proxy64mp.width).toBe(MAX_PREVIEW_PROXY_EDGE);
    expect(proxy64mp.height).toBe(720);
    expect(proxy64mp.scale).toBeCloseTo(1280 / 10667, 6);
  });

  it("fits inside viewport * devicePixelRatio when smaller than 1280px cap", () => {
    const proxy = computePreviewProxyDimensions(3840, 2160, 880, 540, 1);
    expect(proxy.width).toBe(880);
    expect(proxy.height).toBe(495);
    expect(proxy.scale).toBeCloseTo(880 / 3840, 6);
  });

  it("never upscales images smaller than the viewport or 1280px cap", () => {
    const proxy = computePreviewProxyDimensions(640, 480, 900, 540, 2);
    expect(proxy.width).toBe(640);
    expect(proxy.height).toBe(480);
    expect(proxy.scale).toBe(1);
  });

  it("falls back to longest-edge cap when viewport dimensions are omitted or zero", () => {
    const portrait = computePreviewProxyDimensions(2000, 4000, 0, 0, 1);
    expect(portrait.width).toBe(640);
    expect(portrait.height).toBe(1280);
    expect(portrait.scale).toBeCloseTo(640 / 2000, 6);
  });
});

describe("scaleAdjustmentsForProxy", () => {
  it("scales blur and pixelate proportionally to proxy scale while preserving other values", () => {
    const input = {
      ...DEFAULT_ADJUSTMENTS,
      brightness: 25,
      contrast: 15,
      blur: 12,
      pixelate: 18
    };
    const scaled = scaleAdjustmentsForProxy(input, 1 / 3);
    expect(scaled.blur).toBeCloseTo(4, 6);
    expect(scaled.pixelate).toBeCloseTo(6, 6);
    expect(scaled.brightness).toBe(25);
    expect(scaled.contrast).toBe(15);
  });

  it("clamps scaled pixelate to at least 1 and keeps blur at 0 when unset", () => {
    const scaled = scaleAdjustmentsForProxy({ ...DEFAULT_ADJUSTMENTS, blur: 0, pixelate: 2 }, 0.2);
    expect(scaled.blur).toBe(0);
    expect(scaled.pixelate).toBe(1);
  });

  it("returns original adjustments untouched when scale is 1", () => {
    const input = { ...DEFAULT_ADJUSTMENTS, blur: 10, pixelate: 8 };
    expect(scaleAdjustmentsForProxy(input, 1)).toBe(input);
  });
});

describe("createPreviewAdjustmentContext", () => {
  it("reuses canvases and typed-array buffers across slider ticks with zero per-tick allocations", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0,
      lastFilter: "none"
    };
    const ctx = createPreviewAdjustmentContext({ createCanvas: createMockCanvasFactory(metrics) });
    const srcPixels = new Uint8ClampedArray(8 * 4 * 4).fill(120);
    const srcCanvas = createPixelCanvas(8, 4, srcPixels);

    ctx.syncSource(srcCanvas, 4, 2);
    expect(ctx.width).toBe(4);
    expect(ctx.height).toBe(2);
    expect(ctx.scale).toBeCloseTo(0.5, 6);

    const outCanvas1 = ctx.render({ ...DEFAULT_ADJUSTMENTS, brightness: 10 });
    const outBuffer1 = ctx.outputBuffer;
    const canvasesAfterInit = metrics.canvasesCreated;
    const createImageDataAfterInit = metrics.createImageDataCalls;
    const getImageDataAfterInit = metrics.getImageDataCalls;

    // Subsequent slider ticks should reuse the exact same canvases and buffers
    const outCanvas2 = ctx.render({ ...DEFAULT_ADJUSTMENTS, brightness: 20, contrast: 15 });
    const outCanvas3 = ctx.render({ ...DEFAULT_ADJUSTMENTS, exposure: 30, vignette: 40 });

    expect(outCanvas2).toBe(outCanvas1);
    expect(outCanvas3).toBe(outCanvas1);
    expect(ctx.outputBuffer).toBe(outBuffer1);
    expect(metrics.canvasesCreated).toBe(canvasesAfterInit);
    expect(metrics.createImageDataCalls).toBe(createImageDataAfterInit);
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterInit);

    // Blur scales by proxy ratio (0.5) and caches across identical blur ticks
    ctx.render({ ...DEFAULT_ADJUSTMENTS, blur: 8, brightness: 5 });
    expect(metrics.lastFilter).toBe("blur(4px)");
    const getImageDataAfterBlur = metrics.getImageDataCalls;
    ctx.render({ ...DEFAULT_ADJUSTMENTS, blur: 8, brightness: 15 });
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterBlur);

    // Dispose releases canvases and resets dimensions
    ctx.dispose();
    expect(ctx.width).toBe(0);
    expect(ctx.height).toBe(0);
    expect(ctx.outputCanvas).toBeNull();
    expect(ctx.outputBuffer).toBeNull();
  });

  it("matches applyPixelAdjustments on masked previews and invalidates cached mask on demand", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0,
      lastFilter: "none"
    };
    const ctx = createPreviewAdjustmentContext({ createCanvas: createMockCanvasFactory(metrics) });

    // 2x1 source image
    const srcPixels = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 255
    ]);
    // Mask: pixel 0 untouched (255), pixel 1 selected (0)
    const maskPixels = new Uint8ClampedArray([
      255, 255, 255, 255,
      0, 0, 0, 255
    ]);

    const srcCanvas = createPixelCanvas(2, 1, srcPixels);
    const maskCanvas = createPixelCanvas(2, 1, maskPixels);
    const adj = { ...DEFAULT_ADJUSTMENTS, brightness: 40, saturation: 20 };

    ctx.syncSource(srcCanvas, 2, 1);
    ctx.render(adj, maskCanvas);

    const expected = applyPixelAdjustments(srcPixels, 2, 1, adj, maskPixels);
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expected));

    // Repeated render with same mask reuses cached mask without re-reading getImageData
    const readsBefore = metrics.getImageDataCalls;
    ctx.render({ ...adj, brightness: 50 }, maskCanvas);
    expect(metrics.getImageDataCalls).toBe(readsBefore);

    // Mutate mask and invalidate: pixel 0 now selected too
    maskPixels[0] = 0;
    maskPixels[1] = 0;
    maskPixels[2] = 0;
    ctx.invalidateMask();
    ctx.render(adj, maskCanvas);
    expect(metrics.getImageDataCalls).toBe(readsBefore + 1);
    const expectedAfterInvalidation = applyPixelAdjustments(srcPixels, 2, 1, adj, maskPixels);
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expectedAfterInvalidation));
  });
});

describe("computeTextLinePositions", () => {
  it("centers a single line directly on centerY", () => {
    const lines = computeTextLinePositions("Hello", 300, 48);
    expect(lines).toEqual([{ text: "Hello", y: 300 }]);
  });

  it("centers multiline LF and CRLF text symmetrically around centerY using 1.15x lineHeight", () => {
    const lineHeight = 48 * TEXT_LINE_HEIGHT_MULTIPLIER;
    const lfLines = computeTextLinePositions("Line 1\nLine 2\nLine 3", 300, 48);
    expect(lfLines).toHaveLength(3);
    expect(lfLines[0].text).toBe("Line 1");
    expect(lfLines[0].y).toBeCloseTo(300 - lineHeight, 6);
    expect(lfLines[1].text).toBe("Line 2");
    expect(lfLines[1].y).toBeCloseTo(300, 6);
    expect(lfLines[2].text).toBe("Line 3");
    expect(lfLines[2].y).toBeCloseTo(300 + lineHeight, 6);

    const crlfLines = computeTextLinePositions("First\r\nSecond", 200, 40);
    const halfStep = (40 * TEXT_LINE_HEIGHT_MULTIPLIER) / 2;
    expect(crlfLines).toHaveLength(2);
    expect(crlfLines[0].text).toBe("First");
    expect(crlfLines[0].y).toBeCloseTo(200 - halfStep, 6);
    expect(crlfLines[1].text).toBe("Second");
    expect(crlfLines[1].y).toBeCloseTo(200 + halfStep, 6);
  });

  it("preserves empty trailing lines in vertical centering calculation", () => {
    const lines = computeTextLinePositions("Top line\n", 300, 40);
    const halfStep = (40 * TEXT_LINE_HEIGHT_MULTIPLIER) / 2;
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({ text: "Top line", y: 300 - halfStep });
    expect(lines[1]).toEqual({ text: "", y: 300 + halfStep });
  });
});

describe("drawTextOnCanvas", () => {
  function setupMockDrawCanvas() {
    const strokeCalls: Array<{ text: string; x: number; y: number }> = [];
    const fillCalls: Array<{ text: string; x: number; y: number }> = [];
    const ctx = {
      font: "",
      textAlign: "left" as CanvasTextAlign,
      textBaseline: "alphabetic" as CanvasTextBaseline,
      lineJoin: "miter" as CanvasLineJoin,
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      drawImage: vi.fn(),
      strokeText: vi.fn((text: string, x: number, y: number) => {
        strokeCalls.push({ text, x, y });
      }),
      fillText: vi.fn((text: string, x: number, y: number) => {
        fillCalls.push({ text, x, y });
      })
    };
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx)
    };
    vi.stubGlobal("document", {
      createElement: vi.fn(() => fakeCanvas)
    });
    const src = { width: 800, height: 600 } as unknown as HTMLCanvasElement;
    return { src, ctx, strokeCalls, fillCalls };
  }

  it("draws single-line text centered at xPct and yPct with outline", () => {
    const { src, ctx, strokeCalls, fillCalls } = setupMockDrawCanvas();
    try {
      drawTextOnCanvas(src, {
        text: "Hello",
        xPct: 50,
        yPct: 50,
        fontSize: 48,
        fontFamily: "Manrope",
        color: "#ffffff",
        strokeColor: "#000000",
        align: "center"
      });
      expect(ctx.textBaseline).toBe("middle");
      expect(ctx.textAlign).toBe("center");
      expect(strokeCalls).toEqual([{ text: "Hello", x: 400, y: 300 }]);
      expect(fillCalls).toEqual([{ text: "Hello", x: 400, y: 300 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("draws multiline LF and CRLF text centered around yPct", () => {
    const { src, strokeCalls, fillCalls } = setupMockDrawCanvas();
    try {
      const fontSize = 40;
      const lineHeight = fontSize * TEXT_LINE_HEIGHT_MULTIPLIER;
      drawTextOnCanvas(src, {
        text: "Alpha\r\nBeta\nGamma",
        xPct: 25,
        yPct: 50,
        fontSize,
        fontFamily: "Manrope",
        color: "#ffffff",
        strokeColor: "#111111",
        align: "center"
      });

      expect(strokeCalls).toHaveLength(3);
      expect(fillCalls).toHaveLength(3);
      expect(fillCalls.map(c => c.text)).toEqual(["Alpha", "Beta", "Gamma"]);
      expect(fillCalls[0].x).toBe(200);
      expect(fillCalls[0].y).toBeCloseTo(300 - lineHeight, 6);
      expect(fillCalls[1].y).toBeCloseTo(300, 6);
      expect(fillCalls[2].y).toBeCloseTo(300 + lineHeight, 6);
      expect(strokeCalls).toEqual(fillCalls);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps empty trailing lines centered consistently with the textarea preview", () => {
    const { src, fillCalls } = setupMockDrawCanvas();
    try {
      const fontSize = 50;
      const halfStep = (fontSize * TEXT_LINE_HEIGHT_MULTIPLIER) / 2;
      drawTextOnCanvas(src, {
        text: "Line 1\n",
        xPct: 50,
        yPct: 50,
        fontSize,
        fontFamily: "Manrope",
        color: "#ffffff",
        strokeColor: "#000000",
        align: "center"
      });

      expect(fillCalls).toHaveLength(2);
      expect(fillCalls[0].text).toBe("Line 1");
      expect(fillCalls[0].y).toBeCloseTo(300 - halfStep, 6);
      expect(fillCalls[1].text).toBe("");
      expect(fillCalls[1].y).toBeCloseTo(300 + halfStep, 6);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("suppresses strokeText when strokeColor is 'none'", () => {
    const { src, strokeCalls, fillCalls } = setupMockDrawCanvas();
    try {
      drawTextOnCanvas(src, {
        text: "No Outline\nSecond Line",
        xPct: 50,
        yPct: 50,
        fontSize: 48,
        fontFamily: "Manrope",
        color: "#ffffff",
        strokeColor: "none",
        align: "center"
      });

      expect(strokeCalls).toHaveLength(0);
      expect(fillCalls).toHaveLength(2);
      expect(fillCalls.map(c => c.text)).toEqual(["No Outline", "Second Line"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("treats whitespace-only multiline strings as empty on commit", () => {
    const { src, strokeCalls, fillCalls } = setupMockDrawCanvas();
    try {
      drawTextOnCanvas(src, {
        text: "   \n\t \r\n  ",
        xPct: 50,
        yPct: 50,
        fontSize: 48,
        fontFamily: "Manrope",
        color: "#ffffff",
        strokeColor: "#000000",
        align: "center"
      });

      expect(strokeCalls).toHaveLength(0);
      expect(fillCalls).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("tonal recovery, vibrance, histogram, and eyedropper helpers", () => {
  it("lifts dark shadows and recovers bright highlights while keeping outputs bounded in 0..255", () => {
    const src = new Uint8ClampedArray([
      25, 25, 25, 255,   // dark shadow pixel
      128, 128, 128, 255, // midtone pixel
      235, 235, 235, 255  // bright highlight pixel
    ]);

    const liftedShadows = applyPixelAdjustments(src, 3, 1, { ...DEFAULT_ADJUSTMENTS, shadows: 80 });
    expect(liftedShadows[0]).toBeGreaterThan(55);
    // Bright highlight should move far less than shadow
    expect(liftedShadows[8] - src[8]).toBeLessThan(liftedShadows[0] - src[0]);

    const pulledHighlights = applyPixelAdjustments(src, 3, 1, { ...DEFAULT_ADJUSTMENTS, highlights: -80 });
    expect(pulledHighlights[8]).toBeLessThan(205);
    // Dark shadow should move far less than highlight
    expect(src[0] - pulledHighlights[0]).toBeLessThan(src[8] - pulledHighlights[8]);

    // Extreme combinations remain cleanly clamped to 0..255
    const extremeHigh = applyPixelAdjustments(src, 3, 1, {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 100,
      highlights: 100,
      whites: 100,
      blacks: 100
    });
    const extremeLow = applyPixelAdjustments(src, 3, 1, {
      ...DEFAULT_ADJUSTMENTS,
      shadows: -100,
      highlights: -100,
      whites: -100,
      blacks: -100
    });
    for (let i = 0; i < src.length; i += 4) {
      expect(extremeHigh[i]).toBeGreaterThanOrEqual(0);
      expect(extremeHigh[i]).toBeLessThanOrEqual(255);
      expect(extremeLow[i]).toBeGreaterThanOrEqual(0);
      expect(extremeLow[i]).toBeLessThanOrEqual(255);
    }
    expect(extremeLow[0]).toBe(0);
    expect(extremeHigh[8]).toBe(255);
  });

  it("boosts muted colors more than already saturated colors with vibrance and respects masks", () => {
    const src = new Uint8ClampedArray([
      130, 110, 100, 255, // muted warm tone
      245, 20, 20, 255,   // highly saturated red
      120, 120, 120, 255  // neutral gray
    ]);
    const out = applyPixelAdjustments(src, 3, 1, { ...DEFAULT_ADJUSTMENTS, vibrance: 80 });
    // Muted color gains chroma (R - B increases)
    expect(out[0] - out[2]).toBeGreaterThan(src[0] - src[2]);
    // Neutral gray remains neutral
    expect(out[8]).toBe(120);
    expect(out[9]).toBe(120);
    expect(out[10]).toBe(120);

    // Mask-only tonal recovery leaves unmasked pixels untouched
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // untouched
      0, 0, 0, 255,       // adjusted
      255, 255, 255, 255  // untouched
    ]);
    const maskedOut = applyPixelAdjustments(src, 3, 1, { ...DEFAULT_ADJUSTMENTS, shadows: 100, blacks: 50 }, mask);
    expect(Array.from(maskedOut.slice(0, 4))).toEqual([130, 110, 100, 255]);
    expect(Array.from(maskedOut.slice(8, 12))).toEqual([120, 120, 120, 255]);
  });

  it("computes histogram bin totals accurately and detects shadow and highlight clipping", () => {
    const rgba = new Uint8ClampedArray([
      0, 0, 0, 255,         // shadow clipped
      120, 80, 40, 255,     // midtone
      255, 255, 255, 255,   // highlight clipped
      10, 20, 30, 0         // fully transparent (ignored)
    ]);
    const hist = computeHistogram(rgba);
    const sum = (arr: Uint32Array) => arr.reduce((acc, v) => acc + v, 0);

    expect(hist.totalPixels).toBe(3);
    expect(sum(hist.r)).toBe(3);
    expect(sum(hist.g)).toBe(3);
    expect(sum(hist.b)).toBe(3);
    expect(sum(hist.luma)).toBe(3);
    expect(hist.r[0]).toBe(1);
    expect(hist.r[120]).toBe(1);
    expect(hist.r[255]).toBe(1);
    expect(hist.shadowClipped).toBe(true);
    expect(hist.highlightClipped).toBe(true);
    expect(hist.shadowClipPct).toBeCloseTo(100 / 3, 2);
    expect(hist.highlightClipPct).toBeCloseTo(100 / 3, 2);
  });

  it("calibrates white balance to neutralize a color cast and formats hex colors", () => {
    const { temperature, tint } = computeWhiteBalanceFromSample(240, 225, 180);
    expect(temperature).toBeLessThan(0);
    expect(tint).toBeGreaterThan(0);

    const neutralized = applyPixelAdjustments(
      new Uint8ClampedArray([240, 225, 180, 255]),
      1,
      1,
      { ...DEFAULT_ADJUSTMENTS, temperature, tint }
    );
    expect(Math.abs(neutralized[0] - neutralized[1])).toBeLessThanOrEqual(2);
    expect(Math.abs(neutralized[1] - neutralized[2])).toBeLessThanOrEqual(2);

    expect(rgbToHex(16, 185, 129)).toBe("#10b981");
    expect(isDefaultAdjustments(DEFAULT_ADJUSTMENTS)).toBe(true);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, shadows: 5 })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, vibrance: -10 })).toBe(false);
  });

  it("counts modified Color & Tone adjustments accurately", () => {
    expect(countModifiedAdjustments(DEFAULT_ADJUSTMENTS)).toBe(0);
    expect(countModifiedAdjustments({ ...DEFAULT_ADJUSTMENTS, exposure: 15 })).toBe(1);
    expect(
      countModifiedAdjustments({
        ...DEFAULT_ADJUSTMENTS,
        temperature: -12,
        tint: 8,
        grayscale: true,
        pixelate: 4
      })
    ).toBe(4);
  });
});

describe("Unified CPU LUT pipeline: Levels, Curves, HSL, Auto Tone & Presets", () => {
  it("evaluates monotone cubic Hermite curves without overshoot and respects bounds", () => {
    // Identity curve
    const linearLut = buildCurveLut([
      { x: 0, y: 0 },
      { x: 255, y: 255 }
    ]);
    for (let i = 0; i < 256; i++) {
      expect(linearLut[i]).toBe(i);
    }

    // Steep monotonic step should never overshoot beyond adjacent knot y values
    const steepPoints = [
      { x: 0, y: 0 },
      { x: 60, y: 40 },
      { x: 70, y: 210 },
      { x: 255, y: 255 }
    ];
    const steepLut = buildCurveLut(steepPoints);
    for (let i = 1; i < 256; i++) {
      expect(steepLut[i]).toBeGreaterThanOrEqual(steepLut[i - 1]);
      expect(steepLut[i]).toBeGreaterThanOrEqual(0);
      expect(steepLut[i]).toBeLessThanOrEqual(255);
    }
    // Check knot exactness and no overshoot on flat/steep transitions
    expect(Math.round(evaluateMonotoneCurve(steepPoints, 60))).toBe(40);
    expect(Math.round(evaluateMonotoneCurve(steepPoints, 70))).toBe(210);
    expect(steepLut[65]).toBeGreaterThanOrEqual(40);
    expect(steepLut[65]).toBeLessThanOrEqual(210);

    // Matte curve lifts blacks and lowers whites
    const matteLut = buildCurveLut([
      { x: 0, y: 26 },
      { x: 64, y: 68 },
      { x: 192, y: 196 },
      { x: 255, y: 238 }
    ]);
    expect(matteLut[0]).toBe(26);
    expect(matteLut[255]).toBe(238);
  });

  it("builds Levels LUTs within bounds and isolates per-channel remapping", () => {
    const lut = buildLevelsLut({
      inBlack: 40,
      gamma: 1,
      inWhite: 200,
      outBlack: 10,
      outWhite: 240
    });
    expect(lut[0]).toBe(10);
    expect(lut[40]).toBe(10);
    expect(lut[200]).toBe(240);
    expect(lut[255]).toBe(240);
    expect(lut[120]).toBe(125); // midpoint of [40,200] -> midpoint of [10,240]

    // Gamma > 1 brightens midtone; gamma < 1 darkens midtone
    const brightMid = buildLevelsLut({ inBlack: 0, gamma: 1.5, inWhite: 255, outBlack: 0, outWhite: 255 });
    const darkMid = buildLevelsLut({ inBlack: 0, gamma: 0.6, inWhite: 255, outBlack: 0, outWhite: 255 });
    expect(brightMid[128]).toBeGreaterThan(128);
    expect(darkMid[128]).toBeLessThan(128);

    // Per-channel red adjustment only shifts red channel
    const levels = createDefaultLevels();
    levels.r.inBlack = 50;
    levels.r.inWhite = 200;
    const src = new Uint8ClampedArray([125, 125, 125, 255]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, levels });
    expect(out[0]).toBe(128);
    expect(out[1]).toBe(125);
    expect(out[2]).toBe(125);
  });

  it("wraps HSL hue smoothly across the 0/360 Red boundary and isolates hue bands", () => {
    // 4 pixels: pure red (0°), magenta-red (~350°), pure magenta (300°), pure green (120°), neutral gray
    const src = new Uint8ClampedArray([
      220, 40, 40, 255,   // ~0° red
      220, 40, 70, 255,   // ~350° red-magenta (wraps near 0°/360°)
      220, 40, 220, 255,  // 300° magenta/purple
      40, 200, 40, 255,   // 120° green
      128, 128, 128, 255  // neutral gray
    ]);

    // Desaturate Red band only
    const hslRed = createDefaultHsl();
    hslRed.red.s = -100;
    const outRed = applyPixelAdjustments(src, 5, 1, { ...DEFAULT_ADJUSTMENTS, hsl: hslRed });

    // Pure red (0°) should become fully desaturated (R == G == B)
    expect(Math.abs(outRed[0] - outRed[1])).toBeLessThanOrEqual(2);
    expect(Math.abs(outRed[1] - outRed[2])).toBeLessThanOrEqual(2);
    // ~350° red-magenta should also lose substantial saturation due to 360° wrapping
    const origRedMagChroma = src[4] - src[5];
    const nextRedMagChroma = outRed[4] - outRed[5];
    expect(nextRedMagChroma).toBeLessThan(origRedMagChroma * 0.5);
    // Pure green (120°) and neutral gray remain untouched
    expect(Array.from(outRed.slice(12, 16))).toEqual([40, 200, 40, 255]);
    expect(Array.from(outRed.slice(16, 20))).toEqual([128, 128, 128, 255]);
  });

  it("computes deterministic Auto Tone and Auto White Balance from histograms", () => {
    // Faded vintage image with yellow cast: R in 100..210, G in 95..200, B in 60..160
    const pixels = new Uint8ClampedArray(200 * 4);
    for (let i = 0; i < 200; i++) {
      const t = i / 199;
      pixels[i * 4] = Math.round(100 + t * 110);
      pixels[i * 4 + 1] = Math.round(95 + t * 105);
      pixels[i * 4 + 2] = Math.round(60 + t * 100);
      pixels[i * 4 + 3] = 255;
    }
    const hist = computeHistogram(pixels);
    const wb = computeAutoWhiteBalance(hist);
    expect(wb.temperature).toBeLessThan(0); // cools down yellow cast

    const auto = computeAutoTone(hist);
    expect(auto.levels.rgb.inBlack).toBeGreaterThan(60);
    expect(auto.levels.rgb.inWhite).toBeLessThan(215);
    expect(auto.levels.rgb.inWhite).toBeGreaterThan(auto.levels.rgb.inBlack + 2);
    expect(auto.temperature).toBe(wb.temperature);
    expect(auto.tint).toBe(wb.tint);

    // Empty histogram produces identity defaults
    const emptyHist = computeHistogram(new Uint8ClampedArray(0));
    const emptyAuto = computeAutoTone(emptyHist);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, ...emptyAuto })).toBe(true);
  });

  it("respects mask-only blending and detects non-default Levels, Curves, and HSL", () => {
    const levels = createDefaultLevels();
    levels.rgb.inBlack = 30;
    const curves = createDefaultCurves();
    curves.rgb = [
      { x: 0, y: 0 },
      { x: 128, y: 160 },
      { x: 255, y: 255 }
    ];
    const hsl = createDefaultHsl();
    hsl.blue.s = 50;

    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, levels: createDefaultLevels() })).toBe(true);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, curves: createDefaultCurves() })).toBe(true);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, hsl: createDefaultHsl() })).toBe(true);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, levels })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, curves })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, hsl })).toBe(false);

    const src = new Uint8ClampedArray([
      100, 120, 200, 255, // unmasked (mask = 255)
      100, 120, 200, 255  // masked (mask = 0)
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255,
      0, 0, 0, 255
    ]);
    const out = applyPixelAdjustments(src, 2, 1, { ...DEFAULT_ADJUSTMENTS, levels, curves, hsl }, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 120, 200, 255]);
    expect(Array.from(out.slice(4, 8))).not.toEqual([100, 120, 200, 255]);
  });

  it("sanitizes legacy presets safely and persists Levels, Curves, and HSL presets", () => {
    // Legacy kroma_color_presets_v1 payload without levels/curves/hsl
    const legacyRaw = {
      shadows: 15,
      highlights: -10,
      contrast: 8,
      grayscale: false
    };
    const hydrated = sanitizeAdjustments(legacyRaw);
    expect(hydrated.shadows).toBe(15);
    expect(hydrated.highlights).toBe(-10);
    expect(hydrated.levels).toBeUndefined();
    expect(hydrated.curves).toBeUndefined();
    expect(hydrated.hsl).toBeUndefined();
    expect(
      adjustmentsEqual(hydrated, {
        ...hydrated,
        levels: createDefaultLevels(),
        curves: createDefaultCurves(),
        hsl: createDefaultHsl()
      })
    ).toBe(true);

    // Full custom preset round-trip through StorageLike
    const levels = createDefaultLevels();
    levels.b.inBlack = 18;
    levels.rgb.gamma = 1.15;
    const curves = createDefaultCurves();
    curves.rgb = [
      { x: 0, y: 12 },
      { x: 128, y: 142 },
      { x: 255, y: 248 }
    ];
    const hsl = createDefaultHsl();
    hsl.magenta.s = -60;
    hsl.orange.l = 12;

    const advancedAdj = {
      ...DEFAULT_ADJUSTMENTS,
      temperature: -8,
      levels,
      curves,
      hsl
    };

    const memory = new Map<string, string>();
    const store: StorageLike = {
      getItem: k => memory.get(k) ?? null,
      setItem: (k, v) => {
        memory.set(k, v);
      }
    };

    const preset = createCustomPreset("Vintage Scan Fix", advancedAdj);
    expect(saveCustomPresets([preset], store)).toBe(true);

    const reloaded = loadCustomPresets(store);
    expect(reloaded).toHaveLength(1);
    expect(reloaded[0].name).toBe("Vintage Scan Fix");
    expect(adjustmentsEqual(reloaded[0].adjustments, advancedAdj)).toBe(true);
    expect(findMatchingPresetId(advancedAdj, reloaded)).toBe(preset.id);

    // Mutating a single HSL band breaks equality
    const tweakedHsl = createDefaultHsl();
    tweakedHsl.magenta.s = -55;
    tweakedHsl.orange.l = 12;
    expect(adjustmentsEqual(reloaded[0].adjustments, { ...advancedAdj, hsl: tweakedHsl })).toBe(false);
  });

  it("isolates applyCanvasAdjustments blur strictly inside masked pixels", () => {
    const w = 2;
    const h = 1;
    // Pixel 0: sharp red (250, 10, 10); Pixel 1: sharp blue (10, 10, 250)
    const origPixels = new Uint8ClampedArray([250, 10, 10, 255, 10, 10, 250, 255]);
    // Simulated blurred working canvas: both pixels averaged to (130, 10, 130)
    const blurredPixels = new Uint8ClampedArray([130, 10, 130, 255, 130, 10, 130, 255]);
    // Mask: pixel 0 masked (R=0 -> apply blur), pixel 1 unmasked (R=255 -> preserve original)
    const maskPixels = new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]);

    let outPixels: Uint8ClampedArray | null = null;
    const origCreateElement = globalThis.document?.createElement;
    const origImageData = globalThis.ImageData;

    class MockImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    }

    vi.stubGlobal("ImageData", MockImageData);
    vi.stubGlobal("document", {
      createElement: () => {
        let activeFilter = "none";
        let pixels = new Uint8ClampedArray(w * h * 4);
        return {
          width: w,
          height: h,
          getContext: () => ({
            get filter() {
              return activeFilter;
            },
            set filter(v: string) {
              activeFilter = v;
            },
            drawImage: () => {
              pixels = activeFilter.includes("blur(") ? new Uint8ClampedArray(blurredPixels) : new Uint8ClampedArray(origPixels);
            },
            getImageData: () => ({ data: pixels, width: w, height: h }),
            putImageData: (img: { data: Uint8ClampedArray }) => {
              outPixels = new Uint8ClampedArray(img.data);
            }
          })
        };
      }
    });

    try {
      const srcCanvas = {
        width: w,
        height: h,
        getContext: () => ({
          getImageData: () => ({ data: new Uint8ClampedArray(origPixels), width: w, height: h })
        })
      } as unknown as HTMLCanvasElement;

      const maskCanvas = {
        width: w,
        height: h,
        getContext: () => ({
          getImageData: () => ({ data: new Uint8ClampedArray(maskPixels), width: w, height: h })
        })
      } as unknown as HTMLCanvasElement;

      applyCanvasAdjustments(srcCanvas, { ...DEFAULT_ADJUSTMENTS, blur: 8 }, maskCanvas);
      expect(outPixels).not.toBeNull();
      // Masked pixel 0 gets blurred value (130, 10, 130)
      expect(Array.from(outPixels!.slice(0, 4))).toEqual([130, 10, 130, 255]);
      // Unmasked pixel 1 preserves original unblurred value (10, 10, 250)
      expect(Array.from(outPixels!.slice(4, 8))).toEqual([10, 10, 250, 255]);
    } finally {
      vi.unstubAllGlobals();
      if (origImageData) globalThis.ImageData = origImageData;
      if (origCreateElement && globalThis.document) {
        globalThis.document.createElement = origCreateElement;
      }
    }
  });

  it("returns default values for all 16 numeric color slider keys", () => {
    expect(NUMERIC_ADJUSTMENT_KEYS).toHaveLength(16);
    expect(NUMERIC_ADJUSTMENT_KEYS).toContain("clarity");
    expect(NUMERIC_ADJUSTMENT_KEYS).toContain("dehaze");
    for (const key of NUMERIC_ADJUSTMENT_KEYS) {
      const expected = key === "pixelate" ? 1 : 0;
      expect(getDefaultAdjustmentValue(key)).toBe(expected);
      expect(getDefaultAdjustmentValue(key)).toBe(DEFAULT_ADJUSTMENTS[key]);
    }
  });
});

describe("Presence: Clarity and Dehaze spatial operators", () => {
  it("tracks clarity and dehaze in isDefaultAdjustments and countModifiedAdjustments", () => {
    expect(isDefaultAdjustments(DEFAULT_ADJUSTMENTS)).toBe(true);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, clarity: 25 })).toBe(false);
    expect(isDefaultAdjustments({ ...DEFAULT_ADJUSTMENTS, dehaze: -15 })).toBe(false);
    expect(countModifiedAdjustments({ ...DEFAULT_ADJUSTMENTS, clarity: 34, dehaze: 42 })).toBe(2);
  });

  it("preserves exact byte-identical output when clarity === 0 and dehaze === 0", () => {
    const w = 16;
    const h = 16;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = (i * 17) & 255;
      src[i * 4 + 1] = (i * 31 + 40) & 255;
      src[i * 4 + 2] = (i * 47 + 90) & 255;
      src[i * 4 + 3] = 255;
    }
    const out = applyPixelAdjustments(src, w, h, { ...DEFAULT_ADJUSTMENTS, clarity: 0, dehaze: 0 });
    expect(Array.from(out)).toEqual(Array.from(src));
  });

  it("increases midtone local contrast for positive clarity, softens for negative clarity, and leaves flat regions unchanged", () => {
    const w = 24;
    const h = 8;
    // Left half: flat gray (128), Right half: midtone vertical stripes (100 vs 156)
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const val = x < 8 ? 128 : (x % 2 === 0 ? 100 : 156);
        src[idx] = val;
        src[idx + 1] = val;
        src[idx + 2] = val;
        src[idx + 3] = 255;
      }
    }

    const posOut = applyPixelAdjustments(src, w, h, {
      ...DEFAULT_ADJUSTMENTS,
      clarity: 60,
      clarityRadius: 4
    });
    const negOut = applyPixelAdjustments(src, w, h, {
      ...DEFAULT_ADJUSTMENTS,
      clarity: -60,
      clarityRadius: 4
    });

    // Deep inside flat region (x = 0, y = 4) remains completely unchanged
    const flatIdx = (4 * w + 0) * 4;
    expect(posOut[flatIdx]).toBe(128);
    expect(negOut[flatIdx]).toBe(128);

    // Inside striped midtone region (x = 16 dark=100, x = 17 light=156, y = 4)
    const darkIdx = (4 * w + 16) * 4;
    const lightIdx = (4 * w + 17) * 4;
    const origDiff = src[lightIdx] - src[darkIdx];
    const posDiff = posOut[lightIdx] - posOut[darkIdx];
    const negDiff = negOut[lightIdx] - negOut[darkIdx];

    expect(posDiff).toBeGreaterThan(origDiff);
    expect(negDiff).toBeLessThan(origDiff);
    expect(negDiff).toBeGreaterThan(0); // softens without inverting edge polarity
  });

  it("resists haloing in deep shadows and bright highlights compared to midtones", () => {
    const w = 16;
    const h = 4;
    const makeStriped = (lo: number, hi: number) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const v = x % 2 === 0 ? lo : hi;
          buf[idx] = v;
          buf[idx + 1] = v;
          buf[idx + 2] = v;
          buf[idx + 3] = 255;
        }
      }
      return buf;
    };

    const midSrc = makeStriped(118, 138);
    const shadowSrc = makeStriped(6, 26);
    const highSrc = makeStriped(229, 249);
    const adj = { ...DEFAULT_ADJUSTMENTS, clarity: 80, clarityRadius: 4 };

    const midOut = applyPixelAdjustments(midSrc, w, h, adj);
    const shadowOut = applyPixelAdjustments(shadowSrc, w, h, adj);
    const highOut = applyPixelAdjustments(highSrc, w, h, adj);

    const idx = (2 * w + 9) * 4; // bright stripe pixel
    const midDelta = Math.abs(midOut[idx] - midSrc[idx]);
    const shadowDelta = Math.abs(shadowOut[idx] - shadowSrc[idx]);
    const highDelta = Math.abs(highOut[idx] - highSrc[idx]);

    expect(midDelta).toBeGreaterThan(shadowDelta);
    expect(midDelta).toBeGreaterThan(highDelta);
  });

  it("darkens atmospheric veil and boosts contrast for positive dehaze, and lifts shadows toward atmospheric light for negative dehaze", () => {
    const w = 16;
    const h = 8;
    // Low-contrast hazy image: left half hazy foreground (115, 125, 135), right half hazy sky (210, 215, 220)
    const src = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x < 8) {
          src[idx] = 115;
          src[idx + 1] = 125;
          src[idx + 2] = 135;
        } else {
          src[idx] = 210;
          src[idx + 1] = 215;
          src[idx + 2] = 220;
        }
        src[idx + 3] = 255;
      }
    }

    const posOut = applyPixelAdjustments(src, w, h, { ...DEFAULT_ADJUSTMENTS, dehaze: 60, dehazeRadius: 4 });
    const negOut = applyPixelAdjustments(src, w, h, { ...DEFAULT_ADJUSTMENTS, dehaze: -60, dehazeRadius: 4 });

    const fgIdx = (4 * w + 2) * 4;
    const skyIdx = (4 * w + 13) * 4;

    // Positive dehaze darkens the milky veil on the foreground and increases contrast against sky
    expect(posOut[fgIdx]).toBeLessThan(src[fgIdx]);
    expect(posOut[skyIdx] - posOut[fgIdx]).toBeGreaterThan(src[skyIdx] - src[fgIdx]);

    // Negative dehaze lifts foreground shadows toward atmospheric light
    expect(negOut[fgIdx]).toBeGreaterThan(src[fgIdx]);
    expect(negOut[skyIdx] - negOut[fgIdx]).toBeLessThan(src[skyIdx] - src[fgIdx]);
  });

  it("restricts both Clarity and Dehaze strictly to masked pixels when maskRgba is supplied", () => {
    const w = 16;
    const h = 4;
    const src = new Uint8ClampedArray(w * h * 4);
    const mask = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const v = x < 8 ? (x % 2 === 0 ? 100 : 156) : 210;
        src[idx] = v;
        src[idx + 1] = v;
        src[idx + 2] = v;
        src[idx + 3] = 255;
        // Mask: only x < 4 is selected (0 = selected, 255 = untouched)
        const m = x < 4 ? 0 : 255;
        mask[idx] = m;
        mask[idx + 1] = m;
        mask[idx + 2] = m;
        mask[idx + 3] = 255;
      }
    }

    const out = applyPixelAdjustments(
      src,
      w,
      h,
      { ...DEFAULT_ADJUSTMENTS, clarity: 65, dehaze: 55, clarityRadius: 3, dehazeRadius: 3 },
      mask
    );

    // Masked pixels (x < 4) are modified
    const maskedIdx = (2 * w + 1) * 4;
    expect(out[maskedIdx]).not.toBe(src[maskedIdx]);

    // Unmasked pixels (x >= 4) remain byte-identical to source
    for (let y = 0; y < h; y++) {
      for (let x = 4; x < w; x++) {
        const idx = (y * w + x) * 4;
        expect(out[idx]).toBe(src[idx]);
        expect(out[idx + 1]).toBe(src[idx + 1]);
        expect(out[idx + 2]).toBe(src[idx + 2]);
        expect(out[idx + 3]).toBe(src[idx + 3]);
      }
    }
  });

  it("scales Clarity and Dehaze spatial radii proportionally in scaleAdjustmentsForProxy while preserving strength", () => {
    const input = { ...DEFAULT_ADJUSTMENTS, clarity: 34, dehaze: 42 };
    const scaled = scaleAdjustmentsForProxy(input, 0.5);
    expect(scaled.clarity).toBe(34);
    expect(scaled.dehaze).toBe(42);
    expect(scaled.clarityRadius).toBeCloseTo(8, 6);
    expect(scaled.dehazeRadius).toBeCloseTo(6, 6);

    // Clamps scaled radii to at least 1 on tiny proxy scales
    const tiny = scaleAdjustmentsForProxy(input, 0.01);
    expect(tiny.clarityRadius).toBe(1);
    expect(tiny.dehazeRadius).toBe(1);
  });

  it("caches Clarity and Dehaze spatial maps in createPreviewAdjustmentContext and matches applyPixelAdjustments", () => {
    const metrics: MockCanvasMetrics = {
      canvasesCreated: 0,
      getImageDataCalls: 0,
      createImageDataCalls: 0,
      putImageDataCalls: 0,
      drawImageCalls: 0,
      lastFilter: "none"
    };
    const ctx = createPreviewAdjustmentContext({ createCanvas: createMockCanvasFactory(metrics) });

    const w = 16;
    const h = 8;
    const srcPixels = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const v = x < 8 ? (x % 2 === 0 ? 105 : 150) : 215;
        srcPixels[idx] = v;
        srcPixels[idx + 1] = v;
        srcPixels[idx + 2] = Math.min(255, v + 10);
        srcPixels[idx + 3] = 255;
      }
    }
    const srcCanvas = createPixelCanvas(w, h, srcPixels);
    ctx.syncSource(srcCanvas, w, h);

    const adj1 = { ...DEFAULT_ADJUSTMENTS, clarity: 34, dehaze: 42 };
    ctx.render(adj1);
    const expected1 = applyPixelAdjustments(srcPixels, w, h, adj1);
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expected1));

    const getImageDataAfterFirst = metrics.getImageDataCalls;
    const canvasesAfterFirst = metrics.canvasesCreated;

    // Dragging Clarity & Dehaze sliders reuses cached spatial maps with zero extra canvas/getImageData calls
    const adj2 = { ...DEFAULT_ADJUSTMENTS, clarity: 60, dehaze: -25 };
    ctx.render(adj2);
    const expected2 = applyPixelAdjustments(srcPixels, w, h, adj2);
    expect(Array.from(ctx.outputBuffer!)).toEqual(Array.from(expected2));
    expect(metrics.getImageDataCalls).toBe(getImageDataAfterFirst);
    expect(metrics.canvasesCreated).toBe(canvasesAfterFirst);

    ctx.dispose();
  });
});

describe("expandCanvasForOutpaint", () => {
  interface RecordedCanvas {
    width: number;
    height: number;
    drawCalls: Array<{ x: number; y: number }>;
    fillRects: Array<{ fillStyle: string; x: number; y: number; w: number; h: number }>;
  }

  function stubOutpaintDocument() {
    const created: RecordedCanvas[] = [];
    vi.stubGlobal("document", {
      createElement: () => {
        const rec: RecordedCanvas = { width: 0, height: 0, drawCalls: [], fillRects: [] };
        let fillStyle = "";
        const ctx = {
          get fillStyle() {
            return fillStyle;
          },
          set fillStyle(v: string) {
            fillStyle = v;
          },
          drawImage: (_src: unknown, x: number, y: number) => {
            rec.drawCalls.push({ x, y });
          },
          fillRect: (x: number, y: number, w: number, h: number) => {
            rec.fillRects.push({ fillStyle, x, y, w, h });
          }
        };
        created.push(rec);
        return {
          get width() {
            return rec.width;
          },
          set width(w: number) {
            rec.width = w;
          },
          get height() {
            return rec.height;
          },
          set height(h: number) {
            rec.height = h;
          },
          getContext: () => ctx
        } as unknown as HTMLCanvasElement;
      }
    });
    return created;
  }

  it("honors exact asymmetric pixel offsets and applies 6px mask inset on every expanded side", () => {
    const created = stubOutpaintDocument();
    try {
      const src = { width: 200, height: 100 } as unknown as HTMLCanvasElement;
      const result = expandCanvasForOutpaint(src, { left: 100, right: 300, top: 40, bottom: 120 });

      expect(result.offsetX).toBe(100);
      expect(result.offsetY).toBe(40);
      expect(result.canvas.width).toBe(600);
      expect(result.canvas.height).toBe(260);
      expect(result.mask.width).toBe(600);
      expect(result.mask.height).toBe(260);

      // Canvas drew source at exact (100, 40)
      expect(created[0].drawCalls).toEqual([{ x: 100, y: 40 }]);

      // Mask filled black everywhere, then white inset by 6px on all 4 expanded sides
      expect(created[1].fillRects).toEqual([
        { fillStyle: "black", x: 0, y: 0, w: 600, h: 260 },
        { fillStyle: "white", x: 106, y: 46, w: 188, h: 88 }
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("applies 6px mask inset only on sides with positive borders", () => {
    const created = stubOutpaintDocument();
    try {
      const src = { width: 200, height: 100 } as unknown as HTMLCanvasElement;
      const result = expandCanvasForOutpaint(src, { left: 100, right: 0, top: 0, bottom: 80 });

      expect(result.offsetX).toBe(100);
      expect(result.offsetY).toBe(0);
      expect(result.canvas.width).toBe(300);
      expect(result.canvas.height).toBe(180);

      // Left and bottom expanded -> insetL = 6, insetR = 0, insetT = 0, insetB = 6
      expect(created[1].fillRects[1]).toEqual({
        fillStyle: "white",
        x: 106,
        y: 0,
        w: 194,
        h: 94
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("clamps negative borders to zero and caps mask inset on very small images", () => {
    const created = stubOutpaintDocument();
    try {
      const src = { width: 12, height: 8 } as unknown as HTMLCanvasElement;
      const result = expandCanvasForOutpaint(src, { left: -20, right: 30, top: 10, bottom: -5 });

      expect(result.offsetX).toBe(0);
      expect(result.offsetY).toBe(10);
      expect(result.canvas.width).toBe(42);
      expect(result.canvas.height).toBe(18);

      // insetR = min(6, floor(12/4)) = 3; insetT = min(6, floor(8/4)) = 2
      expect(created[1].fillRects[1]).toEqual({
        fillStyle: "white",
        x: 0,
        y: 12,
        w: 9,
        h: 6
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fillTransparentForInpaint ignores semi-transparent black fringes, fills zero-opaque buffers neutral gray, and forces alpha=255", () => {
    // 4x1 row: [transparent black, alpha=20 dark fringe, opaque red, opaque red]
    const edgeData = {
      width: 4,
      height: 1,
      data: new Uint8ClampedArray([
        0, 0, 0, 0,
        5, 5, 5, 20,
        220, 40, 20, 255,
        220, 40, 20, 255
      ])
    } as unknown as ImageData;
    fillTransparentForInpaint(edgeData, "edge");
    expect(Array.from(edgeData.data.slice(0, 4))).toEqual([220, 40, 20, 255]);
    expect(Array.from(edgeData.data.slice(4, 8))).toEqual([220, 40, 20, 255]);

    // All-transparent buffer falls back to neutral mid-gray (never all-zero black)
    const emptyData = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 0])
    } as unknown as ImageData;
    fillTransparentForInpaint(emptyData, "edge");
    expect(Array.from(emptyData.data)).toEqual([128, 128, 128, 255, 128, 128, 128, 255]);

    // Solid mode fills semi-transparent pixels and forces alpha=255
    const solidData = {
      width: 2,
      height: 1,
      data: new Uint8ClampedArray([10, 10, 10, 40, 100, 150, 200, 255])
    } as unknown as ImageData;
    fillTransparentForInpaint(solidData, "solid", "#336699");
    expect(Array.from(solidData.data.slice(0, 4))).toEqual([0x33, 0x66, 0x99, 255]);
    expect(Array.from(solidData.data.slice(4, 8))).toEqual([100, 150, 200, 255]);
  });

  it("fillTransparentForInpaint handles non-square and empty-tile ROIs without dark fringes in edge and solid modes", () => {
    // Non-square 6x3 ROI: top row transparent, middle row has semi-transparent dark fringe + opaque warm gold,
    // bottom row transparent.
    const w = 6;
    const h = 3;
    const buf = new Uint8ClampedArray(w * h * 4);
    // Row 1: x=0 transparent, x=1 dark fringe (alpha=64 < 128), x=2..3 opaque (240, 180, 60, 255), x=4 dark fringe (alpha=100), x=5 transparent
    const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
      const i = (y * w + x) * 4;
      buf[i] = r;
      buf[i + 1] = g;
      buf[i + 2] = b;
      buf[i + 3] = a;
    };
    setPx(1, 1, 8, 8, 8, 64);
    setPx(2, 1, 240, 180, 60, 255);
    setPx(3, 1, 240, 180, 60, 255);
    setPx(4, 1, 12, 12, 12, 100);

    const edgeRoi = { width: w, height: h, data: new Uint8ClampedArray(buf) } as unknown as ImageData;
    fillTransparentForInpaint(edgeRoi, "edge");
    for (let i = 0; i < edgeRoi.data.length; i += 4) {
      expect(Array.from(edgeRoi.data.slice(i, i + 4))).toEqual([240, 180, 60, 255]);
    }

    const solidRoi = { width: w, height: h, data: new Uint8ClampedArray(buf) } as unknown as ImageData;
    fillTransparentForInpaint(solidRoi, "solid", "#204060");
    // Opaque pixels remain untouched, all transparent and semi-transparent fringe pixels become solid color with alpha=255
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        const expected = y === 1 && (x === 2 || x === 3) ? [240, 180, 60, 255] : [0x20, 0x40, 0x60, 255];
        expect(Array.from(solidRoi.data.slice(i, i + 4))).toEqual(expected);
      }
    }

    // Empty non-square tile (5x2) in solid mode fills completely with solid color
    const emptySolid = { width: 5, height: 2, data: new Uint8ClampedArray(5 * 2 * 4) } as unknown as ImageData;
    fillTransparentForInpaint(emptySolid, "solid", "#abcdef");
    for (let i = 0; i < emptySolid.data.length; i += 4) {
      expect(Array.from(emptySolid.data.slice(i, i + 4))).toEqual([0xab, 0xcd, 0xef, 255]);
    }
  });
});

describe("bidirectional vignette in applyPixelAdjustments", () => {
  it("darkens corners for positive vignette and smoothly brightens corners for negative vignette while clamping RGB and preserving alpha", () => {
    const w = 16;
    const h = 16;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 160;
      src[i * 4 + 1] = 140;
      src[i * 4 + 2] = 120;
      src[i * 4 + 3] = 200;
    }

    const darkened = applyPixelAdjustments(src, w, h, { ...DEFAULT_ADJUSTMENTS, vignette: 60 });
    const brightened = applyPixelAdjustments(src, w, h, { ...DEFAULT_ADJUSTMENTS, vignette: -60 });
    const clamped = applyPixelAdjustments(src, w, h, { ...DEFAULT_ADJUSTMENTS, vignette: -100 });

    const cornerIdx = 0;
    const centerIdx = (8 * w + 8) * 4;

    // Positive vignette darkens corners more than center
    expect(darkened[cornerIdx]).toBeLessThan(160);
    expect(darkened[centerIdx]).toBeGreaterThan(darkened[cornerIdx]);

    // Negative vignette brightens corners smoothly and leaves center unchanged
    expect(brightened[cornerIdx]).toBeGreaterThan(160);
    expect(brightened[cornerIdx + 1]).toBeGreaterThan(140);
    expect(brightened[cornerIdx + 2]).toBeGreaterThan(120);
    expect(brightened[centerIdx]).toBe(160);

    // Clamps brightened RGB to 255 and preserves original alpha
    expect(clamped[cornerIdx]).toBe(255);
    expect(clamped[cornerIdx + 3]).toBe(200);
    expect(brightened[cornerIdx + 3]).toBe(200);
    expect(darkened[cornerIdx + 3]).toBe(200);
  });
});


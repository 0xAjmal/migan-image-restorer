import { describe, expect, it, vi } from "vitest";
import {
  applyCanvasAdjustments,
  applyPixelAdjustments,
  computeHistogram,
  computePreviewProxyDimensions,
  computeTextLinePositions,
  computeWhiteBalanceFromSample,
  createPreviewAdjustmentContext,
  DEFAULT_ADJUSTMENTS,
  drawTextOnCanvas,
  isDefaultAdjustments,
  MAX_PREVIEW_PROXY_EDGE,
  rgbToHex,
  sanitizeAdjustments,
  scaleAdjustmentsForProxy,
  TEXT_LINE_HEIGHT_MULTIPLIER
} from "./imageOps";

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
});

describe("sanitizeAdjustments", () => {
  it("returns a fresh copy of DEFAULT_ADJUSTMENTS for null, primitives, and arrays", () => {
    const inputs: unknown[] = [null, undefined, 42, "invalid", true, [], [1, 2, 3]];
    for (const input of inputs) {
      const sanitized = sanitizeAdjustments(input);
      expect(sanitized).toEqual(DEFAULT_ADJUSTMENTS);
      expect(sanitized).not.toBe(DEFAULT_ADJUSTMENTS);
      sanitized.shadows = 99;
      expect(DEFAULT_ADJUSTMENTS.shadows).toBe(0);
    }
  });

  it("clamps all 15 fields to their valid ranges and falls back on non-finite or invalid values", () => {
    const clampedHigh = sanitizeAdjustments({
      shadows: 150,
      highlights: 200,
      whites: 101,
      blacks: 500,
      vibrance: 120,
      brightness: 999,
      contrast: 105,
      saturation: 300,
      exposure: 180,
      temperature: 250,
      tint: 111,
      grayscale: true,
      vignette: 150,
      blur: 50,
      pixelate: 99
    });
    expect(clampedHigh).toEqual({
      shadows: 100,
      highlights: 100,
      whites: 100,
      blacks: 100,
      vibrance: 100,
      brightness: 100,
      contrast: 100,
      saturation: 100,
      exposure: 100,
      temperature: 100,
      tint: 100,
      grayscale: true,
      vignette: 100,
      blur: 20,
      pixelate: 40
    });

    const clampedLow = sanitizeAdjustments({
      shadows: -150,
      highlights: -200,
      whites: -101,
      blacks: -500,
      vibrance: -120,
      brightness: -999,
      contrast: -105,
      saturation: -300,
      exposure: -180,
      temperature: -250,
      tint: -111,
      grayscale: false,
      vignette: -10,
      blur: -5,
      pixelate: 0
    });
    expect(clampedLow).toEqual({
      shadows: -100,
      highlights: -100,
      whites: -100,
      blacks: -100,
      vibrance: -100,
      brightness: -100,
      contrast: -100,
      saturation: -100,
      exposure: -100,
      temperature: -100,
      tint: -100,
      grayscale: false,
      vignette: 0,
      blur: 0,
      pixelate: 1
    });

    const fallbacks = sanitizeAdjustments({
      shadows: Number.NaN,
      highlights: Number.POSITIVE_INFINITY,
      whites: Number.NEGATIVE_INFINITY,
      blacks: "10",
      vibrance: null,
      brightness: undefined,
      contrast: {},
      saturation: [],
      exposure: true,
      temperature: Number.NaN,
      tint: Number.POSITIVE_INFINITY,
      grayscale: "yes",
      vignette: "50",
      blur: Number.NaN,
      pixelate: Number.NEGATIVE_INFINITY
    });
    expect(fallbacks).toEqual(DEFAULT_ADJUSTMENTS);
  });

  it("rounds numeric values before clamping when round is omitted or true", () => {
    const raw = {
      shadows: 12.6,
      highlights: -14.4,
      whites: 100.4,
      blacks: -100.6,
      vignette: 33.5,
      blur: 2.4,
      pixelate: 1.6
    };

    const expected = {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 13,
      highlights: -14,
      whites: 100,
      blacks: -100,
      vignette: 34,
      blur: 2,
      pixelate: 2
    };

    expect(sanitizeAdjustments(raw)).toEqual(expected);
    expect(sanitizeAdjustments(raw, { round: true })).toEqual(expected);
  });

  it("preserves fractional values while clamping out-of-range inputs when round is false", () => {
    const sanitized = sanitizeAdjustments(
      {
        shadows: 12.6,
        highlights: -14.25,
        whites: 100.4,
        blacks: -100.6,
        vignette: 33.5,
        blur: 2.4,
        pixelate: 1.6
      },
      { round: false }
    );

    expect(sanitized).toEqual({
      ...DEFAULT_ADJUSTMENTS,
      shadows: 12.6,
      highlights: -14.25,
      whites: 100,
      blacks: -100,
      vignette: 33.5,
      blur: 2.4,
      pixelate: 1.6
    });
  });
});

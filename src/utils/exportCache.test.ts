import { describe, expect, it, vi } from "vitest";
import { createExportCache, type EncodeCanvasFn, type ResizeCanvasFn } from "./exportCache";

function makeCanvas(width: number, height: number, id = "src"): HTMLCanvasElement {
  return { width, height, id } as unknown as HTMLCanvasElement;
}

function makeBlob(content: string, type = "image/png"): Blob {
  return new Blob([content], { type });
}

describe("createExportCache", () => {
  it("returns sourceCanvas directly on identity fast-path without calling resize", () => {
    const resize = vi.fn<ResizeCanvasFn>((_src, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>(async () => makeBlob("ok"));
    const cache = createExportCache({ resize, encode });

    const source = makeCanvas(1920, 1080);
    const prepared = cache.getPreparedCanvas({
      sourceCanvas: source,
      width: 1920.2,
      height: 1079.7,
      resizeMode: "fit",
      effectiveBg: "transparent"
    });

    expect(prepared).toBe(source);
    expect(resize).not.toHaveBeenCalled();
  });

  it("calls resize when dimensions match but effectiveBg is not transparent", () => {
    const resized = makeCanvas(1920, 1080, "bg-filled");
    const resize = vi.fn<ResizeCanvasFn>(() => resized);
    const cache = createExportCache({ resize });

    const source = makeCanvas(1920, 1080);
    const prepared = cache.getPreparedCanvas({
      sourceCanvas: source,
      width: 1920,
      height: 1080,
      resizeMode: "fit",
      effectiveBg: "#ffffff"
    });

    expect(prepared).toBe(resized);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(resize).toHaveBeenCalledWith(source, 1920, 1080, "fit", "#ffffff");
  });

  it("reuses prepared canvas and encoded blob from preview to download", async () => {
    const resized = makeCanvas(3840, 2160, "uhd");
    const blob = makeBlob("encoded-uhd", "image/webp");
    const resize = vi.fn<ResizeCanvasFn>(() => resized);
    const encode = vi.fn<EncodeCanvasFn>(async () => blob);
    const cache = createExportCache({ resize, encode });

    const source = makeCanvas(1920, 1080);
    const params = {
      sourceCanvas: source,
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/webp" as const,
      quality: 92
    };

    // Preview estimation
    const previewBlob = await cache.getEncodedBlob(params);
    // Download click
    const downloadCanvas = cache.getPreparedCanvas(params);
    const downloadBlob = await cache.getEncodedBlob(params);

    expect(previewBlob).toBe(blob);
    expect(downloadBlob).toBe(blob);
    expect(downloadCanvas).toBe(resized);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledWith(resized, "image/webp", 0.92);
  });

  it("reuses prepared canvas when only quality changes for lossy formats", async () => {
    const resized = makeCanvas(1080, 1080, "sq");
    const resize = vi.fn<ResizeCanvasFn>(() => resized);
    const encode = vi.fn<EncodeCanvasFn>(async (_c, fmt, q) => makeBlob(`${fmt}:${q}`, fmt));
    const cache = createExportCache({ resize, encode });

    const source = makeCanvas(1920, 1080);
    const base = {
      sourceCanvas: source,
      width: 1080,
      height: 1080,
      resizeMode: "fill" as const,
      effectiveBg: "#ffffff",
      format: "image/jpeg" as const
    };

    const b1 = await cache.getEncodedBlob({ ...base, quality: 92 });
    const b2 = await cache.getEncodedBlob({ ...base, quality: 75 });

    expect(b1).not.toBe(b2);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(2);
    expect(encode).toHaveBeenNthCalledWith(1, resized, "image/jpeg", 0.92);
    expect(encode).toHaveBeenNthCalledWith(2, resized, "image/jpeg", 0.75);
  });

  it("uses undefined effective quality for PNG and ignores quality slider value", async () => {
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "png-out"));
    const encode = vi.fn<EncodeCanvasFn>(async () => makeBlob("png"));
    const cache = createExportCache({ resize, encode });

    const source = makeCanvas(800, 600);
    const base = {
      sourceCanvas: source,
      width: 400,
      height: 300,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/png" as const
    };

    const b1 = await cache.getEncodedBlob({ ...base, quality: 92 });
    const b2 = await cache.getEncodedBlob({ ...base, quality: 50 });

    expect(b1).toBe(b2);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledWith(expect.anything(), "image/png", undefined);
  });

  it("invalidates cache when dimensions, background, resizeMode, or sourceCanvas change", async () => {
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, `r-${w}x${h}`));
    const encode = vi.fn<EncodeCanvasFn>(async () => makeBlob("data"));
    const cache = createExportCache({ resize, encode });

    const srcA = makeCanvas(1000, 800, "A");
    const srcB = makeCanvas(1000, 800, "B");
    const base = {
      sourceCanvas: srcA,
      width: 500,
      height: 400,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/png" as const,
      quality: 92
    };

    await cache.getEncodedBlob(base);
    await cache.getEncodedBlob({ ...base, width: 600 });
    await cache.getEncodedBlob({ ...base, width: 600, effectiveBg: "#000000" });
    await cache.getEncodedBlob({ ...base, width: 600, effectiveBg: "#000000", resizeMode: "stretch" });
    await cache.getEncodedBlob({ ...base, width: 600, effectiveBg: "#000000", resizeMode: "stretch", sourceCanvas: srcB });

    expect(resize).toHaveBeenCalledTimes(5);
    expect(encode).toHaveBeenCalledTimes(5);
  });

  it("deduplicates concurrent in-flight encode requests", async () => {
    let resolveEncode!: (blob: Blob) => void;
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>(
      () => new Promise<Blob>(resolve => { resolveEncode = resolve; })
    );
    const cache = createExportCache({ resize, encode });

    const params = {
      sourceCanvas: makeCanvas(1920, 1080),
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/png" as const,
      quality: 92
    };

    const p1 = cache.getEncodedBlob(params);
    const p2 = cache.getEncodedBlob(params);

    expect(p1).toBe(p2);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(1);

    const blob = makeBlob("done");
    resolveEncode(blob);

    expect(await p1).toBe(blob);
    expect(await p2).toBe(blob);
  });

  it("evicts rejected encode promises so subsequent retries run cleanly", async () => {
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const blob = makeBlob("recovered");
    const encode = vi.fn<EncodeCanvasFn>()
      .mockRejectedValueOnce(new Error("Canvas export failed"))
      .mockResolvedValueOnce(blob);
    const cache = createExportCache({ resize, encode });

    const params = {
      sourceCanvas: makeCanvas(1000, 1000),
      width: 500,
      height: 500,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/jpeg" as const,
      quality: 90
    };

    await expect(cache.getEncodedBlob(params)).rejects.toThrow("Canvas export failed");

    const retryBlob = await cache.getEncodedBlob(params);
    expect(retryBlob).toBe(blob);
    // Prepared canvas is still reused across the encode retry
    expect(resize).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("does not evict a newer blob entry when a superseded encode rejects", async () => {
    let rejectFirst!: (err: Error) => void;
    const secondBlob = makeBlob("second", "image/jpeg");
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>()
      .mockImplementationOnce(() => new Promise<Blob>((_res, rej) => { rejectFirst = rej; }))
      .mockResolvedValueOnce(secondBlob);
    const cache = createExportCache({ resize, encode });

    const base = {
      sourceCanvas: makeCanvas(1000, 1000),
      width: 500,
      height: 500,
      resizeMode: "fit" as const,
      effectiveBg: "#ffffff",
      format: "image/jpeg" as const
    };

    const firstPromise = cache.getEncodedBlob({ ...base, quality: 90 });
    const secondPromise = cache.getEncodedBlob({ ...base, quality: 80 });

    rejectFirst(new Error("stale failure"));
    await expect(firstPromise).rejects.toThrow("stale failure");
    expect(await secondPromise).toBe(secondBlob);

    // Subsequent call for quality 80 should still hit cache
    const cachedSecond = await cache.getEncodedBlob({ ...base, quality: 80 });
    expect(cachedSecond).toBe(secondBlob);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("releases cached canvas and blob entries on clear()", async () => {
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>(async () => makeBlob("ok"));
    const cache = createExportCache({ resize, encode });

    const params = {
      sourceCanvas: makeCanvas(1000, 1000),
      width: 500,
      height: 500,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/png" as const,
      quality: 92
    };

    await cache.getEncodedBlob(params);
    cache.clear();
    await cache.getEncodedBlob(params);

    expect(resize).toHaveBeenCalledTimes(2);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("caches fitted results keyed by all export parameters and targetBytes", () => {
    const cache = createExportCache();
    const source = makeCanvas(3840, 2160, "uhd");
    const base = {
      sourceCanvas: source,
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      effectiveBg: "#ffffff",
      format: "image/webp" as const,
      quality: 92,
      targetBytes: 500 * 1024
    };
    const fitted = {
      blob: makeBlob("fitted-500k", "image/webp"),
      width: 2611,
      height: 1469,
      effectiveQuality: 55,
      note: "Fitted to 480 KB (2611 × 1469) at 55% quality."
    };

    cache.setFittedResult(base, fitted);

    expect(cache.getFittedResult(base)).toEqual(fitted);
    expect(cache.getFittedResult(base)?.blob).toBe(fitted.blob);
    // Any key field change must miss
    expect(cache.getFittedResult({ ...base, width: 1920 })).toBeUndefined();
    expect(cache.getFittedResult({ ...base, height: 1080 })).toBeUndefined();
    expect(cache.getFittedResult({ ...base, resizeMode: "fill" })).toBeUndefined();
    expect(cache.getFittedResult({ ...base, effectiveBg: "transparent" })).toBeUndefined();
    expect(cache.getFittedResult({ ...base, format: "image/jpeg" })).toBeUndefined();
    expect(cache.getFittedResult({ ...base, quality: 85 })).toBeUndefined();
    expect(cache.getFittedResult({ ...base, targetBytes: 1024 * 1024 })).toBeUndefined();
  });

  it("caps fitted results at 8 entries using LRU eviction", () => {
    const cache = createExportCache();
    const source = makeCanvas(3840, 2160, "uhd");
    const makeParams = (targetKb: number) => ({
      sourceCanvas: source,
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      effectiveBg: "#ffffff",
      format: "image/webp" as const,
      quality: 90,
      targetBytes: targetKb * 1024
    });

    for (let i = 1; i <= 8; i++) {
      cache.setFittedResult(makeParams(i * 100), {
        blob: makeBlob(`fit-${i}`, "image/webp"),
        width: 1000,
        height: 1000,
        effectiveQuality: 55,
        note: `fit-${i}`
      });
    }

    // Touch entry 1 so entry 2 becomes the least-recently-used entry.
    expect(cache.getFittedResult(makeParams(100))?.note).toBe("fit-1");

    // Insert entry 9 -> evicts entry 2, keeps entry 1 and entries 3..9.
    cache.setFittedResult(makeParams(900), {
      blob: makeBlob("fit-9", "image/webp"),
      width: 1000,
      height: 1000,
      effectiveQuality: 55,
      note: "fit-9"
    });

    expect(cache.getFittedResult(makeParams(200))).toBeUndefined();
    expect(cache.getFittedResult(makeParams(100))?.note).toBe("fit-1");
    for (let i = 3; i <= 9; i++) {
      expect(cache.getFittedResult(makeParams(i * 100))?.note).toBe(`fit-${i}`);
    }
  });

  it("evicts fitted results on clear() and when sourceCanvas changes", () => {
    const cache = createExportCache();
    const srcA = makeCanvas(3840, 2160, "A");
    const srcB = makeCanvas(3840, 2160, "B");
    const paramsA = {
      sourceCanvas: srcA,
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      effectiveBg: "#ffffff",
      format: "image/jpeg" as const,
      quality: 90,
      targetBytes: 500 * 1024
    };
    const fittedA = {
      blob: makeBlob("fit-A", "image/jpeg"),
      width: 2611,
      height: 1469,
      effectiveQuality: 55,
      note: "fit-A"
    };

    cache.setFittedResult(paramsA, fittedA);
    expect(cache.getFittedResult(paramsA)?.blob).toBe(fittedA.blob);

    // Switching sourceCanvas via getPreparedCanvas evicts srcA's fitted entries.
    cache.getPreparedCanvas({
      sourceCanvas: srcB,
      width: 3840,
      height: 2160,
      resizeMode: "fit",
      effectiveBg: "transparent"
    });
    expect(cache.getFittedResult(paramsA)).toBeUndefined();

    // Re-populate and verify clear() evicts fitted entries.
    cache.setFittedResult(paramsA, fittedA);
    expect(cache.getFittedResult(paramsA)?.blob).toBe(fittedA.blob);
    cache.clear();
    expect(cache.getFittedResult(paramsA)).toBeUndefined();
  });

  it("cancels and evicts an in-flight AVIF encode when its single caller aborts", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const resolvers: Array<(blob: Blob) => void> = [];
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>((_c, _fmt, _q, opts) => {
      signals.push(opts?.signal);
      return new Promise<Blob>((resolve, reject) => {
        resolvers.push(resolve);
        opts?.signal?.addEventListener(
          "abort",
          () => {
            const err = new Error("The operation was aborted.");
            err.name = "AbortError";
            reject(err);
          },
          { once: true }
        );
      });
    });
    const cache = createExportCache({ resize, encode });

    const base = {
      sourceCanvas: makeCanvas(1920, 1080),
      width: 1920,
      height: 1080,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/avif" as const,
      quality: 82,
      avifSpeed: "balanced" as const
    };

    const controller = new AbortController();
    const firstPromise = cache.getEncodedBlob({ ...base, signal: controller.signal });
    expect(encode).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    controller.abort();
    await expect(firstPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(signals[0]?.aborted).toBe(true);

    // Cache entry was evicted so a fresh call starts a new encode.
    const secondPromise = cache.getEncodedBlob(base);
    expect(encode).toHaveBeenCalledTimes(2);
    const secondBlob = makeBlob("fresh-avif", "image/avif");
    resolvers[1](secondBlob);
    expect(await secondPromise).toBe(secondBlob);
  });

  it("rejects only the aborted caller when two callers share an in-flight AVIF encode, and cancels only if all abort", async () => {
    const signals: Array<AbortSignal | undefined> = [];
    const resolvers: Array<(blob: Blob) => void> = [];
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>((_c, _fmt, _q, opts) => {
      signals.push(opts?.signal);
      return new Promise<Blob>((resolve, reject) => {
        resolvers.push(resolve);
        opts?.signal?.addEventListener(
          "abort",
          () => {
            const err = new Error("The operation was aborted.");
            err.name = "AbortError";
            reject(err);
          },
          { once: true }
        );
      });
    });
    const cache = createExportCache({ resize, encode });

    const base = {
      sourceCanvas: makeCanvas(1920, 1080),
      width: 1920,
      height: 1080,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/avif" as const,
      quality: 82,
      avifSpeed: "fast" as const
    };

    const previewController = new AbortController();
    const downloadController = new AbortController();

    const previewPromise = cache.getEncodedBlob({ ...base, signal: previewController.signal });
    const downloadPromise = cache.getEncodedBlob({ ...base, signal: downloadController.signal });
    expect(encode).toHaveBeenCalledTimes(1);

    // Aborting only the preview caller rejects previewPromise but keeps the encode alive for download.
    previewController.abort();
    await expect(previewPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(signals[0]?.aborted).toBe(false);

    const avifBlob = makeBlob("shared-avif", "image/avif");
    resolvers[0](avifBlob);
    expect(await downloadPromise).toBe(avifBlob);

    // Now test both callers aborting a fresh in-flight encode.
    const c1 = new AbortController();
    const c2 = new AbortController();
    const p1 = cache.getEncodedBlob({ ...base, quality: 75, signal: c1.signal });
    const p2 = cache.getEncodedBlob({ ...base, quality: 75, signal: c2.signal });
    expect(encode).toHaveBeenCalledTimes(2);

    c1.abort();
    await expect(p1).rejects.toMatchObject({ name: "AbortError" });
    expect(signals[1]?.aborted).toBe(false);

    c2.abort();
    await expect(p2).rejects.toMatchObject({ name: "AbortError" });
    expect(signals[1]?.aborted).toBe(true);
  });

  it("keeps a shared AVIF encode alive when a signaled preview caller aborts while an unsignaled download caller awaits", async () => {
    let innerSignal: AbortSignal | undefined;
    let resolveEncode!: (blob: Blob) => void;
    const resize = vi.fn<ResizeCanvasFn>((_s, w, h) => makeCanvas(w, h, "resized"));
    const encode = vi.fn<EncodeCanvasFn>((_c, _fmt, _q, opts) => {
      innerSignal = opts?.signal;
      return new Promise<Blob>(resolve => {
        resolveEncode = resolve;
      });
    });
    const cache = createExportCache({ resize, encode });

    const base = {
      sourceCanvas: makeCanvas(1920, 1080),
      width: 1920,
      height: 1080,
      resizeMode: "fit" as const,
      effectiveBg: "transparent",
      format: "image/avif" as const,
      quality: 80
    };

    const previewController = new AbortController();
    const previewPromise = cache.getEncodedBlob({ ...base, signal: previewController.signal });
    const downloadPromise = cache.getEncodedBlob(base);
    expect(encode).toHaveBeenCalledTimes(1);

    previewController.abort();
    await expect(previewPromise).rejects.toMatchObject({ name: "AbortError" });
    expect(innerSignal?.aborted).toBe(false);

    const blob = makeBlob("download-ok", "image/avif");
    resolveEncode(blob);
    expect(await downloadPromise).toBe(blob);
  });
});

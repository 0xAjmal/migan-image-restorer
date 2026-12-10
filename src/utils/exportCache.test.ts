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
});

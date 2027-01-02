import { afterEach, describe, expect, it, vi } from "vitest";
import { _resetAvifEncoderForTests } from "./avifEncoder";
import { createExportCache } from "./exportCache";
import {
  encodeCanvasWithTargetSize,
  fitCanvasToTargetSize,
  formatBytes as formatBytesFromImage
} from "./exportImage";
import { formatBytes, prepareExportBlob, type ExportFormat } from "./exportOps";
import { resizeCanvas, type ResizeMode } from "./imageOps";

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  return { width, height } as HTMLCanvasElement;
}

function makeBlob(size: number, type: ExportFormat): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

describe("formatBytes", () => {
  it("formats bytes, kilobytes, and megabytes consistently with exportImage", () => {
    expect(formatBytes).toBe(formatBytesFromImage);
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytesFromImage(512)).toBe("512 B");
    expect(formatBytes(468 * 1024)).toBe("468 KB");
    expect(formatBytes(1048576)).toBe("1.00 MB");
    expect(formatBytes(Math.round(2.5 * 1048576))).toBe("2.50 MB");
  });
});

describe("prepareExportBlob", () => {
  it("returns encoded blob and metadata without fitting when targetKb is unset", async () => {
    const src = makeCanvas(1600, 900);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(320 * 1024, fmt));

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 92
      },
      { resize, encode }
    );

    expect(res.width).toBe(1080);
    expect(res.height).toBe(1080);
    expect(res.effectiveQuality).toBe(92);
    expect(res.blob.size).toBe(320 * 1024);
    expect(res.note).toBe("");
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledWith(expect.objectContaining({ width: 1080, height: 1080 }), "image/jpeg", 0.92);
  });

  it("binary-searches JPEG quality to fit within target file size", async () => {
    const src = makeCanvas(1080, 1080);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    // Size grows linearly with quality: q% -> q * 10 KB
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      const pct = Math.round((q ?? 1) * 100);
      return makeBlob(pct * 10 * 1024, fmt);
    });

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 92,
        targetKb: 500
      },
      { resize, encode }
    );

    expect(res.effectiveQuality).toBe(50);
    expect(res.width).toBe(1080);
    expect(res.height).toBe(1080);
    expect(res.blob.size).toBe(500 * 1024);
    expect(res.note).toBe("Fitted to 500 KB (1080 × 1080) at 50% quality.");
  });

  it("binary-searches WebP quality to fit within target file size", async () => {
    const src = makeCanvas(1280, 720);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    // Size grows linearly with quality: q% -> q * 8 KB
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      const pct = Math.round((q ?? 1) * 100);
      return makeBlob(pct * 8 * 1024, fmt);
    });

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1280,
        height: 720,
        resizeMode: "fit",
        bgColor: "transparent",
        format: "image/webp",
        quality: 90,
        targetKb: 500
      },
      { resize, encode }
    );

    expect(res.effectiveQuality).toBe(62);
    expect(res.blob.size).toBe(62 * 8 * 1024);
    expect(res.note).toBe("Fitted to 496 KB (1280 × 720) at 62% quality.");
  });

  it("progressively downscales dimensions when quality 10% still exceeds target size", async () => {
    const src = makeCanvas(2000, 1000);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );
    // At full size (2000x1000 = 2,000,000 px), even q=0.1 yields 600 KB (> 500 KB).
    // Scaling down reduces pixel count proportionally so scale=0.85 -> 0.7225 area -> fits!
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      const areaRatio = (c.width * c.height) / (2000 * 1000);
      const baseBytes = 600 * 1024;
      const size = Math.round(baseBytes * areaRatio * (0.9 + (q ?? 0.5) * 0.2));
      return makeBlob(size, fmt);
    });

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 2000,
        height: 1000,
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 90,
        targetKb: 500
      },
      { resize, encode }
    );

    expect(res.width).toBe(1700);
    expect(res.height).toBe(850);
    expect(res.effectiveQuality).toBe(55);
    expect(res.blob.size).toBeLessThanOrEqual(500 * 1024);
    expect(res.note).toContain("1700 × 850");
    expect(res.note).toContain("55% quality");
  });

  it("returns warning note when even minimum downscaling exceeds target size", async () => {
    const src = makeCanvas(1000, 1000);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(800 * 1024, fmt));

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1000,
        height: 1000,
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 85,
        targetKb: 100
      },
      { resize, encode }
    );

    expect(res.width).toBe(1000);
    expect(res.height).toBe(1000);
    expect(res.effectiveQuality).toBe(85);
    expect(res.note).toBe("Smallest possible output (800 KB) still exceeds 100 KB.");
  });

  it("warns on lossless PNG when size exceeds target without attempting quality search", async () => {
    const src = makeCanvas(1080, 1080);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(900 * 1024, fmt));

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fit",
        bgColor: "transparent",
        format: "image/png",
        quality: 92,
        targetKb: 500
      },
      { resize, encode }
    );

    expect(encode).toHaveBeenCalledTimes(1);
    expect(res.effectiveQuality).toBeNull();
    expect(res.note).toContain("lossless PNG cannot target file size");
    expect(res.note).toContain("JPEG, WebP, or AVIF");
    expect(res.note).toContain("900 KB");
  });

  it("reuses prepared canvas and encoded blob via ExportCache across quality and repeated calls", async () => {
    const src = makeCanvas(1920, 1080);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) =>
      makeBlob(Math.round((q ?? 1) * 100) * 4 * 1024, fmt)
    );
    const cache = createExportCache({ resize, encode });

    const first = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 90
      },
      { cache, resize, encode }
    );
    const repeated = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 90
      },
      { cache, resize, encode }
    );
    const lowerQuality = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 70
      },
      { cache, resize, encode }
    );

    expect(repeated.blob).toBe(first.blob);
    expect(lowerQuality.blob).not.toBe(first.blob);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("rejects immediately with AbortError when signal is already aborted", async () => {
    const src = makeCanvas(1920, 1080);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(300 * 1024, fmt));
    const cache = createExportCache({ resize, encode });

    const controller = new AbortController();
    controller.abort();

    await expect(
      prepareExportBlob(
        {
          sourceCanvas: src,
          width: 1920,
          height: 1080,
          resizeMode: "fit",
          bgColor: "#ffffff",
          format: "image/jpeg",
          quality: 92,
          targetKb: 500,
          signal: controller.signal
        },
        { cache, resize, encode }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(resize).not.toHaveBeenCalled();
    expect(encode).not.toHaveBeenCalled();
  });

  it("aborts immediately during quality binary search without running further encodes or downscales", async () => {
    const src = makeCanvas(3840, 2160);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const controller = new AbortController();
    let encodeCount = 0;
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => {
      encodeCount += 1;
      if (encodeCount === 2) {
        controller.abort();
      }
      return makeBlob(900 * 1024, fmt);
    });

    await expect(
      prepareExportBlob(
        {
          sourceCanvas: src,
          width: 3840,
          height: 2160,
          resizeMode: "fit",
          bgColor: "#ffffff",
          format: "image/jpeg",
          quality: 92,
          targetKb: 500,
          signal: controller.signal
        },
        { resize, encode }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(encode).toHaveBeenCalledTimes(2);
    expect(resize).toHaveBeenCalledTimes(1);
  });

  it("aborts during progressive downscale and zeroes the in-flight scaled canvas without touching cached or source canvases", async () => {
    const src = makeCanvas(3840, 2160);
    const createdCanvases: HTMLCanvasElement[] = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      createdCanvases.push(c);
      return c;
    });
    const controller = new AbortController();
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat) => {
      if (c.width < 3840) {
        controller.abort();
      }
      return makeBlob(900 * 1024, fmt);
    });
    const cache = createExportCache({ resize, encode });

    await expect(
      prepareExportBlob(
        {
          sourceCanvas: src,
          width: 3840,
          height: 2160,
          resizeMode: "fit",
          bgColor: "#ffffff",
          format: "image/jpeg",
          quality: 92,
          targetKb: 500,
          signal: controller.signal
        },
        { cache, resize, encode }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    // First canvas is cached outCanvas (3840x2160); second is the first downscale canvas.
    expect(createdCanvases).toHaveLength(2);
    expect(createdCanvases[0].width).toBe(3840);
    expect(createdCanvases[0].height).toBe(2160);
    expect(createdCanvases[1].width).toBe(0);
    expect(createdCanvases[1].height).toBe(0);
    expect(src.width).toBe(3840);
    expect(src.height).toBe(2160);
  });

  it("zeroes all failed and winning downscale canvases while preserving output metadata and cached canvas", async () => {
    const src = makeCanvas(2000, 1000);
    const createdCanvases: HTMLCanvasElement[] = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      createdCanvases.push(c);
      return c;
    });
    // Fail at full size and at scale=0.85 (1700x850); fit at scale=0.68 (1360x680).
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat) => {
      if (c.width <= 1400) {
        return makeBlob(420 * 1024, fmt);
      }
      return makeBlob(900 * 1024, fmt);
    });
    const cache = createExportCache({ resize, encode });

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 2000,
        height: 1000,
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 90,
        targetKb: 500
      },
      { cache, resize, encode }
    );

    expect(res.width).toBe(1360);
    expect(res.height).toBe(680);
    expect(res.effectiveQuality).toBe(55);
    expect(res.note).toBe("Fitted to 420 KB (1360 × 680) at 55% quality.");

    // createdCanvases[0] is cached outCanvas; [1] failed downscale; [2] winning downscale.
    expect(createdCanvases).toHaveLength(3);
    expect(createdCanvases[0].width).toBe(2000);
    expect(createdCanvases[0].height).toBe(1000);
    expect(createdCanvases[1].width).toBe(0);
    expect(createdCanvases[1].height).toBe(0);
    expect(createdCanvases[2].width).toBe(0);
    expect(createdCanvases[2].height).toBe(0);
    expect(src.width).toBe(2000);
    expect(src.height).toBe(1000);
  });

  it("zeroes all downscale canvases even when no attempt fits targetKb", async () => {
    const src = makeCanvas(1000, 1000);
    const createdCanvases: HTMLCanvasElement[] = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      createdCanvases.push(c);
      return c;
    });
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(800 * 1024, fmt));

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1000,
        height: 1000,
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 85,
        targetKb: 100
      },
      { resize, encode }
    );

    expect(res.width).toBe(1000);
    expect(res.height).toBe(1000);
    expect(createdCanvases.length).toBeGreaterThan(1);
    // Initial outCanvas is preserved; every downscale canvas is zeroed.
    expect(createdCanvases[0].width).toBe(1000);
    expect(createdCanvases[0].height).toBe(1000);
    for (const scaled of createdCanvases.slice(1)) {
      expect(scaled.width).toBe(0);
      expect(scaled.height).toBe(0);
    }
  });

  it("subtracts metadata payload overhead during target-KB fitting so final injected JPEG stays within budget", async () => {
    const src = makeCanvas(1080, 1080);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );

    // Minimal valid JPEG SOI + EOI padded to size proportional to quality (q% -> q * 10 KB)
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      const pct = Math.round((q ?? 1) * 100);
      const bytes = new Uint8Array(pct * 10 * 1024);
      bytes[0] = 0xff;
      bytes[1] = 0xd8;
      bytes[bytes.length - 2] = 0xff;
      bytes[bytes.length - 1] = 0xd9;
      return new Blob([bytes], { type: fmt });
    });

    // ~40 KB ICC profile metadata overhead
    const icc = new Uint8Array(40 * 1024);
    const metadata = {
      sourceFormat: "image/jpeg",
      icc,
      summary: {
        colorProfile: "Display P3 (ICC)",
        hasGps: false,
        hasExif: false,
        hasIptc: false,
        hasIcc: true,
        hasXmp: false
      },
      totalBytes: icc.byteLength
    };

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1080,
        height: 1080,
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 92,
        targetKb: 500,
        metadata,
        metadataPolicy: "strip_gps"
      },
      { resize, encode }
    );

    // Without overhead accounting q=50 would be 500 KB + 40 KB = 540 KB (> 500 KB).
    // With overhead accounting q<=45 so final injected blob is <= 500 KB!
    expect(res.effectiveQuality).toBeLessThanOrEqual(45);
    expect(res.blob.size).toBeLessThanOrEqual(500 * 1024);
    expect(res.note).toContain("Fitted to");
  });

  it("probes 10% quality floor once on 4K downscale-required export before entering downscale loop", async () => {
    const src = makeCanvas(3840, 2160);
    const fullResQualities: Array<number | undefined> = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      if (c.width === 3840 && c.height === 2160) {
        fullResQualities.push(q);
        return makeBlob(750 * 1024, fmt);
      }
      const areaRatio = (c.width * c.height) / (3840 * 2160);
      // Fits at scale = 0.85 * 0.8^3 = 0.4352 (4th downscale step)
      const bytes = Math.round(2500 * 1024 * areaRatio);
      return makeBlob(bytes, fmt);
    });

    const fit = await fitCanvasToTargetSize({
      sourceCanvas: src,
      initialCanvas: src,
      initialBlob: makeBlob(1400 * 1024, "image/webp"),
      format: "image/webp",
      maxQualityPct: 92,
      targetBytes: 500 * 1024,
      baseWidth: 3840,
      baseHeight: 2160,
      resizeMode: "fit",
      effectiveBg: "transparent",
      encode,
      resize
    });

    // Exactly 1 full-res floor probe at 10% (0.10), then 4 downscale encodes (5 total inside fitCanvasToTargetSize).
    expect(fullResQualities).toEqual([0.1]);
    expect(encode).toHaveBeenCalledTimes(5);
    expect(fit.fitted).toBe(true);
    expect(fit.effectiveQuality).toBe(55);
    expect(fit.blob.size).toBeLessThanOrEqual(500 * 1024);
    if (fit.allocatedCanvas) {
      fit.allocatedCanvas.width = 0;
      fit.allocatedCanvas.height = 0;
    }
  });

  it("skips full-resolution quality probes when maxQualityPct is 10", async () => {
    const src = makeCanvas(3840, 2160);
    const fullResQualities: Array<number | undefined> = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      if (c.width === 3840 && c.height === 2160) {
        fullResQualities.push(q);
        return makeBlob(750 * 1024, fmt);
      }
      return makeBlob(400 * 1024, fmt);
    });

    const fit = await fitCanvasToTargetSize({
      sourceCanvas: src,
      initialCanvas: src,
      initialBlob: makeBlob(750 * 1024, "image/jpeg"),
      format: "image/jpeg",
      maxQualityPct: 10,
      targetBytes: 500 * 1024,
      baseWidth: 3840,
      baseHeight: 2160,
      resizeMode: "fit",
      effectiveBg: "#ffffff",
      encode,
      resize
    });

    expect(fullResQualities).toEqual([]);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(fit.fitted).toBe(true);
    expect(fit.width).toBe(Math.round(3840 * 0.85));
    expect(fit.height).toBe(Math.round(2160 * 0.85));
    if (fit.allocatedCanvas) {
      fit.allocatedCanvas.width = 0;
      fit.allocatedCanvas.height = 0;
    }
  });

  it("finds the exact highest fitting integer quality across floor, interior, and upper boundaries", async () => {
    const src = makeCanvas(1920, 1080);
    const maxQualityPct = 92;

    for (const targetQuality of [10, 11, 50, 91]) {
      const targetBytes = targetQuality * 10 * 1024;
      const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
        const pct = Math.round((q ?? 1) * 100);
        return makeBlob(pct * 10 * 1024, fmt);
      });

      const fit = await fitCanvasToTargetSize({
        sourceCanvas: src,
        initialCanvas: src,
        initialBlob: makeBlob(maxQualityPct * 10 * 1024, "image/jpeg"),
        format: "image/jpeg",
        maxQualityPct,
        targetBytes,
        baseWidth: 1920,
        baseHeight: 1080,
        resizeMode: "fit",
        effectiveBg: "#ffffff",
        encode
      });

      expect(fit.fitted).toBe(true);
      expect(fit.effectiveQuality).toBe(targetQuality);
      expect(fit.blob.size).toBe(targetBytes);
      expect(fit.width).toBe(1920);
      expect(fit.height).toBe(1080);
    }
  });

  it("reuses cached fitted results with 0 additional encodes when toggling targetKb presets", async () => {
    const src = makeCanvas(3840, 2160);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      const areaRatio = (c.width * c.height) / (3840 * 2160);
      const qualityFactor = 0.6 + (q ?? 0.5) * 1.4;
      return makeBlob(Math.round(1400 * 1024 * areaRatio * qualityFactor), fmt);
    });
    const cache = createExportCache({ resize, encode });

    const baseOpts = {
      sourceCanvas: src,
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      bgColor: "#ffffff",
      format: "image/webp" as const,
      quality: 92
    };

    // 1. Under 500 KB (fits via downscale)
    const first500 = await prepareExportBlob({ ...baseOpts, targetKb: 500 }, { cache, resize, encode });
    expect(first500.blob.size).toBeLessThanOrEqual(500 * 1024);

    // 2. Under 1 MB (1024 KB)
    const first1Mb = await prepareExportBlob({ ...baseOpts, targetKb: 1024 }, { cache, resize, encode });
    expect(first1Mb.blob.size).toBeLessThanOrEqual(1024 * 1024);

    const encodesAfterWarmup = encode.mock.calls.length;
    const resizesAfterWarmup = resize.mock.calls.length;

    // 3. Switch back to Under 500 KB -> fitted cache hit
    const second500 = await prepareExportBlob({ ...baseOpts, targetKb: 500 }, { cache, resize, encode });
    // 4. Download Under 500 KB -> fitted cache hit
    const third500 = await prepareExportBlob({ ...baseOpts, targetKb: 500 }, { cache, resize, encode });

    expect(second500).toEqual(first500);
    expect(second500.blob).toBe(first500.blob);
    expect(third500).toEqual(first500);
    expect(third500.blob).toBe(first500.blob);
    expect(encode).toHaveBeenCalledTimes(encodesAfterWarmup);
    expect(resize).toHaveBeenCalledTimes(resizesAfterWarmup);
  });

  it("aborts during the 10% floor probe without polluting ExportCache", async () => {
    const src = makeCanvas(3840, 2160);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );
    const controller = new AbortController();
    let calls = 0;
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      calls += 1;
      if (calls === 2) {
        expect(q).toBe(0.1);
        controller.abort();
      }
      return makeBlob(900 * 1024, fmt);
    });
    const cache = createExportCache({ resize, encode });

    const baseOpts = {
      sourceCanvas: src,
      width: 3840,
      height: 2160,
      resizeMode: "fit" as const,
      bgColor: "#ffffff",
      format: "image/jpeg" as const,
      quality: 92,
      targetKb: 500
    };

    await expect(
      prepareExportBlob({ ...baseOpts, signal: controller.signal }, { cache, resize, encode })
    ).rejects.toMatchObject({ name: "AbortError" });

    expect(encode).toHaveBeenCalledTimes(2);
    expect(resize).toHaveBeenCalledTimes(1);
    expect(
      cache.getFittedResult({
        sourceCanvas: src,
        width: 3840,
        height: 2160,
        resizeMode: "fit",
        effectiveBg: "#ffffff",
        format: "image/jpeg",
        quality: 92,
        targetBytes: 500 * 1024
      })
    ).toBeUndefined();
  });
});

describe("resizeCanvas framing modes", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupMockCanvas() {
    const fillRect = vi.fn();
    const drawImage = vi.fn();
    const ctx = {
      fillStyle: "",
      imageSmoothingEnabled: false,
      imageSmoothingQuality: "",
      fillRect,
      drawImage
    };
    const createdCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ctx)
    };
    vi.stubGlobal("document", {
      createElement: vi.fn(() => createdCanvas)
    });
    return { ctx, fillRect, drawImage, createdCanvas };
  }

  it("frames with centered letterbox in fit mode and fills solid background", () => {
    const { ctx, fillRect, drawImage } = setupMockCanvas();
    const src = makeCanvas(200, 100);

    const out = resizeCanvas(src, 100, 100, "fit" satisfies ResizeMode, "#ffffff");

    expect(out.width).toBe(100);
    expect(out.height).toBe(100);
    expect(ctx.fillStyle).toBe("#ffffff");
    expect(fillRect).toHaveBeenCalledWith(0, 0, 100, 100);
    // scale = min(100/200, 100/100) = 0.5 -> 100x50 centered at (0, 25)
    expect(drawImage).toHaveBeenCalledWith(src, 0, 25, 100, 50);
  });

  it("frames with centered cover & crop in fill mode and preserves transparency", () => {
    const { fillRect, drawImage } = setupMockCanvas();
    const src = makeCanvas(200, 100);

    const out = resizeCanvas(src, 100, 100, "fill" satisfies ResizeMode, "transparent");

    expect(out.width).toBe(100);
    expect(out.height).toBe(100);
    expect(fillRect).not.toHaveBeenCalled();
    // scale = max(100/200, 100/100) = 1.0 -> 200x100 centered at (-50, 0)
    expect(drawImage).toHaveBeenCalledWith(src, -50, 0, 200, 100);
  });

  it("stretches image to exact target dimensions in stretch mode", () => {
    const { fillRect, drawImage } = setupMockCanvas();
    const src = makeCanvas(200, 100);

    const out = resizeCanvas(src, 120, 180, "stretch" satisfies ResizeMode, "#000000");

    expect(out.width).toBe(120);
    expect(out.height).toBe(180);
    expect(fillRect).toHaveBeenCalledWith(0, 0, 120, 180);
    expect(drawImage).toHaveBeenCalledWith(src, 0, 0, 120, 180);
  });

  it("writes JPEG JFIF 300 DPI header in prepareExportBlob even when metadata is absent and policy is strip_all", async () => {
    const src = makeCanvas(1200, 1800);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const minimalJpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00,
      0xff, 0xd9
    ]);
    const encode = vi.fn(async () => new Blob([minimalJpeg], { type: "image/jpeg" }));

    const res = await prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1200,
        height: 1800,
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 92,
        dpi: 300,
        metadata: null,
        metadataPolicy: "strip_all"
      },
      { resize, encode }
    );

    const out = new Uint8Array(await res.blob.arrayBuffer());
    expect(out[2]).toBe(0xff);
    expect(out[3]).toBe(0xe0);
    expect(out[13]).toBe(1);
    expect((out[14] << 8) | out[15]).toBe(300);
    expect((out[16] << 8) | out[17]).toBe(300);
  });
});

describe("AVIF bounded target-size fitting", () => {
  it("caps binary-search quality iterations for image/avif to at most 3 passes after the floor probe", async () => {
    const src = makeCanvas(1920, 1080);
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      const pct = Math.round((q ?? 0.85) * 100);
      return makeBlob(pct * 10 * 1024, fmt);
    });
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );

    const fit = await fitCanvasToTargetSize({
      sourceCanvas: src,
      initialCanvas: src,
      initialBlob: makeBlob(920 * 1024, "image/avif"),
      format: "image/avif",
      maxQualityPct: 92,
      targetBytes: 500 * 1024,
      baseWidth: 1920,
      baseHeight: 1080,
      resizeMode: "fit",
      effectiveBg: "transparent",
      avifSpeed: "fast",
      encode,
      resize
    });

    expect(fit.fitted).toBe(true);
    expect(fit.blob.size).toBeLessThanOrEqual(500 * 1024);
    // 1 floor probe (10%) + at most 3 binary search iterations = 4 encodes max.
    expect(encode.mock.calls.length).toBeLessThanOrEqual(4);
    expect(resize).not.toHaveBeenCalled();
  });

  it("caps downscale passes for image/avif when even 10% quality exceeds targetBytes", async () => {
    const src = makeCanvas(2400, 1600);
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(900 * 1024, fmt));
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );

    const fit = await fitCanvasToTargetSize({
      sourceCanvas: src,
      initialCanvas: src,
      initialBlob: makeBlob(1200 * 1024, "image/avif"),
      format: "image/avif",
      maxQualityPct: 82,
      targetBytes: 200 * 1024,
      baseWidth: 2400,
      baseHeight: 1600,
      resizeMode: "fit",
      effectiveBg: "transparent",
      encode,
      resize
    });

    expect(fit.fitted).toBe(false);
    // 1 floor probe + 3 downscale passes = 4 total encodes.
    expect(encode).toHaveBeenCalledTimes(4);
    expect(resize).toHaveBeenCalledTimes(3);
  });

  it("stops remaining AVIF target-size iterations and zeroes temporary canvases when fitCanvasToTargetSize signal aborts", async () => {
    const src = makeCanvas(2400, 1600);
    const createdCanvases: HTMLCanvasElement[] = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      createdCanvases.push(c);
      return c;
    });

    const controller = new AbortController();
    const receivedSignals: Array<AbortSignal | undefined> = [];
    let calls = 0;
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat, _q?: number, opts?: { signal?: AbortSignal }) => {
      calls += 1;
      receivedSignals.push(opts?.signal);
      if (calls === 2) {
        // Abort during the first downscale encode pass.
        controller.abort();
      }
      return makeBlob(900 * 1024, fmt);
    });

    await expect(
      fitCanvasToTargetSize({
        sourceCanvas: src,
        initialCanvas: src,
        initialBlob: makeBlob(1200 * 1024, "image/avif"),
        format: "image/avif",
        maxQualityPct: 82,
        targetBytes: 200 * 1024,
        baseWidth: 2400,
        baseHeight: 1600,
        resizeMode: "fit",
        effectiveBg: "transparent",
        avifSpeed: "fast",
        signal: controller.signal,
        encode,
        resize
      })
    ).rejects.toMatchObject({ name: "AbortError" });

    // Stopped after floor probe (1) + first downscale pass (2); did not run passes 3 or 4.
    expect(encode).toHaveBeenCalledTimes(2);
    expect(receivedSignals).toEqual([controller.signal, controller.signal]);
    expect(createdCanvases).toHaveLength(1);
    expect(createdCanvases[0].width).toBe(0);
    expect(createdCanvases[0].height).toBe(0);
  });

  it("stops remaining AVIF target-size iterations and releases temporary canvases when encodeCanvasWithTargetSize signal aborts", async () => {
    const createdCanvases: Array<{ width: number; height: number }> = [];
    const makeMockCanvas = (w: number, h: number) => {
      const rgba = new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4);
      const canvas = {
        width: w,
        height: h,
        toBlob: vi.fn((cb: BlobCallback) => cb(new Blob([new Uint8Array([1])], { type: "image/png" }))),
        getContext: vi.fn(() => ({
          fillStyle: "",
          imageSmoothingEnabled: true,
          imageSmoothingQuality: "high",
          fillRect: vi.fn(),
          drawImage: vi.fn(),
          getImageData: vi.fn(() => ({ data: rgba, width: canvas.width, height: canvas.height }))
        }))
      };
      return canvas;
    };

    const probeCanvas = makeMockCanvas(2, 2);
    let createCount = 0;
    vi.stubGlobal("document", {
      createElement: vi.fn(() => {
        createCount += 1;
        // First canvas created by flattenCanvasBackground (when bg is non-transparent),
        // second by probeNativeAvifSupport, third by downscale resizeCanvas.
        const c = createCount === 2 ? probeCanvas : makeMockCanvas(0, 0);
        if (createCount !== 2) {
          createdCanvases.push(c);
        }
        return c;
      })
    });

    const controller = new AbortController();
    let workerCalls = 0;
    const workerSpy = vi.fn(async (params: { signal?: AbortSignal }) => {
      workerCalls += 1;
      expect(params.signal).toBe(controller.signal);
      if (workerCalls === 3) {
        // 1 = initial encode, 2 = 10% floor probe, 3 = first downscale encode
        controller.abort();
      }
      return makeBlob(900 * 1024, "image/avif");
    });
    _resetAvifEncoderForTests(workerSpy);

    try {
      const sourceCanvas = makeMockCanvas(16, 12) as unknown as HTMLCanvasElement;
      await expect(
        encodeCanvasWithTargetSize(
          sourceCanvas,
          "image/avif",
          82,
          200,
          "fit",
          "#ffffff",
          null,
          "strip_all",
          "fast",
          controller.signal
        )
      ).rejects.toMatchObject({ name: "AbortError" });

      // Stopped after initial + floor + 1st downscale (did not continue to 2nd/3rd downscale).
      expect(workerSpy).toHaveBeenCalledTimes(3);
      // Both the flattened canvas and the temporary downscale canvas must be zeroed.
      expect(createdCanvases).toHaveLength(2);
      for (const temp of createdCanvases) {
        expect(temp.width).toBe(0);
        expect(temp.height).toBe(0);
      }
    } finally {
      _resetAvifEncoderForTests(null);
      vi.unstubAllGlobals();
    }
  });

  it("forwards AbortSignal from prepareExportBlob into cache.getEncodedBlob for AVIF previews", async () => {
    const src = makeCanvas(1920, 1080);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    let capturedSignal: AbortSignal | undefined;
    const encode = vi.fn((_c: HTMLCanvasElement, _fmt: ExportFormat, _q?: number, opts?: { signal?: AbortSignal }) => {
      capturedSignal = opts?.signal;
      return new Promise<Blob>((_resolve, reject) => {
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

    const controller = new AbortController();
    const pending = prepareExportBlob(
      {
        sourceCanvas: src,
        width: 1920,
        height: 1080,
        resizeMode: "fit",
        bgColor: "transparent",
        format: "image/avif",
        quality: 82,
        avifSpeed: "balanced",
        signal: controller.signal
      },
      { cache, resize, encode }
    );

    expect(encode).toHaveBeenCalledTimes(1);
    expect(capturedSignal?.aborted).toBe(false);

    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(capturedSignal?.aborted).toBe(true);
  });
});

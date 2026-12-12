import { afterEach, describe, expect, it, vi } from "vitest";
import { createExportCache } from "./exportCache";
import { formatBytes as formatBytesFromImage } from "./exportImage";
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
});

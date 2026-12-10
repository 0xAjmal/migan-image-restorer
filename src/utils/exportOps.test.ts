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

  it("zeroes rejected downscaled canvases during progressive downscaling without zeroing cache-owned canvases", async () => {
    const src = makeCanvas(2000, 1000);
    const createdCanvases: HTMLCanvasElement[] = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      createdCanvases.push(c);
      return c;
    });
    // Only canvases with width <= 1400 fit under 500 KB, so:
    // - initial 2000x1000 (cached) exceeds target at all qualities
    // - scale 0.85 -> 1700x850 exceeds target (rejected)
    // - scale 0.68 -> 1360x680 fits target (accepted)
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat) =>
      makeBlob(c.width <= 1400 ? 400 * 1024 : 700 * 1024, fmt)
    );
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
    expect(res.blob.size).toBe(400 * 1024);

    // createdCanvases[0] is cache-owned initial canvas (2000x1000) -> must NOT be zeroed
    expect(createdCanvases[0].width).toBe(2000);
    expect(createdCanvases[0].height).toBe(1000);
    // createdCanvases[1] is rejected 0.85x canvas -> must be zeroed
    expect(createdCanvases[1].width).toBe(0);
    expect(createdCanvases[1].height).toBe(0);
    // sourceCanvas must never be zeroed
    expect(src.width).toBe(2000);
    expect(src.height).toBe(1000);
  });

  it("zeroes all rejected downscaled canvases when even minimum downscaling exceeds target size", async () => {
    const src = makeCanvas(1000, 1000);
    const createdCanvases: HTMLCanvasElement[] = [];
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      createdCanvases.push(c);
      return c;
    });
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => makeBlob(800 * 1024, fmt));
    const cache = createExportCache({ resize, encode });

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
      { cache, resize, encode }
    );

    expect(res.width).toBe(1000);
    expect(res.height).toBe(1000);
    expect(res.note).toBe("Smallest possible output (800 KB) still exceeds 100 KB.");

    // Cache-owned initial canvas remains intact
    expect(createdCanvases[0].width).toBe(1000);
    expect(createdCanvases[0].height).toBe(1000);
    // Every rejected downscaled canvas is zeroed
    expect(createdCanvases.length).toBeGreaterThan(1);
    for (const rejected of createdCanvases.slice(1)) {
      expect(rejected.width).toBe(0);
      expect(rejected.height).toBe(0);
    }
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

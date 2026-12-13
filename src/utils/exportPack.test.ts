import { describe, expect, it, vi } from "vitest";
import type { ExportFormat } from "./exportImage";
import {
  buildPackVariantFilename,
  buildPresetVariant,
  buildScaleVariant,
  EXPORT_PRESETS,
  exportImagePack,
  PRINT_PACK_PRESET_IDS,
  summarizePackTargetNotes,
  type ExportPackProgress,
  type ExportPackVariant
} from "./exportPack";
import { MAX_DIMENSION, MIN_DIMENSION } from "./exportValidation";
import { readZipBlob } from "./zipPackager";

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  return { width, height } as HTMLCanvasElement;
}

function makeBlob(size: number, type: ExportFormat, fillByte = 65): Blob {
  const bytes = new Uint8Array(size);
  bytes.fill(fillByte);
  return new Blob([bytes], { type });
}

describe("exportPack helpers", () => {
  it("clamps scale multiplier dimensions between MIN_DIMENSION and MAX_DIMENSION", () => {
    const v2 = buildScaleVariant(1600, 900, 2);
    expect(v2).toEqual({
      id: "scale:2x",
      label: "2x scale",
      slug: "2x",
      width: 3200,
      height: 1800
    });

    const v3Clamped = buildScaleVariant(4000, 3000, 3);
    expect(v3Clamped.width).toBe(MAX_DIMENSION);
    expect(v3Clamped.height).toBe(MAX_DIMENSION);

    const vMin = buildScaleVariant(0, -10, 1);
    expect(vMin.width).toBe(MIN_DIMENSION);
    expect(vMin.height).toBe(MIN_DIMENSION);
  });

  it("builds preset variants using source dimensions for Current working size", () => {
    const current = buildPresetVariant(EXPORT_PRESETS[0], 1440, 960);
    expect(current).toEqual({
      id: "preset:current",
      label: "Current size",
      slug: "original",
      width: 1440,
      height: 960
    });

    const igPost = buildPresetVariant(EXPORT_PRESETS[1], 1440, 960);
    expect(igPost.width).toBe(1080);
    expect(igPost.height).toBe(1080);
    expect(igPost.slug).toBe("instagram-post");
  });

  it("builds deterministic variant filenames with base name, slug, dimensions, and extension", () => {
    expect(
      buildPackVariantFilename("studio-portrait.png", { slug: "instagram-post" }, 1080, 1080, "image/webp")
    ).toBe("studio-portrait-instagram-post-1080x1080.webp");
    expect(
      buildPackVariantFilename("hero/banner.jpg", { slug: "2x" }, 2560, 1440, "image/jpeg")
    ).toBe("banner-2x-2560x1440.jpg");
  });

  it("summarizes targetKb fitting notes cleanly", () => {
    expect(summarizePackTargetNotes([{ note: "" }, { note: "" }], 500)).toBe("");

    expect(
      summarizePackTargetNotes(
        [
          { note: "Fitted to 480 KB (1080 × 1080) at 62% quality." },
          { note: "" },
          { note: "Fitted to 495 KB (1080 × 1920) at 58% quality." }
        ],
        500
      )
    ).toBe("2 of 3 variants fitted to 500 KB.");

    expect(
      summarizePackTargetNotes(
        [
          { note: "Fitted to 490 KB (1080 × 1080) at 50% quality." },
          { note: "Smallest possible output (610 KB) still exceeds 500 KB." }
        ],
        500
      )
    ).toBe("1 of 2 variant fitted to 500 KB; 1 of 2 variant still exceeded 500 KB.");

    expect(
      summarizePackTargetNotes(
        [
          {
            note: "PNG is 900 KB (lossless PNG cannot target file size; switch to JPEG or WebP for automatic size fitting)."
          }
        ],
        500
      )
    ).toBe("Lossless PNG cannot target 500 KB (1 of 1 exceeded limit).");
  });
});

describe("exportImagePack", () => {
  const sampleVariants: ExportPackVariant[] = [
    { id: "preset:ig-post", label: "Instagram Post", slug: "instagram-post", width: 1080, height: 1080 },
    { id: "preset:ig-story", label: "Instagram Story", slug: "instagram-story", width: 1080, height: 1920 },
    { id: "preset:uhd-4k", label: "4K UHD", slug: "4k-uhd", width: 3840, height: 2160 }
  ];

  it("executes variants strictly sequentially and disposes each temporary canvas before starting the next", async () => {
    const src = makeCanvas(2000, 1500);
    const events: string[] = [];
    const createdCanvases: HTMLCanvasElement[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      // Previous variant's canvases must already be disposed (width === 0, height === 0).
      for (const prev of createdCanvases) {
        expect(prev.width).toBe(0);
        expect(prev.height).toBe(0);
      }
      events.push(`resize:${w}x${h}`);
      const c = makeCanvas(Math.round(w), Math.round(h));
      createdCanvases.push(c);
      return c;
    });

    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      events.push(`encode-start:${c.width}x${c.height}`);
      await new Promise(resolve => setTimeout(resolve, 5));
      events.push(`encode-end:${c.width}x${c.height}`);
      inFlight -= 1;
      return makeBlob(1024, fmt, c.width % 255);
    });

    const progressUpdates: ExportPackProgress[] = [];
    const res = await exportImagePack(
      {
        sourceCanvas: src,
        variants: sampleVariants,
        baseName: "studio-portrait",
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/webp",
        quality: 92,
        onProgress: p => progressUpdates.push(p)
      },
      { resize, encode }
    );

    expect(maxInFlight).toBe(1);
    expect(events).toEqual([
      "resize:1080x1080",
      "encode-start:1080x1080",
      "encode-end:1080x1080",
      "resize:1080x1920",
      "encode-start:1080x1920",
      "encode-end:1080x1920",
      "resize:3840x2160",
      "encode-start:3840x2160",
      "encode-end:3840x2160"
    ]);

    // Every temporary canvas is disposed; sourceCanvas is untouched.
    expect(createdCanvases).toHaveLength(3);
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    expect(src.width).toBe(2000);
    expect(src.height).toBe(1500);

    // Progress reports 1..3 rendering + packaging.
    expect(progressUpdates).toEqual([
      { phase: "rendering", current: 1, completed: 0, total: 3, variantLabel: "Instagram Post" },
      { phase: "rendering", current: 2, completed: 1, total: 3, variantLabel: "Instagram Story" },
      { phase: "rendering", current: 3, completed: 2, total: 3, variantLabel: "4K UHD" },
      { phase: "packaging", current: 3, completed: 3, total: 3 }
    ]);

    // Returned ZIP is a valid STORE archive with deterministic names.
    expect(res.archiveName).toBe("studio-portrait-pack.zip");
    const zipEntries = await readZipBlob(res.zipBlob);
    expect([...zipEntries.keys()]).toEqual([
      "studio-portrait-instagram-post-1080x1080.webp",
      "studio-portrait-instagram-story-1080x1920.webp",
      "studio-portrait-4k-uhd-3840x2160.webp"
    ]);
    expect(res.entries.map(e => e.fileName)).toEqual([...zipEntries.keys()]);
  });

  it("bypasses exportCache by never passing a cache dependency to prepareExportBlob", async () => {
    const src = makeCanvas(800, 600);
    const prepareExport = vi.fn(
      async (
        opts: Parameters<typeof import("./exportOps").prepareExportBlob>[0],
        deps?: Parameters<typeof import("./exportOps").prepareExportBlob>[1]
      ) => {
        expect(deps?.cache).toBeUndefined();
        return {
          blob: makeBlob(256, opts.format),
          width: opts.width,
          height: opts.height,
          effectiveQuality: opts.quality,
          note: ""
        };
      }
    );

    await exportImagePack(
      {
        sourceCanvas: src,
        variants: sampleVariants.slice(0, 2),
        baseName: "photo",
        resizeMode: "fit",
        bgColor: "transparent",
        format: "image/png",
        quality: 92
      },
      { prepareExport }
    );

    expect(prepareExport).toHaveBeenCalledTimes(2);
  });

  it("aborts immediately when signal is aborted before start or mid-run and disposes active canvas", async () => {
    const src = makeCanvas(2000, 1500);
    const createdCanvases: HTMLCanvasElement[] = [];
    const controller = new AbortController();

    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => {
      const c = makeCanvas(Math.round(w), Math.round(h));
      createdCanvases.push(c);
      return c;
    });

    let encodeCalls = 0;
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => {
      encodeCalls += 1;
      if (encodeCalls === 2) {
        controller.abort();
      }
      return makeBlob(512, fmt);
    });
    const createZip = vi.fn(async () => new Blob([]));

    await expect(
      exportImagePack(
        {
          sourceCanvas: src,
          variants: sampleVariants,
          baseName: "studio-portrait",
          resizeMode: "fill",
          bgColor: "#ffffff",
          format: "image/jpeg",
          quality: 90,
          signal: controller.signal
        },
        { resize, encode, createZip }
      )
    ).rejects.toMatchObject({ name: "AbortError" });

    // Variant 3 never ran and ZIP packaging never ran.
    expect(resize).toHaveBeenCalledTimes(2);
    expect(encode).toHaveBeenCalledTimes(2);
    expect(createZip).not.toHaveBeenCalled();

    // Both allocated canvases were disposed even though variant 2 aborted.
    expect(createdCanvases).toHaveLength(2);
    for (const c of createdCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    expect(src.width).toBe(2000);
    expect(src.height).toBe(1500);
  });

  it("deduplicates colliding variant filenames inside the ZIP archive", async () => {
    const src = makeCanvas(1080, 1080);
    const collidingVariants: ExportPackVariant[] = [
      { id: "a", label: "Custom A", slug: "square", width: 1080, height: 1080 },
      { id: "b", label: "Custom B", slug: "square", width: 1080, height: 1080 },
      { id: "c", label: "Custom C", slug: "square", width: 1080, height: 1080 }
    ];

    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) => makeCanvas(w, h));
    let idx = 0;
    const encode = vi.fn(async (_c: HTMLCanvasElement, fmt: ExportFormat) => {
      idx += 1;
      return makeBlob(100 + idx, fmt, idx);
    });

    const res = await exportImagePack(
      {
        sourceCanvas: src,
        variants: collidingVariants,
        baseName: "avatar",
        resizeMode: "fit",
        bgColor: "transparent",
        format: "image/png",
        quality: 92
      },
      { resize, encode }
    );

    const expectedNames = [
      "avatar-square-1080x1080.png",
      "avatar-square-1080x1080-2.png",
      "avatar-square-1080x1080-3.png"
    ];

    expect(res.entries.map(e => e.fileName)).toEqual(expectedNames);
    const zipEntries = await readZipBlob(res.zipBlob);
    expect([...zipEntries.keys()]).toEqual(expectedNames);
    expect(zipEntries.get(expectedNames[0])?.byteLength).toBe(101);
    expect(zipEntries.get(expectedNames[1])?.byteLength).toBe(102);
    expect(zipEntries.get(expectedNames[2])?.byteLength).toBe(103);
  });

  it("aggregates per-variant targetKb fitting and exceeded notes into summaryNote", async () => {
    const src = makeCanvas(2000, 1500);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)))
    );

    // 1080x1080 (square) fits via quality binary search; landscape (Huge, even downscaled) always exceeds 500 KB.
    const encode = vi.fn(async (c: HTMLCanvasElement, fmt: ExportFormat, q?: number) => {
      if (c.width > c.height) {
        return makeBlob(900 * 1024, fmt);
      }
      if (c.width === c.height) {
        const pct = Math.round((q ?? 1) * 100);
        return makeBlob(pct * 10 * 1024, fmt);
      }
      // 1080x1920 (portrait) already under 500 KB
      return makeBlob(200 * 1024, fmt);
    });

    const res = await exportImagePack(
      {
        sourceCanvas: src,
        variants: [
          sampleVariants[0],
          sampleVariants[1],
          { id: "preset:huge", label: "Huge", slug: "huge", width: 4000, height: 2160 }
        ],
        baseName: "campaign",
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 90,
        targetKb: 500
      },
      { resize, encode }
    );

    expect(res.entries[0].note).toContain("Fitted to 500 KB");
    expect(res.entries[1].note).toBe("");
    expect(res.entries[2].note).toContain("still exceeds 500 KB");
    expect(res.summaryNote).toContain("Exported 3 sizes in ZIP archive");
    expect(res.summaryNote).toContain("1 of 3 variant fitted to 500 KB");
    expect(res.summaryNote).toContain("1 of 3 variant still exceeded 500 KB");
  });

  it("exposes categorized Photo Prints and Passport & ID presets and PRINT_PACK_PRESET_IDS at 300 DPI", () => {
    const prints = EXPORT_PRESETS.filter(p => p.category === "print");
    const ids = EXPORT_PRESETS.filter(p => p.category === "id");
    expect(prints.map(p => p.id)).toEqual([
      "print-4x6",
      "print-5x7",
      "print-8x10",
      "print-a4",
      "print-letter"
    ]);
    expect(ids.map(p => p.id)).toEqual(["id-us-passport", "id-eu-passport"]);
    expect(PRINT_PACK_PRESET_IDS).toEqual(["print-4x6", "print-5x7", "print-8x10"]);

    const photo4x6 = EXPORT_PRESETS.find(p => p.id === "print-4x6")!;
    expect(buildPresetVariant(photo4x6, 800, 600)).toEqual({
      id: "preset:print-4x6",
      label: "4×6 in Photo",
      slug: "4x6-photo",
      width: 1200,
      height: 1800,
      dpi: 300
    });

    const euId = EXPORT_PRESETS.find(p => p.id === "id-eu-passport")!;
    expect(euId.w).toBe(413);
    expect(euId.h).toBe(531);
    expect(euId.dpi).toBe(300);
    expect(euId.unit).toBe("mm");
  });

  it("forwards per-variant DPI and metadataPolicy to prepareExport for print pack exports", async () => {
    const src = makeCanvas(2400, 3000);
    const printVariants = PRINT_PACK_PRESET_IDS.map(id => {
      const preset = EXPORT_PRESETS.find(p => p.id === id)!;
      return buildPresetVariant(preset, src.width, src.height);
    });

    const seenDpis: Array<number | undefined> = [];
    const seenPolicies: Array<string | undefined> = [];
    const prepareExport = vi.fn(
      async (opts: Parameters<typeof import("./exportOps").prepareExportBlob>[0]) => {
        seenDpis.push(opts.dpi);
        seenPolicies.push(opts.metadataPolicy);
        return {
          blob: makeBlob(256, opts.format),
          width: opts.width,
          height: opts.height,
          effectiveQuality: opts.quality,
          note: ""
        };
      }
    );

    await exportImagePack(
      {
        sourceCanvas: src,
        variants: printVariants,
        baseName: "portrait",
        resizeMode: "fill",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 92,
        metadataPolicy: "strip_all"
      },
      { prepareExport }
    );

    expect(seenDpis).toEqual([300, 300, 300]);
    expect(seenPolicies).toEqual(["strip_all", "strip_all", "strip_all"]);
  });
});

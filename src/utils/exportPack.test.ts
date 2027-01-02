import { describe, expect, it, vi } from "vitest";
import type { ExportFormat } from "./exportImage";
import {
  buildPackVariantFilename,
  buildPresetVariant,
  buildScaleVariant,
  EXPORT_PRESETS,
  exportImagePack,
  PRINT_PACK_PRESET_IDS,
  resolveOrientedPresetDimensions,
  summarizePackTargetNotes,
  type ExportPackProgress,
  type ExportPackVariant
} from "./exportPack";
import { MAX_DIMENSION, MIN_DIMENSION } from "./exportValidation";
import {
  computeCrc32,
  extractImageMetadata,
  type ExtractedMetadata,
  type MetadataPolicy
} from "./imageMetadata";
import { readZipBlob } from "./zipPackager";

const textEnc = new TextEncoder();

function u16be(v: number): number[] {
  return [(v >>> 8) & 0xff, v & 0xff];
}

function u32be(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function buildMinimalJpegBlob(): Blob {
  const app0Payload = textEnc.encode("JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");
  const bytes = concatBytes(
    new Uint8Array([0xff, 0xd8]),
    new Uint8Array([0xff, 0xe0, ...u16be(app0Payload.length + 2)]),
    app0Payload,
    new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9])
  );
  return new Blob([bytes.buffer as ArrayBuffer], { type: "image/jpeg" });
}

function buildMinimalPngBlob(): Blob {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const mkChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    out.set(u32be(data.length), 0);
    out.set(textEnc.encode(type), 4);
    out.set(data, 8);
    out.set(u32be(computeCrc32(out, 4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = new Uint8Array([...u32be(16), ...u32be(12), 8, 2, 0, 0, 0]);
  const idat = new Uint8Array([0x78, 0x01, 0x01, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01]);
  const bytes = concatBytes(
    sig,
    mkChunk("IHDR", ihdr),
    mkChunk("IDAT", idat),
    mkChunk("IEND", new Uint8Array(0))
  );
  return new Blob([bytes.buffer as ArrayBuffer], { type: "image/png" });
}

function buildSyntheticExifWithGps(): Uint8Array {
  const w16 = (buf: Uint8Array, off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
  };
  const w32 = (buf: Uint8Array, off: number, val: number) => {
    buf[off] = val & 0xff;
    buf[off + 1] = (val >>> 8) & 0xff;
    buf[off + 2] = (val >>> 16) & 0xff;
    buf[off + 3] = (val >>> 24) & 0xff;
  };

  const makeBytes = textEnc.encode("Fujifilm\0");
  const modelBytes = textEnc.encode("X-T5\0");
  const gpsRefBytes = textEnc.encode("N\0");

  // Little-endian TIFF header + IFD0 (Make, Model, GPSIFD pointer) + GPS Sub-IFD (GPSLatitudeRef)
  const out = new Uint8Array(256);
  out[0] = 0x49;
  out[1] = 0x49;
  w16(out, 2, 42);
  w32(out, 4, 8);

  // IFD0 at offset 8: 3 entries (3*12 + 2 + 4 = 42 bytes -> ends at 50)
  let pos = 8;
  w16(out, pos, 3);
  pos += 2;
  const makeOffset = 50;
  const modelOffset = makeOffset + makeBytes.length;
  const gpsIfdOffset = (modelOffset + modelBytes.length + 1) & ~1;

  // Entry 0: Make (0x010f)
  w16(out, pos, 0x010f);
  w16(out, pos + 2, 2);
  w32(out, pos + 4, makeBytes.length);
  w32(out, pos + 8, makeOffset);
  pos += 12;

  // Entry 1: Model (0x0110)
  w16(out, pos, 0x0110);
  w16(out, pos + 2, 2);
  w32(out, pos + 4, modelBytes.length);
  w32(out, pos + 8, modelOffset);
  pos += 12;

  // Entry 2: GPSIFD pointer (0x8825)
  w16(out, pos, 0x8825);
  w16(out, pos + 2, 4);
  w32(out, pos + 4, 1);
  w32(out, pos + 8, gpsIfdOffset);
  pos += 12;

  // nextIFD = 0
  w32(out, pos, 0);

  out.set(makeBytes, makeOffset);
  out.set(modelBytes, modelOffset);

  // GPS Sub-IFD: 1 entry (GPSLatitudeRef 0x0001 = "N\0")
  w16(out, gpsIfdOffset, 1);
  const gpsEntryPos = gpsIfdOffset + 2;
  w16(out, gpsEntryPos, 0x0001);
  w16(out, gpsEntryPos + 2, 2);
  w32(out, gpsEntryPos + 4, gpsRefBytes.length);
  out.set(gpsRefBytes, gpsEntryPos + 8);
  w32(out, gpsEntryPos + 12, 0);

  return out.subarray(0, gpsEntryPos + 16);
}

function buildSyntheticIccProfile(description: string): Uint8Array {
  const descAscii = textEnc.encode(`${description}\0`);
  const tagBodyLen = 12 + descAscii.length;
  const headerAndTableSize = 128 + 4 + 12;
  const totalSize = headerAndTableSize + tagBodyLen;
  const icc = new Uint8Array(totalSize);
  icc.set(u32be(totalSize), 0);
  icc.set(u32be(1), 128);
  icc.set(textEnc.encode("desc"), 132);
  icc.set(u32be(headerAndTableSize), 136);
  icc.set(u32be(tagBodyLen), 140);
  icc.set(textEnc.encode("desc"), headerAndTableSize);
  icc.set(u32be(descAscii.length), headerAndTableSize + 8);
  icc.set(descAscii, headerAndTableSize + 12);
  return icc;
}

function buildSampleExtractedMetadata(): ExtractedMetadata {
  const exif = buildSyntheticExifWithGps();
  const icc = buildSyntheticIccProfile("Display P3");
  return {
    sourceFormat: "image/jpeg",
    exif,
    icc,
    iccName: "Display P3",
    summary: {
      camera: "Fujifilm X-T5",
      colorProfile: "Display P3",
      hasGps: true,
      hasExif: true,
      hasIptc: false,
      hasIcc: true,
      hasXmp: false
    },
    totalBytes: exif.byteLength + icc.byteLength
  };
}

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

    const amazon = EXPORT_PRESETS.find(p => p.id === "amazon-square");
    const shopify = EXPORT_PRESETS.find(p => p.id === "shopify-square");
    const ebay = EXPORT_PRESETS.find(p => p.id === "ebay-square");
    const depop = EXPORT_PRESETS.find(p => p.id === "depop-square");
    expect(amazon).toMatchObject({ w: 2000, h: 2000, aspectLabel: "1:1" });
    expect(shopify).toMatchObject({ w: 2048, h: 2048, aspectLabel: "1:1" });
    expect(ebay).toMatchObject({ w: 1600, h: 1600, aspectLabel: "1:1" });
    expect(depop).toMatchObject({ w: 1080, h: 1080, aspectLabel: "1:1" });
  });

  it("orients print presets to match landscape sources while keeping portrait, square, id, and digital presets fixed", () => {
    const print4x6 = EXPORT_PRESETS.find(p => p.id === "print-4x6")!;
    const printA4 = EXPORT_PRESETS.find(p => p.id === "print-a4")!;
    const idEuPassport = EXPORT_PRESETS.find(p => p.id === "id-eu-passport")!;
    const igPortrait = EXPORT_PRESETS.find(p => p.id === "ig-portrait")!;
    const fullHd = EXPORT_PRESETS.find(p => p.id === "full-hd")!;

    // Landscape source swaps print preset pixel and physical dimensions
    expect(resolveOrientedPresetDimensions(print4x6, 1600, 1200)).toEqual({
      w: 1800,
      h: 1200,
      physicalWidth: 6,
      physicalHeight: 4
    });
    expect(resolveOrientedPresetDimensions(printA4, 4000, 3000)).toEqual({
      w: 3508,
      h: 2480,
      physicalWidth: 297,
      physicalHeight: 210
    });

    // Portrait source keeps print presets in portrait orientation
    expect(resolveOrientedPresetDimensions(print4x6, 1200, 1600)).toEqual({
      w: 1200,
      h: 1800,
      physicalWidth: 4,
      physicalHeight: 6
    });
    expect(resolveOrientedPresetDimensions(printA4, 2000, 3000)).toEqual({
      w: 2480,
      h: 3508,
      physicalWidth: 210,
      physicalHeight: 297
    });

    // Square source keeps print presets in portrait orientation
    expect(resolveOrientedPresetDimensions(print4x6, 1200, 1200)).toEqual({
      w: 1200,
      h: 1800,
      physicalWidth: 4,
      physicalHeight: 6
    });
    expect(resolveOrientedPresetDimensions(printA4, 2400, 2400)).toEqual({
      w: 2480,
      h: 3508,
      physicalWidth: 210,
      physicalHeight: 297
    });

    // Passport / ID presets always keep fixed portrait orientation even for landscape sources
    expect(resolveOrientedPresetDimensions(idEuPassport, 1600, 1200)).toEqual({
      w: 413,
      h: 531,
      physicalWidth: 35,
      physicalHeight: 45
    });

    // Digital presets always keep fixed orientation regardless of source orientation
    expect(resolveOrientedPresetDimensions(igPortrait, 1920, 1080)).toEqual({
      w: 1080,
      h: 1350,
      physicalWidth: undefined,
      physicalHeight: undefined
    });
    expect(resolveOrientedPresetDimensions(fullHd, 1080, 1920)).toEqual({
      w: 1920,
      h: 1080,
      physicalWidth: undefined,
      physicalHeight: undefined
    });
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

  it("reports metadata fallback notices cleanly instead of hiding them behind a generic adjustment message", () => {
    const malformedNotice =
      "Source EXIF metadata was malformed and could not be re-injected; exported clean image.";

    // Standalone metadata fallback across all variants
    expect(
      summarizePackTargetNotes([{ note: malformedNotice }, { note: malformedNotice }], 0)
    ).toBe(malformedNotice);

    // Combined with targetKb fitting notes
    expect(
      summarizePackTargetNotes(
        [
          { note: `Fitted to 480 KB (1080 × 1080) at 62% quality. ${malformedNotice}` },
          { note: malformedNotice }
        ],
        500
      )
    ).toBe(`1 of 2 variant fitted to 500 KB. ${malformedNotice}`);

    // Partial-variant metadata fallback
    expect(
      summarizePackTargetNotes(
        [
          { note: "" },
          { note: "Source metadata could not be re-injected into this output; exported clean image." },
          { note: "" }
        ],
        0
      )
    ).toBe(
      "Source metadata could not be re-injected into this output; exported clean image (1 of 3 variant)."
    );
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

  it("forwards metadata and metadataPolicy to prepareExport for every variant", async () => {
    const src = makeCanvas(1600, 1200);
    const metadata = buildSampleExtractedMetadata();
    const policies: MetadataPolicy[] = ["strip_gps", "preserve_all", "strip_all"];

    for (const metadataPolicy of policies) {
      const prepareExport = vi.fn(
        async (
          opts: Parameters<typeof import("./exportOps").prepareExportBlob>[0],
          deps?: Parameters<typeof import("./exportOps").prepareExportBlob>[1]
        ) => {
          expect(deps?.cache).toBeUndefined();
          expect(opts.metadata).toBe(metadata);
          expect(opts.metadataPolicy).toBe(metadataPolicy);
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
          variants: sampleVariants,
          baseName: "portrait",
          resizeMode: "fill",
          bgColor: "#ffffff",
          format: "image/jpeg",
          quality: 90,
          metadata,
          metadataPolicy
        },
        { prepareExport }
      );

      expect(prepareExport).toHaveBeenCalledTimes(sampleVariants.length);
    }
  });

  it("preserves or strips EXIF, GPS, and ICC metadata in every JPEG and PNG ZIP entry according to metadataPolicy", async () => {
    const src = makeCanvas(1600, 1200);
    const metadata = buildSampleExtractedMetadata();
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );

    const formats: Array<{ format: ExportFormat; buildBlob: () => Blob }> = [
      { format: "image/jpeg", buildBlob: buildMinimalJpegBlob },
      { format: "image/png", buildBlob: buildMinimalPngBlob }
    ];

    for (const { format, buildBlob } of formats) {
      const encode = vi.fn(async () => buildBlob());

      // strip_gps: keeps camera EXIF + ICC, strips GPS
      const stripGpsPack = await exportImagePack(
        {
          sourceCanvas: src,
          variants: sampleVariants.slice(0, 2),
          baseName: "trip",
          resizeMode: "fit",
          bgColor: "#ffffff",
          format,
          quality: 90,
          metadata,
          metadataPolicy: "strip_gps"
        },
        { resize, encode }
      );
      const stripGpsZip = await readZipBlob(stripGpsPack.zipBlob);
      expect(stripGpsZip.size).toBe(2);
      for (const bytes of stripGpsZip.values()) {
        const extracted = await extractImageMetadata(
          new Blob([bytes.buffer as ArrayBuffer], { type: format })
        );
        expect(extracted?.summary.hasExif).toBe(true);
        expect(extracted?.summary.camera).toBe("Fujifilm X-T5");
        expect(extracted?.summary.hasIcc).toBe(true);
        expect(extracted?.summary.hasGps).toBe(false);
      }

      // preserve_all: keeps camera EXIF + GPS + ICC
      const preserveAllPack = await exportImagePack(
        {
          sourceCanvas: src,
          variants: sampleVariants.slice(0, 2),
          baseName: "trip",
          resizeMode: "fit",
          bgColor: "#ffffff",
          format,
          quality: 90,
          metadata,
          metadataPolicy: "preserve_all"
        },
        { resize, encode }
      );
      const preserveAllZip = await readZipBlob(preserveAllPack.zipBlob);
      expect(preserveAllZip.size).toBe(2);
      for (const bytes of preserveAllZip.values()) {
        const extracted = await extractImageMetadata(
          new Blob([bytes.buffer as ArrayBuffer], { type: format })
        );
        expect(extracted?.summary.hasExif).toBe(true);
        expect(extracted?.summary.camera).toBe("Fujifilm X-T5");
        expect(extracted?.summary.hasIcc).toBe(true);
        expect(extracted?.summary.hasGps).toBe(true);
      }

      // strip_all: omits EXIF, GPS, and ICC
      const stripAllPack = await exportImagePack(
        {
          sourceCanvas: src,
          variants: sampleVariants.slice(0, 2),
          baseName: "trip",
          resizeMode: "fit",
          bgColor: "#ffffff",
          format,
          quality: 90,
          metadata,
          metadataPolicy: "strip_all"
        },
        { resize, encode }
      );
      const stripAllZip = await readZipBlob(stripAllPack.zipBlob);
      expect(stripAllZip.size).toBe(2);
      for (const bytes of stripAllZip.values()) {
        const extracted = await extractImageMetadata(
          new Blob([bytes.buffer as ArrayBuffer], { type: format })
        );
        expect(extracted?.totalBytes ?? 0).toBe(0);
        expect(extracted?.exif).toBeUndefined();
        expect(extracted?.icc).toBeUndefined();
        expect(extracted?.summary.hasExif ?? false).toBe(false);
        expect(extracted?.summary.hasIcc ?? false).toBe(false);
        expect(extracted?.summary.hasGps ?? false).toBe(false);
      }
    }
  });

  it("surfaces malformed EXIF fallback notice in pack summaryNote", async () => {
    const src = makeCanvas(1600, 1200);
    const resize = vi.fn((_s: HTMLCanvasElement, w: number, h: number) =>
      makeCanvas(Math.round(w), Math.round(h))
    );
    const encode = vi.fn(async () => buildMinimalJpegBlob());

    const malformedMetadata: ExtractedMetadata = {
      sourceFormat: "image/jpeg",
      exif: new Uint8Array([0x00, 0x01, 0x02, 0x03]), // invalid TIFF header
      summary: {
        hasGps: false,
        hasExif: true,
        hasIptc: false,
        hasIcc: false,
        hasXmp: false
      },
      totalBytes: 4,
      malformed: true
    };

    const res = await exportImagePack(
      {
        sourceCanvas: src,
        variants: sampleVariants.slice(0, 2),
        baseName: "broken-exif",
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "image/jpeg",
        quality: 90,
        metadata: malformedMetadata,
        metadataPolicy: "strip_gps"
      },
      { resize, encode }
    );

    expect(res.summaryNote).toContain(
      "Source EXIF metadata was malformed and could not be re-injected; exported clean image."
    );
    expect(res.summaryNote).not.toContain("reported export adjustments");
  });
});

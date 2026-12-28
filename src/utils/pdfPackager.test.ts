import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computePdfPageLayout,
  createPdfBlob,
  createPdfBlobFromBlobs,
  escapePdfLiteralString,
  flattenRgbaToRgb,
  mmToPoints,
  parseJpegHeader,
  PDF_CAPTION_FONT_SIZE_PT,
  sanitizePdfCaption,
  type PdfPageInput
} from "./pdfPackager";
import { extensionForFormat } from "./exportImage";
import { prepareExportBlob } from "./exportOps";
import { sanitizeExportPrefs } from "./exportPrefs";
import { isTargetSizeSupported, isTransparencySupported } from "./exportValidation";

const latin1Decoder = new TextDecoder("latin1");

function makeMinimalJpeg(width: number, height: number, components = 3): Uint8Array {
  // SOI + SOF0 segment + SOS + EOI
  const sofLen = 8 + components * 3;
  const bytes = new Uint8Array(2 + 2 + sofLen + 4);
  let p = 0;
  bytes[p++] = 0xff;
  bytes[p++] = 0xd8; // SOI
  bytes[p++] = 0xff;
  bytes[p++] = 0xc0; // SOF0
  bytes[p++] = (sofLen >> 8) & 0xff;
  bytes[p++] = sofLen & 0xff;
  bytes[p++] = 8; // precision
  bytes[p++] = (height >> 8) & 0xff;
  bytes[p++] = height & 0xff;
  bytes[p++] = (width >> 8) & 0xff;
  bytes[p++] = width & 0xff;
  bytes[p++] = components;
  for (let c = 1; c <= components; c++) {
    bytes[p++] = c;
    bytes[p++] = 0x11;
    bytes[p++] = 0;
  }
  bytes[p++] = 0xff;
  bytes[p++] = 0xda; // SOS
  bytes[p++] = 0xff;
  bytes[p++] = 0xd9; // EOI
  return bytes;
}

function makeSolidRgba(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
  a = 255
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    out[i * 4] = r;
    out[i * 4 + 1] = g;
    out[i * 4 + 2] = b;
    out[i * 4 + 3] = a;
  }
  return out;
}

function parseAndVerifyPdfStructure(bytes: Uint8Array) {
  const text = latin1Decoder.decode(bytes);
  expect(text.startsWith("%PDF-1.4\n")).toBe(true);
  expect(text.trimEnd().endsWith("%%EOF")).toBe(true);

  const startXrefMatch = /startxref\n(\d+)\n%%EOF\s*$/.exec(text);
  expect(startXrefMatch).not.toBeNull();
  const xrefOffset = Number(startXrefMatch![1]);

  // Verify xref table starts at exact xrefOffset
  const xrefSlice = text.slice(xrefOffset);
  expect(xrefSlice.startsWith("xref\n")).toBe(true);

  const xrefHeaderMatch = /^xref\n0 (\d+)\n/.exec(xrefSlice);
  expect(xrefHeaderMatch).not.toBeNull();
  const size = Number(xrefHeaderMatch![1]);

  const trailerSizeMatch = /trailer\n<< \/Size (\d+) \/Root 1 0 R >>/.exec(xrefSlice);
  expect(trailerSizeMatch).not.toBeNull();
  expect(Number(trailerSizeMatch![1])).toBe(size);

  const entriesStart = xrefOffset + xrefHeaderMatch![0].length;
  const offsets: number[] = [];
  for (let i = 0; i < size; i++) {
    const entryStart = entriesStart + i * 20;
    const entry = text.slice(entryStart, entryStart + 20);
    expect(entry.length).toBe(20);
    if (i === 0) {
      expect(entry).toBe("0000000000 65535 f \n");
    } else {
      expect(entry).toMatch(/^\d{10} 00000 n \n$/);
      const objOffset = Number(entry.slice(0, 10));
      offsets.push(objOffset);
      // Verify the byte offset points directly to "<objNum> 0 obj\n"
      const objPrefix = text.slice(objOffset, objOffset + 24);
      expect(objPrefix.startsWith(`${i} 0 obj\n`)).toBe(true);
    }
  }

  return { text, size, objectCount: size - 1, xrefOffset, offsets };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("pdfPackager", () => {
  it("generates a valid single-page PDF 1.4 with exact xref offsets and A4 MediaBox", async () => {
    const jpeg = makeMinimalJpeg(600, 800, 3);
    const blob = await createPdfBlob(
      [{ image: { kind: "jpeg", data: jpeg, width: 600, height: 800 } }],
      { pageSize: "a4", orientation: "portrait", marginMm: 0 }
    );

    expect(blob.type).toBe("application/pdf");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const parsed = parseAndVerifyPdfStructure(bytes);

    // 1 Catalog + 1 Pages + 3 objects for 1 page (Image, Contents, Page) = 5 objects
    expect(parsed.objectCount).toBe(5);
    expect(parsed.text).toContain("/Count 1");
    expect(parsed.text).toContain("/Filter /DCTDecode");
    expect(parsed.text).toContain("/MediaBox [0 0 595.28 841.89]");
  });

  it("supports US Letter and Fit to Image MediaBox dimensions and orientations", async () => {
    const wideJpeg = makeMinimalJpeg(1200, 600, 3);

    const letterPortrait = await createPdfBlob(
      [{ image: { kind: "jpeg", data: wideJpeg, width: 1200, height: 600 } }],
      { pageSize: "letter", orientation: "portrait" }
    );
    const letterPortraitParsed = parseAndVerifyPdfStructure(
      new Uint8Array(await letterPortrait.arrayBuffer())
    );
    expect(letterPortraitParsed.text).toContain("/MediaBox [0 0 612 792]");

    const letterAutoLandscape = await createPdfBlob(
      [{ image: { kind: "jpeg", data: wideJpeg, width: 1200, height: 600 } }],
      { pageSize: "letter", orientation: "auto" }
    );
    const letterAutoParsed = parseAndVerifyPdfStructure(
      new Uint8Array(await letterAutoLandscape.arrayBuffer())
    );
    expect(letterAutoParsed.text).toContain("/MediaBox [0 0 792 612]");

    // Fit to Image at 300 DPI: 2480 x 3508 px => 595.2 x 841.92 pt
    const a4At300 = makeMinimalJpeg(2480, 3508, 3);
    const fitBlob = await createPdfBlob(
      [{ image: { kind: "jpeg", data: a4At300, width: 2480, height: 3508 }, dpi: 300 }],
      { pageSize: "fit", orientation: "auto", marginMm: 0 }
    );
    const fitParsed = parseAndVerifyPdfStructure(new Uint8Array(await fitBlob.arrayBuffer()));
    expect(fitParsed.text).toContain("/MediaBox [0 0 595.2 841.92]");
  });

  it("generates a multi-page PDF with exact xref offsets, page ordering, and sanitized Helvetica captions", async () => {
    const pages: PdfPageInput[] = [
      {
        image: { kind: "jpeg", data: makeMinimalJpeg(400, 600), width: 400, height: 600 },
        caption: "folder/portrait_(01)_caf\u00e9.png"
      },
      {
        image: { kind: "jpeg", data: makeMinimalJpeg(800, 500), width: 800, height: 500 },
        caption: "watch_macro.jpg"
      },
      {
        image: { kind: "rgba", data: makeSolidRgba(16, 16, 40, 120, 200, 128), width: 16, height: 16 },
        caption: "ceramic_vase.webp"
      }
    ];

    const blob = await createPdfBlob(pages, {
      pageSize: "a4",
      orientation: "auto",
      marginMm: 10,
      showCaptions: true,
      bgColor: "#ffffff"
    });

    const parsed = parseAndVerifyPdfStructure(new Uint8Array(await blob.arrayBuffer()));

    // 1 Catalog + 1 Pages + 1 Helvetica Font + 3 pages * 3 objects = 12 objects
    expect(parsed.objectCount).toBe(12);
    expect(parsed.text).toContain("/Count 3");
    expect(parsed.text).toContain("/Kids [6 0 R 9 0 R 12 0 R]");
    expect(parsed.text).toContain("/BaseFont /Helvetica");

    // Sanitized & PDF-escaped caption (folder stripped, non-ASCII replaced, parens escaped)
    expect(parsed.text).toContain("(portrait_\\(01\\)_caf?.png) Tj");
    expect(parsed.text).toContain("(watch_macro.jpg) Tj");
    expect(parsed.text).toContain("(ceramic_vase.webp) Tj");

    // Page 1 portrait A4, Page 2 landscape A4, Page 3 square -> portrait A4
    const mediaBoxes = [...parsed.text.matchAll(/\/MediaBox \[([^\]]+)\]/g)].map(m => m[1]);
    expect(mediaBoxes).toEqual([
      "0 0 595.28 841.89",
      "0 0 841.89 595.28",
      "0 0 595.28 841.89"
    ]);
  });

  it("places captions strictly below image bounds without overlap", () => {
    for (const marginMm of [0, 10, 15] as const) {
      const layout = computePdfPageLayout(1600, 1200, {
        pageSize: "a4",
        orientation: "auto",
        marginMm,
        caption: "proof_shot_001.jpg"
      });
      const captionTopPt = layout.captionYPt + PDF_CAPTION_FONT_SIZE_PT;
      expect(layout.imageYPt).toBeGreaterThanOrEqual(captionTopPt);
      expect(layout.imageXPt).toBeGreaterThanOrEqual(mmToPoints(marginMm) - 0.01);
      expect(layout.imageXPt + layout.imageWidthPt).toBeLessThanOrEqual(
        layout.pageWidthPt - mmToPoints(marginMm) + 0.01
      );
    }
  });

  it("flattens transparent RGBA canvases against white or custom background colors", () => {
    // 50% alpha red over white => ~255, 128, 128
    const halfRed = makeSolidRgba(2, 2, 255, 0, 0, 128);
    const onWhite = flattenRgbaToRgb(halfRed, 2, 2, "#ffffff");
    expect(onWhite[0]).toBe(255);
    expect(onWhite[1]).toBe(127);
    expect(onWhite[2]).toBe(127);

    // 0% alpha over custom #102030 => 16, 32, 48
    const transparent = makeSolidRgba(1, 1, 255, 255, 255, 0);
    const onCustom = flattenRgbaToRgb(transparent, 1, 1, "#102030");
    expect(Array.from(onCustom)).toEqual([0x10, 0x20, 0x30]);
  });

  it("embeds FlateDecode RGB streams when CompressionStream is available and falls back to uncompressed RGB when unavailable", async () => {
    // Repetitive solid 64x64 RGBA compresses well with FlateDecode
    const rgba = makeSolidRgba(64, 64, 30, 60, 90, 255);
    const flateBlob = await createPdfBlob(
      [{ image: { kind: "rgba", data: rgba, width: 64, height: 64 } }],
      { pageSize: "a4" }
    );
    const flateParsed = parseAndVerifyPdfStructure(new Uint8Array(await flateBlob.arrayBuffer()));
    if (typeof CompressionStream !== "undefined") {
      expect(flateParsed.text).toContain("/Filter /FlateDecode");
    }

    // Simulate environment without CompressionStream
    const origCompressionStream = globalThis.CompressionStream;
    vi.stubGlobal("CompressionStream", undefined);
    try {
      const rawBlob = await createPdfBlob(
        [{ image: { kind: "rgba", data: rgba, width: 64, height: 64 } }],
        { pageSize: "a4" }
      );
      const rawParsed = parseAndVerifyPdfStructure(new Uint8Array(await rawBlob.arrayBuffer()));
      expect(rawParsed.text).not.toContain("/Filter /FlateDecode");
      expect(rawParsed.text).toContain(`/Length ${64 * 64 * 3}`);
    } finally {
      vi.stubGlobal("CompressionStream", origCompressionStream);
    }
  });

  it("parses JPEG headers and embeds JPEG blobs directly via createPdfBlobFromBlobs without canvas decoding", async () => {
    const jpeg1 = makeMinimalJpeg(800, 600, 3);
    const jpeg2 = makeMinimalJpeg(500, 700, 1);
    expect(parseJpegHeader(jpeg1)).toEqual({ width: 800, height: 600, colorSpace: "DeviceRGB" });
    expect(parseJpegHeader(jpeg2)).toEqual({ width: 500, height: 700, colorSpace: "DeviceGray" });

    const progressEvents: Array<{ current: number; total: number }> = [];
    const pdfBlob = await createPdfBlobFromBlobs(
      [
        { blob: new Blob([jpeg1 as BlobPart], { type: "image/jpeg" }), caption: "one.jpg" },
        { blob: new Blob([jpeg2 as BlobPart], { type: "image/jpeg" }), caption: "two.jpg" }
      ],
      {
        pageSize: "a4",
        orientation: "auto",
        marginMm: 10,
        showCaptions: true,
        onProgress: p => progressEvents.push(p)
      }
    );

    expect(progressEvents).toEqual([
      { current: 1, total: 2 },
      { current: 2, total: 2 }
    ]);
    const parsed = parseAndVerifyPdfStructure(new Uint8Array(await pdfBlob.arrayBuffer()));
    expect(parsed.text).toContain("/Count 2");
    expect(parsed.text).toContain("/ColorSpace /DeviceRGB");
    expect(parsed.text).toContain("/ColorSpace /DeviceGray");
    expect(parsed.text).toContain("(one.jpg) Tj");
    expect(parsed.text).toContain("(two.jpg) Tj");
  });

  it("yields cooperatively to the main thread during multi-page PDF packaging", async () => {
    let fakeNow = 0;
    vi.spyOn(performance, "now").mockImplementation(() => {
      fakeNow += 20;
      return fakeNow;
    });
    const yieldSpy = vi.fn(async () => {});
    const originalScheduler = (globalThis as { scheduler?: unknown }).scheduler;
    Object.defineProperty(globalThis, "scheduler", {
      value: { yield: yieldSpy },
      configurable: true,
      writable: true
    });

    try {
      const jpeg = makeMinimalJpeg(200, 200, 3);
      const pages: PdfPageInput[] = Array.from({ length: 4 }, (_, idx) => ({
        image: { kind: "jpeg", data: jpeg, width: 200, height: 200 },
        caption: `img_${idx + 1}.jpg`
      }));
      await createPdfBlob(pages, { pageSize: "a4", showCaptions: true });
      expect(yieldSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, "scheduler", {
        value: originalScheduler,
        configurable: true,
        writable: true
      });
    }
  });

  it("sanitizes and escapes PDF caption strings cleanly", () => {
    expect(sanitizePdfCaption("sub/dir/photo (final) 2026.jpg")).toBe("photo (final) 2026.jpg");
    expect(sanitizePdfCaption("C:\\photos\\caf\u00e9.png")).toBe("caf?.png");
    expect(escapePdfLiteralString("a(b)\\c")).toBe("a\\(b\\)\\\\c");
  });

  it("integrates application/pdf across exportImage, exportValidation, exportPrefs, and exportOps", async () => {
    expect(extensionForFormat("application/pdf")).toBe("pdf");
    expect(isTargetSizeSupported("application/pdf")).toBe(false);
    expect(isTransparencySupported("application/pdf")).toBe(false);

    const prefs = sanitizeExportPrefs({
      format: "application/pdf",
      bgMode: "transparent",
      targetKb: "500"
    });
    expect(prefs.format).toBe("application/pdf");
    expect(prefs.bgMode).toBe("white");
    expect(prefs.targetKb).toBe("");

    // Verify prepareExportBlob routes application/pdf with pdfOptions
    const fakeCanvas = { width: 400, height: 300 } as unknown as HTMLCanvasElement;
    const encodeSpy = vi.fn(async () => new Blob(["%PDF-1.4\n"], { type: "application/pdf" }));
    const result = await prepareExportBlob(
      {
        sourceCanvas: fakeCanvas,
        width: 400,
        height: 300,
        resizeMode: "fit",
        bgColor: "#ffffff",
        format: "application/pdf",
        quality: 92,
        dpi: 300,
        pdfOptions: { pageSize: "letter", orientation: "landscape", marginMm: 10 }
      },
      {
        resize: src => src,
        encode: encodeSpy
      }
    );

    expect(result.blob.type).toBe("application/pdf");
    expect(encodeSpy).toHaveBeenCalledWith(fakeCanvas, "application/pdf", 0.92, {
      pdf: {
        pageSize: "letter",
        orientation: "landscape",
        marginMm: 10,
        dpi: 300,
        bgColor: "#ffffff"
      },
      signal: undefined
    });
  });
});

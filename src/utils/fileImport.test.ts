import { describe, expect, it } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  classifyImageFile,
  computeFitDimensions,
  getCameraRawLabel,
  getUnsupportedFormatGuidance,
  isNativeRasterFile,
  isSupportedImageFile,
  resolveImageFormatLabel,
  resolveImageMimeType,
  routeDroppedFiles,
  SUPPORTED_RASTER_IMAGE_ACCEPT
} from "./fileImport";

function makeFile(name: string, type = ""): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

describe("image file detection and MIME fallback", () => {
  it("accepts standard rasters, TIFF, SVG, and Camera RAW files", () => {
    expect(isSupportedImageFile(makeFile("photo.png", "image/png"))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.png", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("PHOTO.JPG", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("scan.jpeg", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("hero.webp", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("bitmap.bmp", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("scan.tif", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("scan.tiff", "image/tiff"))).toBe(true);
    expect(isSupportedImageFile(makeFile("logo.svg", "image/svg+xml"))).toBe(true);
    expect(isSupportedImageFile(makeFile("logo.svg", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("DSC04821.ARW", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("IMG_001.CR2", "application/octet-stream"))).toBe(true);
    expect(isSupportedImageFile(makeFile("IMG_002.CR3", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("DSC_100.NEF", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.dng", "image/x-adobe-dng"))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.orf", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.rw2", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.raf", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.pef", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.srw", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("IMG_4821.HEIC", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("IMG_4822.heic", "image/heic"))).toBe(true);
    expect(isSupportedImageFile(makeFile("burst.heif", "image/heif"))).toBe(true);
    expect(isSupportedImageFile(makeFile("sequence.bin", "image/heic-sequence"))).toBe(true);
    expect(isSupportedImageFile(makeFile("notes.txt", ""))).toBe(false);
    expect(isSupportedImageFile(makeFile("archive.kroma", ""))).toBe(false);
    expect(isSupportedImageFile(makeFile("favicon.ico", "image/x-icon"))).toBe(false);
  });

  it("classifies native rasters, RAW, TIFF, and SVG accurately (including spoofed SVG MIME and TIFF-labeled DNG)", () => {
    expect(classifyImageFile(makeFile("photo.png", "image/png"))).toBe("native");
    expect(isNativeRasterFile(makeFile("photo.png", "image/png"))).toBe(true);

    expect(classifyImageFile(makeFile("scan.tiff", "image/tiff"))).toBe("tiff");
    expect(isNativeRasterFile(makeFile("scan.tiff", "image/tiff"))).toBe(false);

    // macOS often reports DNG/ARW with image/tiff MIME; extension must route to RAW
    expect(classifyImageFile(makeFile("shot.dng", "image/tiff"))).toBe("raw");
    expect(classifyImageFile(makeFile("DSC04821.ARW", ""))).toBe("raw");
    expect(getCameraRawLabel(makeFile("DSC04821.ARW", ""))).toBe("Sony RAW (ARW)");

    // Spoofed .png with image/svg+xml MIME must still route through SVG sanitizer
    expect(classifyImageFile(makeFile("spoofed.png", "image/svg+xml"))).toBe("svg");
    expect(classifyImageFile(makeFile("spoofed.png", "IMAGE/SVG+XML; charset=utf-8"))).toBe("svg");
    expect(isNativeRasterFile(makeFile("logo.svg", "image/svg+xml"))).toBe(false);

    // HEIC / HEIF classification via extension and MIME
    expect(classifyImageFile(makeFile("IMG_4821.HEIC", ""))).toBe("heic");
    expect(classifyImageFile(makeFile("IMG_4821.heic", "image/heic"))).toBe("heic");
    expect(classifyImageFile(makeFile("burst.heif", "image/heif"))).toBe("heic");
    expect(classifyImageFile(makeFile("burst.heic", "application/octet-stream"))).toBe("heic");
    expect(classifyImageFile(makeFile("stream.bin", "image/heif-sequence"))).toBe("heic");
    expect(isNativeRasterFile(makeFile("IMG_4821.heic", "image/heic"))).toBe(false);
  });

  it("includes HEIC, HEIF, TIFF, SVG, and Camera RAW extensions in SUPPORTED_RASTER_IMAGE_ACCEPT", () => {
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain("image/heic");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain("image/heif");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".heic");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".heif");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain("image/tiff");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".tiff");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain("image/svg+xml");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".svg");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".arw");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".dng");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".cr2");
    expect(SUPPORTED_RASTER_IMAGE_ACCEPT).toContain(".nef");
  });

  it("derives fallback MIME types and format labels when file.type is empty", () => {
    expect(resolveImageMimeType(makeFile("shot.png", ""))).toBe("image/png");
    expect(resolveImageFormatLabel(makeFile("shot.png", ""))).toBe("PNG");

    expect(resolveImageMimeType(makeFile("IMG_001.JPG", ""))).toBe("image/jpeg");
    expect(resolveImageFormatLabel(makeFile("IMG_001.JPG", ""))).toBe("JPEG");

    expect(resolveImageMimeType(makeFile("scene.webp", ""))).toBe("image/webp");
    expect(resolveImageFormatLabel(makeFile("scene.webp", ""))).toBe("WEBP");

    expect(resolveImageMimeType(makeFile("icon.bmp", ""))).toBe("image/bmp");
    expect(resolveImageFormatLabel(makeFile("icon.bmp", ""))).toBe("BMP");

    expect(resolveImageMimeType(makeFile("scan.tif", ""))).toBe("image/tiff");
    expect(resolveImageFormatLabel(makeFile("scan.tif", ""))).toBe("TIFF");

    expect(resolveImageMimeType(makeFile("vector.svg", ""))).toBe("image/svg+xml");
    expect(resolveImageFormatLabel(makeFile("vector.svg", ""))).toBe("SVG");

    expect(resolveImageMimeType(makeFile("DSC04821.ARW", ""))).toBe("image/x-sony-arw");
    expect(resolveImageFormatLabel(makeFile("DSC04821.ARW", ""))).toBe("ARW");

    expect(resolveImageMimeType(makeFile("custom.bin", "image/avif; charset=binary"))).toBe("image/avif");
    expect(resolveImageFormatLabel(makeFile("custom.bin", "image/avif"))).toBe("AVIF");

    expect(resolveImageMimeType(makeFile("IMG_4821.HEIC", ""))).toBe("image/heic");
    expect(resolveImageFormatLabel(makeFile("IMG_4821.HEIC", ""))).toBe("HEIC");

    expect(resolveImageMimeType(makeFile("burst.heif", ""))).toBe("image/heif");
    expect(resolveImageFormatLabel(makeFile("burst.heif", ""))).toBe("HEIF");
  });

  it("accepts all allowlisted raster MIME types including with MIME parameters", () => {
    expect(isSupportedImageFile(makeFile("a.png", "image/png; charset=binary"))).toBe(true);
    expect(isSupportedImageFile(makeFile("b.jpg", "image/jpeg"))).toBe(true);
    expect(isSupportedImageFile(makeFile("c.webp", "image/webp"))).toBe(true);
    expect(isSupportedImageFile(makeFile("d.bmp", "image/bmp"))).toBe(true);
    expect(isSupportedImageFile(makeFile("e.gif", "image/gif"))).toBe(true);
    expect(isSupportedImageFile(makeFile("f.avif", "image/avif; charset=binary"))).toBe(true);
  });
});

describe("routeDroppedFiles", () => {
  it("ignores empty drops", () => {
    expect(routeDroppedFiles([], { busy: false, batchRunning: false })).toEqual({
      action: "ignore"
    });
    expect(routeDroppedFiles(null, { busy: false, batchRunning: false })).toEqual({
      action: "ignore"
    });
  });

  it("blocks drops while single-image operation or batch job is active", () => {
    const file = makeFile("a.png", "image/png");
    const busyResult = routeDroppedFiles([file], { busy: true, batchRunning: false });
    expect(busyResult.action).toBe("blocked");

    const batchResult = routeDroppedFiles([file, makeFile("b.png", "image/png")], {
      busy: false,
      batchRunning: true
    });
    expect(batchResult.action).toBe("blocked");
  });

  it("routes a single file (image or .kroma) to open-single", () => {
    const img = makeFile("single.webp", "");
    expect(routeDroppedFiles([img], { busy: false, batchRunning: false })).toEqual({
      action: "open-single",
      file: img
    });

    const archive = makeFile("project.kroma", "");
    expect(routeDroppedFiles([archive], { busy: false, batchRunning: false })).toEqual({
      action: "open-single",
      file: archive
    });
  });

  it("routes mixed HEIC, RAW, TIFF, SVG, PNG, and JPG drops into batch without rejecting valid files", () => {
    const a = makeFile("a.png", "image/png");
    const b = makeFile("b.jpg", "");
    const c = makeFile("scan.tiff", "image/tiff");
    const d = makeFile("logo.svg", "image/svg+xml");
    const e = makeFile("shot.arw", "");
    const f = makeFile("IMG_4821.HEIC", "image/heic");
    const g = makeFile("burst.heif", "");
    expect(routeDroppedFiles([a, b, c, d, e, f, g], { busy: false, batchRunning: false })).toEqual({
      action: "open-batch",
      files: [a, b, c, d, e, f, g],
      skippedCount: 0
    });
  });

  it("queues valid images and tracks skippedCount on mixed multi-file drops", () => {
    const a = makeFile("a.png", "image/png");
    const b = makeFile("b.webp", "");
    const txt = makeFile("readme.txt", "text/plain");
    expect(routeDroppedFiles([a, txt, b], { busy: false, batchRunning: false })).toEqual({
      action: "open-batch",
      files: [a, b],
      skippedCount: 1
    });
  });

  it("returns unsupported when a multi-file drop contains no valid images", () => {
    const result = routeDroppedFiles(
      [makeFile("notes.txt", "text/plain"), makeFile("data.json", "application/json")],
      { busy: false, batchRunning: false }
    );
    expect(result.action).toBe("unsupported");
  });
});

describe("getUnsupportedFormatGuidance", () => {
  it("returns format-specific conversion guidance for still-unsupported PSD files", () => {
    const cases: Array<[File, RegExp]> = [
      [makeFile("mockup.psd", "image/vnd.adobe.photoshop"), /PSD.*PNG, JPG, or WebP/i],
      [makeFile("poster.psd", ""), /PSD.*PNG, JPG, or WebP/i]
    ];

    for (const [file, pattern] of cases) {
      expect(getUnsupportedFormatGuidance(file)).toMatch(pattern);
    }
  });

  it("returns null for supported formats (including HEIC, HEIF, RAW, TIFF, SVG) and unrelated files", () => {
    expect(getUnsupportedFormatGuidance(makeFile("photo.png", "image/png"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.jpg", "image/jpeg"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.webp", "image/webp"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("IMG_1234.HEIC", ""))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.bin", "image/heic"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("burst.heif", "image/heif"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("scan.tiff", "image/tiff"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("logo.svg", "image/svg+xml"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("shot.ARW", ""))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("shot.dng", "image/x-adobe-dng"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("notes.txt", "text/plain"))).toBeNull();
  });
});

describe("computeFitDimensions", () => {
  it("returns dimensions unchanged when already within the pixel limit", () => {
    expect(computeFitDimensions(4000, 3000, MAX_SOURCE_PIXELS)).toEqual({
      width: 4000,
      height: 3000
    });
    expect(computeFitDimensions(8000, 8000, MAX_SOURCE_PIXELS)).toEqual({
      width: 8000,
      height: 8000
    });
  });

  it("scales oversized dimensions proportionally while staying within MAX_SOURCE_PIXELS", () => {
    const landscape = computeFitDimensions(12000, 8000, MAX_SOURCE_PIXELS);
    expect(landscape.width * landscape.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(landscape.width / landscape.height).toBeCloseTo(12000 / 8000, 2);

    const portrait = computeFitDimensions(9000, 12000, MAX_SOURCE_PIXELS);
    expect(portrait.width * portrait.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(portrait.width / portrait.height).toBeCloseTo(9000 / 12000, 2);
  });

  it("clamps extreme aspect ratios without exceeding maxPixels", () => {
    const strip = computeFitDimensions(100_000_000, 1, MAX_SOURCE_PIXELS);
    expect(strip.width * strip.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
    expect(strip.width).toBeGreaterThanOrEqual(1);
    expect(strip.height).toBeGreaterThanOrEqual(1);
  });
});

import { describe, expect, it } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  computeFitDimensions,
  getUnsupportedFormatGuidance,
  isSupportedImageFile,
  resolveImageFormatLabel,
  resolveImageMimeType,
  routeDroppedFiles
} from "./fileImport";

function makeFile(name: string, type = ""): File {
  return new File([new Uint8Array([1, 2, 3])], name, { type });
}

describe("image file detection and MIME fallback", () => {
  it("accepts image MIME types and extension-matched images with empty MIME types", () => {
    expect(isSupportedImageFile(makeFile("photo.png", "image/png"))).toBe(true);
    expect(isSupportedImageFile(makeFile("photo.png", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("PHOTO.JPG", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("scan.jpeg", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("hero.webp", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("bitmap.bmp", ""))).toBe(true);
    expect(isSupportedImageFile(makeFile("notes.txt", ""))).toBe(false);
    expect(isSupportedImageFile(makeFile("archive.kroma", ""))).toBe(false);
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

    expect(resolveImageMimeType(makeFile("custom.bin", "image/avif; charset=binary"))).toBe("image/avif");
    expect(resolveImageFormatLabel(makeFile("custom.bin", "image/avif"))).toBe("AVIF");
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

  it("routes two or more images to open-batch with skippedCount 0", () => {
    const a = makeFile("a.png", "image/png");
    const b = makeFile("b.jpg", "");
    expect(routeDroppedFiles([a, b], { busy: false, batchRunning: false })).toEqual({
      action: "open-batch",
      files: [a, b],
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
  it("returns format-specific conversion guidance for HEIC, HEIF, TIFF, PSD, and RAW files", () => {
    const cases: Array<[File, RegExp]> = [
      [makeFile("IMG_1234.HEIC", ""), /HEIC.*PNG, JPG, or WebP/i],
      [makeFile("photo.bin", "image/heic"), /HEIC.*PNG, JPG, or WebP/i],
      [makeFile("burst.heif", "image/heif"), /HEIF.*PNG, JPG, or WebP/i],
      [makeFile("scan.tiff", "image/tiff"), /TIFF.*PNG, JPG, or WebP/i],
      [makeFile("scan.tif", ""), /TIFF.*PNG, JPG, or WebP/i],
      [makeFile("mockup.psd", "image/vnd.adobe.photoshop"), /PSD.*PNG, JPG, or WebP/i],
      [makeFile("poster.psd", ""), /PSD.*PNG, JPG, or WebP/i],
      [makeFile("shot.CR2", ""), /CR2.*PNG, JPG, or WebP/i],
      [makeFile("shot.NEF", ""), /NEF.*PNG, JPG, or WebP/i],
      [makeFile("shot.ARW", ""), /ARW.*PNG, JPG, or WebP/i],
      [makeFile("shot.dng", "image/x-adobe-dng"), /DNG.*PNG, JPG, or WebP/i],
      [makeFile("camera.bin", "image/x-nikon-nef"), /Camera RAW.*PNG, JPG, or WebP/i]
    ];

    for (const [file, pattern] of cases) {
      expect(getUnsupportedFormatGuidance(file)).toMatch(pattern);
    }
  });

  it("returns null for supported web formats and unrelated files", () => {
    expect(getUnsupportedFormatGuidance(makeFile("photo.png", "image/png"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.jpg", "image/jpeg"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.webp", "image/webp"))).toBeNull();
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

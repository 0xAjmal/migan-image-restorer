import { describe, expect, it } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  classifyImageFile,
  computeFitDimensions,
  extractDroppedFiles,
  getCameraRawLabel,
  getUnsupportedFormatGuidance,
  isHiddenOsMetadataFile,
  isNativeRasterFile,
  isSupportedImageFile,
  resolveImageFormatLabel,
  resolveImageMimeType,
  routeDroppedFiles,
  SUPPORTED_RASTER_IMAGE_ACCEPT,
  type DataTransferLike,
  type FileSystemDirectoryEntryLike,
  type FileSystemEntryLike,
  type FileSystemFileEntryLike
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
  });

  it("includes TIFF, SVG, and Camera RAW extensions in SUPPORTED_RASTER_IMAGE_ACCEPT", () => {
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

  it("routes mixed RAW, TIFF, SVG, PNG, and JPG drops into batch without rejecting valid files", () => {
    const a = makeFile("a.png", "image/png");
    const b = makeFile("b.jpg", "");
    const c = makeFile("scan.tiff", "image/tiff");
    const d = makeFile("logo.svg", "image/svg+xml");
    const e = makeFile("shot.arw", "");
    expect(routeDroppedFiles([a, b, c, d, e], { busy: false, batchRunning: false })).toEqual({
      action: "open-batch",
      files: [a, b, c, d, e],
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

  it("rejects hidden OS metadata files (including macOS AppleDouble ._*.jpg)", () => {
    expect(isHiddenOsMetadataFile(".DS_Store")).toBe(true);
    expect(isHiddenOsMetadataFile("Thumbs.db")).toBe(true);
    expect(isHiddenOsMetadataFile("desktop.ini")).toBe(true);
    expect(isHiddenOsMetadataFile("._IMG_001.jpg")).toBe(true);
    expect(isHiddenOsMetadataFile("shoot/._DSC001.ARW")).toBe(true);
    expect(isHiddenOsMetadataFile("IMG_001.jpg")).toBe(false);

    expect(isSupportedImageFile(makeFile(".DS_Store", ""))).toBe(false);
    expect(isSupportedImageFile(makeFile("Thumbs.db", ""))).toBe(false);
    expect(isSupportedImageFile(makeFile("._photo.jpg", "image/jpeg"))).toBe(false);
    expect(classifyImageFile(makeFile("._logo.png", "image/png"))).toBeNull();
  });

  it("routes dropped folders directly to batch and reports empty/non-image folders as unsupported", () => {
    const imgA = makeFile("front.jpg", "image/jpeg");
    const imgB = makeFile("side.png", "image/png");
    const sidecar = makeFile("front.xmp", "");
    const dsStore = makeFile(".DS_Store", "");

    expect(
      routeDroppedFiles([imgA, sidecar, dsStore, imgB], {
        busy: false,
        batchRunning: false,
        fromDirectory: true
      })
    ).toEqual({
      action: "open-batch",
      files: [imgA, imgB],
      skippedCount: 2
    });

    // Empty dropped folder produces an actionable error rather than being ignored
    const emptyFolder = routeDroppedFiles([], {
      busy: false,
      batchRunning: false,
      fromDirectory: true
    });
    expect(emptyFolder.action).toBe("unsupported");
    if (emptyFolder.action === "unsupported") {
      expect(emptyFolder.message).toMatch(/no supported images were found in the dropped folder/i);
    }

    // Folder containing only non-image or OS metadata files produces unsupported error
    const nonImageFolder = routeDroppedFiles([dsStore, sidecar], {
      busy: false,
      batchRunning: false,
      fromDirectory: true
    });
    expect(nonImageFolder.action).toBe("unsupported");
    if (nonImageFolder.action === "unsupported") {
      expect(nonImageFolder.message).toMatch(/no supported images were found in the dropped folder/i);
    }

    // Folder drop is blocked while batch job or Studio operation is running
    const blockedFolder = routeDroppedFiles([], {
      busy: false,
      batchRunning: true,
      fromDirectory: true
    });
    expect(blockedFolder.action).toBe("blocked");
  });
});

function makeFileEntry(file: File): FileSystemFileEntryLike {
  return {
    isFile: true,
    isDirectory: false,
    name: file.name,
    file(success) {
      success(file);
    }
  };
}

function makeDirEntry(
  name: string,
  children: FileSystemEntryLike[],
  pageSize = 100
): FileSystemDirectoryEntryLike {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader() {
      let offset = 0;
      return {
        readEntries(success) {
          if (offset >= children.length) {
            success([]);
            return;
          }
          const slice = children.slice(offset, offset + pageSize);
          offset += slice.length;
          success(slice);
        }
      };
    }
  };
}

describe("extractDroppedFiles", () => {
  it("recursively traverses nested directories and preserves sidecar/metadata files for skipping", async () => {
    const rootImg = makeFile("hero.png", "image/png");
    const nestedImg = makeFile("angle-1.jpg", "image/jpeg");
    const deepRaw = makeFile("DSC0001.ARW", "");
    const dsStore = makeFile(".DS_Store", "");
    const xmp = makeFile("angle-1.xmp", "");

    const shootDir = makeDirEntry("shoot", [
      makeFileEntry(rootImg),
      makeFileEntry(dsStore),
      makeDirEntry("angles", [
        makeFileEntry(nestedImg),
        makeFileEntry(xmp),
        makeDirEntry("raw", [makeFileEntry(deepRaw)])
      ]),
      makeDirEntry("__MACOSX", [makeFileEntry(makeFile("._hero.png", "image/png"))])
    ]);

    const dt: DataTransferLike = {
      items: [{ kind: "file", webkitGetAsEntry: () => shootDir }],
      files: [makeFile("shoot", "")]
    };

    const result = await extractDroppedFiles(dt);
    expect(result.fromDirectory).toBe(true);
    expect(result.truncated).toBe(false);
    expect(result.files.map(f => f.name)).toEqual([
      "hero.png",
      ".DS_Store",
      "angle-1.jpg",
      "angle-1.xmp",
      "DSC0001.ARW"
    ]);
  });

  it("reads all entries when a directory has more than 100 files across multiple readEntries pages", async () => {
    const entries: FileSystemEntryLike[] = [];
    for (let i = 1; i <= 135; i += 1) {
      entries.push(makeFileEntry(makeFile(`img-${i}.jpg`, "image/jpeg")));
    }

    const largeDir = makeDirEntry("large-shoot", entries, 100);
    const result = await extractDroppedFiles({
      items: [{ kind: "file", webkitGetAsEntry: () => largeDir }],
      files: []
    });

    expect(result.fromDirectory).toBe(true);
    expect(result.truncated).toBe(false);
    expect(result.files).toHaveLength(135);
    expect(result.files[0].name).toBe("img-1.jpg");
    expect(result.files[134].name).toBe("img-135.jpg");
  });

  it("returns fromDirectory=true and empty files array when an empty folder is dropped", async () => {
    const emptyDir = makeDirEntry("empty-folder", []);
    const result = await extractDroppedFiles({
      items: [{ kind: "file", webkitGetAsEntry: () => emptyDir }],
      files: []
    });
    expect(result).toEqual({
      files: [],
      fromDirectory: true,
      truncated: false
    });
  });

  it("enforces maxDepth and maxFiles caps without hanging", async () => {
    const deepFile = makeFile("too-deep.png", "image/png");
    const shallowFile = makeFile("ok.png", "image/png");
    const tree = makeDirEntry("lvl0", [
      makeFileEntry(shallowFile),
      makeDirEntry("lvl1", [
        makeDirEntry("lvl2", [makeFileEntry(deepFile)])
      ])
    ]);

    const depthCapped = await extractDroppedFiles(
      { items: [{ kind: "file", webkitGetAsEntry: () => tree }] },
      { maxDepth: 2 }
    );
    expect(depthCapped.truncated).toBe(true);
    expect(depthCapped.files.map(f => f.name)).toEqual(["ok.png"]);

    const manyEntries = Array.from({ length: 10 }, (_, idx) =>
      makeFileEntry(makeFile(`photo-${idx}.png`, "image/png"))
    );
    const fileCapped = await extractDroppedFiles(
      { items: [{ kind: "file", webkitGetAsEntry: () => makeDirEntry("bulk", manyEntries) }] },
      { maxFiles: 4 }
    );
    expect(fileCapped.truncated).toBe(true);
    expect(fileCapped.files).toHaveLength(4);
  });

  it("falls back to dataTransfer.files when items or webkitGetAsEntry is unavailable", async () => {
    const a = makeFile("a.png", "image/png");
    const b = makeFile("b.webp", "image/webp");

    const noItems = await extractDroppedFiles({ files: [a, b] });
    expect(noItems).toEqual({
      files: [a, b],
      fromDirectory: false,
      truncated: false
    });

    const noWebkitGetAsEntry = await extractDroppedFiles({
      items: [{ kind: "file" }],
      files: [a]
    });
    expect(noWebkitGetAsEntry).toEqual({
      files: [a],
      fromDirectory: false,
      truncated: false
    });
  });

  it("snapshots dataTransfer.items synchronously before the drop event clears DataTransfer", async () => {
    const img = makeFile("sync-snapshot.png", "image/png");
    const dir = makeDirEntry("shoot", [makeFileEntry(img)]);
    const mutableItems = [{ kind: "file", webkitGetAsEntry: () => dir }];
    const dt: DataTransferLike = { items: mutableItems, files: [] };

    const promise = extractDroppedFiles(dt);
    // Simulate browser clearing DataTransfer immediately after the drop handler returns
    mutableItems.length = 0;

    const result = await promise;
    expect(result.fromDirectory).toBe(true);
    expect(result.files.map(f => f.name)).toEqual(["sync-snapshot.png"]);
  });
});

describe("getUnsupportedFormatGuidance", () => {
  it("returns format-specific conversion guidance for still-unsupported HEIC, HEIF, and PSD files", () => {
    const cases: Array<[File, RegExp]> = [
      [makeFile("IMG_1234.HEIC", ""), /HEIC.*PNG, JPG, or WebP/i],
      [makeFile("photo.bin", "image/heic"), /HEIC.*PNG, JPG, or WebP/i],
      [makeFile("burst.heif", "image/heif"), /HEIF.*PNG, JPG, or WebP/i],
      [makeFile("mockup.psd", "image/vnd.adobe.photoshop"), /PSD.*PNG, JPG, or WebP/i],
      [makeFile("poster.psd", ""), /PSD.*PNG, JPG, or WebP/i]
    ];

    for (const [file, pattern] of cases) {
      expect(getUnsupportedFormatGuidance(file)).toMatch(pattern);
    }
  });

  it("returns null for supported formats (including RAW, TIFF, SVG) and unrelated files", () => {
    expect(getUnsupportedFormatGuidance(makeFile("photo.png", "image/png"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.jpg", "image/jpeg"))).toBeNull();
    expect(getUnsupportedFormatGuidance(makeFile("photo.webp", "image/webp"))).toBeNull();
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

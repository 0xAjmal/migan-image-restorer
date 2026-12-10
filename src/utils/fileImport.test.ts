import { describe, expect, it } from "vitest";
import {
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

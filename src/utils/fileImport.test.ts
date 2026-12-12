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

  it("rejects image/svg+xml and other non-raster MIME types even with raster filenames", () => {
    const svgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#000"/></svg>';
    const svgFile = new File([svgMarkup], "sample.svg", { type: "image/svg+xml" });
    const spoofedPngSvg = new File([svgMarkup], "sample.png", { type: "image/svg+xml" });
    const parameterizedSvg = new File([svgMarkup], "sample.png", {
      type: "IMAGE/SVG+XML; charset=utf-8"
    });
    const emptyTypeSvg = new File([svgMarkup], "sample.svg", { type: "" });
    const tiffFile = makeFile("scan.tiff", "image/tiff");
    const icoFile = makeFile("favicon.ico", "image/x-icon");

    expect(isSupportedImageFile(svgFile)).toBe(false);
    expect(isSupportedImageFile(spoofedPngSvg)).toBe(false);
    expect(isSupportedImageFile(parameterizedSvg)).toBe(false);
    expect(isSupportedImageFile(emptyTypeSvg)).toBe(false);
    expect(isSupportedImageFile(tiffFile)).toBe(false);
    expect(isSupportedImageFile(icoFile)).toBe(false);

    expect(resolveImageMimeType(svgFile)).not.toBe("image/svg+xml");
    expect(resolveImageMimeType(spoofedPngSvg)).not.toBe("image/svg+xml");
    expect(resolveImageMimeType(parameterizedSvg)).not.toBe("image/svg+xml");
    expect(resolveImageMimeType(emptyTypeSvg)).not.toBe("image/svg+xml");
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

  it("rejects image/svg+xml files in multi-file drops even with .png filenames", () => {
    const svgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#000"/></svg>';
    const svg1 = new File([svgMarkup], "sample.svg", { type: "image/svg+xml" });
    const svg2 = new File([svgMarkup], "sample-2.svg", { type: "image/svg+xml" });
    const spoofedPng = new File([svgMarkup], "spoofed.png", { type: "image/svg+xml" });

    expect(routeDroppedFiles([svg1, svg2], { busy: false, batchRunning: false }).action).toBe(
      "unsupported"
    );
    expect(routeDroppedFiles([svg1, spoofedPng], { busy: false, batchRunning: false }).action).toBe(
      "unsupported"
    );

    const validPng = makeFile("valid.png", "image/png");
    expect(
      routeDroppedFiles([svg1, validPng, spoofedPng], { busy: false, batchRunning: false })
    ).toEqual({
      action: "open-batch",
      files: [validPng],
      skippedCount: 2
    });
  });
});

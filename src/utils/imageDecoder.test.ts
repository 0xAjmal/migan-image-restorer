import UTIF from "utif2";
import { describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import { buildLibRawSettings, DEFAULT_RAW_DEVELOP_OPTIONS } from "../worker/rawDecoderClient";
import { decodeTiffBuffer, inspectTiffBuffer } from "../worker/tiffDecoderClient";
import {
  decodeImageFile,
  getBatchDefaultImportOptions,
  inspectImageForImport,
  resolveSvgTargetDimensions
} from "./imageDecoder";
import { MAX_SVG_INPUT_BYTES } from "./svgSanitizer";

describe("imageDecoder options and routing", () => {
  it("maps RAW develop options to LibRaw settings accurately", () => {
    const cameraDefaults = buildLibRawSettings(DEFAULT_RAW_DEVELOP_OPTIONS);
    expect(cameraDefaults.useCameraWb).toBe(true);
    expect(cameraDefaults.useAutoWb).toBe(false);
    expect(cameraDefaults.expCorrec).toBe(false);
    expect(cameraDefaults.outputColor).toBe(1);
    expect(cameraDefaults.halfSize).toBe(false);

    const custom = buildLibRawSettings({
      whiteBalance: "auto",
      exposureEv: 1.0,
      colorSpace: "adobe-rgb",
      halfSize: true
    });
    expect(custom.useCameraWb).toBe(false);
    expect(custom.useAutoWb).toBe(true);
    expect(custom.expCorrec).toBe(true);
    expect(custom.expShift).toBeCloseTo(2.0, 5);
    expect(custom.outputColor).toBe(2);
    expect(custom.halfSize).toBe(true);

    const p3 = buildLibRawSettings({
      whiteBalance: "daylight",
      exposureEv: -1.0,
      colorSpace: "display-p3",
      halfSize: false
    });
    expect(p3.useCameraWb).toBe(false);
    expect(p3.useAutoWb).toBe(false);
    expect(p3.expShift).toBeCloseTo(0.5, 5);
    expect(p3.outputColor).toBe(7);
  });

  it("computes SVG target dimensions from scale presets and clamps to MAX_SOURCE_PIXELS", () => {
    expect(resolveSvgTargetDimensions(400, 300, { scale: 2 })).toEqual({
      width: 800,
      height: 600
    });
    expect(resolveSvgTargetDimensions(400, 300, { width: 1200 })).toEqual({
      width: 1200,
      height: 900
    });

    const clamped = resolveSvgTargetDimensions(10000, 10000, { scale: 2 }, MAX_SOURCE_PIXELS);
    expect(clamped.width * clamped.height).toBeLessThanOrEqual(MAX_SOURCE_PIXELS);
  });

  it("returns automatic batch defaults for RAW, TIFF, and SVG", () => {
    expect(getBatchDefaultImportOptions("raw")).toEqual({
      raw: {
        whiteBalance: "camera",
        exposureEv: 0,
        colorSpace: "srgb",
        halfSize: false
      }
    });
    expect(getBatchDefaultImportOptions("tiff")).toEqual({ tiff: { pageIndex: 0 } });
    expect(getBatchDefaultImportOptions("svg")).toEqual({
      svg: { scale: 2, background: "transparent" }
    });
  });

  it("honors pre-aborted AbortSignal across decodeImageFile and TIFF client", async () => {
    const controller = new AbortController();
    controller.abort();

    const pngFile = new File([new Uint8Array([1, 2, 3])], "test.png", { type: "image/png" });
    await expect(decodeImageFile(pngFile, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError"
    });

    const svgFile = new File(['<svg width="10" height="10"></svg>'], "icon.svg", {
      type: "image/svg+xml"
    });
    await expect(decodeImageFile(svgFile, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError"
    });

    const tiffBuf = UTIF.encodeImage(new Uint8Array(4 * 4 * 4).fill(255), 4, 4);
    await expect(inspectTiffBuffer(tiffBuf, controller.signal)).rejects.toMatchObject({
      name: "AbortError"
    });
    await expect(
      decodeTiffBuffer(tiffBuf, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("encodes and decodes TIFF pixel data cleanly via utif2", () => {
    const rgba = new Uint8Array([
      255, 0, 0, 255,
      0, 255, 0, 255,
      0, 0, 255, 255,
      255, 255, 0, 255
    ]);
    const tiffBuffer = UTIF.encodeImage(rgba, 2, 2);
    const ifds = UTIF.decode(tiffBuffer);
    expect(ifds.length).toBe(1);
    UTIF.decodeImage(tiffBuffer, ifds[0]);
    const decoded = UTIF.toRGBA8(ifds[0]);
    expect(ifds[0].width).toBe(2);
    expect(ifds[0].height).toBe(2);
    expect(Array.from(decoded)).toEqual(Array.from(rgba));
  });

  it("rejects oversized SVG files in decodeImageFile and inspectImageForImport before reading text", async () => {
    const oversizedSvg = new File([new Uint8Array(MAX_SVG_INPUT_BYTES + 1)], "huge.svg", {
      type: "image/svg+xml"
    });
    const textSpy = vi.spyOn(oversizedSvg, "text");

    await expect(decodeImageFile(oversizedSvg)).rejects.toThrow(/maximum allowed size/i);
    await expect(inspectImageForImport(oversizedSvg)).rejects.toThrow(/maximum allowed size/i);
    expect(textSpy).not.toHaveBeenCalled();
  });
});

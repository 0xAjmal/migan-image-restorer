import UTIF from "utif2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import { decodeHeicBuffer, inspectHeicBuffer } from "../worker/heicDecoderClient";
import { parseHeifContainerMetadata } from "../worker/heicDecoderWorker";
import { buildLibRawSettings, DEFAULT_RAW_DEVELOP_OPTIONS } from "../worker/rawDecoderClient";
import { decodeTiffBuffer, inspectTiffBuffer } from "../worker/tiffDecoderClient";
import {
  canDecodeHeicNatively,
  decodeImageFile,
  getBatchDefaultImportOptions,
  resolveSvgTargetDimensions
} from "./imageDecoder";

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

  it("returns automatic batch defaults for RAW, TIFF, HEIC, and SVG", () => {
    expect(getBatchDefaultImportOptions("raw")).toEqual({
      raw: {
        whiteBalance: "camera",
        exposureEv: 0,
        colorSpace: "srgb",
        halfSize: false
      }
    });
    expect(getBatchDefaultImportOptions("tiff")).toEqual({ tiff: { pageIndex: 0 } });
    expect(getBatchDefaultImportOptions("heic")).toEqual({
      heic: { imageIndex: 0, hdrToneMap: "auto-sdr" }
    });
    expect(getBatchDefaultImportOptions("svg")).toEqual({
      svg: { scale: 2, background: "transparent" }
    });
  });

  it("honors pre-aborted AbortSignal across decodeImageFile, HEIC client, and TIFF client", async () => {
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

    const heicFile = new File([new Uint8Array([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70])], "IMG_4821.HEIC", {
      type: "image/heic"
    });
    await expect(decodeImageFile(heicFile, { signal: controller.signal })).rejects.toMatchObject({
      name: "AbortError"
    });
    const heicBuf = new Uint8Array([0, 0, 0, 12, 0x66, 0x74, 0x79, 0x70]).buffer;
    await expect(inspectHeicBuffer(heicBuf, controller.signal)).rejects.toMatchObject({
      name: "AbortError"
    });
    await expect(
      decodeHeicBuffer(heicBuf, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });

    const tiffBuf = UTIF.encodeImage(new Uint8Array(4 * 4 * 4).fill(255), 4, 4);
    await expect(inspectTiffBuffer(tiffBuf, controller.signal)).rejects.toMatchObject({
      name: "AbortError"
    });
    await expect(
      decodeTiffBuffer(tiffBuf, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("terminates the HEIC worker cleanly when aborted mid-decode", async () => {
    const terminateSpy = vi.fn();
    const postMessageSpy = vi.fn();

    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((err: ErrorEvent) => void) | null = null;
      postMessage = postMessageSpy;
      terminate = terminateSpy;
    }

    vi.stubGlobal("Worker", MockWorker);
    try {
      const controller = new AbortController();
      const heicBuf = new Uint8Array(16).buffer;
      const promise = decodeHeicBuffer(heicBuf, { signal: controller.signal });
      expect(postMessageSpy).toHaveBeenCalledTimes(1);
      controller.abort();
      await expect(promise).rejects.toMatchObject({ name: "AbortError" });
      expect(terminateSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("parses HEIF ISOBMFF bit depth and Display P3 / HDR color signaling", () => {
    // Build minimal meta -> iprp -> ipco -> [pixi (10-bit), colr (nclx Display P3 + HLG)]
    const makeBox = (type: string, body: Uint8Array): Uint8Array => {
      const out = new Uint8Array(8 + body.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, out.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(body, 8);
      return out;
    };

    const pixiBody = new Uint8Array([0, 0, 0, 0, 3, 10, 10, 10]);
    const colrBody = new Uint8Array([
      "n".charCodeAt(0),
      "c".charCodeAt(0),
      "l".charCodeAt(0),
      "x".charCodeAt(0),
      0,
      12, // primaries: Display P3
      0,
      18, // transfer: HLG (HDR)
      0,
      1, // matrix
      0x80 // full range
    ]);
    const pixiBox = makeBox("pixi", pixiBody);
    const colrBox = makeBox("colr", colrBody);
    const ipcoBody = new Uint8Array(pixiBox.length + colrBox.length);
    ipcoBody.set(pixiBox, 0);
    ipcoBody.set(colrBox, pixiBox.length);
    const ipcoBox = makeBox("ipco", ipcoBody);
    const iprpBox = makeBox("iprp", ipcoBox);
    const metaBody = new Uint8Array(4 + iprpBox.length);
    metaBody.set(iprpBox, 4); // 4-byte FullBox header
    const metaBox = makeBox("meta", metaBody);

    const parsed = parseHeifContainerMetadata(metaBox);
    expect(parsed.bitDepth).toBe(10);
    expect(parsed.colorSpace).toBe("display-p3");
    expect(parsed.colorSpaceLabel).toBe("Display P3");
    expect(parsed.isHdr).toBe(true);
  });

  it("probes native ImageDecoder support cleanly when available or unavailable", async () => {
    vi.stubGlobal("ImageDecoder", undefined);
    expect(await canDecodeHeicNatively("image/heic")).toBe(false);

    class MockImageDecoder {
      static isTypeSupported = vi.fn().mockResolvedValue(true);
    }
    vi.stubGlobal("ImageDecoder", MockImageDecoder);
    expect(await canDecodeHeicNatively("image/heic")).toBe(true);
    expect(MockImageDecoder.isTypeSupported).toHaveBeenCalledWith("image/heic");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
});

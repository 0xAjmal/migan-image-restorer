import { deflateSync } from "node:zlib";
import UTIF from "utif2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  buildLibRawSettings,
  DEFAULT_RAW_DEVELOP_OPTIONS,
  MAX_RAW_SENSOR_PIXELS,
  RawOversizedError
} from "../worker/rawDecoderClient";
import { decodeTiffBuffer, inspectTiffBuffer } from "../worker/tiffDecoderClient";
import type { TiffWorkerRequest, TiffWorkerResponse } from "../worker/tiffDecoderWorker";
import { inspectFileForQueue } from "./batchRunner";
import { decodeBlobToCanvas } from "./comparisonExport";
import {
  decodeImageFile,
  getBatchDefaultImportOptions,
  inspectImageForImport,
  OversizedImageError,
  renderImagePreviewUrl,
  resolveSvgTargetDimensions
} from "./imageDecoder";
import { MAX_SVG_INPUT_BYTES } from "./svgSanitizer";

/**
 * Builds a valid Deflate-compressed 8-bit grayscale TIFF of arbitrary dimensions
 * by reusing a single compressed strip across rows.
 */
function buildCompressedTiffBuffer(width: number, height: number): ArrayBuffer {
  const rowsPerStrip = Math.min(height, 256);
  const stripCount = Math.ceil(height / rowsPerStrip);
  const stripBytes = deflateSync(new Uint8Array(width * rowsPerStrip));

  const headerSize = 8;
  const ifdEntries = 9;
  const ifdSize = 2 + ifdEntries * 12 + 4;
  const ifdOffset = headerSize;
  const stripOffsetsOffset = ifdOffset + ifdSize;
  const stripByteCountsOffset = stripOffsetsOffset + stripCount * 4;
  const dataOffset = stripByteCountsOffset + stripCount * 4;
  const totalSize = dataOffset + stripBytes.byteLength;

  const buf = new ArrayBuffer(totalSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);

  // Little-endian TIFF header ("II", 42, IFD offset)
  bytes[0] = 0x49;
  bytes[1] = 0x49;
  view.setUint16(2, 42, true);
  view.setUint32(4, ifdOffset, true);

  let pos = ifdOffset;
  view.setUint16(pos, ifdEntries, true);
  pos += 2;

  const writeTag = (tag: number, type: number, count: number, valueOrOffset: number) => {
    view.setUint16(pos, tag, true);
    view.setUint16(pos + 2, type, true);
    view.setUint32(pos + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(pos + 8, valueOrOffset, true);
    } else {
      view.setUint32(pos + 8, valueOrOffset, true);
    }
    pos += 12;
  };

  // Tags must be sorted in ascending tag ID order
  writeTag(256, 4, 1, width); // ImageWidth
  writeTag(257, 4, 1, height); // ImageLength
  writeTag(258, 3, 1, 8); // BitsPerSample
  writeTag(259, 3, 1, 8); // Compression = Deflate
  writeTag(262, 3, 1, 1); // PhotometricInterpretation = BlackIsZero
  writeTag(273, 4, stripCount, stripCount === 1 ? dataOffset : stripOffsetsOffset); // StripOffsets
  writeTag(277, 3, 1, 1); // SamplesPerPixel
  writeTag(278, 4, 1, rowsPerStrip); // RowsPerStrip
  writeTag(279, 4, stripCount, stripCount === 1 ? stripBytes.byteLength : stripByteCountsOffset); // StripByteCounts
  view.setUint32(pos, 0, true); // Next IFD offset = 0

  for (let i = 0; i < stripCount; i++) {
    view.setUint32(stripOffsetsOffset + i * 4, dataOffset, true);
    view.setUint32(stripByteCountsOffset + i * 4, stripBytes.byteLength, true);
  }
  bytes.set(stripBytes, dataOffset);

  return buf;
}

async function loadTiffWorkerHandler(): Promise<{
  dispatch: (req: TiffWorkerRequest) => TiffWorkerResponse[];
  cleanup: () => void;
}> {
  const posted: TiffWorkerResponse[] = [];
  const originalSelf = globalThis.self;
  const fakeSelf = {
    onmessage: null as ((event: MessageEvent<TiffWorkerRequest>) => void) | null,
    postMessage: (msg: TiffWorkerResponse) => {
      posted.push(msg);
    }
  };

  Object.defineProperty(globalThis, "self", {
    value: fakeSelf,
    configurable: true,
    writable: true
  });

  vi.resetModules();
  await import("../worker/tiffDecoderWorker");
  const handler = fakeSelf.onmessage;
  if (!handler) {
    throw new Error("tiffDecoderWorker did not register onmessage handler");
  }

  return {
    dispatch(req: TiffWorkerRequest): TiffWorkerResponse[] {
      posted.length = 0;
      handler({ data: req } as MessageEvent<TiffWorkerRequest>);
      return [...posted];
    },
    cleanup() {
      Object.defineProperty(globalThis, "self", {
        value: originalSelf,
        configurable: true,
        writable: true
      });
    }
  };
}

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

describe("TIFF and RAW default pixel limit enforcement", () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("libraw-wasm");
    vi.doUnmock("../worker/rawDecoderClient");
    Object.defineProperty(globalThis, "Worker", {
      value: originalWorker,
      configurable: true,
      writable: true
    });
  });

  it("rejects an 8001x8001 TIFF in tiffDecoderWorker when maxPixels is omitted before UTIF.decodeImage", async () => {
    const tiffBuffer = buildCompressedTiffBuffer(8001, 8001);
    const decodeImageSpy = vi.spyOn(UTIF, "decodeImage");
    const toRgbaSpy = vi.spyOn(UTIF, "toRGBA8");

    const worker = await loadTiffWorkerHandler();
    try {
      const responses = worker.dispatch({
        id: 2,
        type: "decode",
        buffer: tiffBuffer.slice(0),
        pageIndex: 0,
        maxDim: 960
      });

      expect(responses).toHaveLength(1);
      expect(responses[0]).toMatchObject({
        id: 2,
        type: "oversized",
        sourceWidth: 8001,
        sourceHeight: 8001,
        pageCount: 1,
        bitsPerSample: 8
      });
      expect(decodeImageSpy).not.toHaveBeenCalled();
      expect(toRgbaSpy).not.toHaveBeenCalled();
    } finally {
      worker.cleanup();
    }
  });

  it("still decodes a normal TIFF within MAX_SOURCE_PIXELS when maxPixels is omitted", async () => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(180);
    const tiffBuffer = UTIF.encodeImage(rgba, 4, 4);

    const worker = await loadTiffWorkerHandler();
    try {
      const responses = worker.dispatch({
        id: 3,
        type: "decode",
        buffer: tiffBuffer.slice(0),
        pageIndex: 0
      });

      expect(responses).toHaveLength(1);
      expect(responses[0]).toMatchObject({
        id: 3,
        type: "decoded",
        width: 4,
        height: 4,
        sourceWidth: 4,
        sourceHeight: 4,
        pageCount: 1
      });
    } finally {
      worker.cleanup();
    }
  });

  it("rejects an 8001x8001 TIFF with OversizedImageError in renderImagePreviewUrl, inspectFileForQueue, and decodeBlobToCanvas", async () => {
    const tiffBuffer = buildCompressedTiffBuffer(8001, 8001);
    const worker = await loadTiffWorkerHandler();

    class InlineTiffWorker {
      onmessage: ((event: MessageEvent<TiffWorkerResponse>) => void) | null = null;
      onerror: ((err: ErrorEvent) => void) | null = null;
      postMessage(req: TiffWorkerRequest) {
        const responses = worker.dispatch(req);
        for (const resp of responses) {
          this.onmessage?.({ data: resp } as MessageEvent<TiffWorkerResponse>);
        }
      }
      terminate() {}
    }

    Object.defineProperty(globalThis, "Worker", {
      value: InlineTiffWorker,
      configurable: true,
      writable: true
    });

    try {
      const tiffFile = new File([tiffBuffer], "bomb.tif", { type: "image/tiff" });

      await expect(renderImagePreviewUrl(tiffFile, { maxDim: 960 })).rejects.toBeInstanceOf(
        OversizedImageError
      );
      await expect(inspectFileForQueue(tiffFile, 96)).rejects.toBeInstanceOf(OversizedImageError);
      await expect(decodeBlobToCanvas(tiffFile)).rejects.toBeInstanceOf(OversizedImageError);
    } finally {
      worker.cleanup();
    }
  });

  it("preserves maxPixels when decoding RAW with maxDim and defaults omitted maxPixels to MAX_SOURCE_PIXELS", async () => {
    const decodeRawBufferMock = vi.fn(
      async (_buffer: ArrayBuffer, opts?: { maxPixels?: number }) => {
        throw new RawOversizedError(8001, 8001, 14);
      }
    );

    vi.resetModules();
    vi.doMock("../worker/rawDecoderClient", () => ({
      decodeRawBuffer: decodeRawBufferMock,
      RawOversizedError
    }));

    const { decodeImageFile: freshDecodeImageFile, OversizedImageError: FreshOversizedError } =
      await import("./imageDecoder");

    const rawFile = new File([new Uint8Array([0x49, 0x49, 0x2a, 0x00])], "photo.dng", {
      type: "image/x-adobe-dng"
    });

    await expect(
      freshDecodeImageFile(rawFile, { maxDim: 960, maxPixels: 12_000_000 })
    ).rejects.toMatchObject({
      name: FreshOversizedError.name,
      sourceWidth: 8001,
      sourceHeight: 8001,
      maxPixels: 12_000_000
    });
    expect(decodeRawBufferMock).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      expect.objectContaining({ maxPixels: 12_000_000 })
    );

    await expect(freshDecodeImageFile(rawFile, { maxDim: 960 })).rejects.toMatchObject({
      name: FreshOversizedError.name,
      sourceWidth: 8001,
      sourceHeight: 8001,
      maxPixels: MAX_SOURCE_PIXELS
    });
    expect(decodeRawBufferMock).toHaveBeenLastCalledWith(
      expect.any(ArrayBuffer),
      expect.objectContaining({ maxPixels: MAX_SOURCE_PIXELS })
    );
  });

  it("enforces default, half-size, and hard sensor pixel limits in decodeRawBuffer before imageData()", async () => {
    let mockMeta = { width: 8001, height: 8001 };
    const imageDataSpy = vi.fn(async () => ({
      width: 4,
      height: 4,
      colors: 3,
      bits: 8,
      data: new Uint8Array(4 * 4 * 3)
    }));

    class MockLibRaw {
      async open() {}
      async metadata() {
        return mockMeta;
      }
      imageData = imageDataSpy;
      dispose() {}
    }

    vi.resetModules();
    vi.doMock("libraw-wasm", () => ({ default: MockLibRaw }));

    const { decodeRawBuffer: freshDecodeRawBuffer, RawOversizedError: FreshRawOversizedError } =
      await import("../worker/rawDecoderClient");

    // 1. Omitted maxPixels on 8001x8001 RAW must reject before imageData()
    mockMeta = { width: 8001, height: 8001 };
    await expect(freshDecodeRawBuffer(new ArrayBuffer(16))).rejects.toBeInstanceOf(
      FreshRawOversizedError
    );
    expect(imageDataSpy).not.toHaveBeenCalled();

    // 2. halfSize=true on 16002x16002 (effective 8001x8001 > 64 MP) must reject before imageData()
    mockMeta = { width: 16002, height: 16002 };
    await expect(
      freshDecodeRawBuffer(new ArrayBuffer(16), { develop: { halfSize: true } })
    ).rejects.toBeInstanceOf(FreshRawOversizedError);
    expect(imageDataSpy).not.toHaveBeenCalled();

    // 3. Hard sensor cap: 20000x20000 (400 MP > MAX_RAW_SENSOR_PIXELS) rejects even with larger maxPixels & halfSize
    mockMeta = { width: 20000, height: 20000 };
    expect(20000 * 20000).toBeGreaterThan(MAX_RAW_SENSOR_PIXELS);
    await expect(
      freshDecodeRawBuffer(new ArrayBuffer(16), {
        develop: { halfSize: true },
        maxPixels: MAX_SOURCE_PIXELS * 2
      })
    ).rejects.toBeInstanceOf(FreshRawOversizedError);
    expect(imageDataSpy).not.toHaveBeenCalled();

    // 4. Legitimate 100 MP sensor with halfSize=true (5000x5000 = 25 MP <= 64 MP) is allowed
    mockMeta = { width: 10000, height: 10000 };
    const decoded = await freshDecodeRawBuffer(new ArrayBuffer(16), {
      develop: { halfSize: true }
    });
    expect(imageDataSpy).toHaveBeenCalledTimes(1);
    expect(decoded.sourceWidth).toBe(10000);
    expect(decoded.sourceHeight).toBe(10000);
  });
});

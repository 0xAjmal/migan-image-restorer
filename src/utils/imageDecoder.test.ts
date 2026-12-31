import UTIF from "utif2";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  __resetRawWorkerForTests,
  buildLibRawSettings,
  DEFAULT_RAW_DEVELOP_OPTIONS,
  openRawSession
} from "../worker/rawDecoderClient";
import {
  createRawWorkerHandler,
  type RawWorkerRequest,
  type RawWorkerResponse
} from "../worker/rawDecoderWorker";
import {
  __resetTiffWorkerForTests,
  decodeTiffBuffer,
  inspectTiffBuffer,
  openTiffSession
} from "../worker/tiffDecoderClient";
import {
  createTiffWorkerHandler,
  type TiffWorkerRequest,
  type TiffWorkerResponse
} from "../worker/tiffDecoderWorker";
import {
  createImportSession,
  decodeImageFile,
  getBatchDefaultImportOptions,
  resolveSvgTargetDimensions
} from "./imageDecoder";

const mockLibRawState = vi.hoisted(() => ({
  constructCount: 0,
  disposeCount: 0,
  openCalls: [] as Array<{ byteLength: number; settings: Record<string, unknown> | undefined }>,
  imageDataCalls: 0,
  nextWidth: 4,
  nextHeight: 2
}));

vi.mock("libraw-wasm", () => {
  class MockLibRaw {
    private disposed = false;
    constructor() {
      mockLibRawState.constructCount += 1;
    }
    async open(bytes: Uint8Array, settings?: Record<string, unknown>) {
      if (this.disposed) throw new Error("LibRaw disposed");
      mockLibRawState.openCalls.push({ byteLength: bytes.byteLength, settings });
    }
    async metadata() {
      if (this.disposed) throw new Error("LibRaw disposed");
      return {
        width: mockLibRawState.nextWidth,
        height: mockLibRawState.nextHeight,
        make: "MockCam",
        model: "X100"
      };
    }
    async imageData() {
      if (this.disposed) throw new Error("LibRaw disposed");
      mockLibRawState.imageDataCalls += 1;
      const w = mockLibRawState.nextWidth;
      const h = mockLibRawState.nextHeight;
      const rgb = new Uint8Array(w * h * 3);
      for (let i = 0; i < w * h; i++) {
        rgb[i * 3] = 10 + i;
        rgb[i * 3 + 1] = 20 + i;
        rgb[i * 3 + 2] = 30 + i;
      }
      return {
        width: w,
        height: h,
        colors: 3,
        bits: 8,
        dataSize: rgb.byteLength,
        data: rgb
      };
    }
    dispose() {
      if (!this.disposed) {
        this.disposed = true;
        mockLibRawState.disposeCount += 1;
      }
    }
  }
  return { default: MockLibRaw };
});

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
});

describe("persistent session decoder workers", () => {
  const originalWorker = globalThis.Worker;

  afterEach(() => {
    __resetTiffWorkerForTests();
    __resetRawWorkerForTests();
    globalThis.Worker = originalWorker;
    vi.useRealTimers();
    vi.restoreAllMocks();
    mockLibRawState.constructCount = 0;
    mockLibRawState.disposeCount = 0;
    mockLibRawState.openCalls = [];
    mockLibRawState.imageDataCalls = 0;
    mockLibRawState.nextWidth = 4;
    mockLibRawState.nextHeight = 2;
  });

  function installMockWorkers() {
    const spawned: Array<{ url: string; terminated: boolean }> = [];
    let tiffHandlerRef: ReturnType<typeof createTiffWorkerHandler> | null = null;
    let rawHandlerRef: ReturnType<typeof createRawWorkerHandler> | null = null;

    class MockWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: ((event: ErrorEvent) => void) | null = null;
      private readonly record: { url: string; terminated: boolean };
      private readonly isRaw: boolean;
      private readonly tiffHandler?: ReturnType<typeof createTiffWorkerHandler>;
      private readonly rawHandler?: ReturnType<typeof createRawWorkerHandler>;

      constructor(url: URL | string) {
        const urlStr = String(url);
        this.record = { url: urlStr, terminated: false };
        spawned.push(this.record);
        this.isRaw = urlStr.includes("rawDecoderWorker");
        if (this.isRaw) {
          this.rawHandler = createRawWorkerHandler(msg => {
            queueMicrotask(() => {
              if (!this.record.terminated) {
                this.onmessage?.({ data: msg } as MessageEvent<RawWorkerResponse>);
              }
            });
          });
          rawHandlerRef = this.rawHandler;
        } else {
          this.tiffHandler = createTiffWorkerHandler(msg => {
            queueMicrotask(() => {
              if (!this.record.terminated) {
                this.onmessage?.({ data: msg } as MessageEvent<TiffWorkerResponse>);
              }
            });
          });
          tiffHandlerRef = this.tiffHandler;
        }
      }

      postMessage(data: unknown) {
        if (this.record.terminated) return;
        if (this.isRaw) {
          this.rawHandler?.handleRequest(data as RawWorkerRequest);
        } else {
          this.tiffHandler?.handleRequest(data as TiffWorkerRequest);
        }
      }

      terminate() {
        this.record.terminated = true;
      }
    }

    globalThis.Worker = MockWorker as unknown as typeof Worker;
    return {
      spawned,
      getTiffHandler: () => tiffHandlerRef,
      getRawHandler: () => rawHandlerRef
    };
  }

  it("parses TIFF IFDs once per session, reuses one worker across page decodes, and releases buffer on close", async () => {
    const { spawned, getTiffHandler } = installMockWorkers();
    const decodeSpy = vi.spyOn(UTIF, "decode");

    const rgba = new Uint8Array(4 * 4 * 4).fill(180);
    const tiffBuf = UTIF.encodeImage(rgba, 4, 4);
    const sliceSpy = vi.spyOn(tiffBuf, "slice");

    const session = await openTiffSession(tiffBuf, { transferBuffer: true });
    expect(spawned).toHaveLength(1);
    expect(sliceSpy).not.toHaveBeenCalled();
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(getTiffHandler()?.hasActiveSession()).toBe(true);

    const info = await session.inspect();
    expect(info.pageCount).toBe(1);
    expect(info.pages[0].width).toBe(4);
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    const firstDecode = await session.decode({ pageIndex: 0, maxDim: 2 });
    expect(firstDecode.width).toBe(2);
    expect(firstDecode.height).toBe(2);
    expect(firstDecode.rgba.byteLength).toBe(2 * 2 * 4);
    expect(decodeSpy).toHaveBeenCalledTimes(1);

    const secondDecode = await session.decode({ pageIndex: 0 });
    expect(secondDecode.width).toBe(4);
    expect(secondDecode.height).toBe(4);
    expect(decodeSpy).toHaveBeenCalledTimes(1);
    expect(spawned).toHaveLength(1);

    session.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(getTiffHandler()?.hasActiveSession()).toBe(false);
  });

  it("converts RGB to RGBA and downscales off the main thread in rawDecoderWorker", () => {
    const responses: Array<{ msg: RawWorkerResponse; transfer?: Transferable[] }> = [];
    const handler = createRawWorkerHandler((msg, transfer) => {
      responses.push({ msg, transfer });
    });

    // 4x2 3-channel RGB buffer
    const rgb = new Uint8Array(4 * 2 * 3);
    for (let i = 0; i < 8; i++) {
      rgb[i * 3] = i * 10;
      rgb[i * 3 + 1] = i * 10 + 1;
      rgb[i * 3 + 2] = i * 10 + 2;
    }

    handler.handleRequest({
      id: 1,
      type: "convert-rgba",
      data: rgb.buffer,
      byteOffset: 0,
      byteLength: rgb.byteLength,
      isUint16: false,
      width: 4,
      height: 2,
      colors: 3,
      bits: 8
    });

    expect(responses).toHaveLength(1);
    const resp = responses[0].msg;
    expect(resp.type).toBe("converted-rgba");
    if (resp.type === "converted-rgba") {
      expect(resp.width).toBe(4);
      expect(resp.height).toBe(2);
      const rgba = new Uint8ClampedArray(resp.rgba);
      expect(Array.from(rgba.slice(0, 8))).toEqual([0, 1, 2, 255, 10, 11, 12, 255]);
      expect(responses[0].transfer).toEqual([resp.rgba]);
    }

    // 2x2 16-bit 1-channel grayscale with maxDim downscaling
    const gray16 = new Uint16Array([0x8000, 0x4000, 0x2000, 0xff00]);
    handler.handleRequest({
      id: 2,
      type: "convert-rgba",
      data: gray16.buffer,
      byteOffset: 0,
      byteLength: gray16.byteLength,
      isUint16: true,
      width: 2,
      height: 2,
      colors: 1,
      bits: 16,
      maxDim: 1
    });

    const resp2 = responses[1].msg;
    expect(resp2.type).toBe("converted-rgba");
    if (resp2.type === "converted-rgba") {
      expect(resp2.width).toBe(1);
      expect(resp2.height).toBe(1);
      expect(new Uint8ClampedArray(resp2.rgba).length).toBe(4);
    }
  });

  it("reuses persistent RAW worker and LibRaw across option changes without main-thread buffer.slice(0)", async () => {
    const { spawned, getRawHandler } = installMockWorkers();
    const rawBuf = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
    const sliceSpy = vi.spyOn(rawBuf, "slice");

    const session = await openRawSession(rawBuf, { transferBuffer: true });
    expect(spawned).toHaveLength(1);
    expect(sliceSpy).not.toHaveBeenCalled();
    expect(getRawHandler()?.hasActiveSession()).toBe(true);

    const meta = await session.inspect();
    expect(meta.width).toBe(4);
    expect(meta.height).toBe(2);
    expect(meta.make).toBe("MockCam");
    expect(mockLibRawState.constructCount).toBe(1);

    const preview1 = await session.decode({
      develop: { whiteBalance: "camera", exposureEv: 0, colorSpace: "srgb", halfSize: true },
      maxDim: 2
    });
    expect(preview1.width).toBe(2);
    expect(preview1.height).toBe(1);
    expect(preview1.rgba).toBeInstanceOf(Uint8ClampedArray);

    const preview2 = await session.decode({
      develop: { whiteBalance: "auto", exposureEv: 1.0, colorSpace: "display-p3", halfSize: true },
      maxDim: 4
    });
    expect(preview2.width).toBe(4);
    expect(preview2.height).toBe(2);
    expect(Array.from(preview2.rgba.slice(0, 4))).toEqual([10, 20, 30, 255]);

    // Worker and LibRaw were reused without restarting
    expect(spawned).toHaveLength(1);
    expect(mockLibRawState.constructCount).toBe(1);
    expect(mockLibRawState.disposeCount).toBe(0);

    session.close();
    await Promise.resolve();
    await Promise.resolve();
    expect(getRawHandler()?.hasActiveSession()).toBe(false);
  });

  it("createImportSession reads file.arrayBuffer() once, enforces single active session, and honors AbortSignal", async () => {
    const { spawned } = installMockWorkers();
    const rgba = new Uint8Array(4 * 4 * 4).fill(200);
    const tiffBuf = UTIF.encodeImage(rgba, 4, 4);
    const file = new File([tiffBuf], "sample.tif", { type: "image/tiff" });
    const arrayBufferSpy = vi.spyOn(file, "arrayBuffer");

    const session = createImportSession(file, "tiff");
    const [info, frame1] = await Promise.all([
      session.inspect(),
      session.renderPreview({ tiff: { pageIndex: 0 }, maxDim: 4 })
    ]);
    const frame2 = await session.renderPreview({ tiff: { pageIndex: 0 }, maxDim: 2 });

    expect(arrayBufferSpy).toHaveBeenCalledTimes(1);
    expect(spawned).toHaveLength(1);
    expect(info.kind).toBe("tiff");
    expect(info.pageCount).toBe(1);
    expect(frame1.rgba).toBeInstanceOf(Uint8ClampedArray);
    expect(frame2.width).toBe(2);
    expect(frame2.height).toBe(2);

    // Pre-aborted preview rejects cleanly with AbortError without closing the session
    const abortController = new AbortController();
    abortController.abort();
    await expect(
      session.renderPreview({ tiff: { pageIndex: 0 } }, abortController.signal)
    ).rejects.toMatchObject({ name: "AbortError" });

    // Opening a second session closes the first session
    const file2 = new File([UTIF.encodeImage(rgba, 4, 4)], "second.tif", { type: "image/tiff" });
    const session2 = createImportSession(file2, "tiff");
    await expect(session.inspect()).rejects.toMatchObject({ name: "AbortError" });
    session2.close();
  });

  it("terminates idle persistent TIFF worker after inactivity timeout", async () => {
    vi.useFakeTimers();
    const { spawned } = installMockWorkers();
    const tiffBuf = UTIF.encodeImage(new Uint8Array(2 * 2 * 4).fill(128), 2, 2);

    const session = await openTiffSession(tiffBuf, { transferBuffer: true });
    expect(spawned).toHaveLength(1);
    expect(spawned[0].terminated).toBe(false);

    session.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(spawned[0].terminated).toBe(false);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(spawned[0].terminated).toBe(true);
  });
});

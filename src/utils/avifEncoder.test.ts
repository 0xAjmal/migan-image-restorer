import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AVIF_SPEED_TO_EFFORT,
  _resetAvifEncoderForTests,
  detectAvifEncoderBackend,
  encodeAvifCanvas,
  getCachedAvifEncoderBackend,
  probeNativeAvifSupport,
  type AvifWorkerEncodeParams
} from "./avifEncoder";
import { encodeCanvas, extensionForFormat } from "./exportImage";

function makeFakeCanvas(
  toBlobImpl: (cb: BlobCallback, type?: string, quality?: number) => void,
  width = 4,
  height = 3
): HTMLCanvasElement {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(180);
  const ctx = {
    getImageData: vi.fn(() => ({
      data: rgba,
      width,
      height
    }))
  };
  return {
    width,
    height,
    toBlob: vi.fn(toBlobImpl),
    getContext: vi.fn(() => ctx)
  } as unknown as HTMLCanvasElement;
}

describe("AVIF extension, capability probing, and WASM fallback routing", () => {
  afterEach(() => {
    _resetAvifEncoderForTests(null);
    vi.unstubAllGlobals();
  });

  it("maps image/avif to the avif file extension", () => {
    expect(extensionForFormat("image/avif")).toBe("avif");
    expect(extensionForFormat("image/webp")).toBe("webp");
    expect(extensionForFormat("image/jpeg")).toBe("jpg");
    expect(extensionForFormat("image/png")).toBe("png");
  });

  it("maps encoding speed presets to descending libaom effort values", () => {
    expect(AVIF_SPEED_TO_EFFORT.fast).toBeGreaterThan(AVIF_SPEED_TO_EFFORT.balanced);
    expect(AVIF_SPEED_TO_EFFORT.balanced).toBeGreaterThan(AVIF_SPEED_TO_EFFORT.smallest);
  });

  it("probes native canvas.toBlob('image/avif') once per session and caches true when MIME matches", async () => {
    const probeToBlob = vi.fn((cb: BlobCallback, type?: string) => {
      cb(new Blob([new Uint8Array([1, 2, 3, 4])], { type: type ?? "image/png" }));
    });
    const createElement = vi.fn(() => makeFakeCanvas(probeToBlob, 2, 2));
    vi.stubGlobal("document", { createElement });

    expect(getCachedAvifEncoderBackend()).toBeNull();
    const first = await probeNativeAvifSupport();
    const second = await probeNativeAvifSupport();

    expect(first).toBe(true);
    expect(second).toBe(true);
    expect(getCachedAvifEncoderBackend()).toBe("native");
    expect(await detectAvifEncoderBackend()).toBe("native");
    expect(createElement).toHaveBeenCalledTimes(1);
    expect(probeToBlob).toHaveBeenCalledTimes(1);
  });

  it("returns false when canvas.toBlob('image/avif') silently falls back to image/png", async () => {
    const probeToBlob = vi.fn((cb: BlobCallback) => {
      cb(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
    });
    vi.stubGlobal("document", {
      createElement: vi.fn(() => makeFakeCanvas(probeToBlob, 2, 2))
    });

    expect(await probeNativeAvifSupport()).toBe(false);
    expect(getCachedAvifEncoderBackend()).toBe("wasm");
    expect(await detectAvifEncoderBackend()).toBe("wasm");
  });

  it("routes encodeCanvas('image/avif') to native canvas.toBlob when native encoding is supported", async () => {
    const workerSpy = vi.fn(async (_params: AvifWorkerEncodeParams) =>
      new Blob([new Uint8Array([9, 9])], { type: "image/avif" })
    );
    _resetAvifEncoderForTests(workerSpy);

    vi.stubGlobal("document", {
      createElement: vi.fn(() =>
        makeFakeCanvas((cb, type) => {
          cb(new Blob([new Uint8Array([1, 2, 3])], { type: type ?? "image/avif" }));
        }, 2, 2)
      )
    });

    const nativeBlob = new Blob([new Uint8Array([10, 20, 30, 40])], { type: "image/avif" });
    const canvas = makeFakeCanvas(cb => cb(nativeBlob), 8, 6);

    const result = await encodeCanvas(canvas, "image/avif", 0.82);

    expect(result).toBe(nativeBlob);
    expect(result.type).toBe("image/avif");
    expect(workerSpy).not.toHaveBeenCalled();
  });

  it("routes encodeCanvas('image/avif') to the lazy WASM worker when native encoding is unavailable", async () => {
    const wasmBlob = new Blob([new Uint8Array([7, 8, 9, 10, 11])], { type: "image/avif" });
    const workerSpy = vi.fn(async (_params: AvifWorkerEncodeParams) => wasmBlob);
    _resetAvifEncoderForTests(workerSpy);

    // Simulate Firefox/Safari returning image/png for unsupported image/avif probe.
    vi.stubGlobal("document", {
      createElement: vi.fn(() =>
        makeFakeCanvas(cb => cb(new Blob([new Uint8Array([1, 2])], { type: "image/png" })), 2, 2)
      )
    });

    const canvas = makeFakeCanvas(cb => cb(null), 16, 12);
    const result = await encodeCanvas(canvas, "image/avif", 0.78, { avifSpeed: "smallest" });

    expect(result).toBe(wasmBlob);
    expect(result.type).toBe("image/avif");
    expect(workerSpy).toHaveBeenCalledTimes(1);
    const call = workerSpy.mock.calls[0][0];
    expect(call.width).toBe(16);
    expect(call.height).toBe(12);
    expect(call.quality).toBe(78);
    expect(call.speed).toBe(AVIF_SPEED_TO_EFFORT.smallest);
    expect(call.rgbaBuffer.byteLength).toBe(16 * 12 * 4);
  });

  it("rejects immediately with AbortError when signal is already aborted", async () => {
    const workerSpy = vi.fn(async () => new Blob([new Uint8Array([1])], { type: "image/avif" }));
    _resetAvifEncoderForTests(workerSpy);

    const controller = new AbortController();
    controller.abort();
    const canvas = makeFakeCanvas(cb => cb(null), 4, 4);

    await expect(
      encodeAvifCanvas(canvas, 0.8, { signal: controller.signal })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(workerSpy).not.toHaveBeenCalled();
  });

  it("transfers imageData.data.buffer directly with zero extra allocation when unoffset and full-length", async () => {
    const wasmBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/avif" });
    const workerSpy = vi.fn(async (_params: AvifWorkerEncodeParams) => wasmBlob);
    _resetAvifEncoderForTests(workerSpy);

    vi.stubGlobal("document", {
      createElement: vi.fn(() =>
        makeFakeCanvas(cb => cb(new Blob([new Uint8Array([1])], { type: "image/png" })), 2, 2)
      )
    });

    const width = 4;
    const height = 3;
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < rgba.length; i++) {
      rgba[i] = i % 251;
    }
    const canvas = {
      width,
      height,
      toBlob: vi.fn(cb => cb(null)),
      getContext: vi.fn(() => ({
        getImageData: vi.fn(() => ({ data: rgba, width, height }))
      }))
    } as unknown as HTMLCanvasElement;

    const result = await encodeAvifCanvas(canvas, 0.82);

    expect(result).toBe(wasmBlob);
    expect(workerSpy).toHaveBeenCalledTimes(1);
    const transferred = workerSpy.mock.calls[0][0].rgbaBuffer;
    expect(transferred).toBe(rgba.buffer);
    expect(transferred.byteLength).toBe(width * height * 4);
  });

  it("falls back to slicing a standalone ArrayBuffer when getImageData returns a sub-view Uint8ClampedArray", async () => {
    const wasmBlob = new Blob([new Uint8Array([4, 5, 6])], { type: "image/avif" });
    const workerSpy = vi.fn(async (_params: AvifWorkerEncodeParams) => wasmBlob);
    _resetAvifEncoderForTests(workerSpy);

    vi.stubGlobal("document", {
      createElement: vi.fn(() =>
        makeFakeCanvas(cb => cb(new Blob([new Uint8Array([1])], { type: "image/png" })), 2, 2)
      )
    });

    const width = 2;
    const height = 2;
    const pixelBytes = width * height * 4;
    const backing = new ArrayBuffer(pixelBytes + 16);
    const subView = new Uint8ClampedArray(backing, 8, pixelBytes);
    for (let i = 0; i < subView.length; i++) {
      subView[i] = (i * 7 + 13) % 256;
    }

    const canvas = {
      width,
      height,
      toBlob: vi.fn(cb => cb(null)),
      getContext: vi.fn(() => ({
        getImageData: vi.fn(() => ({ data: subView, width, height }))
      }))
    } as unknown as HTMLCanvasElement;

    const result = await encodeAvifCanvas(canvas, 0.75);

    expect(result).toBe(wasmBlob);
    expect(workerSpy).toHaveBeenCalledTimes(1);
    const transferred = workerSpy.mock.calls[0][0].rgbaBuffer;
    expect(transferred).not.toBe(backing);
    expect(transferred.byteLength).toBe(pixelBytes);
    expect(Array.from(new Uint8ClampedArray(transferred))).toEqual(Array.from(subView));
  });
});

export type AvifEncodingSpeed = "fast" | "balanced" | "smallest";
export type AvifEncoderBackend = "native" | "wasm";

export const DEFAULT_AVIF_SPEED: AvifEncodingSpeed = "balanced";

export const AVIF_SPEED_TO_EFFORT: Readonly<Record<AvifEncodingSpeed, number>> = Object.freeze({
  fast: 8,
  balanced: 6,
  smallest: 4
});

export interface EncodeAvifOptions {
  speed?: AvifEncodingSpeed;
  signal?: AbortSignal;
}

export interface AvifWorkerEncodeParams {
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
  quality: number;
  speed: number;
  signal?: AbortSignal;
}

export type AvifWorkerEncodeFn = (params: AvifWorkerEncodeParams) => Promise<Blob>;

let nativeSupportPromise: Promise<boolean> | null = null;
let cachedNativeSupport: boolean | null = null;
let workerEncodeOverride: AvifWorkerEncodeFn | null = null;

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function encodeCanvasNative(
  canvas: HTMLCanvasElement,
  quality?: number
): Promise<Blob | null> {
  return new Promise(resolve => {
    try {
      canvas.toBlob(blob => resolve(blob), "image/avif", quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Probes native `canvas.toBlob("image/avif")` support once per session by verifying
 * that the returned blob has MIME type `"image/avif"`.
 */
export function probeNativeAvifSupport(): Promise<boolean> {
  if (nativeSupportPromise) {
    return nativeSupportPromise;
  }

  nativeSupportPromise = (async () => {
    if (typeof document === "undefined") {
      cachedNativeSupport = false;
      return false;
    }

    try {
      const probeCanvas = document.createElement("canvas");
      probeCanvas.width = 2;
      probeCanvas.height = 2;
      const blob = await encodeCanvasNative(probeCanvas, 0.5);
      const supported = Boolean(blob && blob.type === "image/avif" && blob.size > 0);
      cachedNativeSupport = supported;
      return supported;
    } catch {
      cachedNativeSupport = false;
      return false;
    }
  })();

  return nativeSupportPromise;
}

export function getCachedAvifEncoderBackend(): AvifEncoderBackend | null {
  if (cachedNativeSupport === null) return null;
  return cachedNativeSupport ? "native" : "wasm";
}

export async function detectAvifEncoderBackend(): Promise<AvifEncoderBackend> {
  const nativeSupported = await probeNativeAvifSupport();
  return nativeSupported ? "native" : "wasm";
}

async function encodeAvifWithWasmWorker(
  canvas: HTMLCanvasElement,
  quality?: number,
  options?: EncodeAvifOptions
): Promise<Blob> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Could not read 2D canvas pixels for AVIF encoding.");
  }

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = imageData;
  const rgbaBuffer: ArrayBuffer =
    data.buffer instanceof ArrayBuffer &&
    data.byteOffset === 0 &&
    data.byteLength === data.buffer.byteLength
      ? data.buffer
      : data.slice().buffer;

  const qualityPct =
    typeof quality === "number" && Number.isFinite(quality)
      ? Math.max(10, Math.min(100, Math.round(quality * 100)))
      : 82;
  const speedKey = options?.speed ?? DEFAULT_AVIF_SPEED;
  const speedValue = AVIF_SPEED_TO_EFFORT[speedKey] ?? AVIF_SPEED_TO_EFFORT.balanced;

  const encodeInWorker: AvifWorkerEncodeFn =
    workerEncodeOverride ??
    (await import("../worker/avifEncoderClient")).encodeRgbaToAvifInWorker;

  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  return encodeInWorker({
    width: canvas.width,
    height: canvas.height,
    rgbaBuffer,
    quality: qualityPct,
    speed: speedValue,
    signal: options?.signal
  });
}

export async function encodeAvifCanvas(
  canvas: HTMLCanvasElement,
  quality?: number,
  options?: EncodeAvifOptions
): Promise<Blob> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const nativeSupported = await probeNativeAvifSupport();
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  if (nativeSupported) {
    const nativeBlob = await encodeCanvasNative(canvas, quality);
    if (nativeBlob && nativeBlob.type === "image/avif" && nativeBlob.size > 0) {
      return nativeBlob;
    }
  }

  return encodeAvifWithWasmWorker(canvas, quality, options);
}

/**
 * Test-only helper to reset the cached native AVIF support probe and optional worker override.
 */
export function _resetAvifEncoderForTests(workerOverride: AvifWorkerEncodeFn | null = null): void {
  nativeSupportPromise = null;
  cachedNativeSupport = null;
  workerEncodeOverride = workerOverride;
}

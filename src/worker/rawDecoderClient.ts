import type { LibRawSettings } from "libraw-wasm";
import { MAX_SOURCE_PIXELS } from "../types/document";

export const DEFAULT_MAX_RAW_PIXELS = MAX_SOURCE_PIXELS;
export const MAX_RAW_SENSOR_PIXELS = MAX_SOURCE_PIXELS * 4;

export type RawWhiteBalanceMode = "camera" | "auto" | "daylight";
export type RawColorSpace = "srgb" | "display-p3" | "adobe-rgb";

export interface RawDevelopOptions {
  whiteBalance: RawWhiteBalanceMode;
  exposureEv: number;
  colorSpace: RawColorSpace;
  halfSize: boolean;
}

export const DEFAULT_RAW_DEVELOP_OPTIONS: RawDevelopOptions = {
  whiteBalance: "camera",
  exposureEv: 0,
  colorSpace: "srgb",
  halfSize: false
};

export interface RawInspectResult {
  width: number;
  height: number;
  bitDepth: number;
  make?: string;
  model?: string;
  lens?: string;
}

export interface RawDecodeResult {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  bitDepth: number;
  rgba: Uint8ClampedArray;
}

export class RawOversizedError extends Error {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly bitDepth: number;

  constructor(sourceWidth: number, sourceHeight: number, bitDepth: number) {
    super(`RAW image (${sourceWidth} × ${sourceHeight}) exceeds the maximum pixel limit.`);
    this.name = "RawOversizedError";
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    this.bitDepth = bitDepth;
  }
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

export function buildLibRawSettings(options: RawDevelopOptions): LibRawSettings {
  const clampedEv = Math.max(-2, Math.min(2, Number.isFinite(options.exposureEv) ? options.exposureEv : 0));
  const useExpCorrec = Math.abs(clampedEv) >= 0.01;
  const outputColor =
    options.colorSpace === "adobe-rgb" ? 2 : options.colorSpace === "display-p3" ? 7 : 1;

  return {
    useCameraWb: options.whiteBalance === "camera",
    useAutoWb: options.whiteBalance === "auto",
    expCorrec: useExpCorrec,
    expShift: useExpCorrec ? Math.pow(2, clampedEv) : 1.0,
    expPreser: useExpCorrec && clampedEv > 0 ? 0.5 : 0.0,
    outputColor,
    outputBps: 8,
    halfSize: Boolean(options.halfSize),
    userQual: options.halfSize ? 0 : 3,
    useCameraMatrix: 1
  };
}

function rgbToRgba(
  data: Uint8Array | Uint16Array,
  width: number,
  height: number,
  colors: number,
  bits: number
): Uint8ClampedArray {
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const shift = bits > 8 ? bits - 8 : 0;

  if (colors === 4) {
    if (shift === 0 && data instanceof Uint8Array) {
      rgba.set(data.subarray(0, pixelCount * 4));
      return rgba;
    }
    for (let i = 0; i < pixelCount * 4; i++) {
      rgba[i] = data[i] >> shift;
    }
    return rgba;
  }

  if (colors === 1) {
    for (let p = 0; p < pixelCount; p++) {
      const v = data[p] >> shift;
      const di = p * 4;
      rgba[di] = v;
      rgba[di + 1] = v;
      rgba[di + 2] = v;
      rgba[di + 3] = 255;
    }
    return rgba;
  }

  // Standard 3-channel RGB from LibRaw
  for (let p = 0; p < pixelCount; p++) {
    const si = p * 3;
    const di = p * 4;
    rgba[di] = data[si] >> shift;
    rgba[di + 1] = data[si + 1] >> shift;
    rgba[di + 2] = data[si + 2] >> shift;
    rgba[di + 3] = 255;
  }
  return rgba;
}

export async function decodeRawBuffer(
  buffer: ArrayBuffer,
  options: {
    develop?: Partial<RawDevelopOptions>;
    maxPixels?: number;
    signal?: AbortSignal;
  } = {}
): Promise<RawDecodeResult> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const develop: RawDevelopOptions = {
    ...DEFAULT_RAW_DEVELOP_OPTIONS,
    ...options.develop
  };

  const { default: LibRaw } = await import("libraw-wasm");
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const raw = new LibRaw();
  let aborted = false;

  const onAbort = () => {
    aborted = true;
    raw.dispose();
  };

  if (options.signal) {
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const settings = buildLibRawSettings(develop);
    // Pass a copy because LibRaw transfers the underlying ArrayBuffer to its worker
    await raw.open(new Uint8Array(buffer.slice(0)), settings);
    if (aborted || options.signal?.aborted) {
      throw createAbortError();
    }

    const meta = await raw.metadata(false).catch(() => undefined);
    if (aborted || options.signal?.aborted) {
      throw createAbortError();
    }

    const fullW = Number(meta?.width) || 0;
    const fullH = Number(meta?.height) || 0;
    const bitDepth = 14;
    const effectiveMaxPixels =
      typeof options.maxPixels === "number" &&
      Number.isFinite(options.maxPixels) &&
      options.maxPixels > 0
        ? options.maxPixels
        : DEFAULT_MAX_RAW_PIXELS;

    if (fullW > 0 && fullH > 0) {
      const fullPixels = fullW * fullH;
      if (fullPixels > MAX_RAW_SENSOR_PIXELS) {
        throw new RawOversizedError(fullW, fullH, bitDepth);
      }
      const effectivePixels = develop.halfSize
        ? Math.ceil(fullW / 2) * Math.ceil(fullH / 2)
        : fullPixels;
      if (effectivePixels > effectiveMaxPixels) {
        throw new RawOversizedError(fullW, fullH, bitDepth);
      }
    }

    const img = await raw.imageData();
    if (aborted || options.signal?.aborted) {
      throw createAbortError();
    }
    if (!img || !img.data || img.width <= 0 || img.height <= 0) {
      throw new Error("Could not demosaic RAW image data.");
    }

    const sourceWidth = fullW > 0 ? fullW : img.width;
    const sourceHeight = fullH > 0 ? fullH : img.height;

    if (img.width * img.height > effectiveMaxPixels) {
      throw new RawOversizedError(img.width, img.height, bitDepth);
    }

    const rgba = rgbToRgba(
      img.data,
      img.width,
      img.height,
      img.colors || 3,
      img.bits || 8
    );

    return {
      width: img.width,
      height: img.height,
      sourceWidth,
      sourceHeight,
      bitDepth,
      rgba
    };
  } catch (err) {
    if (aborted || options.signal?.aborted) {
      throw createAbortError();
    }
    throw err;
  } finally {
    if (options.signal) {
      options.signal.removeEventListener("abort", onAbort);
    }
    raw.dispose();
  }
}

export async function inspectRawBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<RawInspectResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const { default: LibRaw } = await import("libraw-wasm");
  if (signal?.aborted) {
    throw createAbortError();
  }

  const raw = new LibRaw();
  let aborted = false;

  const onAbort = () => {
    aborted = true;
    raw.dispose();
  };

  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    await raw.open(new Uint8Array(buffer.slice(0)), { halfSize: true, outputBps: 8 });
    if (aborted || signal?.aborted) {
      throw createAbortError();
    }
    const meta = await raw.metadata(false);
    if (aborted || signal?.aborted) {
      throw createAbortError();
    }
    return {
      width: Number(meta?.width) || 0,
      height: Number(meta?.height) || 0,
      bitDepth: 14,
      make: typeof meta?.make === "string" && meta.make.trim() ? meta.make.trim() : undefined,
      model: typeof meta?.model === "string" && meta.model.trim() ? meta.model.trim() : undefined
    };
  } catch (err) {
    if (aborted || signal?.aborted) {
      throw createAbortError();
    }
    throw err;
  } finally {
    if (signal) {
      signal.removeEventListener("abort", onAbort);
    }
    raw.dispose();
  }
}

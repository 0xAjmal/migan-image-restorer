import { resizeCanvas, type ResizeMode } from "./imageOps";
import { encodeCanvas, type ExportCache, type ExportFormat } from "./exportCache";

export { encodeCanvas, type ExportFormat };

export interface PrepareExportOptions {
  sourceCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  resizeMode: ResizeMode;
  bgColor: string;
  format: ExportFormat;
  quality: number;
  targetKb?: number;
  signal?: AbortSignal;
}

export interface PrepareExportResult {
  blob: Blob;
  width: number;
  height: number;
  effectiveQuality: number | null;
  note: string;
}

export interface PrepareExportDeps {
  resize?: typeof resizeCanvas;
  encode?: typeof encodeCanvas;
  cache?: ExportCache;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export async function prepareExportBlob(
  options: PrepareExportOptions,
  deps: PrepareExportDeps = {}
): Promise<PrepareExportResult> {
  const {
    sourceCanvas,
    width,
    height,
    resizeMode,
    bgColor,
    format,
    quality,
    targetKb = 0,
    signal
  } = options;
  throwIfAborted(signal);

  const resize = deps.resize ?? resizeCanvas;
  const encode = deps.encode ?? encodeCanvas;
  const cache = deps.cache;

  const clampedQuality = Math.max(10, Math.min(100, Math.round(quality)));
  const targetBytes = targetKb > 0 ? targetKb * 1024 : 0;

  let outCanvas: HTMLCanvasElement;
  let effectiveQuality: number | null = format === "image/png" ? null : clampedQuality;
  let blob: Blob;

  if (cache) {
    const cacheParams = {
      sourceCanvas,
      width,
      height,
      resizeMode,
      effectiveBg: bgColor,
      format,
      quality: clampedQuality
    };
    outCanvas = cache.getPreparedCanvas(cacheParams);
    blob = await cache.getEncodedBlob(cacheParams);
  } else {
    outCanvas = resize(sourceCanvas, width, height, resizeMode, bgColor);
    blob = await encode(
      outCanvas,
      format,
      effectiveQuality === null ? undefined : effectiveQuality / 100
    );
  }
  throwIfAborted(signal);

  let outWidth = outCanvas.width;
  let outHeight = outCanvas.height;
  let note = "";

  if (targetBytes > 0 && blob.size > targetBytes) {
    if (format === "image/png") {
      note = `PNG is ${formatBytes(blob.size)} (lossless PNG cannot target file size; switch to JPEG or WebP for automatic size fitting).`;
    } else {
      // Binary search quality first
      let lo = 10;
      let hi = clampedQuality;
      let bestBlob: Blob | null = null;
      let bestQuality: number | null = null;

      while (lo <= hi) {
        throwIfAborted(signal);
        const mid = Math.floor((lo + hi) / 2);
        const attempt = await encode(outCanvas, format, mid / 100);
        throwIfAborted(signal);
        if (attempt.size <= targetBytes) {
          bestBlob = attempt;
          bestQuality = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }

      // If even quality 10% exceeds targetBytes, progressively downscale dimensions
      if (!bestBlob) {
        let scale = 0.85;
        const downscaleQuality = 55;
        while (scale >= 0.25) {
          throwIfAborted(signal);
          const scaled = resize(sourceCanvas, width * scale, height * scale, resizeMode, bgColor);
          try {
            const attempt = await encode(scaled, format, downscaleQuality / 100);
            throwIfAborted(signal);
            if (attempt.size <= targetBytes) {
              outWidth = scaled.width;
              outHeight = scaled.height;
              bestBlob = attempt;
              bestQuality = downscaleQuality;
              break;
            }
          } finally {
            if (scaled !== sourceCanvas && scaled !== outCanvas) {
              scaled.width = 0;
              scaled.height = 0;
            }
          }
          scale *= 0.8;
        }
      }

      if (bestBlob && bestQuality !== null) {
        blob = bestBlob;
        effectiveQuality = bestQuality;
        note = `Fitted to ${formatBytes(blob.size)} (${outWidth} × ${outHeight}) at ${effectiveQuality}% quality.`;
      } else {
        note = `Smallest possible output (${formatBytes(blob.size)}) still exceeds ${targetKb} KB.`;
      }
    }
  }

  return {
    blob,
    width: outWidth,
    height: outHeight,
    effectiveQuality,
    note
  };
}

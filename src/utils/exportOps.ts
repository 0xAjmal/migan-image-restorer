import type { AvifEncodingSpeed } from "./avifEncoder";
import { resizeCanvas, type ResizeMode } from "./imageOps";
import type { ExportCache } from "./exportCache";
import {
  encodeCanvas,
  fitCanvasToTargetSize,
  formatBytes,
  type ExportFormat
} from "./exportImage";
import {
  DEFAULT_METADATA_POLICY,
  estimateMetadataOverheadBytes,
  hasAuthoredMetadataOverrides,
  injectImageMetadata,
  type ExtractedMetadata,
  type MetadataPolicy
} from "./imageMetadata";

export { encodeCanvas, formatBytes, type ExportFormat };

export interface PrepareExportOptions {
  sourceCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  resizeMode: ResizeMode;
  bgColor: string;
  format: ExportFormat;
  quality: number;
  avifSpeed?: AvifEncodingSpeed;
  targetKb?: number;
  dpi?: number;
  metadata?: ExtractedMetadata | null;
  metadataPolicy?: MetadataPolicy;
  stampAuthoredOnStripAll?: boolean;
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
    avifSpeed,
    targetKb = 0,
    dpi,
    metadata,
    metadataPolicy = DEFAULT_METADATA_POLICY,
    stampAuthoredOnStripAll = false,
    signal
  } = options;
  throwIfAborted(signal);

  const resize = deps.resize ?? resizeCanvas;
  const encode = deps.encode ?? encodeCanvas;
  const cache = deps.cache;

  const clampedQuality = Math.max(10, Math.min(100, Math.round(quality)));
  const targetBytes = targetKb > 0 ? targetKb * 1024 : 0;
  const normalizedDpi =
    dpi !== undefined && Number.isFinite(dpi) && dpi > 0
      ? Math.max(1, Math.min(65535, Math.round(dpi)))
      : undefined;
  const metadataOverheadBytes = estimateMetadataOverheadBytes(
    metadata,
    format,
    metadataPolicy,
    normalizedDpi,
    stampAuthoredOnStripAll
  );

  const fittedCacheParams =
    cache && targetBytes > 0 && format !== "image/png"
      ? {
          sourceCanvas,
          width,
          height,
          resizeMode,
          effectiveBg: bgColor,
          format,
          quality: clampedQuality,
          avifSpeed,
          targetBytes,
          dpi: normalizedDpi
        }
      : null;

  if (cache && fittedCacheParams) {
    const cachedFitted = cache.getFittedResult(fittedCacheParams);
    if (cachedFitted) {
      return cachedFitted;
    }
  }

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
      quality: clampedQuality,
      avifSpeed
    };
    outCanvas = cache.getPreparedCanvas(cacheParams);
    blob = await cache.getEncodedBlob(cacheParams);
  } else {
    outCanvas = resize(sourceCanvas, width, height, resizeMode, bgColor);
    const encodeQuality = effectiveQuality === null ? undefined : effectiveQuality / 100;
    blob =
      format === "image/avif"
        ? await encode(outCanvas, format, encodeQuality, { avifSpeed, signal })
        : await encode(outCanvas, format, encodeQuality);
  }
  throwIfAborted(signal);

  let outWidth = outCanvas.width;
  let outHeight = outCanvas.height;
  let note = "";
  let fitStatus: "none" | "fitted" | "exceeded" | "png_unsupported" = "none";

  if (targetBytes > 0 && blob.size + metadataOverheadBytes > targetBytes) {
    if (format === "image/png") {
      fitStatus = "png_unsupported";
    } else {
      const fit = await fitCanvasToTargetSize({
        sourceCanvas,
        initialCanvas: outCanvas,
        initialBlob: blob,
        format,
        maxQualityPct: clampedQuality,
        targetBytes,
        metadataOverheadBytes,
        baseWidth: width,
        baseHeight: height,
        resizeMode,
        effectiveBg: bgColor,
        avifSpeed,
        encode: async (c, f, q, opts) => {
          throwIfAborted(signal);
          const mergedOpts =
            f === "image/avif" ? { ...opts, avifSpeed: opts?.avifSpeed ?? avifSpeed, signal } : opts;
          const encoded = mergedOpts ? await encode(c, f, q, mergedOpts) : await encode(c, f, q);
          throwIfAborted(signal);
          return encoded;
        },
        resize: (src, w, h, m, bg) => {
          throwIfAborted(signal);
          return resize(src, w, h, m, bg);
        }
      });
      try {
        throwIfAborted(signal);
        if (fit.fitted && fit.effectiveQuality !== null) {
          blob = fit.blob;
          outWidth = fit.width;
          outHeight = fit.height;
          effectiveQuality = fit.effectiveQuality;
          fitStatus = "fitted";
        } else {
          fitStatus = "exceeded";
        }
      } finally {
        if (fit.allocatedCanvas) {
          fit.allocatedCanvas.width = 0;
          fit.allocatedCanvas.height = 0;
        }
      }
    }
  }

  let metadataNotice = "";
  const allowStripAllStamp = Boolean(
    metadataPolicy === "strip_all" &&
      stampAuthoredOnStripAll &&
      metadata &&
      hasAuthoredMetadataOverrides(metadata.overrides)
  );
  const shouldInject = Boolean(
    (metadata && (metadataPolicy !== "strip_all" || allowStripAllStamp)) || normalizedDpi
  );
  if (shouldInject) {
    throwIfAborted(signal);
    const injectOpts =
      normalizedDpi || stampAuthoredOnStripAll
        ? {
            ...(normalizedDpi ? { dpi: normalizedDpi } : {}),
            ...(stampAuthoredOnStripAll ? { stampAuthoredOnStripAll: true } : {})
          }
        : undefined;
    const injected = await injectImageMetadata(
      blob,
      format,
      metadata,
      metadataPolicy,
      injectOpts
    );
    throwIfAborted(signal);
    blob = injected.blob;
    if (injected.fallbackNotice) {
      metadataNotice = injected.fallbackNotice;
    }
  }

  if (fitStatus === "png_unsupported") {
    note = `PNG is ${formatBytes(blob.size)} (lossless PNG cannot target file size; switch to JPEG or WebP for automatic size fitting).`;
  } else if (fitStatus === "fitted" && effectiveQuality !== null) {
    note = `Fitted to ${formatBytes(blob.size)} (${outWidth} × ${outHeight}) at ${effectiveQuality}% quality.`;
  } else if (fitStatus === "exceeded") {
    note = `Smallest possible output (${formatBytes(blob.size)}) still exceeds ${targetKb} KB.`;
  }

  if (metadataNotice) {
    note = note ? `${note} ${metadataNotice}` : metadataNotice;
  }

  if (cache && fittedCacheParams && fitStatus === "fitted") {
    cache.setFittedResult(fittedCacheParams, {
      blob,
      width: outWidth,
      height: outHeight,
      effectiveQuality,
      note
    });
  }

  return {
    blob,
    width: outWidth,
    height: outHeight,
    effectiveQuality,
    note
  };
}

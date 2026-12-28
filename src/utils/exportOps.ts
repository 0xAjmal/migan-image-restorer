import type { AvifEncodingSpeed } from "./avifEncoder";
import { resizeCanvas, type ResizeMode } from "./imageOps";
import type { ExportCache } from "./exportCache";
import type { PdfCanvasOptions } from "./pdfPackager";
import {
  encodeCanvas,
  fitCanvasToTargetSize,
  formatBytes,
  type ExportFormat
} from "./exportImage";
import {
  DEFAULT_METADATA_POLICY,
  estimateMetadataOverheadBytes,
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
  pdfOptions?: PdfCanvasOptions;
  targetKb?: number;
  dpi?: number;
  metadata?: ExtractedMetadata | null;
  metadataPolicy?: MetadataPolicy;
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
    pdfOptions,
    targetKb = 0,
    dpi,
    metadata,
    metadataPolicy = DEFAULT_METADATA_POLICY,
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
    normalizedDpi
  );

  const resolvedPdfOptions: PdfCanvasOptions | undefined =
    format === "application/pdf"
      ? {
          ...pdfOptions,
          dpi: pdfOptions?.dpi ?? normalizedDpi,
          bgColor: pdfOptions?.bgColor ?? bgColor
        }
      : undefined;

  const fittedCacheParams =
    cache && targetBytes > 0 && format !== "image/png" && format !== "application/pdf"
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
      avifSpeed,
      pdfOptions: resolvedPdfOptions
    };
    outCanvas = cache.getPreparedCanvas(cacheParams);
    blob = await cache.getEncodedBlob(cacheParams);
  } else {
    outCanvas = resize(sourceCanvas, width, height, resizeMode, bgColor);
    const encodeQuality = effectiveQuality === null ? undefined : effectiveQuality / 100;
    blob =
      format === "image/avif"
        ? await encode(outCanvas, format, encodeQuality, { avifSpeed, signal })
        : format === "application/pdf"
        ? await encode(outCanvas, format, encodeQuality, { pdf: resolvedPdfOptions, signal })
        : await encode(outCanvas, format, encodeQuality);
  }
  throwIfAborted(signal);

  let outWidth = outCanvas.width;
  let outHeight = outCanvas.height;
  let note = "";
  let fitStatus: "none" | "fitted" | "exceeded" | "png_unsupported" = "none";

  if (targetBytes > 0 && blob.size + metadataOverheadBytes > targetBytes && format !== "application/pdf") {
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
  const shouldInject =
    format !== "application/pdf" &&
    Boolean((metadata && metadataPolicy !== "strip_all") || normalizedDpi);
  if (shouldInject) {
    throwIfAborted(signal);
    const injected = await injectImageMetadata(
      blob,
      format,
      metadata,
      metadataPolicy,
      normalizedDpi ? { dpi: normalizedDpi } : undefined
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

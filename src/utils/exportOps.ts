import { resizeCanvas, type ResizeMode } from "./imageOps";
import type { ExportCache } from "./exportCache";
import {
  encodeCanvas,
  fitCanvasToTargetSize,
  formatBytes,
  type ExportFormat
} from "./exportImage";

export { encodeCanvas, formatBytes, type ExportFormat };

export interface PrepareExportOptions {
  sourceCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  resizeMode: ResizeMode;
  bgColor: string;
  format: ExportFormat;
  quality: number;
  targetKb?: number;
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
    targetKb = 0
  } = options;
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
  let note = "";
  let outWidth = outCanvas.width;
  let outHeight = outCanvas.height;

  if (targetBytes > 0 && blob.size > targetBytes) {
    if (format === "image/png") {
      note = `PNG is ${formatBytes(blob.size)} (lossless PNG cannot target file size; switch to JPEG or WebP for automatic size fitting).`;
    } else {
      const fit = await fitCanvasToTargetSize({
        sourceCanvas,
        initialCanvas: outCanvas,
        initialBlob: blob,
        format,
        maxQualityPct: clampedQuality,
        targetBytes,
        baseWidth: width,
        baseHeight: height,
        resizeMode,
        effectiveBg: bgColor,
        encode,
        resize
      });
      try {
        if (fit.fitted && fit.effectiveQuality !== null) {
          blob = fit.blob;
          outWidth = fit.width;
          outHeight = fit.height;
          effectiveQuality = fit.effectiveQuality;
          note = `Fitted to ${formatBytes(blob.size)} (${outWidth} × ${outHeight}) at ${effectiveQuality}% quality.`;
        } else {
          note = `Smallest possible output (${formatBytes(blob.size)}) still exceeds ${targetKb} KB.`;
        }
      } finally {
        if (fit.allocatedCanvas) {
          fit.allocatedCanvas.width = 0;
          fit.allocatedCanvas.height = 0;
        }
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

import { encodeAvifCanvas, type AvifEncodingSpeed } from "./avifEncoder";
import { resizeCanvas, type ResizeMode } from "./imageOps";
import {
  DEFAULT_METADATA_POLICY,
  estimateMetadataOverheadBytes,
  injectImageMetadata,
  type ExtractedMetadata,
  type MetadataPolicy
} from "./imageMetadata";

export type ExportFormat = "image/png" | "image/jpeg" | "image/webp" | "image/avif";

export interface EncodeCanvasOptions {
  avifSpeed?: AvifEncodingSpeed;
  signal?: AbortSignal;
}

export function extensionForFormat(format: ExportFormat): string {
  if (format === "image/jpeg") return "jpg";
  if (format === "image/webp") return "webp";
  if (format === "image/avif") return "avif";
  return "png";
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  quality?: number,
  options?: EncodeCanvasOptions
): Promise<Blob> {
  if (format === "image/avif") {
    return encodeAvifCanvas(canvas, quality, {
      speed: options?.avifSpeed,
      signal: options?.signal
    });
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error("Canvas export failed"))),
      format,
      quality
    );
  });
}

export function flattenCanvasBackground(
  sourceCanvas: HTMLCanvasElement,
  effectiveBg: string
): HTMLCanvasElement {
  const flat = document.createElement("canvas");
  flat.width = sourceCanvas.width;
  flat.height = sourceCanvas.height;
  const ctx = flat.getContext("2d")!;
  ctx.fillStyle = effectiveBg;
  ctx.fillRect(0, 0, flat.width, flat.height);
  ctx.drawImage(sourceCanvas, 0, 0);
  return flat;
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

export interface FitCanvasToTargetSizeOptions {
  sourceCanvas: HTMLCanvasElement;
  initialCanvas: HTMLCanvasElement;
  initialBlob: Blob;
  format: ExportFormat;
  maxQualityPct: number;
  targetBytes: number;
  metadataOverheadBytes?: number;
  baseWidth: number;
  baseHeight: number;
  resizeMode: ResizeMode;
  effectiveBg: string;
  avifSpeed?: AvifEncodingSpeed;
  signal?: AbortSignal;
  encode?: typeof encodeCanvas;
  resize?: typeof resizeCanvas;
}

export interface FitCanvasToTargetSizeResult {
  blob: Blob;
  width: number;
  height: number;
  effectiveQuality: number | null;
  fitted: boolean;
  allocatedCanvas?: HTMLCanvasElement;
}

export async function fitCanvasToTargetSize(
  options: FitCanvasToTargetSizeOptions
): Promise<FitCanvasToTargetSizeResult> {
  const {
    sourceCanvas,
    initialCanvas,
    initialBlob,
    format,
    maxQualityPct,
    targetBytes,
    baseWidth,
    baseHeight,
    resizeMode,
    effectiveBg,
    signal
  } = options;
  throwIfAborted(signal);
  const encode = options.encode ?? encodeCanvas;
  const resize = options.resize ?? resizeCanvas;
  const encodeOpts: EncodeCanvasOptions | undefined =
    format === "image/avif" && (options.avifSpeed || signal)
      ? {
          ...(options.avifSpeed ? { avifSpeed: options.avifSpeed } : {}),
          ...(signal ? { signal } : {})
        }
      : undefined;
  const maxBinarySearchSteps = format === "image/avif" ? 3 : Number.POSITIVE_INFINITY;
  const maxDownscaleSteps = format === "image/avif" ? 3 : Number.POSITIVE_INFINITY;
  const downscaleFactor = format === "image/avif" ? 0.72 : 0.8;
  const overhead = Math.max(0, options.metadataOverheadBytes ?? 0);
  const effectiveTargetBytes = Math.max(0, targetBytes - overhead);

  if (targetBytes <= 0 || initialBlob.size <= effectiveTargetBytes || format === "image/png") {
    return {
      blob: initialBlob,
      width: initialCanvas.width,
      height: initialCanvas.height,
      effectiveQuality: format === "image/png" ? null : maxQualityPct,
      fitted: false
    };
  }

  if (effectiveTargetBytes <= 0) {
    return {
      blob: initialBlob,
      width: initialCanvas.width,
      height: initialCanvas.height,
      effectiveQuality: maxQualityPct,
      fitted: false
    };
  }

  let bestBlob: Blob | null = null;
  let bestQuality: number | null = null;

  if (maxQualityPct > 10) {
    throwIfAborted(signal);
    const floorQuality = 10;
    const floorAttempt = encodeOpts
      ? await encode(initialCanvas, format, floorQuality / 100, encodeOpts)
      : await encode(initialCanvas, format, floorQuality / 100);
    throwIfAborted(signal);
    if (floorAttempt.size <= effectiveTargetBytes) {
      bestBlob = floorAttempt;
      bestQuality = floorQuality;

      let lo = floorQuality + 1;
      let hi = maxQualityPct - 1;
      let searchSteps = 0;
      while (lo <= hi && searchSteps < maxBinarySearchSteps) {
        throwIfAborted(signal);
        searchSteps += 1;
        const mid = Math.floor((lo + hi) / 2);
        const attempt = encodeOpts
          ? await encode(initialCanvas, format, mid / 100, encodeOpts)
          : await encode(initialCanvas, format, mid / 100);
        throwIfAborted(signal);
        if (attempt.size <= effectiveTargetBytes) {
          bestBlob = attempt;
          bestQuality = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
    }
  }

  if (bestBlob && bestQuality !== null) {
    return {
      blob: bestBlob,
      width: initialCanvas.width,
      height: initialCanvas.height,
      effectiveQuality: bestQuality,
      fitted: true
    };
  }

  let scale = 0.85;
  const downscaleQuality = 55;
  let downscaleSteps = 0;
  while (scale >= 0.25 && downscaleSteps < maxDownscaleSteps) {
    throwIfAborted(signal);
    downscaleSteps += 1;
    const scaled = resize(
      sourceCanvas,
      baseWidth * scale,
      baseHeight * scale,
      resizeMode,
      effectiveBg
    );
    let attempt: Blob;
    try {
      throwIfAborted(signal);
      attempt = encodeOpts
        ? await encode(scaled, format, downscaleQuality / 100, encodeOpts)
        : await encode(scaled, format, downscaleQuality / 100);
      throwIfAborted(signal);
    } catch (err) {
      scaled.width = 0;
      scaled.height = 0;
      throw err;
    }
    if (attempt.size <= effectiveTargetBytes) {
      return {
        blob: attempt,
        width: scaled.width,
        height: scaled.height,
        effectiveQuality: downscaleQuality,
        fitted: true,
        allocatedCanvas: scaled
      };
    }
    scaled.width = 0;
    scaled.height = 0;
    scale *= downscaleFactor;
  }

  return {
    blob: initialBlob,
    width: initialCanvas.width,
    height: initialCanvas.height,
    effectiveQuality: maxQualityPct,
    fitted: false
  };
}

export async function encodeCanvasWithTargetSize(
  sourceCanvas: HTMLCanvasElement,
  format: ExportFormat,
  qualityPct: number,
  targetKb: number,
  resizeMode: ResizeMode = "fit",
  effectiveBg = "transparent",
  metadata?: ExtractedMetadata | null,
  metadataPolicy: MetadataPolicy = DEFAULT_METADATA_POLICY,
  avifSpeed?: AvifEncodingSpeed,
  signal?: AbortSignal
): Promise<{ blob: Blob; width: number; height: number }> {
  throwIfAborted(signal);
  let outCanvas = sourceCanvas;
  let ownsCanvas = false;

  if (effectiveBg && effectiveBg !== "transparent") {
    outCanvas = flattenCanvasBackground(sourceCanvas, effectiveBg);
    ownsCanvas = true;
  }

  try {
    throwIfAborted(signal);
    const encodeOpts: EncodeCanvasOptions | undefined =
      format === "image/avif" && (avifSpeed || signal)
        ? {
            ...(avifSpeed ? { avifSpeed } : {}),
            ...(signal ? { signal } : {})
          }
        : undefined;
    const initialQuality = format === "image/png" ? undefined : qualityPct / 100;
    const initialBlob = encodeOpts
      ? await encodeCanvas(outCanvas, format, initialQuality, encodeOpts)
      : await encodeCanvas(outCanvas, format, initialQuality);
    throwIfAborted(signal);
    const targetBytes = targetKb > 0 ? targetKb * 1024 : 0;
    const metadataOverheadBytes = estimateMetadataOverheadBytes(metadata, format, metadataPolicy);

    let finalBlob = initialBlob;
    let width = outCanvas.width;
    let height = outCanvas.height;

    if (
      targetBytes > 0 &&
      initialBlob.size + metadataOverheadBytes > targetBytes &&
      format !== "image/png"
    ) {
      const fit = await fitCanvasToTargetSize({
        sourceCanvas,
        initialCanvas: outCanvas,
        initialBlob,
        format,
        maxQualityPct: qualityPct,
        targetBytes,
        metadataOverheadBytes,
        baseWidth: sourceCanvas.width,
        baseHeight: sourceCanvas.height,
        resizeMode,
        effectiveBg,
        avifSpeed,
        signal
      });
      if (fit.allocatedCanvas) {
        if (ownsCanvas) {
          outCanvas.width = 0;
          outCanvas.height = 0;
        }
        outCanvas = fit.allocatedCanvas;
        ownsCanvas = true;
      }
      throwIfAborted(signal);
      finalBlob = fit.blob;
      width = fit.width;
      height = fit.height;
    }

    if (metadata && metadataPolicy !== "strip_all") {
      throwIfAborted(signal);
      const injected = await injectImageMetadata(finalBlob, format, metadata, metadataPolicy);
      throwIfAborted(signal);
      finalBlob = injected.blob;
    }

    return { blob: finalBlob, width, height };
  } finally {
    if (ownsCanvas) {
      outCanvas.width = 0;
      outCanvas.height = 0;
    }
  }
}

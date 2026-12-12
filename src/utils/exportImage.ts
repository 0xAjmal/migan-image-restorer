import { resizeCanvas, type ResizeMode } from "./imageOps";
import {
  DEFAULT_METADATA_POLICY,
  estimateMetadataOverheadBytes,
  injectImageMetadata,
  type ExtractedMetadata,
  type MetadataPolicy
} from "./imageMetadata";

export type ExportFormat = "image/png" | "image/jpeg" | "image/webp";

export function extensionForFormat(format: ExportFormat): string {
  return format === "image/jpeg" ? "jpg" : format === "image/webp" ? "webp" : "png";
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export function encodeCanvas(canvas: HTMLCanvasElement, format: ExportFormat, quality?: number): Promise<Blob> {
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
    effectiveBg
  } = options;
  const encode = options.encode ?? encodeCanvas;
  const resize = options.resize ?? resizeCanvas;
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

  let lo = 10;
  let hi = maxQualityPct;
  let bestBlob: Blob | null = null;
  let bestQuality: number | null = null;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const attempt = await encode(initialCanvas, format, mid / 100);
    if (attempt.size <= effectiveTargetBytes) {
      bestBlob = attempt;
      bestQuality = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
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
  while (scale >= 0.25) {
    const scaled = resize(
      sourceCanvas,
      baseWidth * scale,
      baseHeight * scale,
      resizeMode,
      effectiveBg
    );
    let attempt: Blob;
    try {
      attempt = await encode(scaled, format, downscaleQuality / 100);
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
    scale *= 0.8;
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
  metadataPolicy: MetadataPolicy = DEFAULT_METADATA_POLICY
): Promise<{ blob: Blob; width: number; height: number }> {
  let outCanvas = sourceCanvas;
  let ownsCanvas = false;

  if (effectiveBg && effectiveBg !== "transparent") {
    outCanvas = flattenCanvasBackground(sourceCanvas, effectiveBg);
    ownsCanvas = true;
  }

  try {
    const initialBlob = await encodeCanvas(
      outCanvas,
      format,
      format === "image/png" ? undefined : qualityPct / 100
    );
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
        effectiveBg
      });
      if (fit.allocatedCanvas) {
        if (ownsCanvas) {
          outCanvas.width = 0;
          outCanvas.height = 0;
        }
        outCanvas = fit.allocatedCanvas;
        ownsCanvas = true;
      }
      finalBlob = fit.blob;
      width = fit.width;
      height = fit.height;
    }

    if (metadata && metadataPolicy !== "strip_all") {
      const injected = await injectImageMetadata(finalBlob, format, metadata, metadataPolicy);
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

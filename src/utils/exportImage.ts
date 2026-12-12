import { resizeCanvas, type ResizeMode } from "./imageOps";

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

  if (targetBytes <= 0 || initialBlob.size <= targetBytes || format === "image/png") {
    return {
      blob: initialBlob,
      width: initialCanvas.width,
      height: initialCanvas.height,
      effectiveQuality: format === "image/png" ? null : maxQualityPct,
      fitted: false
    };
  }

  let bestBlob: Blob | null = null;
  let bestQuality: number | null = null;

  if (maxQualityPct > 10) {
    const floorQuality = 10;
    const floorAttempt = await encode(initialCanvas, format, floorQuality / 100);
    if (floorAttempt.size <= targetBytes) {
      bestBlob = floorAttempt;
      bestQuality = floorQuality;

      let lo = floorQuality + 1;
      let hi = maxQualityPct - 1;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const attempt = await encode(initialCanvas, format, mid / 100);
        if (attempt.size <= targetBytes) {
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
    if (attempt.size <= targetBytes) {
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
  effectiveBg = "transparent"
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

    if (targetBytes > 0 && initialBlob.size > targetBytes && format !== "image/png") {
      const fit = await fitCanvasToTargetSize({
        sourceCanvas,
        initialCanvas: outCanvas,
        initialBlob,
        format,
        maxQualityPct: qualityPct,
        targetBytes,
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
      return { blob: fit.blob, width: fit.width, height: fit.height };
    }

    const width = outCanvas.width;
    const height = outCanvas.height;
    return { blob: initialBlob, width, height };
  } finally {
    if (ownsCanvas) {
      outCanvas.width = 0;
      outCanvas.height = 0;
    }
  }
}

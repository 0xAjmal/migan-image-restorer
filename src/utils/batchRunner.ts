import { WorkerInferenceError, type WorkerErrorPayload } from "../types/inference";
import { applySharpenAndGrain } from "./compositing";
import { applyAlphaMatteToRgba, refineAlphaMatte } from "./cutout";
import { encodeCanvasWithTargetSize, type ExportFormat } from "./exportImage";
import {
  applyCanvasAdjustments,
  DEFAULT_ADJUSTMENTS,
  drawTextOnCanvas,
  flipCanvas,
  isDefaultAdjustments as isDefaultImageAdjustments,
  resizeCanvas,
  rotateCanvas,
  type AdjustmentValues,
  type ResizeMode
} from "./imageOps";
import { buildDeterministicOutputName, deduplicateFilenames } from "./zipPackager";

export const BATCH_MAX_SOURCE_PIXELS = 64_000_000;
export const BATCH_MAX_OUTPUT_PIXELS = 64_000_000;

export type BatchEnhanceMode = "span2x" | "span4x" | "denoise" | "face_restore" | "sharpen" | "sharpen_grain";
export type BatchItemStatus = "queued" | "processing" | "done" | "error" | "cancelled";
export type BatchRotateDeg = 0 | 90 | 180 | 270;
export type BatchBgMode = "transparent" | "white" | "black" | "custom";
export type BatchWatermarkPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "center"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export interface BatchRecipe {
  cutout: {
    enabled: boolean;
    threshold: number;
    feather: number;
  };
  enhancement: {
    enabled: boolean;
    mode: BatchEnhanceMode;
    detailAmount: number;
    grainAmount: number;
    blendAmount?: number;
    fidelityAmount?: number;
  };
  color: {
    enabled: boolean;
    adjustments: AdjustmentValues;
  };
  transform: {
    enabled: boolean;
    resizeEnabled: boolean;
    width: number;
    height: number;
    mode: ResizeMode;
    rotateDeg: BatchRotateDeg;
    flipH: boolean;
    flipV: boolean;
  };
  watermark: {
    enabled: boolean;
    text: string;
    position: BatchWatermarkPosition;
    fontSize: number;
    opacity: number;
    color: string;
    strokeColor: string;
  };
  export: {
    format: ExportFormat;
    quality: number;
    targetKb: string;
    suffix: string;
    bgMode: BatchBgMode;
    customBg: string;
  };
}

export const DEFAULT_BATCH_RECIPE: BatchRecipe = {
  cutout: {
    enabled: false,
    threshold: 50,
    feather: 2
  },
  enhancement: {
    enabled: false,
    mode: "span2x",
    detailAmount: 45,
    grainAmount: 14,
    blendAmount: 85,
    fidelityAmount: 70
  },
  color: {
    enabled: false,
    adjustments: { ...DEFAULT_ADJUSTMENTS }
  },
  transform: {
    enabled: false,
    resizeEnabled: true,
    width: 1080,
    height: 1080,
    mode: "fit",
    rotateDeg: 0,
    flipH: false,
    flipV: false
  },
  watermark: {
    enabled: false,
    text: "KROMA STUDIO",
    position: "bottom-right",
    fontSize: 32,
    opacity: 70,
    color: "#ffffff",
    strokeColor: "#000000"
  },
  export: {
    format: "image/webp",
    quality: 90,
    targetKb: "",
    suffix: "-restored",
    bgMode: "transparent",
    customBg: "#f4f4f5"
  }
};

export interface BatchQueueItem {
  id: string;
  file: File;
  name: string;
  fileSize: number;
  width: number;
  height: number;
  thumbnailUrl: string;
  outputThumbnailUrl?: string;
  status: BatchItemStatus;
  progress: number;
  stageLabel: string;
  error?: string;
  outputBlob?: Blob;
  outputName?: string;
  outputWidth?: number;
  outputHeight?: number;
  outputSize?: number;
  appliedRecipeHash?: string;
}

export class BatchCancelledError extends Error {
  constructor(message = "Batch cancelled by user.") {
    super(message);
    this.name = "BatchCancelledError";
  }
}

export interface BatchItemUpdate {
  status?: BatchItemStatus;
  progress?: number;
  stageLabel?: string;
  error?: string;
  inferenceError?: WorkerErrorPayload;
  outputBlob?: Blob;
  outputThumbnailUrl?: string;
  outputName?: string;
  outputWidth?: number;
  outputHeight?: number;
  outputSize?: number;
  appliedRecipeHash?: string;
}

export interface BatchRunSummary {
  completed: number;
  failed: number;
  cancelled: boolean;
  lastInferenceError?: {
    itemId: string;
    itemName: string;
    error: WorkerErrorPayload;
  };
}

export interface BatchEnhanceWorkerResult {
  rgba: ArrayBuffer;
  width: number;
  height: number;
  facesDetected?: number;
}

export interface BatchCutoutWorkerResult {
  alpha: ArrayBuffer;
  width: number;
  height: number;
}

export interface BatchRunnerDeps {
  decodeFile: (file: File) => Promise<HTMLCanvasElement>;
  runEnhanceWorker: (params: {
    modelKey: "span2x" | "span4x" | "denoise" | "face_restore";
    width: number;
    height: number;
    imageRgba: ArrayBuffer;
    blendPct?: number;
    fidelityPct?: number;
    signal: AbortSignal;
    onProgress: (pct: number, label: string) => void;
  }) => Promise<BatchEnhanceWorkerResult>;
  runSharpenWorker?: (params: {
    width: number;
    height: number;
    detailPct: number;
    grainPct: number;
    imageRgba: ArrayBuffer;
    signal: AbortSignal;
  }) => Promise<BatchEnhanceWorkerResult>;
  runCutoutWorker?: (params: {
    width: number;
    height: number;
    imageRgba: ArrayBuffer;
    signal: AbortSignal;
    onProgress: (pct: number, label: string) => void;
  }) => Promise<BatchCutoutWorkerResult>;
  encodeOutput?: (
    canvas: HTMLCanvasElement,
    recipe: BatchRecipe
  ) => Promise<{ blob: Blob; width: number; height: number }>;
  applyColor?: (canvas: HTMLCanvasElement, adj: AdjustmentValues) => HTMLCanvasElement;
  applySharpen?: (
    canvas: HTMLCanvasElement,
    detailAmount: number,
    grainAmount: number,
    signal?: AbortSignal
  ) => HTMLCanvasElement | Promise<HTMLCanvasElement>;
  applyTransform?: (
    canvas: HTMLCanvasElement,
    transform: BatchRecipe["transform"],
    effectiveBg: string
  ) => HTMLCanvasElement;
  applyWatermark?: (
    canvas: HTMLCanvasElement,
    watermark: BatchRecipe["watermark"]
  ) => HTMLCanvasElement;
  createCanvasFromRgba?: (rgba: ArrayBuffer, width: number, height: number) => HTMLCanvasElement;
  extractRgbaBuffer?: (canvas: HTMLCanvasElement) => ArrayBuffer;
}

export function isDefaultAdjustments(a: AdjustmentValues): boolean {
  return isDefaultImageAdjustments(a);
}

/**
 * Synchronous, deterministic, dependency-free hash of a BatchRecipe.
 * Serializes all recipe fields in a fixed canonical order and produces a 16-char hex digest.
 */
export function computeRecipeHash(recipe: BatchRecipe): string {
  const canonical = JSON.stringify([
    [
      recipe.cutout.enabled,
      recipe.cutout.threshold,
      recipe.cutout.feather
    ],
    [
      recipe.enhancement.enabled,
      recipe.enhancement.mode,
      recipe.enhancement.detailAmount,
      recipe.enhancement.grainAmount,
      recipe.enhancement.blendAmount ?? 85,
      recipe.enhancement.fidelityAmount ?? 70
    ],
    [
      recipe.color.enabled,
      recipe.color.adjustments.shadows,
      recipe.color.adjustments.highlights,
      recipe.color.adjustments.whites,
      recipe.color.adjustments.blacks,
      recipe.color.adjustments.vibrance,
      recipe.color.adjustments.brightness,
      recipe.color.adjustments.contrast,
      recipe.color.adjustments.saturation,
      recipe.color.adjustments.exposure,
      recipe.color.adjustments.temperature,
      recipe.color.adjustments.tint,
      recipe.color.adjustments.grayscale,
      recipe.color.adjustments.vignette,
      recipe.color.adjustments.blur,
      recipe.color.adjustments.pixelate
    ],
    [
      recipe.transform.enabled,
      recipe.transform.resizeEnabled,
      recipe.transform.width,
      recipe.transform.height,
      recipe.transform.mode,
      recipe.transform.rotateDeg,
      recipe.transform.flipH,
      recipe.transform.flipV
    ],
    [
      recipe.watermark.enabled,
      recipe.watermark.text,
      recipe.watermark.position,
      recipe.watermark.fontSize,
      recipe.watermark.opacity,
      recipe.watermark.color,
      recipe.watermark.strokeColor
    ],
    [
      recipe.export.format,
      recipe.export.quality,
      recipe.export.targetKb,
      recipe.export.suffix,
      recipe.export.bgMode,
      normalizeHexColor(recipe.export.customBg, "#ffffff")
    ]
  ]);

  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < canonical.length; i++) {
    const ch = canonical.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function isBatchItemOutdated(item: BatchQueueItem, currentRecipeHash: string): boolean {
  return item.status === "done" && item.appliedRecipeHash !== currentRecipeHash;
}

export function computeBatchProgressPct(
  finishedCount: number,
  activeItemProgress: number,
  totalCount: number
): number {
  if (totalCount <= 0) return 0;
  const clampedFinished = Math.max(0, Math.min(totalCount, finishedCount));
  const clampedActive = clampedFinished >= totalCount ? 0 : Math.max(0, Math.min(100, activeItemProgress));
  return Math.max(0, Math.min(100, Math.round(((clampedFinished + clampedActive / 100) / totalCount) * 100)));
}

export function computeBatchEtaMs(
  recentDurationsMs: number[],
  finishedCount: number,
  activeItemProgress: number,
  totalCount: number
): number | null {
  if (recentDurationsMs.length === 0 || totalCount <= 0 || finishedCount >= totalCount) {
    return null;
  }
  const validDurations = recentDurationsMs.filter(d => Number.isFinite(d) && d > 0);
  if (validDurations.length === 0) return null;
  const avgMs = validDurations.reduce((sum, d) => sum + d, 0) / validDurations.length;
  const clampedActive = Math.max(0, Math.min(100, activeItemProgress));
  const remainingWork = Math.max(0, totalCount - finishedCount - clampedActive / 100);
  if (remainingWork <= 0) return 0;
  return Math.round(remainingWork * avgMs);
}

export function formatBatchEta(etaMs: number | null): string | null {
  if (etaMs === null || !Number.isFinite(etaMs) || etaMs < 0) return null;
  const totalSec = Math.max(1, Math.ceil(etaMs / 1000));
  if (totalSec < 60) return `~${totalSec}s left`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `~${mins}m ${secs}s left` : `~${mins}m left`;
}

export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export function normalizeHexColor(value: string, fallback = "#ffffff"): string {
  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const r = trimmed[1];
    const g = trimmed[2];
    const b = trimmed[3];
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  return fallback;
}

export function resolveEffectiveBg(
  format: ExportFormat,
  bgMode: BatchBgMode,
  customBg = "#ffffff"
): string {
  if (format === "image/jpeg" && bgMode === "transparent") return "#ffffff";
  if (bgMode === "white") return "#ffffff";
  if (bgMode === "black") return "#000000";
  if (bgMode === "custom") return normalizeHexColor(customBg, "#ffffff");
  return "transparent";
}

export function decodeFileToCanvas(file: File): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (w * h > BATCH_MAX_SOURCE_PIXELS) {
        reject(
          new Error(
            `Image (${w.toLocaleString()} × ${h.toLocaleString()} = ${((w * h) / 1e6).toFixed(1)} MP) exceeds the ${(BATCH_MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`
          )
        );
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) {
        releaseCanvas(canvas);
        reject(new Error("Could not initialize 2D canvas context."));
        return;
      }
      ctx.drawImage(img, 0, 0);
      resolve(canvas);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode image "${file.name}".`));
    };
    img.src = url;
  });
}

/**
 * Decodes an image file just enough to read its original dimensions and produce
 * a lightweight downscaled thumbnail blob URL (<= maxDim px), immediately releasing
 * any temporary canvas so queued items never retain full-resolution bitmaps.
 */
export function inspectFileForQueue(
  file: File,
  maxDim = 96
): Promise<{ width: number; height: number; thumbnailUrl: string }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const scale = Math.min(1, maxDim / Math.max(1, w, h));
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      const thumbCanvas = document.createElement("canvas");
      thumbCanvas.width = tw;
      thumbCanvas.height = th;
      const ctx = thumbCanvas.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "medium";
        ctx.drawImage(img, 0, 0, tw, th);
      }
      URL.revokeObjectURL(url);

      thumbCanvas.toBlob(
        blob => {
          releaseCanvas(thumbCanvas);
          const thumbnailUrl = blob ? URL.createObjectURL(blob) : "";
          resolve({ width: w, height: h, thumbnailUrl });
        },
        "image/jpeg",
        0.75
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode image "${file.name}".`));
    };
    img.src = url;
  });
}

function defaultApplySharpen(
  src: HTMLCanvasElement,
  detailAmount: number,
  grainAmount: number
): HTMLCanvasElement {
  const w = src.width;
  const h = src.height;
  const ctx = src.getContext("2d", { willReadFrequently: true })!;
  const imgData = ctx.getImageData(0, 0, w, h);
  const outData = applySharpenAndGrain(imgData.data, w, h, detailAmount, grainAmount);
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.putImageData(new ImageData(outData, w, h), 0, 0);
  return out;
}

function defaultApplyTransform(
  src: HTMLCanvasElement,
  transform: BatchRecipe["transform"],
  effectiveBg: string
): HTMLCanvasElement {
  let current = src;
  let ownsCurrent = false;

  if (transform.rotateDeg !== 0) {
    const rotated = rotateCanvas(current, transform.rotateDeg);
    if (ownsCurrent) releaseCanvas(current);
    current = rotated;
    ownsCurrent = true;
  }

  if (transform.flipH || transform.flipV) {
    const flipped = flipCanvas(current, transform.flipH, transform.flipV);
    if (ownsCurrent) releaseCanvas(current);
    current = flipped;
    ownsCurrent = true;
  }

  if (transform.resizeEnabled && transform.width > 0 && transform.height > 0) {
    const targetW = Math.max(1, Math.min(8192, Math.round(transform.width)));
    const targetH = Math.max(1, Math.min(8192, Math.round(transform.height)));
    if (targetW * targetH > BATCH_MAX_OUTPUT_PIXELS) {
      if (ownsCurrent) releaseCanvas(current);
      throw new Error(
        `Resize target (${targetW.toLocaleString()} × ${targetH.toLocaleString()}) exceeds the ${(BATCH_MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`
      );
    }
    const resized = resizeCanvas(current, targetW, targetH, transform.mode, effectiveBg);
    if (ownsCurrent) releaseCanvas(current);
    current = resized;
    ownsCurrent = true;
  }

  return current;
}

function watermarkAnchor(position: BatchWatermarkPosition): {
  xPct: number;
  yPct: number;
  align: CanvasTextAlign;
} {
  switch (position) {
    case "top-left":
      return { xPct: 4, yPct: 7, align: "left" };
    case "top-center":
      return { xPct: 50, yPct: 7, align: "center" };
    case "top-right":
      return { xPct: 96, yPct: 7, align: "right" };
    case "center":
      return { xPct: 50, yPct: 50, align: "center" };
    case "bottom-left":
      return { xPct: 4, yPct: 93, align: "left" };
    case "bottom-center":
      return { xPct: 50, yPct: 93, align: "center" };
    case "bottom-right":
    default:
      return { xPct: 96, yPct: 93, align: "right" };
  }
}

export function defaultApplyWatermark(
  src: HTMLCanvasElement,
  watermark: BatchRecipe["watermark"]
): HTMLCanvasElement {
  const text = watermark.text.trim();
  if (!text) return src;
  const anchor = watermarkAnchor(watermark.position);
  const minDim = Math.max(1, Math.min(src.width, src.height));
  const scaledFontSize = Math.max(10, Math.round((watermark.fontSize / 1000) * minDim));
  const opacity = Math.max(0, Math.min(100, watermark.opacity)) / 100;
  return drawTextOnCanvas(src, {
    text,
    xPct: anchor.xPct,
    yPct: anchor.yPct,
    fontSize: scaledFontSize,
    fontFamily: "Manrope",
    color: watermark.color || "#ffffff",
    strokeColor: watermark.strokeColor || "none",
    align: anchor.align,
    opacity
  });
}

function defaultCreateCanvasFromRgba(rgba: ArrayBuffer, width: number, height: number): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  out.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
  return out;
}

function defaultExtractRgbaBuffer(canvas: HTMLCanvasElement): ArrayBuffer {
  const data = canvas
    .getContext("2d", { willReadFrequently: true })!
    .getImageData(0, 0, canvas.width, canvas.height).data;
  if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
    return data.buffer;
  }
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
}

/**
 * Sequential batch processor. Processes one image at a time, decoding only the
 * active File to a temporary canvas and releasing intermediate canvases immediately.
 */
export class BatchQueueRunner {
  private readonly deps: BatchRunnerDeps;

  constructor(deps: BatchRunnerDeps) {
    this.deps = deps;
  }

  async run(
    items: BatchQueueItem[],
    recipe: BatchRecipe,
    onItemUpdate: (itemId: string, patch: BatchItemUpdate) => void,
    signal: AbortSignal,
    allQueueItems?: BatchQueueItem[]
  ): Promise<BatchRunSummary> {
    const effectiveBg = resolveEffectiveBg(
      recipe.export.format,
      recipe.export.bgMode,
      recipe.export.customBg
    );
    const recipeHash = computeRecipeHash(recipe);
    const applyColorFn = this.deps.applyColor ?? ((c, adj) => applyCanvasAdjustments(c, adj));
    const applyTransformFn = this.deps.applyTransform ?? defaultApplyTransform;
    const applyWatermarkFn = this.deps.applyWatermark ?? defaultApplyWatermark;
    const createCanvasFromRgbaFn = this.deps.createCanvasFromRgba ?? defaultCreateCanvasFromRgba;
    const extractRgbaBufferFn = this.deps.extractRgbaBuffer ?? defaultExtractRgbaBuffer;
    const encodeOutputFn =
      this.deps.encodeOutput ??
      ((canvas, r) =>
        encodeCanvasWithTargetSize(
          canvas,
          r.export.format,
          r.export.quality,
          Number(r.export.targetKb) || 0,
          r.transform.mode,
          effectiveBg
        ));

    // Precompute deterministic output names across the entire queue
    const nameSource = allQueueItems ?? items;
    const rawNames = nameSource.map(it =>
      buildDeterministicOutputName(it.name, recipe.export.suffix, recipe.export.format)
    );
    const uniqueNames = deduplicateFilenames(rawNames);
    const outputNameById = new Map<string, string>();
    nameSource.forEach((it, idx) => outputNameById.set(it.id, uniqueNames[idx]));

    let completed = 0;
    let failed = 0;
    let cancelled = false;
    let lastInferenceError: BatchRunSummary["lastInferenceError"];

    for (const item of items) {
      if (signal.aborted) {
        cancelled = true;
        break;
      }

      onItemUpdate(item.id, {
        status: "processing",
        progress: 5,
        stageLabel: "Decoding…",
        error: undefined
      });

      let workingCanvas: HTMLCanvasElement | null = null;

      try {
        // Guard source pixel limit before decoding full bitmap
        if (item.width > 0 && item.height > 0 && item.width * item.height > BATCH_MAX_SOURCE_PIXELS) {
          throw new Error(
            `Image (${item.width.toLocaleString()} × ${item.height.toLocaleString()} = ${((item.width * item.height) / 1e6).toFixed(1)} MP) exceeds the ${(BATCH_MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`
          );
        }

        // Guard upscaled output pixel limit early before allocating/transferring
        if (
          recipe.enhancement.enabled &&
          (recipe.enhancement.mode === "span2x" || recipe.enhancement.mode === "span4x") &&
          item.width > 0 &&
          item.height > 0
        ) {
          const scale = recipe.enhancement.mode === "span4x" ? 4 : 2;
          const outW = item.width * scale;
          const outH = item.height * scale;
          const outPixels = outW * outH;
          if (outPixels > BATCH_MAX_OUTPUT_PIXELS) {
            throw new Error(
              `Upscaled output (${outW.toLocaleString()} × ${outH.toLocaleString()} = ${(outPixels / 1e6).toFixed(1)} MP) exceeds the ${(BATCH_MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard. Disable ${scale}× upscale or use a smaller image.`
            );
          }
        }

        workingCanvas = await this.deps.decodeFile(item.file);
        if (signal.aborted) throw new BatchCancelledError();

        if (workingCanvas.width * workingCanvas.height > BATCH_MAX_SOURCE_PIXELS) {
          throw new Error(
            `Image (${workingCanvas.width.toLocaleString()} × ${workingCanvas.height.toLocaleString()}) exceeds the ${(BATCH_MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`
          );
        }

        // Step 1: Background Cutout (ORMBG local worker + alpha matte refinement)
        if (recipe.cutout.enabled) {
          if (!this.deps.runCutoutWorker) {
            throw new Error("Background cutout worker is not configured.");
          }
          onItemUpdate(item.id, { progress: 12, stageLabel: "Removing background…" });
          const srcBuf = extractRgbaBufferFn(workingCanvas);
          const srcRgba = new Uint8ClampedArray(srcBuf);
          const workerBuf = srcBuf.slice(0);
          const w = workingCanvas.width;
          const h = workingCanvas.height;

          const cutoutRes = await this.deps.runCutoutWorker({
            width: w,
            height: h,
            imageRgba: workerBuf,
            signal,
            onProgress: (pct, label) => {
              const mapped = 12 + Math.round((pct / 100) * 20);
              onItemUpdate(item.id, {
                progress: Math.min(32, mapped),
                stageLabel: label || `Removing background · ${pct}%`
              });
            }
          });
          if (signal.aborted) throw new BatchCancelledError();

          const rawAlpha = new Uint8ClampedArray(cutoutRes.alpha);
          const refinedMatte = refineAlphaMatte(
            rawAlpha,
            cutoutRes.width,
            cutoutRes.height,
            recipe.cutout.threshold,
            recipe.cutout.feather
          );
          const cutoutRgba = applyAlphaMatteToRgba(srcRgba, refinedMatte);
          const next = createCanvasFromRgbaFn(
            cutoutRgba.buffer as ArrayBuffer,
            cutoutRes.width,
            cutoutRes.height
          );
          releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 2: Color & Tone adjustments
        if (recipe.color.enabled && !isDefaultAdjustments(recipe.color.adjustments)) {
          onItemUpdate(item.id, { progress: 36, stageLabel: "Color & Tone…" });
          const next = applyColorFn(workingCanvas, recipe.color.adjustments);
          if (next !== workingCanvas) releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 3: Enhancement (CPU sharpen or AI Upscale / 1x Denoise / 1x Face Restore via shared worker)
        let completionLabel = "Done";
        if (recipe.enhancement.enabled) {
          const mode = recipe.enhancement.mode;
          if (mode === "sharpen" || mode === "sharpen_grain") {
            onItemUpdate(item.id, { progress: 50, stageLabel: "Sharpening…" });
            const grain = mode === "sharpen_grain" ? recipe.enhancement.grainAmount : 0;
            let next: HTMLCanvasElement;
            if (this.deps.applySharpen) {
              next = await this.deps.applySharpen(
                workingCanvas,
                recipe.enhancement.detailAmount,
                grain,
                signal
              );
            } else if (this.deps.runSharpenWorker) {
              const rgbaBuf = extractRgbaBufferFn(workingCanvas);
              const sharpened = await this.deps.runSharpenWorker({
                width: workingCanvas.width,
                height: workingCanvas.height,
                detailPct: recipe.enhancement.detailAmount,
                grainPct: grain,
                imageRgba: rgbaBuf,
                signal
              });
              if (signal.aborted) throw new BatchCancelledError();
              next = createCanvasFromRgbaFn(sharpened.rgba, sharpened.width, sharpened.height);
            } else {
              next = defaultApplySharpen(workingCanvas, recipe.enhancement.detailAmount, grain);
            }
            if (next !== workingCanvas) releaseCanvas(workingCanvas);
            workingCanvas = next;
          } else {
            const scale = mode === "span4x" ? 4 : mode === "span2x" ? 2 : 1;
            const outW = workingCanvas.width * scale;
            const outH = workingCanvas.height * scale;
            const outPixels = outW * outH;
            if (outPixels > BATCH_MAX_OUTPUT_PIXELS) {
              throw new Error(
                `Upscaled output (${outW.toLocaleString()} × ${outH.toLocaleString()} = ${(outPixels / 1e6).toFixed(1)} MP) exceeds the ${(BATCH_MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard. Disable ${scale}× upscale or use a smaller image.`
              );
            }

            const defaultActionLabel =
              mode === "denoise"
                ? "Denoising 1×"
                : mode === "face_restore"
                ? "Restoring faces"
                : `Upscaling ${scale}×`;
            onItemUpdate(item.id, { progress: 40, stageLabel: `${defaultActionLabel} · 0%` });
            const rgbaBuf = extractRgbaBufferFn(workingCanvas);
            const w = workingCanvas.width;
            const h = workingCanvas.height;

            const enhanced = await this.deps.runEnhanceWorker({
              modelKey: mode,
              width: w,
              height: h,
              imageRgba: rgbaBuf,
              blendPct: recipe.enhancement.blendAmount ?? 85,
              fidelityPct: recipe.enhancement.fidelityAmount ?? 70,
              signal,
              onProgress: (pct, label) => {
                // Map worker 0..100% into item 40..78%
                const mapped = 40 + Math.round((pct / 100) * 38);
                onItemUpdate(item.id, {
                  progress: Math.min(78, mapped),
                  stageLabel: label || `${defaultActionLabel} · ${pct}%`
                });
              }
            });
            if (signal.aborted) throw new BatchCancelledError();

            if (mode === "face_restore" && enhanced.facesDetected === 0) {
              completionLabel = "Done · No faces found";
            } else {
              const next = createCanvasFromRgbaFn(enhanced.rgba, enhanced.width, enhanced.height);
              releaseCanvas(workingCanvas);
              workingCanvas = next;
            }
          }
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 4: Resize & Rotate
        if (recipe.transform.enabled) {
          onItemUpdate(item.id, { progress: 82, stageLabel: "Resizing & rotating…" });
          const next = applyTransformFn(workingCanvas, recipe.transform, effectiveBg);
          if (next !== workingCanvas) releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 5: Watermark (applied after transform so text scales against final dimensions)
        if (recipe.watermark.enabled && recipe.watermark.text.trim()) {
          onItemUpdate(item.id, { progress: 88, stageLabel: "Watermarking…" });
          const next = applyWatermarkFn(workingCanvas, recipe.watermark);
          if (next !== workingCanvas) releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 6: Export encoding
        onItemUpdate(item.id, { progress: 93, stageLabel: "Encoding…" });
        const encoded = await encodeOutputFn(workingCanvas, recipe);
        if (signal.aborted) throw new BatchCancelledError();

        const outputName =
          outputNameById.get(item.id) ??
          buildDeterministicOutputName(item.name, recipe.export.suffix, recipe.export.format);

        onItemUpdate(item.id, {
          status: "done",
          progress: 100,
          stageLabel: completionLabel,
          error: undefined,
          outputBlob: encoded.blob,
          outputName,
          outputWidth: encoded.width,
          outputHeight: encoded.height,
          outputSize: encoded.blob.size,
          appliedRecipeHash: recipeHash
        });
        completed += 1;
      } catch (err) {
        if (err instanceof BatchCancelledError || signal.aborted) {
          onItemUpdate(item.id, {
            status: "cancelled",
            progress: 0,
            stageLabel: "Cancelled",
            error: undefined
          });
          cancelled = true;
          break;
        }
        const detail = err instanceof Error ? err.message : String(err);
        let inferenceError: WorkerErrorPayload | undefined;
        if (err instanceof WorkerInferenceError) {
          inferenceError = {
            message: err.message,
            code: err.code,
            operation: err.operation,
            modelKey: err.modelKey,
            engine: err.engine
          };
          lastInferenceError = {
            itemId: item.id,
            itemName: item.name,
            error: inferenceError
          };
        }
        onItemUpdate(item.id, {
          status: "error",
          progress: 0,
          stageLabel: "Failed",
          error: detail,
          ...(inferenceError ? { inferenceError } : {})
        });
        failed += 1;
      } finally {
        // Always release the temporary canvas immediately after encoding or error
        releaseCanvas(workingCanvas);
        workingCanvas = null;
      }
    }

    return {
      completed,
      failed,
      cancelled,
      ...(lastInferenceError ? { lastInferenceError } : {})
    };
  }
}

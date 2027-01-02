import { MAX_SOURCE_PIXELS } from "../types/document";
import { WorkerInferenceError, type WorkerErrorPayload } from "../types/inference";
import { applySharpenAndGrain } from "./compositing";
import {
  applyAlphaMatteToRgba,
  compositeCutoutResult,
  decontaminateForegroundRgba,
  DEFAULT_CUTOUT_OUTLINE,
  DEFAULT_CUTOUT_TRIM,
  refineAlphaMatte,
  type CutoutOutlineOptions,
  type CutoutPostProcessOptions,
  type CutoutTrimOptions
} from "./cutout";
import type { AvifEncodingSpeed } from "./avifEncoder";
import { encodeCanvasWithTargetSize, type ExportFormat } from "./exportImage";
import { classifyImageFile, isSupportedImageFile, normalizeImageMimeType } from "./fileImport";
import { decodeImageFile, getBatchDefaultImportOptions } from "./imageDecoder";
import {
  DEFAULT_METADATA_POLICY,
  extractImageMetadata,
  type ExtractedMetadata,
  type MetadataPolicy
} from "./imageMetadata";
import {
  applyCanvasAdjustments,
  DEFAULT_ADJUSTMENTS,
  drawTextOnCanvas,
  flipCanvas,
  isDefaultAdjustments as isDefaultImageAdjustments,
  isDefaultCurves,
  isDefaultHsl,
  isDefaultLevels,
  resizeCanvas,
  rotateCanvas,
  type AdjustmentValues,
  type ResizeMode
} from "./imageOps";
import { ensureLutHydrated } from "./lutStorage";
import {
  buildTemplatedOutputPath,
  DEFAULT_NAMING_TEMPLATE,
  deduplicateFilenames
} from "./zipPackager";

export const BATCH_MAX_SOURCE_PIXELS = 64_000_000;
export const BATCH_MAX_OUTPUT_PIXELS = 64_000_000;
export const BATCH_MAX_ENHANCEMENT_STEPS = 4;
export const BATCH_WATERMARK_LOGO_MAX_DIM = 512;
export const BATCH_WATERMARK_LOGO_MAX_BYTES = 256 * 1024;
export const BATCH_IMPORT_CONCURRENCY = 4;

export type BatchEnhanceMode = "span2x" | "span4x" | "denoise" | "face_restore" | "colorize" | "sharpen" | "sharpen_grain";
export type BatchItemStatus = "queued" | "processing" | "done" | "error" | "cancelled";
export type BatchRotateDeg = 0 | 90 | 180 | 270;
export type BatchBgMode = "transparent" | "white" | "black" | "custom";
export type BatchWatermarkKind = "text" | "logo";
export type BatchWatermarkLayout = "single" | "tiled";
export type BatchWatermarkPosition =
  | "top-left"
  | "top-center"
  | "top-right"
  | "center"
  | "bottom-left"
  | "bottom-center"
  | "bottom-right";

export interface BatchEnhanceStep {
  id: string;
  mode: BatchEnhanceMode;
  enabled: boolean;
  detailAmount: number;
  grainAmount: number;
  blendAmount: number;
  fidelityAmount: number;
  saturationAmount: number;
}

export function createBatchEnhanceStep(
  mode: BatchEnhanceMode,
  overrides: Partial<Omit<BatchEnhanceStep, "mode">> = {}
): BatchEnhanceStep {
  return {
    id: overrides.id ?? `step-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mode,
    enabled: overrides.enabled ?? true,
    detailAmount: overrides.detailAmount ?? 45,
    grainAmount: overrides.grainAmount ?? 14,
    blendAmount: overrides.blendAmount ?? 85,
    fidelityAmount: overrides.fidelityAmount ?? 70,
    saturationAmount: overrides.saturationAmount ?? 100
  };
}

export interface BatchRecipe {
  cutout: {
    enabled: boolean;
    threshold: number;
    feather: number;
    outline?: CutoutOutlineOptions;
    trimToSubject?: CutoutTrimOptions;
    shiftEdge?: number;
    decontaminate?: number;
  };
  enhancement: {
    enabled: boolean;
    steps: BatchEnhanceStep[];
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
    kind: BatchWatermarkKind;
    layout: BatchWatermarkLayout;
    text: string;
    position: BatchWatermarkPosition;
    fontSize: number;
    opacity: number;
    color: string;
    strokeColor: string;
    logoDataUrl: string;
    logoName: string;
    logoScale: number;
    tileSpacing: number;
    tileAngle: number;
  };
  export: {
    format: ExportFormat;
    quality: number;
    targetKb: string;
    suffix: string;
    namingTemplate: string;
    sequenceStart: number;
    sequencePad: number;
    bgMode: BatchBgMode;
    customBg: string;
    metadataPolicy: MetadataPolicy;
    avifSpeed?: AvifEncodingSpeed;
  };
}

export const DEFAULT_BATCH_RECIPE: BatchRecipe = {
  cutout: {
    enabled: false,
    threshold: 50,
    feather: 2,
    outline: { ...DEFAULT_CUTOUT_OUTLINE },
    trimToSubject: { ...DEFAULT_CUTOUT_TRIM }
  },
  enhancement: {
    enabled: false,
    steps: [
      {
        id: "step-1",
        mode: "span2x",
        enabled: true,
        detailAmount: 45,
        grainAmount: 14,
        blendAmount: 85,
        fidelityAmount: 70,
        saturationAmount: 100
      }
    ]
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
    kind: "text",
    layout: "single",
    text: "KROMA STUDIO",
    position: "bottom-right",
    fontSize: 32,
    opacity: 70,
    color: "#ffffff",
    strokeColor: "#000000",
    logoDataUrl: "",
    logoName: "",
    logoScale: 18,
    tileSpacing: 140,
    tileAngle: -30
  },
  export: {
    format: "image/webp",
    quality: 90,
    targetKb: "",
    suffix: "-restored",
    namingTemplate: DEFAULT_NAMING_TEMPLATE,
    sequenceStart: 1,
    sequencePad: 3,
    bgMode: "transparent",
    customBg: "#f4f4f5",
    metadataPolicy: DEFAULT_METADATA_POLICY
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
  included: boolean;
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
  rgba?: ArrayBuffer;
  alpha?: ArrayBuffer;
  width: number;
  height: number;
}

export interface BatchRunnerDeps {
  decodeFile: (file: File) => Promise<HTMLCanvasElement>;
  runEnhanceWorker: (params: {
    modelKey: "span2x" | "span4x" | "denoise" | "face_restore" | "colorize";
    width: number;
    height: number;
    imageRgba: ArrayBuffer;
    blendPct?: number;
    fidelityPct?: number;
    saturationPct?: number;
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
    postProcess?: CutoutPostProcessOptions;
    signal: AbortSignal;
    onProgress: (pct: number, label: string) => void;
  }) => Promise<BatchCutoutWorkerResult>;
  encodeOutput?: (
    canvas: HTMLCanvasElement,
    recipe: BatchRecipe,
    metadata?: ExtractedMetadata | null
  ) => Promise<{ blob: Blob; width: number; height: number }>;
  encodeOutputThumbnail?: (
    canvas: HTMLCanvasElement,
    effectiveBg: string,
    maxDim: number
  ) => Promise<string>;
  applyColor?: (canvas: HTMLCanvasElement, adj: AdjustmentValues) => HTMLCanvasElement;
  hydrateLut?: (id: string) => Promise<unknown>;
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
    watermark: BatchRecipe["watermark"],
    logoImage?: CanvasImageSource | null
  ) => HTMLCanvasElement;
  decodeWatermarkLogo?: (dataUrl: string) => Promise<CanvasImageSource>;
  createCanvasFromRgba?: (rgba: ArrayBuffer, width: number, height: number) => HTMLCanvasElement;
  extractRgbaBuffer?: (canvas: HTMLCanvasElement) => ArrayBuffer;
}

export function isDefaultAdjustments(a: AdjustmentValues): boolean {
  return isDefaultImageAdjustments(a);
}

export function computeCumulativeUpscaleFactor(recipe: BatchRecipe): number {
  if (!recipe.enhancement.enabled) return 1;
  let scale = 1;
  for (const step of recipe.enhancement.steps) {
    if (!step.enabled) continue;
    if (step.mode === "span4x") scale *= 4;
    else if (step.mode === "span2x") scale *= 2;
  }
  return scale;
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

function hashStringHex16(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

let cachedLogoDataUrl: string | null = null;
let cachedLogoDigest = "";

/**
 * Computes and caches a deterministic 16-char hex digest for watermark.logoDataUrl
 * in a bounded single-entry cache keyed by the exact string value.
 */
export function computeWatermarkLogoDigest(logoDataUrl: string): string {
  if (!logoDataUrl) return "";
  if (logoDataUrl === cachedLogoDataUrl) {
    return cachedLogoDigest;
  }
  const digest = hashStringHex16(logoDataUrl);
  cachedLogoDataUrl = logoDataUrl;
  cachedLogoDigest = digest;
  return digest;
}

/**
 * Synchronous, deterministic, dependency-free hash of a BatchRecipe.
 * Recursively serializes every recipe field in canonical sorted-key order and produces a 16-char hex digest.
 * Substitutes the cached digest for watermark.logoDataUrl so hashing stays O(1) with respect to logo size.
 * Excludes export naming template/sequence fields so renaming does not mark encoded outputs outdated.
 */
export function computeRecipeHash(recipe: BatchRecipe): string {
  const logoDataUrl = recipe.watermark?.logoDataUrl;
  const exportWithoutNaming = recipe.export
    ? {
        format: recipe.export.format,
        quality: recipe.export.quality,
        targetKb: recipe.export.targetKb,
        suffix: recipe.export.suffix,
        bgMode: recipe.export.bgMode,
        customBg: recipe.export.customBg,
        metadataPolicy: recipe.export.metadataPolicy
      }
    : recipe.export;
  const recipeForHash = {
    ...recipe,
    export: exportWithoutNaming,
    ...(typeof logoDataUrl === "string" && logoDataUrl.length > 0
      ? {
          watermark: {
            ...recipe.watermark,
            logoDataUrl: computeWatermarkLogoDigest(logoDataUrl)
          }
        }
      : {})
  };
  const canonical = JSON.stringify(canonicalizeValue(recipeForHash));
  return hashStringHex16(canonical);
}

export interface ResolveBatchOutputNamesOptions {
  presetName?: string;
  date?: Date;
}

export function resolveEffectiveNamingTemplate(exportCfg: BatchRecipe["export"]): string {
  if (typeof exportCfg.namingTemplate === "string") {
    return exportCfg.namingTemplate;
  }
  return `{name}${exportCfg.suffix ?? ""}`;
}

export function resolveBatchOutputNames(
  allQueueItems: readonly BatchQueueItem[],
  targetItems: readonly BatchQueueItem[],
  recipe: BatchRecipe,
  options?: ResolveBatchOutputNamesOptions
): Map<string, string> {
  const queueIndexById = new Map<string, number>();
  allQueueItems.forEach((it, idx) => queueIndexById.set(it.id, idx));
  const template = resolveEffectiveNamingTemplate(recipe.export);
  const exportDate = options?.date ?? new Date();
  const rawNames = targetItems.map((it, fallbackIdx) =>
    buildTemplatedOutputPath({
      originalName: it.name,
      template,
      format: recipe.export.format,
      queueIndex: queueIndexById.get(it.id) ?? fallbackIdx,
      sequenceStart: recipe.export.sequenceStart,
      sequencePad: recipe.export.sequencePad,
      date: exportDate,
      presetName: options?.presetName,
      width: it.outputWidth ?? it.width,
      height: it.outputHeight ?? it.height
    })
  );
  const uniqueNames = deduplicateFilenames(rawNames);
  const result = new Map<string, string>();
  targetItems.forEach((it, idx) => result.set(it.id, uniqueNames[idx]));
  return result;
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

export async function decodeFileToCanvas(
  file: File,
  signal?: AbortSignal
): Promise<HTMLCanvasElement> {
  if (!isSupportedImageFile(file)) {
    throw new Error(`Unsupported image file "${file.name}".`);
  }
  const kind = classifyImageFile(file) ?? "native";
  const defaults = getBatchDefaultImportOptions(kind);
  const decoded = await decodeImageFile(file, {
    ...defaults,
    maxPixels: BATCH_MAX_SOURCE_PIXELS,
    signal
  });
  return decoded.canvas;
}

export const BATCH_OUTPUT_THUMBNAIL_MAX_DIM = 96;

function drawThumbnailCanvas(
  source: CanvasImageSource,
  w: number,
  h: number,
  maxDim: number,
  fillBg?: string
): HTMLCanvasElement {
  const scale = Math.min(1, maxDim / Math.max(1, w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  const thumbCanvas = document.createElement("canvas");
  thumbCanvas.width = tw;
  thumbCanvas.height = th;
  const ctx = thumbCanvas.getContext("2d");
  if (ctx) {
    if (fillBg && fillBg !== "transparent") {
      ctx.fillStyle = fillBg;
      ctx.fillRect(0, 0, tw, th);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "medium";
    ctx.drawImage(source, 0, 0, tw, th);
  }
  return thumbCanvas;
}

function encodeCanvasThumbnail(
  thumbCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  mimeType: "image/jpeg" | "image/png" = "image/jpeg",
  quality = 0.75
): Promise<{ width: number; height: number; thumbnailUrl: string }> {
  return new Promise(resolve => {
    thumbCanvas.toBlob(
      blob => {
        releaseCanvas(thumbCanvas);
        const thumbnailUrl = blob ? URL.createObjectURL(blob) : "";
        resolve({ width, height, thumbnailUrl });
      },
      mimeType,
      mimeType === "image/jpeg" ? quality : undefined
    );
  });
}

async function defaultEncodeOutputThumbnail(
  canvas: HTMLCanvasElement,
  effectiveBg: string,
  maxDim = BATCH_OUTPUT_THUMBNAIL_MAX_DIM
): Promise<string> {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return "";
  }
  const w = canvas.width;
  const h = canvas.height;
  if (!(w > 0 && h > 0)) return "";
  let thumbCanvas: HTMLCanvasElement | null = null;
  try {
    const isTransparent = effectiveBg === "transparent";
    thumbCanvas = drawThumbnailCanvas(
      canvas,
      w,
      h,
      maxDim,
      isTransparent ? undefined : effectiveBg
    );
    const encoded = await encodeCanvasThumbnail(
      thumbCanvas,
      w,
      h,
      isTransparent ? "image/png" : "image/jpeg",
      0.75
    );
    thumbCanvas = null;
    return encoded.thumbnailUrl;
  } catch {
    releaseCanvas(thumbCanvas);
    return "";
  }
}

function revokeObjectUrlSafely(url: string | undefined): void {
  if (!url) return;
  if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    URL.revokeObjectURL(url);
  }
}

/**
 * Decodes an image file just enough to read its original dimensions and produce
 * a lightweight downscaled thumbnail blob URL (<= maxDim px), immediately releasing
 * any temporary canvas so queued items never retain full-resolution bitmaps.
 */
export async function inspectFileForQueue(
  file: File,
  maxDim = 96,
  signal?: AbortSignal
): Promise<{ width: number; height: number; thumbnailUrl: string }> {
  if (!isSupportedImageFile(file)) {
    throw new Error(`Unsupported image file "${file.name}".`);
  }
  const kind = classifyImageFile(file) ?? "native";
  if (kind !== "native") {
    const defaults = getBatchDefaultImportOptions(kind);
    const decoded = await decodeImageFile(file, {
      ...defaults,
      raw: kind === "raw" ? { ...defaults.raw, halfSize: true } : defaults.raw,
      maxPixels: MAX_SOURCE_PIXELS,
      maxDim,
      signal
    });
    return await encodeCanvasThumbnail(
      decoded.canvas,
      decoded.sourceWidth,
      decoded.sourceHeight
    );
  }

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      let thumbCanvas: HTMLCanvasElement;
      let w: number;
      let h: number;
      try {
        w = bitmap.width;
        h = bitmap.height;
        thumbCanvas = drawThumbnailCanvas(bitmap, w, h, maxDim);
      } finally {
        if (typeof bitmap.close === "function") {
          bitmap.close();
        }
      }
      return await encodeCanvasThumbnail(thumbCanvas, w, h);
    } catch {
      // Fall back to HTMLImageElement below
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      const thumbCanvas = drawThumbnailCanvas(img, w, h, maxDim);
      URL.revokeObjectURL(url);
      void encodeCanvasThumbnail(thumbCanvas, w, h).then(resolve, reject);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode image "${file.name}".`));
    };
    img.src = url;
  });
}

export interface BatchImportEntry {
  id: string;
  file: File;
}

export interface InspectFilesForQueueOptions {
  concurrency?: number;
  maxDim?: number;
  inspectFile?: (
    file: File,
    maxDim?: number
  ) => Promise<{ width: number; height: number; thumbnailUrl: string }>;
  onBatchReady?: (items: BatchQueueItem[]) => void;
  isCancelled?: () => boolean;
}

/**
 * Inspects incoming batch files in parallel with a bounded worker pool,
 * preserving original input order, isolating per-file decode errors,
 * flushing contiguous ready batches progressively, and revoking orphaned
 * thumbnail URLs on cancellation.
 */
export async function inspectFilesForQueue(
  entries: readonly BatchImportEntry[],
  options: InspectFilesForQueueOptions = {}
): Promise<BatchQueueItem[]> {
  if (entries.length === 0) return [];

  const concurrency = Math.max(1, Math.floor(options.concurrency ?? BATCH_IMPORT_CONCURRENCY));
  const maxDim = options.maxDim ?? 96;
  const inspectFile = options.inspectFile ?? inspectFileForQueue;
  const isCancelled = options.isCancelled;
  const onBatchReady = options.onBatchReady;

  const results: Array<BatchQueueItem | undefined> = new Array(entries.length);
  let nextIndex = 0;
  let nextFlushIndex = 0;

  const flushContiguous = () => {
    if (isCancelled?.()) return;
    const readyBatch: BatchQueueItem[] = [];
    while (nextFlushIndex < results.length && results[nextFlushIndex] !== undefined) {
      readyBatch.push(results[nextFlushIndex]!);
      nextFlushIndex += 1;
    }
    if (readyBatch.length > 0) {
      onBatchReady?.(readyBatch);
    }
  };

  const workerCount = Math.min(concurrency, entries.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (isCancelled?.()) return;
      const idx = nextIndex;
      if (idx >= entries.length) return;
      nextIndex += 1;

      const entry = entries[idx];
      try {
        const meta = await inspectFile(entry.file, maxDim);
        if (isCancelled?.()) {
          revokeObjectUrlSafely(meta.thumbnailUrl);
          return;
        }
        results[idx] = {
          id: entry.id,
          file: entry.file,
          name: entry.file.name,
          fileSize: entry.file.size,
          width: meta.width,
          height: meta.height,
          thumbnailUrl: meta.thumbnailUrl,
          included: true,
          status: "queued",
          progress: 0,
          stageLabel: "Queued"
        };
      } catch (err) {
        if (isCancelled?.()) return;
        results[idx] = {
          id: entry.id,
          file: entry.file,
          name: entry.file.name,
          fileSize: entry.file.size,
          width: 0,
          height: 0,
          thumbnailUrl: "",
          included: true,
          status: "error",
          progress: 0,
          stageLabel: "Failed",
          error: err instanceof Error ? err.message : `Could not decode "${entry.file.name}".`
        };
      }

      flushContiguous();
    }
  });

  await Promise.all(workers);

  if (isCancelled?.()) {
    for (let i = nextFlushIndex; i < results.length; i += 1) {
      revokeObjectUrlSafely(results[i]?.thumbnailUrl);
    }
    return results
      .slice(0, nextFlushIndex)
      .filter((item): item is BatchQueueItem => item !== undefined);
  }

  flushContiguous();
  return results.filter((item): item is BatchQueueItem => item !== undefined);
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

export function prepareWatermarkLogoDataUrl(
  file: File
): Promise<{ dataUrl: string; name: string; width: number; height: number }> {
  const lowerName = file.name.toLowerCase();
  const rawType = file.type.trim();
  const normalizedType = normalizeImageMimeType(rawType);
  const isAllowedType =
    rawType.length > 0
      ? normalizedType === "image/png" || normalizedType === "image/webp"
      : lowerName.endsWith(".png") || lowerName.endsWith(".webp");
  if (!isAllowedType) {
    return Promise.reject(new Error("Please choose a PNG or WebP logo image."));
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const srcW = Math.max(1, img.naturalWidth);
      const srcH = Math.max(1, img.naturalHeight);
      const scale = Math.min(1, BATCH_WATERMARK_LOGO_MAX_DIM / Math.max(srcW, srcH));
      const outW = Math.max(1, Math.round(srcW * scale));
      const outH = Math.max(1, Math.round(srcH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      try {
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Could not initialize 2D canvas context for logo."));
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, outW, outH);

        let dataUrl = canvas.toDataURL("image/png");
        if (dataUrl.length > BATCH_WATERMARK_LOGO_MAX_BYTES) {
          for (const q of [0.9, 0.8, 0.7, 0.55, 0.4]) {
            const candidate = canvas.toDataURL("image/webp", q);
            if (candidate.startsWith("data:image/webp;") && candidate.length <= BATCH_WATERMARK_LOGO_MAX_BYTES) {
              dataUrl = candidate;
              break;
            }
          }
        }
        if (dataUrl.length > BATCH_WATERMARK_LOGO_MAX_BYTES) {
          reject(
            new Error(
              `Logo exceeds the ${Math.round(BATCH_WATERMARK_LOGO_MAX_BYTES / 1024)} KB storage limit even after downscaling to ${BATCH_WATERMARK_LOGO_MAX_DIM} px. Try a simpler PNG or WebP.`
            )
          );
          return;
        }
        resolve({ dataUrl, name: file.name, width: outW, height: outH });
      } finally {
        releaseCanvas(canvas);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`Could not decode logo "${file.name}".`));
    };
    img.src = url;
  });
}

export function decodeWatermarkLogo(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode watermark logo image."));
    img.src = dataUrl;
  });
}

function getLogoDimensions(logoImage: CanvasImageSource): { width: number; height: number } {
  const source = logoImage as {
    naturalWidth?: number;
    naturalHeight?: number;
    width?: number;
    height?: number;
  };
  return {
    width: source.naturalWidth ?? source.width ?? 0,
    height: source.naturalHeight ?? source.height ?? 0
  };
}

function resolveLogoAnchorCoords(
  position: BatchWatermarkPosition,
  canvasW: number,
  canvasH: number,
  drawW: number,
  drawH: number
): { x: number; y: number } {
  const marginX = Math.round(canvasW * 0.04);
  const marginY = Math.round(canvasH * 0.04);
  const rightX = Math.max(0, canvasW - marginX - drawW);
  const centerX = Math.round((canvasW - drawW) / 2);
  const bottomY = Math.max(0, canvasH - marginY - drawH);
  const centerY = Math.round((canvasH - drawH) / 2);

  switch (position) {
    case "top-left":
      return { x: marginX, y: marginY };
    case "top-center":
      return { x: centerX, y: marginY };
    case "top-right":
      return { x: rightX, y: marginY };
    case "center":
      return { x: centerX, y: centerY };
    case "bottom-left":
      return { x: marginX, y: bottomY };
    case "bottom-center":
      return { x: centerX, y: bottomY };
    case "bottom-right":
    default:
      return { x: rightX, y: bottomY };
  }
}

export function defaultApplyWatermark(
  src: HTMLCanvasElement,
  watermark: BatchRecipe["watermark"],
  logoImage?: CanvasImageSource | null
): HTMLCanvasElement {
  const opacity = Math.max(0, Math.min(100, watermark.opacity)) / 100;
  const minDim = Math.max(1, Math.min(src.width, src.height));
  const tileSpacingPct = Math.max(50, Math.min(300, watermark.tileSpacing ?? 140));
  const tileAngleRad = ((Math.max(-45, Math.min(45, watermark.tileAngle ?? -30)) * Math.PI) / 180);

  if (watermark.kind === "logo") {
    if (!logoImage) return src;
    const { width: natW, height: natH } = getLogoDimensions(logoImage);
    if (natW <= 0 || natH <= 0) return src;

    const scalePct = Math.max(5, Math.min(100, watermark.logoScale ?? 18));
    const targetMax = Math.max(16, Math.round((scalePct / 100) * minDim));
    const fitScale = targetMax / Math.max(natW, natH);
    const drawW = Math.max(1, Math.round(natW * fitScale));
    const drawH = Math.max(1, Math.round(natH * fitScale));

    const out = document.createElement("canvas");
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext("2d")!;
    ctx.drawImage(src, 0, 0);
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    if (watermark.layout === "tiled") {
      const stepX = Math.max(drawW + 16, Math.round(drawW * (tileSpacingPct / 100)));
      const stepY = Math.max(drawH + 16, Math.round(drawH * (tileSpacingPct / 100)));
      const diag = Math.hypot(src.width, src.height);
      const halfDiag = diag / 2;
      ctx.translate(src.width / 2, src.height / 2);
      ctx.rotate(tileAngleRad);
      let rowIndex = 0;
      for (let y = -halfDiag - stepY; y <= halfDiag + stepY; y += stepY) {
        const offsetX = (rowIndex % 2) * (stepX / 2);
        for (let x = -halfDiag - stepX; x <= halfDiag + stepX; x += stepX) {
          ctx.drawImage(logoImage, x + offsetX - drawW / 2, y - drawH / 2, drawW, drawH);
        }
        rowIndex += 1;
      }
    } else {
      const { x, y } = resolveLogoAnchorCoords(watermark.position, src.width, src.height, drawW, drawH);
      ctx.drawImage(logoImage, x, y, drawW, drawH);
    }

    ctx.restore();
    return out;
  }

  const text = watermark.text.trim();
  if (!text) return src;
  const scaledFontSize = Math.max(10, Math.round((watermark.fontSize / 1000) * minDim));

  if (watermark.layout === "tiled") {
    const out = document.createElement("canvas");
    out.width = src.width;
    out.height = src.height;
    const ctx = out.getContext("2d")!;
    ctx.drawImage(src, 0, 0);
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.font = `700 ${scaledFontSize}px "Manrope", 'DM Sans', sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.fillStyle = watermark.color || "#ffffff";
    const hasStroke = Boolean(watermark.strokeColor && watermark.strokeColor !== "none");
    if (hasStroke) {
      ctx.strokeStyle = watermark.strokeColor;
      ctx.lineWidth = Math.max(2, scaledFontSize * 0.12);
    }

    const measuredWidth = Math.max(scaledFontSize * 2, ctx.measureText?.(text)?.width ?? text.length * scaledFontSize * 0.6);
    const stepX = Math.max(measuredWidth + scaledFontSize, Math.round(measuredWidth * (tileSpacingPct / 100)));
    const stepY = Math.max(scaledFontSize * 2, Math.round(scaledFontSize * 2.4 * (tileSpacingPct / 100)));
    const diag = Math.hypot(src.width, src.height);
    const halfDiag = diag / 2;
    ctx.translate(src.width / 2, src.height / 2);
    ctx.rotate(tileAngleRad);
    let rowIndex = 0;
    for (let y = -halfDiag - stepY; y <= halfDiag + stepY; y += stepY) {
      const offsetX = (rowIndex % 2) * (stepX / 2);
      for (let x = -halfDiag - stepX; x <= halfDiag + stepX; x += stepX) {
        if (hasStroke) {
          ctx.strokeText(text, x + offsetX, y);
        }
        ctx.fillText(text, x + offsetX, y);
      }
      rowIndex += 1;
    }
    ctx.restore();
    return out;
  }

  const anchor = watermarkAnchor(watermark.position);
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
    allQueueItems?: BatchQueueItem[],
    options?: ResolveBatchOutputNamesOptions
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
    const decodeWatermarkLogoFn = this.deps.decodeWatermarkLogo ?? decodeWatermarkLogo;
    const createCanvasFromRgbaFn = this.deps.createCanvasFromRgba ?? defaultCreateCanvasFromRgba;
    const extractRgbaBufferFn = this.deps.extractRgbaBuffer ?? defaultExtractRgbaBuffer;
    const encodeOutputFn =
      this.deps.encodeOutput ??
      ((canvas, r, metadata) =>
        encodeCanvasWithTargetSize(
          canvas,
          r.export.format,
          r.export.quality,
          Number(r.export.targetKb) || 0,
          r.transform.mode,
          effectiveBg,
          metadata,
          r.export.metadataPolicy,
          r.export.avifSpeed,
          signal
        ));
    const encodeOutputThumbnailFn =
      this.deps.encodeOutputThumbnail ?? defaultEncodeOutputThumbnail;

    const activeEnhancementSteps = recipe.enhancement.enabled
      ? recipe.enhancement.steps.filter(step => step.enabled)
      : [];
    const cumulativeUpscaleFactor = computeCumulativeUpscaleFactor(recipe);
    const hasActiveWatermark =
      recipe.watermark.enabled &&
      (recipe.watermark.kind === "logo"
        ? Boolean(recipe.watermark.logoDataUrl)
        : Boolean(recipe.watermark.text.trim()));
    let cachedLogoImage: CanvasImageSource | null | undefined = undefined;

    // Track queue positions and already-claimed output names so dynamic names resolve after encoding
    const nameSource = allQueueItems ?? items;
    const queueIndexById = new Map<string, number>();
    nameSource.forEach((it, idx) => queueIndexById.set(it.id, idx));
    const runItemIds = new Set(items.map(it => it.id));
    const resolvedNamesInRun: string[] = [];
    for (const existing of nameSource) {
      if (!runItemIds.has(existing.id) && existing.outputName) {
        resolvedNamesInRun.push(existing.outputName);
      }
    }
    const effectiveTemplate = resolveEffectiveNamingTemplate(recipe.export);
    const exportDate = options?.date ?? new Date();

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
      let pendingOutputThumbUrl: string | undefined;

      try {
        // Guard source pixel limit before decoding full bitmap
        if (item.width > 0 && item.height > 0 && item.width * item.height > BATCH_MAX_SOURCE_PIXELS) {
          throw new Error(
            `Image (${item.width.toLocaleString()} × ${item.height.toLocaleString()} = ${((item.width * item.height) / 1e6).toFixed(1)} MP) exceeds the ${(BATCH_MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`
          );
        }

        // Guard cumulative upscaled output pixel limit early before allocating/transferring
        if (cumulativeUpscaleFactor > 1 && item.width > 0 && item.height > 0) {
          const outW = item.width * cumulativeUpscaleFactor;
          const outH = item.height * cumulativeUpscaleFactor;
          const outPixels = outW * outH;
          if (outPixels > BATCH_MAX_OUTPUT_PIXELS) {
            throw new Error(
              `Upscaled output (${outW.toLocaleString()} × ${outH.toLocaleString()} = ${(outPixels / 1e6).toFixed(1)} MP at ${cumulativeUpscaleFactor}× cumulative scale) exceeds the ${(BATCH_MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard. Disable an upscale step or use a smaller image.`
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

        if (cumulativeUpscaleFactor > 1) {
          const outW = workingCanvas.width * cumulativeUpscaleFactor;
          const outH = workingCanvas.height * cumulativeUpscaleFactor;
          const outPixels = outW * outH;
          if (outPixels > BATCH_MAX_OUTPUT_PIXELS) {
            throw new Error(
              `Upscaled output (${outW.toLocaleString()} × ${outH.toLocaleString()} = ${(outPixels / 1e6).toFixed(1)} MP at ${cumulativeUpscaleFactor}× cumulative scale) exceeds the ${(BATCH_MAX_OUTPUT_PIXELS / 1e6).toFixed(0)} MP browser memory guard. Disable an upscale step or use a smaller image.`
            );
          }
        }

        // Step 1: Background Cutout (ORMBG local worker + alpha matte refinement)
        if (recipe.cutout.enabled) {
          if (!this.deps.runCutoutWorker) {
            throw new Error("Background cutout worker is not configured.");
          }
          onItemUpdate(item.id, { progress: 12, stageLabel: "Removing background…" });
          const srcBuf = extractRgbaBufferFn(workingCanvas);
          const w = workingCanvas.width;
          const h = workingCanvas.height;
          const postProcess: CutoutPostProcessOptions = {
            threshold: recipe.cutout.threshold,
            feather: recipe.cutout.feather,
            shiftEdge: recipe.cutout.shiftEdge,
            decontaminate: recipe.cutout.decontaminate,
            outline: recipe.cutout.outline,
            trimToSubject: recipe.cutout.trimToSubject
          };

          const cutoutRes = await this.deps.runCutoutWorker({
            width: w,
            height: h,
            imageRgba: srcBuf,
            postProcess,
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

          let next: HTMLCanvasElement;
          if (cutoutRes.rgba) {
            next = createCanvasFromRgbaFn(
              cutoutRes.rgba,
              cutoutRes.width,
              cutoutRes.height
            );
          } else if (cutoutRes.alpha) {
            const fallbackSrcBuf = srcBuf.byteLength > 0 ? srcBuf : extractRgbaBufferFn(workingCanvas);
            const srcRgba = new Uint8ClampedArray(fallbackSrcBuf);
            const rawAlpha = new Uint8ClampedArray(cutoutRes.alpha);
            const shiftEdge = recipe.cutout.shiftEdge ?? 0;
            const decontaminate = recipe.cutout.decontaminate ?? 0;
            const refinedMatte = refineAlphaMatte(
              rawAlpha,
              cutoutRes.width,
              cutoutRes.height,
              recipe.cutout.threshold,
              recipe.cutout.feather,
              undefined,
              shiftEdge
            );
            const fgRgba =
              decontaminate > 0
                ? decontaminateForegroundRgba(srcRgba, refinedMatte, cutoutRes.width, cutoutRes.height, decontaminate)
                : srcRgba;
            const outlineOpt = recipe.cutout.outline;
            const trimOpt = recipe.cutout.trimToSubject;
            const outlineActive = Boolean(
              outlineOpt && outlineOpt.enabled && outlineOpt.width > 0 && outlineOpt.opacity > 0
            );
            const trimActive = Boolean(trimOpt && trimOpt.enabled);

            let outRgba: Uint8ClampedArray;
            let outWidth = cutoutRes.width;
            let outHeight = cutoutRes.height;

            if (outlineActive || trimActive) {
              const composited = compositeCutoutResult(
                fgRgba,
                refinedMatte,
                cutoutRes.width,
                cutoutRes.height,
                {
                  backdrop: { mode: "transparent" },
                  outline: outlineActive ? outlineOpt : undefined,
                  trim: trimActive ? trimOpt : undefined
                }
              );
              outRgba = composited.rgba;
              outWidth = composited.width;
              outHeight = composited.height;
            } else {
              outRgba = applyAlphaMatteToRgba(fgRgba, refinedMatte);
            }
            next = createCanvasFromRgbaFn(
              outRgba.buffer as ArrayBuffer,
              outWidth,
              outHeight
            );
          } else {
            throw new Error("Cutout worker returned neither rgba nor alpha buffer.");
          }
          releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 2: Color & Tone adjustments
        if (recipe.color.enabled && !isDefaultAdjustments(recipe.color.adjustments)) {
          onItemUpdate(item.id, { progress: 36, stageLabel: "Color & Tone…" });
          const lutId = recipe.color.adjustments.lut?.id;
          if (lutId) {
            const hydrateLutFn = this.deps.hydrateLut ?? ensureLutHydrated;
            await hydrateLutFn(lutId);
            if (signal.aborted) throw new BatchCancelledError();
          }
          const next = applyColorFn(workingCanvas, recipe.color.adjustments);
          if (next !== workingCanvas) releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 3: Ordered Enhancement Chain (CPU sharpen or AI Upscale / 1x Denoise / 1x Face Restore)
        let completionLabel = "Done";
        if (activeEnhancementSteps.length > 0) {
          const totalSteps = activeEnhancementSteps.length;
          for (let stepIdx = 0; stepIdx < totalSteps; stepIdx++) {
            if (signal.aborted) throw new BatchCancelledError();
            const step = activeEnhancementSteps[stepIdx];
            const stepStart = 40 + Math.round((stepIdx / totalSteps) * 38);
            const stepEnd = 40 + Math.round(((stepIdx + 1) / totalSteps) * 38);
            const stepPrefix = totalSteps > 1 ? `Step ${stepIdx + 1}/${totalSteps} · ` : "";
            const mode = step.mode;

            if (mode === "sharpen" || mode === "sharpen_grain") {
              onItemUpdate(item.id, {
                progress: stepStart,
                stageLabel: `${stepPrefix}Sharpening…`
              });
              const grain = mode === "sharpen_grain" ? step.grainAmount : 0;
              let next: HTMLCanvasElement;
              if (this.deps.applySharpen) {
                next = await this.deps.applySharpen(
                  workingCanvas,
                  step.detailAmount,
                  grain,
                  signal
                );
              } else if (this.deps.runSharpenWorker) {
                const rgbaBuf = extractRgbaBufferFn(workingCanvas);
                const sharpened = await this.deps.runSharpenWorker({
                  width: workingCanvas.width,
                  height: workingCanvas.height,
                  detailPct: step.detailAmount,
                  grainPct: grain,
                  imageRgba: rgbaBuf,
                  signal
                });
                if (signal.aborted) throw new BatchCancelledError();
                next = createCanvasFromRgbaFn(sharpened.rgba, sharpened.width, sharpened.height);
              } else {
                next = defaultApplySharpen(workingCanvas, step.detailAmount, grain);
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
                mode === "colorize"
                  ? "Colorizing 1×"
                  : mode === "denoise"
                  ? "Denoising 1×"
                  : mode === "face_restore"
                  ? "Restoring faces"
                  : `Upscaling ${scale}×`;
              onItemUpdate(item.id, {
                progress: stepStart,
                stageLabel: `${stepPrefix}${defaultActionLabel} · 0%`
              });
              const rgbaBuf = extractRgbaBufferFn(workingCanvas);
              const w = workingCanvas.width;
              const h = workingCanvas.height;

              const enhanced = await this.deps.runEnhanceWorker({
                modelKey: mode,
                width: w,
                height: h,
                imageRgba: rgbaBuf,
                blendPct: step.blendAmount ?? 85,
                fidelityPct: step.fidelityAmount ?? 70,
                saturationPct: step.saturationAmount ?? 100,
                signal,
                onProgress: (pct, label) => {
                  const mapped = stepStart + Math.round((pct / 100) * Math.max(1, stepEnd - stepStart));
                  onItemUpdate(item.id, {
                    progress: Math.min(stepEnd, mapped),
                    stageLabel: `${stepPrefix}${label || `${defaultActionLabel} · ${pct}%`}`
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
        }

        // Step 4: Resize & Rotate
        if (recipe.transform.enabled) {
          onItemUpdate(item.id, { progress: 82, stageLabel: "Resizing & rotating…" });
          const next = applyTransformFn(workingCanvas, recipe.transform, effectiveBg);
          if (next !== workingCanvas) releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 5: Watermark (applied after transform so text/logo scales against final dimensions)
        if (hasActiveWatermark) {
          onItemUpdate(item.id, { progress: 88, stageLabel: "Watermarking…" });
          if (recipe.watermark.kind === "logo" && cachedLogoImage === undefined) {
            cachedLogoImage = await decodeWatermarkLogoFn(recipe.watermark.logoDataUrl);
            if (signal.aborted) throw new BatchCancelledError();
          }
          const next = applyWatermarkFn(workingCanvas, recipe.watermark, cachedLogoImage ?? null);
          if (next !== workingCanvas) releaseCanvas(workingCanvas);
          workingCanvas = next;
          if (signal.aborted) throw new BatchCancelledError();
        }

        // Step 6: Export encoding (with per-item source metadata extraction & policy application)
        onItemUpdate(item.id, { progress: 93, stageLabel: "Encoding…" });
        let itemMetadata: ExtractedMetadata | null = null;
        if (recipe.export.metadataPolicy !== "strip_all" && item.file) {
          try {
            itemMetadata = await extractImageMetadata(item.file, item.file.type);
          } catch {
            itemMetadata = null;
          }
          if (signal.aborted) throw new BatchCancelledError();
        }
        const encoded = await encodeOutputFn(workingCanvas, recipe, itemMetadata);
        if (signal.aborted) throw new BatchCancelledError();

        let outputThumbnailUrl = "";
        try {
          outputThumbnailUrl = await encodeOutputThumbnailFn(
            workingCanvas,
            effectiveBg,
            BATCH_OUTPUT_THUMBNAIL_MAX_DIM
          );
        } catch {
          outputThumbnailUrl = "";
        }
        if (outputThumbnailUrl) {
          pendingOutputThumbUrl = outputThumbnailUrl;
        }
        if (signal.aborted) {
          revokeObjectUrlSafely(pendingOutputThumbUrl);
          pendingOutputThumbUrl = undefined;
          throw new BatchCancelledError();
        }

        const rawOutputName = buildTemplatedOutputPath({
          originalName: item.name,
          template: effectiveTemplate,
          format: recipe.export.format,
          queueIndex: queueIndexById.get(item.id) ?? 0,
          sequenceStart: recipe.export.sequenceStart,
          sequencePad: recipe.export.sequencePad,
          date: exportDate,
          presetName: options?.presetName,
          width: encoded.width,
          height: encoded.height
        });
        const deduplicatedRunNames = deduplicateFilenames([...resolvedNamesInRun, rawOutputName]);
        const outputName = deduplicatedRunNames[deduplicatedRunNames.length - 1];
        resolvedNamesInRun.push(outputName);

        const handoffOutputThumbUrl = pendingOutputThumbUrl;
        pendingOutputThumbUrl = undefined;

        onItemUpdate(item.id, {
          status: "done",
          progress: 100,
          stageLabel: completionLabel,
          error: undefined,
          outputBlob: encoded.blob,
          outputThumbnailUrl: handoffOutputThumbUrl,
          outputName,
          outputWidth: encoded.width,
          outputHeight: encoded.height,
          outputSize: encoded.blob.size,
          appliedRecipeHash: recipeHash
        });
        completed += 1;
      } catch (err) {
        revokeObjectUrlSafely(pendingOutputThumbUrl);
        pendingOutputThumbUrl = undefined;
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

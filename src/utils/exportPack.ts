import { MARKETPLACE_CANVAS_PRESETS } from "./cutout";
import type { AvifEncodingSpeed } from "./avifEncoder";
import { encodeCanvas, formatBytes, type ExportFormat } from "./exportImage";
import { prepareExportBlob, type PrepareExportDeps, type PrepareExportResult } from "./exportOps";
import { clampDimension, type PhysicalUnit } from "./exportValidation";
import type { ExtractedMetadata, MetadataPolicy } from "./imageMetadata";
import { resizeCanvas, type ResizeMode } from "./imageOps";
import {
  buildDeterministicOutputName,
  createZipBlob,
  deduplicateFilenames,
  type ZipEntryInput
} from "./zipPackager";

export type ExportPresetCategory = "digital" | "print" | "id";

export const EXPORT_PRESET_CATEGORY_LABELS: Readonly<Record<ExportPresetCategory, string>> = {
  digital: "Digital & Screen",
  print: "Photo Prints",
  id: "Passport & ID"
};

export interface ExportPresetDefinition {
  id: string;
  label: string;
  shortLabel: string;
  slug: string;
  aspectLabel: string;
  category: ExportPresetCategory;
  w?: number;
  h?: number;
  physicalWidth?: number;
  physicalHeight?: number;
  unit?: PhysicalUnit;
  dpi?: number;
  recommendedResizeMode?: ResizeMode;
}

export const MARKETPLACE_EXPORT_PRESETS: ReadonlyArray<ExportPresetDefinition> = MARKETPLACE_CANVAS_PRESETS.map(
  preset => ({
    id: preset.id,
    label: preset.label,
    shortLabel: preset.stageLabel,
    slug: preset.slug,
    aspectLabel: preset.aspectLabel,
    category: "digital",
    w: preset.width,
    h: preset.height
  })
);

export const EXPORT_PRESETS: ReadonlyArray<ExportPresetDefinition> = [
  {
    id: "current",
    label: "Current working size",
    shortLabel: "Current size",
    slug: "original",
    aspectLabel: "Orig",
    category: "digital"
  },
  {
    id: "ig-post",
    label: "Instagram Post (1080 × 1080)",
    shortLabel: "Instagram Post",
    slug: "instagram-post",
    aspectLabel: "1:1",
    category: "digital",
    w: 1080,
    h: 1080
  },
  {
    id: "ig-portrait",
    label: "Instagram Portrait (1080 × 1350)",
    shortLabel: "Instagram Portrait",
    slug: "instagram-portrait",
    aspectLabel: "4:5",
    category: "digital",
    w: 1080,
    h: 1350
  },
  {
    id: "ig-story",
    label: "Instagram Story (1080 × 1920)",
    shortLabel: "Instagram Story",
    slug: "instagram-story",
    aspectLabel: "9:16",
    category: "digital",
    w: 1080,
    h: 1920
  },
  {
    id: "yt-thumb",
    label: "YouTube Thumbnail (1280 × 720)",
    shortLabel: "YouTube Thumbnail",
    slug: "youtube-thumbnail",
    aspectLabel: "16:9",
    category: "digital",
    w: 1280,
    h: 720
  },
  {
    id: "x-post",
    label: "X / Twitter Post (1600 × 900)",
    shortLabel: "X / Twitter Post",
    slug: "x-twitter-post",
    aspectLabel: "16:9",
    category: "digital",
    w: 1600,
    h: 900
  },
  {
    id: "full-hd",
    label: "Full HD (1920 × 1080)",
    shortLabel: "Full HD",
    slug: "full-hd",
    aspectLabel: "16:9",
    category: "digital",
    w: 1920,
    h: 1080
  },
  {
    id: "uhd-4k",
    label: "4K UHD (3840 × 2160)",
    shortLabel: "4K UHD",
    slug: "4k-uhd",
    aspectLabel: "16:9",
    category: "digital",
    w: 3840,
    h: 2160
  },
  ...MARKETPLACE_EXPORT_PRESETS,
  {
    id: "print-4x6",
    label: "4×6 in Photo (300 DPI)",
    shortLabel: "4×6 in Photo",
    slug: "4x6-photo",
    aspectLabel: "2:3",
    category: "print",
    w: 1200,
    h: 1800,
    physicalWidth: 4,
    physicalHeight: 6,
    unit: "in",
    dpi: 300,
    recommendedResizeMode: "fill"
  },
  {
    id: "print-5x7",
    label: "5×7 in Photo (300 DPI)",
    shortLabel: "5×7 in Photo",
    slug: "5x7-photo",
    aspectLabel: "5:7",
    category: "print",
    w: 1500,
    h: 2100,
    physicalWidth: 5,
    physicalHeight: 7,
    unit: "in",
    dpi: 300,
    recommendedResizeMode: "fill"
  },
  {
    id: "print-8x10",
    label: "8×10 in Print (300 DPI)",
    shortLabel: "8×10 in Print",
    slug: "8x10-print",
    aspectLabel: "4:5",
    category: "print",
    w: 2400,
    h: 3000,
    physicalWidth: 8,
    physicalHeight: 10,
    unit: "in",
    dpi: 300,
    recommendedResizeMode: "fill"
  },
  {
    id: "print-a4",
    label: "A4 Print (210×297 mm · 300 DPI)",
    shortLabel: "A4 Print",
    slug: "a4-print",
    aspectLabel: "A4",
    category: "print",
    w: 2480,
    h: 3508,
    physicalWidth: 210,
    physicalHeight: 297,
    unit: "mm",
    dpi: 300,
    recommendedResizeMode: "fill"
  },
  {
    id: "print-letter",
    label: "US Letter (8.5×11 in · 300 DPI)",
    shortLabel: "US Letter",
    slug: "us-letter",
    aspectLabel: "Letter",
    category: "print",
    w: 2550,
    h: 3300,
    physicalWidth: 8.5,
    physicalHeight: 11,
    unit: "in",
    dpi: 300,
    recommendedResizeMode: "fill"
  },
  {
    id: "id-us-passport",
    label: "US Passport (2×2 in · 300 DPI)",
    shortLabel: "US Passport",
    slug: "us-passport",
    aspectLabel: "1:1",
    category: "id",
    w: 600,
    h: 600,
    physicalWidth: 2,
    physicalHeight: 2,
    unit: "in",
    dpi: 300,
    recommendedResizeMode: "fill"
  },
  {
    id: "id-eu-passport",
    label: "EU/UK Passport (35×45 mm · 300 DPI)",
    shortLabel: "EU/UK Passport",
    slug: "eu-uk-passport",
    aspectLabel: "7:9",
    category: "id",
    w: 413,
    h: 531,
    physicalWidth: 35,
    physicalHeight: 45,
    unit: "mm",
    dpi: 300,
    recommendedResizeMode: "fill"
  }
];

export const MARKETPLACE_PACK_PRESET_IDS: ReadonlyArray<string> = MARKETPLACE_EXPORT_PRESETS.map(p => p.id);

export const SOCIAL_PACK_PRESET_IDS: ReadonlyArray<string> = [
  "ig-post",
  "ig-portrait",
  "ig-story",
  "yt-thumb"
];

export const HD_4K_PACK_PRESET_IDS: ReadonlyArray<string> = ["full-hd", "uhd-4k"];

export const PRINT_PACK_PRESET_IDS: ReadonlyArray<string> = [
  "print-4x6",
  "print-5x7",
  "print-8x10"
];

export const SCALE_MULTIPLIERS = [1, 2, 3] as const;
export type ScaleMultiplier = (typeof SCALE_MULTIPLIERS)[number];

export interface ExportPackVariant {
  id: string;
  label: string;
  slug: string;
  width: number;
  height: number;
  dpi?: number;
}

export interface ExportPackProgress {
  phase: "rendering" | "packaging";
  current: number;
  completed: number;
  total: number;
  variantLabel?: string;
}

export interface ExportPackEntryResult {
  variantId: string;
  label: string;
  fileName: string;
  width: number;
  height: number;
  size: number;
  effectiveQuality: number | null;
  note: string;
}

export interface ExportImagePackOptions {
  sourceCanvas: HTMLCanvasElement;
  variants: ReadonlyArray<ExportPackVariant>;
  baseName: string;
  resizeMode: ResizeMode;
  bgColor: string;
  format: ExportFormat;
  quality: number;
  avifSpeed?: AvifEncodingSpeed;
  targetKb?: number;
  dpi?: number;
  metadata?: ExtractedMetadata | null;
  metadataPolicy?: MetadataPolicy;
  signal?: AbortSignal;
  onProgress?: (progress: ExportPackProgress) => void;
}

export interface ExportImagePackDeps {
  prepareExport?: (
    options: Parameters<typeof prepareExportBlob>[0],
    deps?: PrepareExportDeps
  ) => Promise<PrepareExportResult>;
  resize?: typeof resizeCanvas;
  encode?: typeof encodeCanvas;
  createZip?: typeof createZipBlob;
}

export interface ExportImagePackResult {
  zipBlob: Blob;
  archiveName: string;
  entries: ExportPackEntryResult[];
  totalBytes: number;
  summaryNote: string;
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

function disposeCanvas(canvas: HTMLCanvasElement, sourceCanvas: HTMLCanvasElement): void {
  if (canvas === sourceCanvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export interface OrientedPresetDimensions {
  w?: number;
  h?: number;
  physicalWidth?: number;
  physicalHeight?: number;
}

export function resolveOrientedPresetDimensions(
  preset: ExportPresetDefinition,
  sourceWidth: number,
  sourceHeight: number
): OrientedPresetDimensions {
  const shouldSwap =
    preset.category === "print" &&
    Number.isFinite(sourceWidth) &&
    Number.isFinite(sourceHeight) &&
    sourceWidth > 0 &&
    sourceHeight > 0 &&
    sourceWidth > sourceHeight;
  if (shouldSwap) {
    return {
      w: preset.h,
      h: preset.w,
      physicalWidth: preset.physicalHeight,
      physicalHeight: preset.physicalWidth
    };
  }
  return {
    w: preset.w,
    h: preset.h,
    physicalWidth: preset.physicalWidth,
    physicalHeight: preset.physicalHeight
  };
}

export function buildPresetVariant(
  preset: ExportPresetDefinition,
  sourceWidth: number,
  sourceHeight: number
): ExportPackVariant {
  const variant: ExportPackVariant = {
    id: `preset:${preset.id}`,
    label: preset.shortLabel,
    slug: preset.slug,
    width: clampDimension(preset.w ?? sourceWidth),
    height: clampDimension(preset.h ?? sourceHeight)
  };
  if (preset.dpi !== undefined) {
    variant.dpi = preset.dpi;
  }
  return variant;
}

export function buildScaleVariant(
  sourceWidth: number,
  sourceHeight: number,
  scale: ScaleMultiplier
): ExportPackVariant {
  const width = clampDimension(sourceWidth * scale);
  const height = clampDimension(sourceHeight * scale);
  return {
    id: `scale:${scale}x`,
    label: `${scale}x scale`,
    slug: `${scale}x`,
    width,
    height
  };
}

export function sanitizeArchiveBaseName(rawName: string): string {
  const cleaned = rawName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .trim();
  return cleaned || "migan-export";
}

export function buildPackVariantFilename(
  baseName: string,
  variant: Pick<ExportPackVariant, "slug">,
  actualWidth: number,
  actualHeight: number,
  format: ExportFormat
): string {
  const safeSlug = variant.slug
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const suffix = `-${safeSlug || "variant"}-${actualWidth}x${actualHeight}`;
  return buildDeterministicOutputName(baseName, suffix, format);
}

export function summarizePackTargetNotes(
  entries: ReadonlyArray<Pick<ExportPackEntryResult, "note">>,
  targetKb: number
): string {
  const total = entries.length;
  if (total === 0) return "";

  let fittedCount = 0;
  let exceededCount = 0;
  let pngUnsupportedCount = 0;
  let otherCount = 0;
  const metadataNoticeCounts = new Map<string, number>();

  for (const entry of entries) {
    const note = entry.note.trim();
    if (!note) continue;

    let matched = false;
    if (note.startsWith("Fitted to ")) {
      fittedCount += 1;
      matched = true;
    } else if (note.includes("still exceeds")) {
      exceededCount += 1;
      matched = true;
    } else if (note.includes("lossless PNG cannot target file size")) {
      pngUnsupportedCount += 1;
      matched = true;
    }

    const metadataMatch = note.match(/Source (?:EXIF )?metadata[^.]*could not be re-injected[^.]*\.?/i);
    if (metadataMatch) {
      const normalized = metadataMatch[0].trim().replace(/\.+$/, "");
      metadataNoticeCounts.set(normalized, (metadataNoticeCounts.get(normalized) ?? 0) + 1);
      matched = true;
    }

    if (!matched) {
      otherCount += 1;
    }
  }

  if (
    fittedCount === 0 &&
    exceededCount === 0 &&
    pngUnsupportedCount === 0 &&
    metadataNoticeCounts.size === 0 &&
    otherCount === 0
  ) {
    return "";
  }

  const targetLabel = targetKb > 0 ? `${targetKb} KB` : "target size";
  const targetParts: string[] = [];

  if (pngUnsupportedCount > 0) {
    targetParts.push(
      `Lossless PNG cannot target ${targetLabel} (${pngUnsupportedCount} of ${total} exceeded limit)`
    );
  }
  if (fittedCount > 0) {
    targetParts.push(
      `${fittedCount} of ${total} ${fittedCount === 1 ? "variant" : "variants"} fitted to ${targetLabel}`
    );
  }
  if (exceededCount > 0) {
    targetParts.push(
      `${exceededCount} of ${total} ${exceededCount === 1 ? "variant" : "variants"} still exceeded ${targetLabel}`
    );
  }

  const sentences: string[] = [];
  if (targetParts.length > 0) {
    sentences.push(`${targetParts.join("; ")}.`);
  }

  for (const [notice, count] of metadataNoticeCounts) {
    if (count === total) {
      sentences.push(`${notice}.`);
    } else {
      sentences.push(`${notice} (${count} of ${total} ${count === 1 ? "variant" : "variants"}).`);
    }
  }

  if (otherCount > 0 && sentences.length === 0) {
    sentences.push(`${otherCount} of ${total} variants reported export adjustments.`);
  }

  return sentences.join(" ");
}

/**
 * Sequentially renders each selected variant via `prepareExportBlob`, immediately disposes
 * temporary resized canvases after each encode, bypasses the 1-slot preview `exportCache`,
 * and packages all variants into a single collision-free STORE ZIP archive.
 */
export async function exportImagePack(
  options: ExportImagePackOptions,
  deps: ExportImagePackDeps = {}
): Promise<ExportImagePackResult> {
  const {
    sourceCanvas,
    variants,
    baseName,
    resizeMode,
    bgColor,
    format,
    quality,
    avifSpeed,
    targetKb = 0,
    dpi,
    metadata,
    metadataPolicy,
    signal,
    onProgress
  } = options;

  throwIfAborted(signal);
  if (variants.length === 0) {
    throw new Error("Select at least one size variant to export a pack.");
  }

  const prepareExport = deps.prepareExport ?? prepareExportBlob;
  const baseResize = deps.resize ?? resizeCanvas;
  const baseEncode = deps.encode ?? encodeCanvas;
  const createZip = deps.createZip ?? createZipBlob;

  const total = variants.length;
  const rawNames: string[] = [];
  const blobs: Blob[] = [];
  const rawEntries: Omit<ExportPackEntryResult, "fileName">[] = [];
  let totalBytes = 0;

  for (let i = 0; i < total; i++) {
    throwIfAborted(signal);
    const variant = variants[i];
    const targetWidth = clampDimension(variant.width);
    const targetHeight = clampDimension(variant.height);

    onProgress?.({
      phase: "rendering",
      current: i + 1,
      completed: i,
      total,
      variantLabel: variant.label
    });

    const allocatedCanvases: HTMLCanvasElement[] = [];
    const trackedResize: typeof resizeCanvas = (src, w, h, mode, bg) => {
      throwIfAborted(signal);
      const canvas = baseResize(src, w, h, mode, bg);
      if (canvas !== sourceCanvas) {
        allocatedCanvases.push(canvas);
      }
      return canvas;
    };

    const trackedEncode: typeof encodeCanvas = async (canvas, fmt, q, opts) => {
      throwIfAborted(signal);
      const encoded = opts ? await baseEncode(canvas, fmt, q, opts) : await baseEncode(canvas, fmt, q);
      throwIfAborted(signal);
      return encoded;
    };

    let result: PrepareExportResult;
    try {
      // Intentionally omit `cache` so pack exports bypass the 1-slot preview exportCache.
      const effectiveDpi = variant.dpi ?? dpi;
      result = await prepareExport(
        {
          sourceCanvas,
          width: targetWidth,
          height: targetHeight,
          resizeMode,
          bgColor,
          format,
          quality,
          avifSpeed,
          targetKb,
          ...(effectiveDpi !== undefined ? { dpi: effectiveDpi } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
          ...(metadataPolicy !== undefined ? { metadataPolicy } : {}),
          signal
        },
        {
          resize: trackedResize,
          encode: trackedEncode
        }
      );
    } finally {
      for (const canvas of allocatedCanvases) {
        disposeCanvas(canvas, sourceCanvas);
      }
    }

    throwIfAborted(signal);

    const fileName = buildPackVariantFilename(baseName, variant, result.width, result.height, format);
    rawNames.push(fileName);
    blobs.push(result.blob);
    totalBytes += result.blob.size;
    rawEntries.push({
      variantId: variant.id,
      label: variant.label,
      width: result.width,
      height: result.height,
      size: result.blob.size,
      effectiveQuality: result.effectiveQuality,
      note: result.note
    });
  }

  throwIfAborted(signal);

  onProgress?.({
    phase: "packaging",
    current: total,
    completed: total,
    total
  });

  const uniqueNames = deduplicateFilenames(rawNames);
  const zipInputs: ZipEntryInput[] = uniqueNames.map((name, idx) => ({
    name,
    blob: blobs[idx]
  }));

  const zipBlob = await createZip(zipInputs);
  throwIfAborted(signal);

  const entries: ExportPackEntryResult[] = rawEntries.map((entry, idx) => ({
    ...entry,
    fileName: uniqueNames[idx]
  }));

  const targetSummary = summarizePackTargetNotes(entries, targetKb);
  const packSummary = `Exported ${entries.length} ${entries.length === 1 ? "size" : "sizes"} in ZIP archive (${formatBytes(zipBlob.size)}).`;
  const summaryNote = targetSummary ? `${packSummary} ${targetSummary}` : packSummary;

  const safeBase = sanitizeArchiveBaseName(baseName);
  return {
    zipBlob,
    archiveName: `${safeBase}-pack.zip`,
    entries,
    totalBytes,
    summaryNote
  };
}

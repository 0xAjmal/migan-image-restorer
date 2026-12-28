import { MAX_SOURCE_PIXELS } from "../types/document";

export const SUPPORTED_NATIVE_RASTER_EXTENSION_RE = /\.(png|jpe?g|webp|bmp|gif|avif)$/i;
export const SUPPORTED_HEIC_EXTENSION_RE = /\.(heic|heif)$/i;
export const SUPPORTED_TIFF_EXTENSION_RE = /\.tiff?$/i;
export const SUPPORTED_SVG_EXTENSION_RE = /\.svg$/i;
export const SUPPORTED_RAW_EXTENSION_RE = /\.(cr2|cr3|nef|nrw|arw|srf|sr2|dng|orf|rw2|raf|pef|srw|raw)$/i;

export const SUPPORTED_IMAGE_EXTENSION_RE =
  /\.(png|jpe?g|webp|bmp|gif|avif|heic|heif|tiff?|svg|cr2|cr3|nef|nrw|arw|srf|sr2|dng|orf|rw2|raf|pef|srw|raw)$/i;

export const SUPPORTED_NATIVE_RASTER_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/bmp",
  "image/gif",
  "image/avif"
] as const;

export const SUPPORTED_HEIC_MIME_TYPES = [
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence"
] as const;

export const SUPPORTED_TIFF_MIME_TYPES = [
  "image/tiff",
  "image/x-tiff"
] as const;

export const SUPPORTED_SVG_MIME_TYPES = [
  "image/svg+xml"
] as const;

export const SUPPORTED_RAW_MIME_TYPES = [
  "image/x-adobe-dng",
  "image/x-canon-cr2",
  "image/x-canon-cr3",
  "image/x-nikon-nef",
  "image/x-nikon-nrw",
  "image/x-sony-arw",
  "image/x-sony-srf",
  "image/x-sony-sr2",
  "image/x-olympus-orf",
  "image/x-panasonic-rw2",
  "image/x-fuji-raf",
  "image/x-pentax-pef",
  "image/x-samsung-srw",
  "image/x-dcraw",
  "image/raw"
] as const;

export const SUPPORTED_RASTER_IMAGE_MIME_TYPES = [
  ...SUPPORTED_NATIVE_RASTER_MIME_TYPES,
  ...SUPPORTED_HEIC_MIME_TYPES,
  ...SUPPORTED_TIFF_MIME_TYPES,
  ...SUPPORTED_SVG_MIME_TYPES,
  ...SUPPORTED_RAW_MIME_TYPES
] as const;

export type SupportedRasterImageMimeType = (typeof SUPPORTED_RASTER_IMAGE_MIME_TYPES)[number];

export const RAW_EXTENSION_LABELS: Record<string, string> = {
  cr2: "Canon RAW (CR2)",
  cr3: "Canon RAW (CR3)",
  nef: "Nikon RAW (NEF)",
  nrw: "Nikon RAW (NRW)",
  arw: "Sony RAW (ARW)",
  srf: "Sony RAW (SRF)",
  sr2: "Sony RAW (SR2)",
  dng: "Adobe DNG RAW",
  orf: "Olympus RAW (ORF)",
  rw2: "Panasonic RAW (RW2)",
  raf: "Fujifilm RAW (RAF)",
  pef: "Pentax RAW (PEF)",
  srw: "Samsung RAW (SRW)",
  raw: "Camera RAW"
};

const SUPPORTED_RAW_EXTENSION_ACCEPT = Object.keys(RAW_EXTENSION_LABELS).map(ext => `.${ext}`);

export const SUPPORTED_RASTER_IMAGE_ACCEPT = [
  ...SUPPORTED_NATIVE_RASTER_MIME_TYPES,
  "image/heic",
  "image/heif",
  ".heic",
  ".heif",
  "image/tiff",
  ".tif",
  ".tiff",
  "image/svg+xml",
  ".svg",
  ...SUPPORTED_RAW_EXTENSION_ACCEPT
].join(",");

const SUPPORTED_NATIVE_RASTER_MIME_SET: ReadonlySet<string> = new Set(
  SUPPORTED_NATIVE_RASTER_MIME_TYPES
);
const SUPPORTED_HEIC_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_HEIC_MIME_TYPES);
const SUPPORTED_TIFF_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_TIFF_MIME_TYPES);
const SUPPORTED_SVG_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_SVG_MIME_TYPES);
const SUPPORTED_RAW_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_RAW_MIME_TYPES);
const SUPPORTED_RASTER_IMAGE_MIME_SET: ReadonlySet<string> = new Set(
  SUPPORTED_RASTER_IMAGE_MIME_TYPES
);

export type ImageImportKind = "native" | "raw" | "tiff" | "svg" | "heic";

export interface FileLike {
  name: string;
  type: string;
}

function getFileExtension(name: string): string {
  const extMatch = name.trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  return extMatch?.[1] ?? "";
}

function isRawMimeType(normalizedMime: string): boolean {
  return (
    SUPPORTED_RAW_MIME_SET.has(normalizedMime) ||
    /^image\/x-[a-z0-9-]+raw$/i.test(normalizedMime)
  );
}

export function getCameraRawLabel(file: FileLike): string {
  const ext = getFileExtension(file.name);
  if (ext && ext in RAW_EXTENSION_LABELS) {
    return RAW_EXTENSION_LABELS[ext];
  }
  return "Camera RAW";
}

export function classifyImageFile(file: FileLike): ImageImportKind | null {
  const normalizedMime = normalizeImageMimeType(file.type);
  const ext = getFileExtension(file.name);

  if (normalizedMime.length > 0 && normalizedMime !== "application/octet-stream") {
    if (SUPPORTED_SVG_MIME_SET.has(normalizedMime)) {
      return "svg";
    }
    if (isRawMimeType(normalizedMime)) {
      return "raw";
    }
    if (SUPPORTED_TIFF_MIME_SET.has(normalizedMime)) {
      // macOS / browsers often label TIFF-based RAW files (DNG, ARW, NEF, CR2) as image/tiff
      if (ext && ext in RAW_EXTENSION_LABELS) {
        return "raw";
      }
      return "tiff";
    }
    if (SUPPORTED_HEIC_MIME_SET.has(normalizedMime)) {
      return "heic";
    }
    if (SUPPORTED_NATIVE_RASTER_MIME_SET.has(normalizedMime)) {
      return "native";
    }
    return null;
  }

  if (ext === "svg") return "svg";
  if (ext === "heic" || ext === "heif") return "heic";
  if (ext === "tif" || ext === "tiff") return "tiff";
  if (ext && ext in RAW_EXTENSION_LABELS) return "raw";
  if (SUPPORTED_NATIVE_RASTER_EXTENSION_RE.test(file.name)) return "native";
  return null;
}

export function isNativeRasterFile(file: FileLike): boolean {
  return classifyImageFile(file) === "native";
}

function detectUnsupportedFormatName(file: FileLike): string | null {
  const mime = normalizeImageMimeType(file.type);
  const ext = getFileExtension(file.name);

  if (
    ext === "psd" ||
    ext === "psb" ||
    mime === "image/vnd.adobe.photoshop" ||
    mime === "application/x-photoshop" ||
    mime === "application/photoshop" ||
    mime === "image/x-photoshop" ||
    mime === "image/psd"
  ) {
    return "PSD";
  }

  return null;
}

export function getUnsupportedFormatGuidance(file: FileLike): string | null {
  const formatName = detectUnsupportedFormatName(file);
  if (!formatName) return null;
  return `${formatName} files aren't directly supported in this browser. Convert to PNG, JPG, or WebP first.`;
}

export function computeFitDimensions(
  width: number,
  height: number,
  maxPixels: number = MAX_SOURCE_PIXELS
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const limit = Math.max(1, Math.floor(maxPixels));

  if (safeW * safeH <= limit) {
    return { width: safeW, height: safeH };
  }

  const scale = Math.sqrt(limit / (safeW * safeH));
  let targetW = Math.max(1, Math.floor(safeW * scale));
  let targetH = Math.max(1, Math.floor(safeH * scale));

  if (targetW * targetH > limit) {
    if (targetW >= targetH) {
      targetW = Math.max(1, Math.floor(limit / targetH));
    } else {
      targetH = Math.max(1, Math.floor(limit / targetW));
    }
  }

  return { width: targetW, height: targetH };
}

export function normalizeImageMimeType(mimeType: string): string {
  return mimeType.trim().toLowerCase().split(";")[0].trim();
}

export function isAllowedRasterImageMimeType(mimeType: string): boolean {
  const normalized = normalizeImageMimeType(mimeType);
  return normalized.length > 0 && SUPPORTED_NATIVE_RASTER_MIME_SET.has(normalized);
}

export function isSupportedImageFile(file: FileLike): boolean {
  return classifyImageFile(file) !== null;
}

export function resolveImageMimeType(file: FileLike): string {
  const kind = classifyImageFile(file);
  const rawType = file.type.trim();
  const normalized = normalizeImageMimeType(rawType);
  const ext = getFileExtension(file.name);

  if (kind === "svg") return "image/svg+xml";
  if (kind === "heic") {
    if (normalized.length > 0 && SUPPORTED_HEIC_MIME_SET.has(normalized)) {
      return normalized;
    }
    return ext === "heif" ? "image/heif" : "image/heic";
  }
  if (kind === "tiff") return "image/tiff";
  if (kind === "raw") {
    if (normalized.length > 0 && isRawMimeType(normalized)) {
      return normalized;
    }
    switch (ext) {
      case "dng":
        return "image/x-adobe-dng";
      case "cr2":
        return "image/x-canon-cr2";
      case "cr3":
        return "image/x-canon-cr3";
      case "nef":
        return "image/x-nikon-nef";
      case "nrw":
        return "image/x-nikon-nrw";
      case "arw":
        return "image/x-sony-arw";
      case "srf":
        return "image/x-sony-srf";
      case "sr2":
        return "image/x-sony-sr2";
      case "orf":
        return "image/x-olympus-orf";
      case "rw2":
        return "image/x-panasonic-rw2";
      case "raf":
        return "image/x-fuji-raf";
      case "pef":
        return "image/x-pentax-pef";
      case "srw":
        return "image/x-samsung-srw";
      default:
        return "image/raw";
    }
  }

  if (rawType.length > 0 && SUPPORTED_NATIVE_RASTER_MIME_SET.has(normalized)) {
    return normalized;
  }

  switch (ext) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "gif":
      return "image/gif";
    case "avif":
      return "image/avif";
    default:
      return "image/png";
  }
}

export function resolveImageFormatLabel(file: FileLike): string {
  const kind = classifyImageFile(file);
  if (kind === "svg") return "SVG";
  if (kind === "heic") {
    const ext = getFileExtension(file.name);
    const normalized = normalizeImageMimeType(file.type);
    return ext === "heif" || normalized === "image/heif" || normalized === "image/heif-sequence"
      ? "HEIF"
      : "HEIC";
  }
  if (kind === "tiff") return "TIFF";
  if (kind === "raw") {
    const ext = getFileExtension(file.name);
    return ext && ext in RAW_EXTENSION_LABELS ? ext.toUpperCase() : "RAW";
  }
  const mime = resolveImageMimeType(file);
  const subtype = mime.startsWith("image/") ? mime.slice("image/".length) : mime;
  return (subtype || "IMAGE").toUpperCase();
}

export type DropRouteResult =
  | { action: "ignore" }
  | { action: "blocked"; message: string }
  | { action: "open-single"; file: File }
  | { action: "open-batch"; files: File[]; skippedCount: number }
  | { action: "unsupported"; message: string };

export interface DropRouteOptions {
  busy: boolean;
  batchRunning: boolean;
}

export function routeDroppedFiles(
  fileList: FileList | readonly File[] | null | undefined,
  options: DropRouteOptions
): DropRouteResult {
  if (!fileList || fileList.length === 0) {
    return { action: "ignore" };
  }

  if (options.busy || options.batchRunning) {
    return {
      action: "blocked",
      message: options.batchRunning
        ? "A batch job is currently running. Stop it before dropping new files."
        : "An operation is currently running. Click Cancel before dropping a new image."
    };
  }

  const files = Array.from(fileList);
  if (files.length === 1) {
    return { action: "open-single", file: files[0] };
  }

  const validImages = files.filter(isSupportedImageFile);
  const skippedCount = files.length - validImages.length;

  if (validImages.length === 0) {
    return {
      action: "unsupported",
      message:
        "Please drop supported image files (PNG, JPG, WebP, BMP, HEIC, RAW, TIFF, or SVG) or a .kroma project archive."
    };
  }

  return {
    action: "open-batch",
    files: validImages,
    skippedCount
  };
}

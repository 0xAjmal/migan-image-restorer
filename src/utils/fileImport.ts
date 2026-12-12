import { MAX_SOURCE_PIXELS } from "../types/document";

export const SUPPORTED_IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|bmp)$/i;

export interface FileLike {
  name: string;
  type: string;
}

const RAW_EXTENSION_LABELS: Record<string, string> = {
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

function detectUnsupportedFormatName(file: FileLike): string | null {
  const mime = file.type.trim().toLowerCase().split(";")[0].trim();
  const extMatch = file.name.trim().toLowerCase().match(/\.([a-z0-9]+)$/);
  const ext = extMatch?.[1] ?? "";

  if (ext === "heic" || mime === "image/heic" || mime === "image/heic-sequence") {
    return "HEIC";
  }
  if (ext === "heif" || mime === "image/heif" || mime === "image/heif-sequence") {
    return "HEIF";
  }
  if (ext === "tif" || ext === "tiff" || mime === "image/tiff" || mime === "image/x-tiff") {
    return "TIFF";
  }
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
  if (ext && ext in RAW_EXTENSION_LABELS) {
    return RAW_EXTENSION_LABELS[ext];
  }
  if (
    mime === "image/x-adobe-dng" ||
    mime === "image/x-canon-cr2" ||
    mime === "image/x-canon-cr3" ||
    mime === "image/x-nikon-nef" ||
    mime === "image/x-sony-arw" ||
    mime === "image/x-olympus-orf" ||
    mime === "image/x-panasonic-rw2" ||
    mime === "image/x-fuji-raf" ||
    mime === "image/x-pentax-pef" ||
    mime === "image/x-dcraw" ||
    mime === "image/raw" ||
    /^image\/x-[a-z0-9-]+raw$/i.test(mime)
  ) {
    return "Camera RAW";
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

export function isSupportedImageFile(file: FileLike): boolean {
  return file.type.startsWith("image/") || SUPPORTED_IMAGE_EXTENSION_RE.test(file.name);
}

export function resolveImageMimeType(file: FileLike): string {
  const rawType = file.type.trim().toLowerCase();
  if (rawType.startsWith("image/")) {
    return rawType.split(";")[0].trim();
  }
  const extMatch = file.name.toLowerCase().match(/\.([a-z0-9]+)$/);
  switch (extMatch?.[1]) {
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    default:
      return rawType || "image/png";
  }
}

export function resolveImageFormatLabel(file: FileLike): string {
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
      message: "Please drop supported image files (PNG, JPG, WebP, or BMP) or a .kroma project archive."
    };
  }

  return {
    action: "open-batch",
    files: validImages,
    skippedCount
  };
}

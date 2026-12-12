export const SUPPORTED_IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|bmp)$/i;

export const SUPPORTED_RASTER_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/bmp",
  "image/gif",
  "image/avif"
] as const;

export type SupportedRasterImageMimeType = (typeof SUPPORTED_RASTER_IMAGE_MIME_TYPES)[number];

export const SUPPORTED_RASTER_IMAGE_ACCEPT = SUPPORTED_RASTER_IMAGE_MIME_TYPES.join(",");

const SUPPORTED_RASTER_IMAGE_MIME_SET: ReadonlySet<string> = new Set(
  SUPPORTED_RASTER_IMAGE_MIME_TYPES
);

export interface FileLike {
  name: string;
  type: string;
}

export function normalizeImageMimeType(mimeType: string): string {
  return mimeType.trim().toLowerCase().split(";")[0].trim();
}

export function isAllowedRasterImageMimeType(mimeType: string): boolean {
  const normalized = normalizeImageMimeType(mimeType);
  return normalized.length > 0 && SUPPORTED_RASTER_IMAGE_MIME_SET.has(normalized);
}

export function isSupportedImageFile(file: FileLike): boolean {
  const rawType = file.type.trim();
  if (rawType.length > 0) {
    return isAllowedRasterImageMimeType(rawType);
  }
  return SUPPORTED_IMAGE_EXTENSION_RE.test(file.name);
}

export function resolveImageMimeType(file: FileLike): string {
  const rawType = file.type.trim();
  if (rawType.length > 0) {
    const normalized = normalizeImageMimeType(rawType);
    if (SUPPORTED_RASTER_IMAGE_MIME_SET.has(normalized)) {
      return normalized;
    }
    return "image/png";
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
      return "image/png";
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

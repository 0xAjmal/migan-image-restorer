import { MAX_SOURCE_PIXELS } from "../types/document";

export const SUPPORTED_NATIVE_RASTER_EXTENSION_RE = /\.(png|jpe?g|webp|bmp|gif|avif)$/i;
export const SUPPORTED_TIFF_EXTENSION_RE = /\.tiff?$/i;
export const SUPPORTED_SVG_EXTENSION_RE = /\.svg$/i;
export const SUPPORTED_RAW_EXTENSION_RE = /\.(cr2|cr3|nef|nrw|arw|srf|sr2|dng|orf|rw2|raf|pef|srw|raw)$/i;

export const SUPPORTED_IMAGE_EXTENSION_RE =
  /\.(png|jpe?g|webp|bmp|gif|avif|tiff?|svg|cr2|cr3|nef|nrw|arw|srf|sr2|dng|orf|rw2|raf|pef|srw|raw)$/i;

export const SUPPORTED_NATIVE_RASTER_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/bmp",
  "image/gif",
  "image/avif"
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
const SUPPORTED_TIFF_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_TIFF_MIME_TYPES);
const SUPPORTED_SVG_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_SVG_MIME_TYPES);
const SUPPORTED_RAW_MIME_SET: ReadonlySet<string> = new Set(SUPPORTED_RAW_MIME_TYPES);
const SUPPORTED_RASTER_IMAGE_MIME_SET: ReadonlySet<string> = new Set(
  SUPPORTED_RASTER_IMAGE_MIME_TYPES
);

export type ImageImportKind = "native" | "raw" | "tiff" | "svg";

export interface FileLike {
  name: string;
  type: string;
}

export const MAX_DROP_DIRECTORY_DEPTH = 10;
export const MAX_DROP_FILES = 2000;

const HIDDEN_OS_METADATA_BASENAMES: ReadonlySet<string> = new Set([
  ".ds_store",
  "thumbs.db",
  "desktop.ini"
]);

export function isHiddenOsMetadataFile(name: string): boolean {
  const normalized = name.trim().replace(/\\/g, "/");
  const baseName = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  if (!baseName) return false;
  if (HIDDEN_OS_METADATA_BASENAMES.has(baseName)) return true;
  if (baseName.startsWith("._")) return true;
  return false;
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
  if (isHiddenOsMetadataFile(file.name)) {
    return null;
  }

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
    if (SUPPORTED_NATIVE_RASTER_MIME_SET.has(normalizedMime)) {
      return "native";
    }
    return null;
  }

  if (ext === "svg") return "svg";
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

  if (ext === "heic" || mime === "image/heic" || mime === "image/heic-sequence") {
    return "HEIC";
  }
  if (ext === "heif" || mime === "image/heif" || mime === "image/heif-sequence") {
    return "HEIF";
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
  if (kind === "tiff") return "TIFF";
  if (kind === "raw") {
    const ext = getFileExtension(file.name);
    return ext && ext in RAW_EXTENSION_LABELS ? ext.toUpperCase() : "RAW";
  }
  const mime = resolveImageMimeType(file);
  const subtype = mime.startsWith("image/") ? mime.slice("image/".length) : mime;
  return (subtype || "IMAGE").toUpperCase();
}

export interface FileSystemEntryLike {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  readonly name: string;
}

export interface FileSystemFileEntryLike extends FileSystemEntryLike {
  readonly isFile: true;
  readonly isDirectory: false;
  file(
    successCallback: (file: File) => void,
    errorCallback?: (error: unknown) => void
  ): void;
}

export interface FileSystemDirectoryReaderLike {
  readEntries(
    successCallback: (entries: FileSystemEntryLike[]) => void,
    errorCallback?: (error: unknown) => void
  ): void;
}

export interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  readonly isFile: false;
  readonly isDirectory: true;
  createReader(): FileSystemDirectoryReaderLike;
}

export interface DataTransferItemLike {
  readonly kind?: string;
  webkitGetAsEntry?: () => FileSystemEntryLike | null;
}

export interface DataTransferLike {
  readonly files?: FileList | readonly File[] | null;
  readonly items?: ArrayLike<DataTransferItemLike> | null;
}

export interface ExtractDroppedFilesOptions {
  maxDepth?: number;
  maxFiles?: number;
}

export interface ExtractedDroppedFiles {
  files: File[];
  fromDirectory: boolean;
  truncated: boolean;
}

function isFileEntry(entry: FileSystemEntryLike): entry is FileSystemFileEntryLike {
  return entry.isFile === true && typeof (entry as Partial<FileSystemFileEntryLike>).file === "function";
}

function isDirectoryEntry(entry: FileSystemEntryLike): entry is FileSystemDirectoryEntryLike {
  return (
    entry.isDirectory === true &&
    typeof (entry as Partial<FileSystemDirectoryEntryLike>).createReader === "function"
  );
}

function readFileEntry(entry: FileSystemFileEntryLike): Promise<File | null> {
  return new Promise(resolve => {
    try {
      entry.file(
        file => resolve(file),
        () => resolve(null)
      );
    } catch {
      resolve(null);
    }
  });
}

async function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntryLike
): Promise<FileSystemEntryLike[]> {
  const entries: FileSystemEntryLike[] = [];
  let reader: FileSystemDirectoryReaderLike;
  try {
    reader = dirEntry.createReader();
  } catch {
    return entries;
  }

  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>(resolve => {
      try {
        reader.readEntries(
          results => resolve(Array.from(results)),
          () => resolve([])
        );
      } catch {
        resolve([]);
      }
    });
    if (batch.length === 0) break;
    entries.push(...batch);
  }

  return entries;
}

export async function extractDroppedFiles(
  dataTransfer: DataTransferLike | null | undefined,
  options: ExtractDroppedFilesOptions = {}
): Promise<ExtractedDroppedFiles> {
  if (!dataTransfer) {
    return { files: [], fromDirectory: false, truncated: false };
  }

  const maxDepth = Math.max(0, Math.floor(options.maxDepth ?? MAX_DROP_DIRECTORY_DEPTH));
  const maxFiles = Math.max(1, Math.floor(options.maxFiles ?? MAX_DROP_FILES));

  // Snapshot synchronously before the browser clears DataTransfer after the drop event returns.
  const fallbackFiles = dataTransfer.files ? Array.from(dataTransfer.files) : [];
  const rootEntries: FileSystemEntryLike[] = [];

  if (dataTransfer.items && dataTransfer.items.length > 0) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (!item) continue;
      if (item.kind !== undefined && item.kind !== "file") continue;
      if (typeof item.webkitGetAsEntry !== "function") continue;
      try {
        const entry = item.webkitGetAsEntry();
        if (entry) {
          rootEntries.push(entry);
        }
      } catch {
        // Ignore individual entry lookup failures and continue.
      }
    }
  }

  if (rootEntries.length === 0) {
    const truncated = fallbackFiles.length > maxFiles;
    return {
      files: truncated ? fallbackFiles.slice(0, maxFiles) : fallbackFiles,
      fromDirectory: false,
      truncated
    };
  }

  const files: File[] = [];
  let fromDirectory = false;
  let truncated = false;

  async function traverse(entry: FileSystemEntryLike, depth: number): Promise<void> {
    if (files.length >= maxFiles) {
      truncated = true;
      return;
    }

    if (isFileEntry(entry)) {
      const file = await readFileEntry(entry);
      if (!file) return;
      if (files.length >= maxFiles) {
        truncated = true;
        return;
      }
      files.push(file);
      return;
    }

    if (isDirectoryEntry(entry)) {
      fromDirectory = true;
      if (entry.name === "__MACOSX") {
        return;
      }
      if (depth >= maxDepth) {
        truncated = true;
        return;
      }
      const children = await readAllDirectoryEntries(entry);
      for (const child of children) {
        if (files.length >= maxFiles) {
          truncated = true;
          return;
        }
        await traverse(child, depth + 1);
      }
    }
  }

  for (const entry of rootEntries) {
    if (files.length >= maxFiles) {
      truncated = true;
      break;
    }
    await traverse(entry, 0);
  }

  return { files, fromDirectory, truncated };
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
  fromDirectory?: boolean;
}

export function routeDroppedFiles(
  fileList: FileList | readonly File[] | null | undefined,
  options: DropRouteOptions
): DropRouteResult {
  const fromDirectory = Boolean(options.fromDirectory);
  const hasFiles = Boolean(fileList && fileList.length > 0);

  if (!hasFiles && !fromDirectory) {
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

  const files = fileList ? Array.from(fileList) : [];
  if (files.length === 0) {
    return {
      action: "unsupported",
      message:
        "No supported images were found in the dropped folder (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG)."
    };
  }

  if (files.length === 1 && !fromDirectory) {
    return { action: "open-single", file: files[0] };
  }

  const validImages = files.filter(isSupportedImageFile);
  const skippedCount = files.length - validImages.length;

  if (validImages.length === 0) {
    return {
      action: "unsupported",
      message: fromDirectory
        ? "No supported images were found in the dropped folder (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG)."
        : "Please drop supported image files (PNG, JPG, WebP, BMP, RAW, TIFF, or SVG) or a .kroma project archive."
    };
  }

  return {
    action: "open-batch",
    files: validImages,
    skippedCount
  };
}

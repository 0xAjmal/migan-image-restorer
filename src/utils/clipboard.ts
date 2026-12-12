import { isAllowedRasterImageMimeType, normalizeImageMimeType } from "./fileImport";
import { formatPrimaryShortcut, type NavigatorPlatformLike } from "./platform";

export type ClipboardErrorCode =
  | "unsupported"
  | "permission-denied"
  | "no-image"
  | "encode-failed"
  | "read-failed"
  | "write-failed";

export class ClipboardError extends Error {
  readonly code: ClipboardErrorCode;

  constructor(code: ClipboardErrorCode, message: string) {
    super(message);
    this.name = "ClipboardError";
    this.code = code;
  }
}

export interface ClipboardItemLike {
  readonly types: readonly string[];
  getType(type: string): Promise<Blob>;
}

export interface ClipboardLike {
  read?: () => Promise<ClipboardItemLike[]>;
  write?: (items: unknown[]) => Promise<void>;
}

export interface NavigatorClipboardLike extends NavigatorPlatformLike {
  clipboard?: ClipboardLike;
}

export type ClipboardItemCtorLike = new (
  items: Record<string, Blob | PromiseLike<Blob>>
) => unknown;

export interface ClipboardEventLike {
  clipboardData: {
    items?: ArrayLike<{
      kind: string;
      type: string;
      getAsFile(): File | null;
    }>;
    files?: ArrayLike<File>;
  } | null;
}

const PREFERRED_IMAGE_TYPES = ["image/png", "image/webp", "image/jpeg", "image/bmp", "image/gif"];

function mimeToExtension(mimeType: string): string {
  const normalized = normalizeImageMimeType(mimeType);
  switch (normalized) {
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/bmp":
      return "bmp";
    case "image/gif":
      return "gif";
    case "image/avif":
      return "avif";
    case "image/png":
    default:
      return "png";
  }
}

function ensureNamedImageFile(fileOrBlob: Blob, fallbackMimeType: string, existingName?: string): File {
  const mimeType = fileOrBlob.type || fallbackMimeType || "image/png";
  const trimmedName = existingName?.trim();
  if (fileOrBlob instanceof File && trimmedName) {
    return fileOrBlob;
  }
  const name = trimmedName || `pasted-image.${mimeToExtension(mimeType)}`;
  return new File([fileOrBlob], name, {
    type: mimeType,
    lastModified: Date.now()
  });
}

function isPermissionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = "name" in error ? String((error as { name?: unknown }).name) : "";
  return name === "NotAllowedError" || name === "SecurityError";
}

function getDefaultNavigator(): NavigatorClipboardLike | undefined {
  return typeof navigator !== "undefined" ? (navigator as NavigatorClipboardLike) : undefined;
}

function getDefaultClipboardItemCtor(): ClipboardItemCtorLike | undefined {
  return typeof ClipboardItem !== "undefined"
    ? (ClipboardItem as unknown as ClipboardItemCtorLike)
    : undefined;
}

export function canReadClipboardImage(nav: NavigatorClipboardLike | undefined = getDefaultNavigator()): boolean {
  return Boolean(nav?.clipboard && typeof nav.clipboard.read === "function");
}

export function canWriteClipboardImage(
  nav: NavigatorClipboardLike | undefined = getDefaultNavigator(),
  clipboardItemCtor: unknown = getDefaultClipboardItemCtor()
): boolean {
  return Boolean(
    nav?.clipboard &&
      typeof nav.clipboard.write === "function" &&
      typeof clipboardItemCtor === "function"
  );
}

export function extractImageFromClipboardEvent(event: ClipboardEventLike): File | null {
  const data = event.clipboardData;
  if (!data) return null;

  if (data.items) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.kind === "file" && isAllowedRasterImageMimeType(item.type)) {
        const file = item.getAsFile();
        if (file) {
          if (file.type.trim().length > 0 && !isAllowedRasterImageMimeType(file.type)) {
            continue;
          }
          return ensureNamedImageFile(file, normalizeImageMimeType(item.type), file.name);
        }
      }
    }
  }

  if (data.files) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (isAllowedRasterImageMimeType(file.type)) {
        return ensureNamedImageFile(file, normalizeImageMimeType(file.type), file.name);
      }
    }
  }

  return null;
}

export async function readImageFromClipboard(
  nav: NavigatorClipboardLike | undefined = getDefaultNavigator()
): Promise<File> {
  const pasteShortcut = formatPrimaryShortcut("V", nav);
  if (!canReadClipboardImage(nav)) {
    throw new ClipboardError(
      "unsupported",
      `Clipboard read is unavailable in this browser. Press ${pasteShortcut} to paste.`
    );
  }

  try {
    const items = await nav!.clipboard!.read!();
    for (const item of items) {
      const imageTypes = item.types.filter(isAllowedRasterImageMimeType);
      if (imageTypes.length === 0) continue;

      let chosenType = imageTypes[0];
      for (const preferred of PREFERRED_IMAGE_TYPES) {
        const match = imageTypes.find(t => normalizeImageMimeType(t) === preferred);
        if (match) {
          chosenType = match;
          break;
        }
      }
      const blob = await item.getType(chosenType);
      if (blob.type.trim().length > 0 && !isAllowedRasterImageMimeType(blob.type)) {
        continue;
      }
      return ensureNamedImageFile(blob, normalizeImageMimeType(chosenType));
    }

    throw new ClipboardError("no-image", "No image found on the clipboard.");
  } catch (error) {
    if (error instanceof ClipboardError) throw error;
    if (isPermissionError(error)) {
      throw new ClipboardError(
        "permission-denied",
        `Clipboard access was denied. Press ${pasteShortcut} to paste.`
      );
    }
    throw new ClipboardError(
      "read-failed",
      `Could not read image from clipboard. Press ${pasteShortcut} to paste.`
    );
  }
}

export function canvasToPngBlob(canvas: Pick<HTMLCanvasElement, "toBlob">): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new ClipboardError("encode-failed", "Failed to encode image as PNG for clipboard."));
      }
    }, "image/png");
  });
}

export async function writeCanvasToClipboard(
  canvas: Pick<HTMLCanvasElement, "toBlob">,
  nav: NavigatorClipboardLike | undefined = getDefaultNavigator(),
  clipboardItemCtor: ClipboardItemCtorLike | undefined = getDefaultClipboardItemCtor()
): Promise<void> {
  if (!canWriteClipboardImage(nav, clipboardItemCtor)) {
    throw new ClipboardError(
      "unsupported",
      "Clipboard image copy is unavailable in this browser. Use Export to save a file."
    );
  }

  const blob = await canvasToPngBlob(canvas);

  try {
    const item = new clipboardItemCtor!({ "image/png": blob });
    await nav!.clipboard!.write!([item]);
  } catch (error) {
    if (error instanceof ClipboardError) throw error;
    if (isPermissionError(error)) {
      throw new ClipboardError(
        "permission-denied",
        "Clipboard write permission was denied. Use Export to save a file."
      );
    }
    throw new ClipboardError(
      "write-failed",
      "Could not copy image to clipboard. Use Export to save a file."
    );
  }
}

export function getClipboardErrorMessage(
  error: unknown,
  fallback = "Clipboard operation failed."
): string {
  if (error instanceof ClipboardError) return error.message;
  if (isPermissionError(error)) return "Clipboard permission was denied.";
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

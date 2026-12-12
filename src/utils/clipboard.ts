import { formatPrimaryShortcut, type NavigatorPlatformLike } from "./platform";

export type ClipboardErrorCode =
  | "unsupported"
  | "permission-denied"
  | "no-image"
  | "encode-failed"
  | "read-failed"
  | "write-failed"
  | "fetch-failed";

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
    getData?: (format: string) => string;
  } | null;
}

const PREFERRED_IMAGE_TYPES = ["image/png", "image/webp", "image/jpeg", "image/bmp", "image/gif"];

function mimeToExtension(mimeType: string): string {
  const normalized = mimeType.toLowerCase().split(";")[0].trim();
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
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          return ensureNamedImageFile(file, item.type, file.name);
        }
      }
    }
  }

  if (data.files) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (file.type.startsWith("image/")) {
        return ensureNamedImageFile(file, file.type, file.name);
      }
    }
  }

  return null;
}

function parseHttpsUrl(raw: string, isUriList = false): string | null {
  if (!raw) return null;
  let candidate = "";
  if (isUriList) {
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      candidate = trimmed;
      break;
    }
  } else {
    candidate = raw.trim();
  }

  if (!candidate || /\s/.test(candidate)) return null;

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || !parsed.hostname) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function filenameFromImageUrl(rawUrl: string, mimeType: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segment = decodeURIComponent(parsed.pathname.split("/").pop() ?? "").trim();
    if (segment && !segment.includes("/") && !segment.includes("\\")) {
      return segment;
    }
  } catch {
    // Fall through to generated filename.
  }
  return `pasted-image.${mimeToExtension(mimeType)}`;
}

export function extractImageUrlFromClipboardEvent(event: ClipboardEventLike): string | null {
  const data = event.clipboardData;
  if (!data || typeof data.getData !== "function") return null;

  const uriList = data.getData("text/uri-list");
  const fromUriList = parseHttpsUrl(uriList, true);
  if (fromUriList) return fromUriList;

  const plainText = data.getData("text/plain");
  return parseHttpsUrl(plainText, false);
}

export async function fetchImageFromUrl(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<File> {
  const validUrl = parseHttpsUrl(rawUrl, false);
  if (!validUrl) {
    throw new ClipboardError(
      "no-image",
      "Only https:// image URLs can be pasted. Copy the image directly or paste an https:// URL."
    );
  }

  let response: Response;
  try {
    response = await fetchImpl(validUrl, { mode: "cors" });
  } catch {
    throw new ClipboardError(
      "fetch-failed",
      "Could not load image from URL (blocked by CORS or network error). Copy or save the image directly instead."
    );
  }

  if (!response.ok) {
    throw new ClipboardError(
      "fetch-failed",
      `Could not load image from URL (HTTP ${response.status}). Copy or save the image directly instead.`
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!contentType.startsWith("image/")) {
    throw new ClipboardError(
      "no-image",
      "The pasted URL did not return an image. Copy the image directly or paste a direct image URL."
    );
  }

  const blob = await response.blob();
  const fileName = filenameFromImageUrl(validUrl, contentType);
  return ensureNamedImageFile(blob, contentType, fileName);
}

export async function readImageFromClipboard(
  nav: NavigatorClipboardLike | undefined = getDefaultNavigator(),
  fetchImpl: typeof fetch = fetch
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
      const imageTypes = item.types.filter(t => t.startsWith("image/"));
      if (imageTypes.length === 0) continue;

      const chosenType =
        PREFERRED_IMAGE_TYPES.find(t => imageTypes.includes(t)) ?? imageTypes[0];
      const blob = await item.getType(chosenType);
      return ensureNamedImageFile(blob, chosenType);
    }

    for (const item of items) {
      for (const textType of ["text/uri-list", "text/plain"] as const) {
        if (!item.types.includes(textType)) continue;
        const blob = await item.getType(textType);
        const text = await blob.text();
        const url = parseHttpsUrl(text, textType === "text/uri-list");
        if (url) {
          return await fetchImageFromUrl(url, fetchImpl);
        }
      }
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

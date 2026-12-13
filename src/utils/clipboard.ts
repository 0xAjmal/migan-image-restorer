import { isAllowedRasterImageMimeType, normalizeImageMimeType } from "./fileImport";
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

export const MAX_CLIPBOARD_URL_IMAGE_BYTES = 50 * 1024 * 1024;
export const CLIPBOARD_URL_FETCH_TIMEOUT_MS = 30_000;

export interface FetchImageFromUrlOptions {
  maxBytes?: number;
  timeoutMs?: number;
}

function formatMaxSizeLabel(maxBytes: number): string {
  const mib = maxBytes / (1024 * 1024);
  if (mib >= 1) {
    const rounded = Number.isInteger(mib) ? String(mib) : mib.toFixed(1);
    return `${rounded} MB`;
  }
  const kib = maxBytes / 1024;
  if (kib >= 1) {
    const rounded = Number.isInteger(kib) ? String(kib) : kib.toFixed(1);
    return `${rounded} KB`;
  }
  return `${maxBytes} bytes`;
}

function createTooLargeClipboardError(maxBytes: number): ClipboardError {
  return new ClipboardError(
    "fetch-failed",
    `The pasted image URL exceeds the maximum allowed size (${formatMaxSizeLabel(maxBytes)}). Download and open the file directly instead.`
  );
}

function createTimeoutClipboardError(): ClipboardError {
  return new ClipboardError(
    "fetch-failed",
    "Timed out while loading image from URL. Copy or save the image directly instead."
  );
}

export async function fetchImageFromUrl(
  rawUrl: string,
  fetchImpl: typeof fetch = fetch,
  options?: FetchImageFromUrlOptions
): Promise<File> {
  const validUrl = parseHttpsUrl(rawUrl, false);
  if (!validUrl) {
    throw new ClipboardError(
      "no-image",
      "Only https:// image URLs can be pasted. Copy the image directly or paste an https:// URL."
    );
  }

  const maxBytes =
    options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : MAX_CLIPBOARD_URL_IMAGE_BYTES;
  const timeoutMs =
    options?.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.floor(options.timeoutMs)
      : CLIPBOARD_URL_FETCH_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;
  let activeReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const onAbort = () => {
    void activeReader?.cancel().catch(() => {});
  };
  controller.signal.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
    void activeReader?.cancel().catch(() => {});
  }, timeoutMs);

  try {
    const response = await fetchImpl(validUrl, {
      mode: "cors",
      credentials: "omit",
      signal: controller.signal
    });

    if (timedOut) {
      await response.body?.cancel().catch(() => {});
      throw createTimeoutClipboardError();
    }

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new ClipboardError(
        "fetch-failed",
        `Could not load image from URL (HTTP ${response.status}). Copy or save the image directly instead.`
      );
    }

    const contentType = normalizeImageMimeType(response.headers.get("content-type") ?? "");
    if (!isAllowedRasterImageMimeType(contentType)) {
      await response.body?.cancel().catch(() => {});
      throw new ClipboardError(
        "no-image",
        "The pasted URL did not return an image (PNG, JPG, WebP, BMP, GIF, or AVIF). Copy the image directly or paste a direct image URL."
      );
    }

    const rawContentLength = response.headers.get("content-length");
    const parsedContentLength =
      rawContentLength !== null && rawContentLength.trim() !== "" ? Number(rawContentLength) : NaN;
    if (Number.isFinite(parsedContentLength) && parsedContentLength > maxBytes) {
      controller.abort();
      await response.body?.cancel().catch(() => {});
      throw createTooLargeClipboardError(maxBytes);
    }

    const reader = response.body?.getReader();
    let bytes: Uint8Array<ArrayBuffer>;
    if (!reader) {
      const buf = new Uint8Array(await response.arrayBuffer());
      if (timedOut) {
        throw createTimeoutClipboardError();
      }
      if (buf.byteLength > maxBytes) {
        throw createTooLargeClipboardError(maxBytes);
      }
      bytes = buf;
    } else {
      activeReader = reader;
      const chunks: Uint8Array[] = [];
      let loaded = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (timedOut) {
            throw createTimeoutClipboardError();
          }
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const nextLoaded = loaded + value.byteLength;
          if (nextLoaded > maxBytes) {
            controller.abort();
            await reader.cancel().catch(() => {});
            throw createTooLargeClipboardError(maxBytes);
          }
          chunks.push(value);
          loaded = nextLoaded;
        }
      } finally {
        activeReader = null;
        try {
          reader.releaseLock();
        } catch {
          // Ignore if stream was already cancelled/closed.
        }
      }
      const merged = new Uint8Array(loaded);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      bytes = merged;
    }

    const blob = new Blob([bytes], { type: contentType });
    const fileName = filenameFromImageUrl(validUrl, contentType);
    return ensureNamedImageFile(blob, contentType, fileName);
  } catch (error) {
    if (error instanceof ClipboardError) throw error;
    if (timedOut) {
      throw createTimeoutClipboardError();
    }
    throw new ClipboardError(
      "fetch-failed",
      "Could not load image from URL (blocked by CORS or network error). Copy or save the image directly instead."
    );
  } finally {
    clearTimeout(timer);
    controller.signal.removeEventListener("abort", onAbort);
  }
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

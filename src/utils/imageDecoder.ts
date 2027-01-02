import { MAX_SOURCE_PIXELS } from "../types/document";
import { createAbortError } from "./abortError";
import {
  classifyImageFile,
  computeFitDimensions,
  type ImageImportKind
} from "./fileImport";
import type { RawColorSpace, RawDevelopOptions, RawWhiteBalanceMode } from "../worker/rawDecoderClient";
import type { TiffPageSummary } from "../worker/tiffDecoderClient";

export type { RawColorSpace, RawDevelopOptions, RawWhiteBalanceMode, TiffPageSummary };

export type SvgBackgroundMode = "transparent" | "white" | "black" | "custom";

export interface SvgImportOptions {
  scale?: number;
  width?: number;
  height?: number;
  background?: SvgBackgroundMode;
  customBg?: string;
}

export interface TiffImportOptions {
  pageIndex?: number;
}

export interface ImageImportOptions {
  raw?: Partial<RawDevelopOptions>;
  tiff?: TiffImportOptions;
  svg?: SvgImportOptions;
}

export interface DecodeImageOptions extends ImageImportOptions {
  signal?: AbortSignal;
  maxPixels?: number;
  /** Optional downscale target dimension (used for previews/thumbnails). */
  maxDim?: number;
  /** Optional filename hint when decoding a raw Blob without a File wrapper. */
  fileName?: string;
}

export interface DecodedImageResult {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  kind: ImageImportKind;
  pageCount?: number;
  bitDepth?: number;
}

export class OversizedImageError extends Error {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly maxPixels: number;

  constructor(sourceWidth: number, sourceHeight: number, maxPixels: number) {
    super(
      `Image (${sourceWidth.toLocaleString()} × ${sourceHeight.toLocaleString()} = ${((sourceWidth * sourceHeight) / 1e6).toFixed(1)} MP) exceeds the ${(maxPixels / 1e6).toFixed(0)} MP browser memory limit.`
    );
    this.name = "OversizedImageError";
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    this.maxPixels = maxPixels;
  }
}

export interface ImportInspectionResult {
  kind: Exclude<ImageImportKind, "native">;
  width: number;
  height: number;
  bitDepth?: number;
  pageCount?: number;
  pages?: TiffPageSummary[];
  sanitizedSvg?: string;
  strippedSvgCount?: number;
  cameraMake?: string;
  cameraModel?: string;
}

export interface PreviewFrameResult {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  kind: Exclude<ImageImportKind, "native">;
  /** Direct RGBA pixel buffer transferred from the worker (RAW and TIFF). */
  rgba?: Uint8ClampedArray;
  /** Rasterized canvas ready to draw directly onto a preview canvas (SVG). */
  canvas?: HTMLCanvasElement;
  pageCount?: number;
  bitDepth?: number;
}

export interface ImportSession {
  readonly kind: Exclude<ImageImportKind, "native">;
  readonly file: File;
  inspect(signal?: AbortSignal): Promise<ImportInspectionResult>;
  renderPreview(
    options?: Omit<DecodeImageOptions, "fileName">,
    signal?: AbortSignal
  ): Promise<PreviewFrameResult>;
  decodeFull(
    options?: Omit<DecodeImageOptions, "fileName">,
    signal?: AbortSignal
  ): Promise<DecodedImageResult>;
  close(): void;
}

function releaseTempCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function rgbaToCanvas(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    releaseTempCanvas(canvas);
    throw new Error("Could not initialize 2D canvas context.");
  }
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(rgba);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

function downscaleCanvasIfNeeded(
  src: HTMLCanvasElement,
  maxDim?: number
): HTMLCanvasElement {
  if (!maxDim || maxDim <= 0 || Math.max(src.width, src.height) <= maxDim) {
    return src;
  }
  const scale = maxDim / Math.max(src.width, src.height);
  const dstW = Math.max(1, Math.round(src.width * scale));
  const dstH = Math.max(1, Math.round(src.height * scale));
  const dst = document.createElement("canvas");
  dst.width = dstW;
  dst.height = dstH;
  const ctx = dst.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    releaseTempCanvas(dst);
    return src;
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, dstW, dstH);
  releaseTempCanvas(src);
  return dst;
}

export function resolveSvgTargetDimensions(
  intrinsicWidth: number,
  intrinsicHeight: number,
  options?: SvgImportOptions,
  maxPixels: number = MAX_SOURCE_PIXELS
): { width: number; height: number } {
  const baseW = Math.max(1, Math.round(intrinsicWidth));
  const baseH = Math.max(1, Math.round(intrinsicHeight));

  let targetW: number;
  let targetH: number;

  if (options?.width && options?.height) {
    targetW = Math.max(1, Math.round(options.width));
    targetH = Math.max(1, Math.round(options.height));
  } else if (options?.width) {
    targetW = Math.max(1, Math.round(options.width));
    targetH = Math.max(1, Math.round((targetW * baseH) / baseW));
  } else if (options?.height) {
    targetH = Math.max(1, Math.round(options.height));
    targetW = Math.max(1, Math.round((targetH * baseW) / baseH));
  } else {
    const scale = options?.scale && options.scale > 0 ? options.scale : 1;
    targetW = Math.max(1, Math.round(baseW * scale));
    targetH = Math.max(1, Math.round(baseH * scale));
  }

  if (targetW * targetH > maxPixels) {
    return computeFitDimensions(targetW, targetH, maxPixels);
  }
  return { width: targetW, height: targetH };
}

function resolveSvgFillColor(options?: SvgImportOptions): string | null {
  const mode = options?.background ?? "transparent";
  if (mode === "white") return "#ffffff";
  if (mode === "black") return "#000000";
  if (mode === "custom") {
    const raw = (options?.customBg ?? "#ffffff").trim();
    return /^#[0-9a-f]{6}$/i.test(raw) ? raw : "#ffffff";
  }
  return null;
}

function loadImageElement(url: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    const onAbort = () => {
      img.onload = null;
      img.onerror = null;
      reject(createAbortError());
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }
    img.onload = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve(img);
    };
    img.onerror = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
      reject(new Error("Could not decode image."));
    };
    img.src = url;
  });
}

async function decodeNativeRasterBlob(
  blob: Blob,
  options: DecodeImageOptions
): Promise<DecodedImageResult> {
  const { signal, maxPixels, maxDim } = options;
  if (signal?.aborted) throw createAbortError();

  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImageElement(url, signal);
    const sourceWidth = img.naturalWidth;
    const sourceHeight = img.naturalHeight;
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error("Could not decode image dimensions.");
    }

    if (maxPixels && sourceWidth * sourceHeight > maxPixels && !maxDim) {
      throw new OversizedImageError(sourceWidth, sourceHeight, maxPixels);
    }

    let outW = sourceWidth;
    let outH = sourceHeight;
    if (maxDim && maxDim > 0 && Math.max(sourceWidth, sourceHeight) > maxDim) {
      const scale = maxDim / Math.max(sourceWidth, sourceHeight);
      outW = Math.max(1, Math.round(sourceWidth * scale));
      outH = Math.max(1, Math.round(sourceHeight * scale));
    }

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      releaseTempCanvas(canvas);
      throw new Error("Could not initialize 2D canvas context.");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, outW, outH);

    return {
      canvas,
      width: outW,
      height: outH,
      sourceWidth,
      sourceHeight,
      kind: "native"
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeSvgBlob(
  blob: Blob,
  options: DecodeImageOptions
): Promise<DecodedImageResult> {
  if (options.signal?.aborted) throw createAbortError();

  const { assertSvgByteSizeWithinLimit, sanitizeSvgMarkup, prepareSvgForRasterization } =
    await import("./svgSanitizer");
  assertSvgByteSizeWithinLimit(blob.size);
  const rawText = await blob.text();
  if (options.signal?.aborted) throw createAbortError();

  const sanitized = sanitizeSvgMarkup(rawText);
  const effectiveMaxPixels = options.maxPixels ?? MAX_SOURCE_PIXELS;
  const target = resolveSvgTargetDimensions(
    sanitized.width,
    sanitized.height,
    options.svg,
    effectiveMaxPixels
  );
  let width = target.width;
  let height = target.height;

  if (options.maxDim && options.maxDim > 0 && Math.max(width, height) > options.maxDim) {
    const scale = options.maxDim / Math.max(width, height);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  const rasterSvg = prepareSvgForRasterization(sanitized.sanitizedSvg, width, height);
  const svgBlob = new Blob([rasterSvg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await loadImageElement(url, options.signal);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      releaseTempCanvas(canvas);
      throw new Error("Could not initialize 2D canvas context.");
    }
    const bgFill = resolveSvgFillColor(options.svg);
    if (bgFill) {
      ctx.fillStyle = bgFill;
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, width, height);

    return {
      canvas,
      width,
      height,
      sourceWidth: target.width,
      sourceHeight: target.height,
      kind: "svg"
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function decodeTiffBlob(
  blob: Blob,
  options: DecodeImageOptions
): Promise<DecodedImageResult> {
  if (options.signal?.aborted) throw createAbortError();

  const { decodeTiffBuffer, TiffOversizedError } = await import("../worker/tiffDecoderClient");
  const buffer = await blob.arrayBuffer();
  if (options.signal?.aborted) throw createAbortError();

  const effectiveMaxPixels =
    typeof options.maxPixels === "number" &&
    Number.isFinite(options.maxPixels) &&
    options.maxPixels > 0
      ? options.maxPixels
      : MAX_SOURCE_PIXELS;

  try {
    const decoded = await decodeTiffBuffer(buffer, {
      pageIndex: options.tiff?.pageIndex ?? 0,
      maxPixels: effectiveMaxPixels,
      maxDim: options.maxDim,
      signal: options.signal,
      transferBuffer: true
    });
    const canvas = rgbaToCanvas(decoded.rgba, decoded.width, decoded.height);
    return {
      canvas,
      width: decoded.width,
      height: decoded.height,
      sourceWidth: decoded.sourceWidth,
      sourceHeight: decoded.sourceHeight,
      kind: "tiff",
      pageCount: decoded.pageCount,
      bitDepth: decoded.bitsPerSample
    };
  } catch (err) {
    if (err instanceof TiffOversizedError) {
      throw new OversizedImageError(err.sourceWidth, err.sourceHeight, effectiveMaxPixels);
    }
    throw err;
  }
}

async function decodeRawBlob(
  blob: Blob,
  options: DecodeImageOptions
): Promise<DecodedImageResult> {
  if (options.signal?.aborted) throw createAbortError();

  const { decodeRawBuffer, RawOversizedError } = await import("../worker/rawDecoderClient");
  const buffer = await blob.arrayBuffer();
  if (options.signal?.aborted) throw createAbortError();

  const effectiveMaxPixels =
    typeof options.maxPixels === "number" &&
    Number.isFinite(options.maxPixels) &&
    options.maxPixels > 0
      ? options.maxPixels
      : MAX_SOURCE_PIXELS;

  try {
    const decoded = await decodeRawBuffer(buffer, {
      develop: options.raw,
      maxPixels: effectiveMaxPixels,
      maxDim: options.maxDim,
      signal: options.signal,
      transferBuffer: true
    });
    const fullCanvas = rgbaToCanvas(decoded.rgba, decoded.width, decoded.height);
    const canvas = downscaleCanvasIfNeeded(fullCanvas, options.maxDim);
    return {
      canvas,
      width: canvas.width,
      height: canvas.height,
      sourceWidth: decoded.sourceWidth,
      sourceHeight: decoded.sourceHeight,
      kind: "raw",
      bitDepth: decoded.bitDepth
    };
  } catch (err) {
    if (err instanceof RawOversizedError) {
      throw new OversizedImageError(err.sourceWidth, err.sourceHeight, effectiveMaxPixels);
    }
    throw err;
  }
}

function detectBlobImportKind(blob: Blob, fileName?: string): ImageImportKind {
  const name = fileName ?? (blob instanceof File ? blob.name : "");
  const kind = classifyImageFile({ name, type: blob.type });
  return kind ?? "native";
}

/**
 * Default automatic import options used in Batch mode (skips modal):
 * - Camera white balance for RAW
 * - Page 1 for TIFF
 * - 2x scale for small SVGs (< 512px) or 1x intrinsic scale otherwise
 */
export function getBatchDefaultImportOptions(kind: ImageImportKind): ImageImportOptions {
  if (kind === "raw") {
    return {
      raw: {
        whiteBalance: "camera",
        exposureEv: 0,
        colorSpace: "srgb",
        halfSize: false
      }
    };
  }
  if (kind === "tiff") {
    return { tiff: { pageIndex: 0 } };
  }
  if (kind === "svg") {
    return { svg: { scale: 2, background: "transparent" } };
  }
  return {};
}

/**
 * Unified image decoder routing standard web rasters to native browser decoding
 * and routing Camera RAW, TIFF, and SVG to lazy-loaded format-specific decoders.
 */
export async function decodeImageFile(
  fileOrBlob: File | Blob,
  options: DecodeImageOptions = {}
): Promise<DecodedImageResult> {
  const kind = detectBlobImportKind(fileOrBlob, options.fileName);

  switch (kind) {
    case "svg":
      return decodeSvgBlob(fileOrBlob, options);
    case "tiff":
      return decodeTiffBlob(fileOrBlob, options);
    case "raw":
      return decodeRawBlob(fileOrBlob, options);
    case "native":
    default:
      return decodeNativeRasterBlob(fileOrBlob, options);
  }
}

/**
 * Inspects a RAW, TIFF, or SVG file for the Import Options modal without committing it
 * to the workspace.
 */
export async function inspectImageForImport(
  file: File,
  signal?: AbortSignal
): Promise<ImportInspectionResult> {
  if (signal?.aborted) throw createAbortError();
  const kind = classifyImageFile(file);

  if (kind === "svg") {
    const { assertSvgByteSizeWithinLimit, sanitizeSvgMarkup } = await import("./svgSanitizer");
    assertSvgByteSizeWithinLimit(file.size);
    const rawText = await file.text();
    if (signal?.aborted) throw createAbortError();
    const sanitized = sanitizeSvgMarkup(rawText);
    return {
      kind: "svg",
      width: sanitized.width,
      height: sanitized.height,
      sanitizedSvg: sanitized.sanitizedSvg,
      strippedSvgCount: sanitized.strippedCount
    };
  }

  if (kind === "tiff") {
    const { inspectTiffBuffer } = await import("../worker/tiffDecoderClient");
    const buffer = await file.arrayBuffer();
    if (signal?.aborted) throw createAbortError();
    const info = await inspectTiffBuffer(buffer, signal, { transferBuffer: true });
    const first = info.pages[0];
    return {
      kind: "tiff",
      width: first?.width ?? 0,
      height: first?.height ?? 0,
      bitDepth: first?.bitsPerSample ?? 8,
      pageCount: info.pageCount,
      pages: info.pages
    };
  }

  if (kind === "raw") {
    const { inspectRawBuffer } = await import("../worker/rawDecoderClient");
    const buffer = await file.arrayBuffer();
    if (signal?.aborted) throw createAbortError();
    const info = await inspectRawBuffer(buffer, signal, { transferBuffer: true });
    return {
      kind: "raw",
      width: info.width,
      height: info.height,
      bitDepth: info.bitDepth,
      cameraMake: info.make,
      cameraModel: info.model
    };
  }

  throw new Error(`Unsupported import inspection format for "${file.name}".`);
}

/**
 * Renders a decoded preview Blob URL for non-native formats (RAW, TIFF, SVG) so
 * Batch preview and Import Options can display a standard <img> without retaining
 * full-resolution bitmaps. Caller must revoke the returned URL.
 */
export async function renderImagePreviewUrl(
  file: File,
  options: DecodeImageOptions = {}
): Promise<string> {
  const kind = classifyImageFile(file);
  const decodeOpts: DecodeImageOptions = {
    maxDim: 1200,
    ...options,
    maxPixels: options.maxPixels ?? MAX_SOURCE_PIXELS,
    raw:
      kind === "raw"
        ? {
            whiteBalance: "camera",
            exposureEv: 0,
            colorSpace: "srgb",
            halfSize: true,
            ...options.raw
          }
        : options.raw
  };

  const decoded = await decodeImageFile(file, decodeOpts);
  try {
    if (options.signal?.aborted) {
      throw createAbortError();
    }
    const blob = await new Promise<Blob | null>(resolve => {
      decoded.canvas.toBlob(resolve, "image/png");
    });
    if (!blob) {
      throw new Error("Could not render image preview.");
    }
    return URL.createObjectURL(blob);
  } finally {
    releaseTempCanvas(decoded.canvas);
  }
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      err => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      }
    );
  });
}

let activeImportSession: ImportSession | null = null;

/**
 * Opens a persistent, single-file import session for the Import Options modal.
 * Reads `file.arrayBuffer()` (or `file.text()` for SVG) once and shares the
 * retained worker session across inspection, live direct-canvas previews, and
 * optional final full-resolution decode.
 *
 * At most one session is active at a time; opening a new session closes any
 * previously active session immediately.
 */
export function createImportSession(
  file: File,
  explicitKind?: Exclude<ImageImportKind, "native">
): ImportSession {
  const detected = explicitKind ?? classifyImageFile(file);
  if (!detected || detected === "native") {
    throw new Error(`Unsupported import session format for "${file.name}".`);
  }
  const kind: Exclude<ImageImportKind, "native"> = detected;

  if (activeImportSession) {
    activeImportSession.close();
    activeImportSession = null;
  }

  let closed = false;
  const sessionAbort = new AbortController();

  // Format-specific retained session handles
  let tiffOpenPromise: Promise<import("../worker/tiffDecoderClient").TiffDecoderSession> | null = null;
  let tiffSession: import("../worker/tiffDecoderClient").TiffDecoderSession | null = null;

  let rawOpenPromise: Promise<import("../worker/rawDecoderClient").RawDecoderSession> | null = null;
  let rawSession: import("../worker/rawDecoderClient").RawDecoderSession | null = null;

  let svgSanitizedPromise: Promise<{
    width: number;
    height: number;
    sanitizedSvg: string;
    strippedCount: number;
  }> | null = null;

  const ensureTiffSession = (
    signal?: AbortSignal
  ): Promise<import("../worker/tiffDecoderClient").TiffDecoderSession> => {
    if (closed) {
      return Promise.reject(createAbortError());
    }
    if (!tiffOpenPromise) {
      tiffOpenPromise = (async () => {
        const [{ openTiffSession }, buffer] = await Promise.all([
          import("../worker/tiffDecoderClient"),
          file.arrayBuffer()
        ]);
        if (closed || sessionAbort.signal.aborted) {
          throw createAbortError();
        }
        const opened = await openTiffSession(buffer, {
          signal: sessionAbort.signal,
          transferBuffer: true
        });
        if (closed || sessionAbort.signal.aborted) {
          opened.close();
          throw createAbortError();
        }
        tiffSession = opened;
        return opened;
      })();
      tiffOpenPromise.catch(() => {
        // Prevent unhandled rejections if session closes before a caller awaits
      });
    }
    return awaitWithAbort(tiffOpenPromise, signal);
  };

  const ensureRawSession = (
    signal?: AbortSignal
  ): Promise<import("../worker/rawDecoderClient").RawDecoderSession> => {
    if (closed) {
      return Promise.reject(createAbortError());
    }
    if (!rawOpenPromise) {
      rawOpenPromise = (async () => {
        const [{ openRawSession }, buffer] = await Promise.all([
          import("../worker/rawDecoderClient"),
          file.arrayBuffer()
        ]);
        if (closed || sessionAbort.signal.aborted) {
          throw createAbortError();
        }
        const opened = await openRawSession(buffer, {
          signal: sessionAbort.signal,
          transferBuffer: true
        });
        if (closed || sessionAbort.signal.aborted) {
          opened.close();
          throw createAbortError();
        }
        rawSession = opened;
        return opened;
      })();
      rawOpenPromise.catch(() => {
        // Prevent unhandled rejections if session closes before a caller awaits
      });
    }
    return awaitWithAbort(rawOpenPromise, signal);
  };

  const ensureSvgSanitized = (signal?: AbortSignal) => {
    if (closed) {
      return Promise.reject(createAbortError());
    }
    if (!svgSanitizedPromise) {
      svgSanitizedPromise = (async () => {
        const [{ sanitizeSvgMarkup }, rawText] = await Promise.all([
          import("./svgSanitizer"),
          file.text()
        ]);
        if (closed || sessionAbort.signal.aborted) {
          throw createAbortError();
        }
        return sanitizeSvgMarkup(rawText);
      })();
      svgSanitizedPromise.catch(() => {
        // Prevent unhandled rejections if session closes before a caller awaits
      });
    }
    return awaitWithAbort(svgSanitizedPromise, signal);
  };

  const session: ImportSession = {
    kind,
    file,

    async inspect(signal?: AbortSignal): Promise<ImportInspectionResult> {
      if (signal?.aborted || closed) throw createAbortError();

      if (kind === "tiff") {
        const s = await ensureTiffSession(signal);
        const info = await s.inspect(signal);
        const first = info.pages[0];
        return {
          kind: "tiff",
          width: first?.width ?? 0,
          height: first?.height ?? 0,
          bitDepth: first?.bitsPerSample ?? 8,
          pageCount: info.pageCount,
          pages: info.pages
        };
      }

      if (kind === "raw") {
        const s = await ensureRawSession(signal);
        const info = await s.inspect(signal);
        return {
          kind: "raw",
          width: info.width,
          height: info.height,
          bitDepth: info.bitDepth,
          cameraMake: info.make,
          cameraModel: info.model
        };
      }

      const sanitized = await ensureSvgSanitized(signal);
      return {
        kind: "svg",
        width: sanitized.width,
        height: sanitized.height,
        sanitizedSvg: sanitized.sanitizedSvg,
        strippedSvgCount: sanitized.strippedCount
      };
    },

    async renderPreview(
      options: Omit<DecodeImageOptions, "fileName"> = {},
      signal?: AbortSignal
    ): Promise<PreviewFrameResult> {
      const effectiveSignal = signal ?? options.signal;
      if (effectiveSignal?.aborted || closed) throw createAbortError();
      const maxDim = options.maxDim ?? 960;
      const effectiveMaxPixels =
        typeof options.maxPixels === "number" &&
        Number.isFinite(options.maxPixels) &&
        options.maxPixels > 0
          ? options.maxPixels
          : MAX_SOURCE_PIXELS;

      if (kind === "tiff") {
        const [{ TiffOversizedError }, s] = await Promise.all([
          import("../worker/tiffDecoderClient"),
          ensureTiffSession(effectiveSignal)
        ]);
        try {
          const decoded = await s.decode({
            pageIndex: options.tiff?.pageIndex ?? 0,
            maxPixels: effectiveMaxPixels,
            maxDim,
            signal: effectiveSignal
          });
          return {
            kind: "tiff",
            width: decoded.width,
            height: decoded.height,
            sourceWidth: decoded.sourceWidth,
            sourceHeight: decoded.sourceHeight,
            rgba: decoded.rgba,
            pageCount: decoded.pageCount,
            bitDepth: decoded.bitsPerSample
          };
        } catch (err) {
          if (err instanceof TiffOversizedError) {
            throw new OversizedImageError(err.sourceWidth, err.sourceHeight, effectiveMaxPixels);
          }
          throw err;
        }
      }

      if (kind === "raw") {
        const [{ RawOversizedError }, s] = await Promise.all([
          import("../worker/rawDecoderClient"),
          ensureRawSession(effectiveSignal)
        ]);
        try {
          const decoded = await s.decode({
            develop: {
              whiteBalance: "camera",
              exposureEv: 0,
              colorSpace: "srgb",
              halfSize: true,
              ...options.raw
            },
            maxPixels: effectiveMaxPixels,
            maxDim,
            signal: effectiveSignal
          });
          return {
            kind: "raw",
            width: decoded.width,
            height: decoded.height,
            sourceWidth: decoded.sourceWidth,
            sourceHeight: decoded.sourceHeight,
            rgba: decoded.rgba,
            bitDepth: decoded.bitDepth
          };
        } catch (err) {
          if (err instanceof RawOversizedError) {
            throw new OversizedImageError(err.sourceWidth, err.sourceHeight, effectiveMaxPixels);
          }
          throw err;
        }
      }

      // SVG preview: rasterize from cached sanitized markup directly to canvas
      const sanitized = await ensureSvgSanitized(effectiveSignal);
      const { prepareSvgForRasterization } = await import("./svgSanitizer");
      if (effectiveSignal?.aborted || closed) throw createAbortError();

      const target = resolveSvgTargetDimensions(
        sanitized.width,
        sanitized.height,
        options.svg,
        effectiveMaxPixels
      );
      let width = target.width;
      let height = target.height;
      if (maxDim > 0 && Math.max(width, height) > maxDim) {
        const scale = maxDim / Math.max(width, height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }

      const rasterSvg = prepareSvgForRasterization(sanitized.sanitizedSvg, width, height);
      const svgBlob = new Blob([rasterSvg], { type: "image/svg+xml;charset=utf-8" });
      const url = URL.createObjectURL(svgBlob);
      try {
        const img = await loadImageElement(url, effectiveSignal);
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          releaseTempCanvas(canvas);
          throw new Error("Could not initialize 2D canvas context.");
        }
        const bgFill = resolveSvgFillColor(options.svg);
        if (bgFill) {
          ctx.fillStyle = bgFill;
          ctx.fillRect(0, 0, width, height);
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, width, height);
        return {
          kind: "svg",
          width,
          height,
          sourceWidth: target.width,
          sourceHeight: target.height,
          canvas
        };
      } finally {
        URL.revokeObjectURL(url);
      }
    },

    async decodeFull(
      options: Omit<DecodeImageOptions, "fileName"> = {},
      signal?: AbortSignal
    ): Promise<DecodedImageResult> {
      const effectiveSignal = signal ?? options.signal;
      if (effectiveSignal?.aborted || closed) throw createAbortError();

      const effectiveMaxPixels =
        typeof options.maxPixels === "number" &&
        Number.isFinite(options.maxPixels) &&
        options.maxPixels > 0
          ? options.maxPixels
          : MAX_SOURCE_PIXELS;

      if (kind === "tiff") {
        const [{ TiffOversizedError }, s] = await Promise.all([
          import("../worker/tiffDecoderClient"),
          ensureTiffSession(effectiveSignal)
        ]);
        try {
          const decoded = await s.decode({
            pageIndex: options.tiff?.pageIndex ?? 0,
            maxPixels: effectiveMaxPixels,
            maxDim: options.maxDim,
            signal: effectiveSignal
          });
          const canvas = rgbaToCanvas(decoded.rgba, decoded.width, decoded.height);
          return {
            canvas,
            width: decoded.width,
            height: decoded.height,
            sourceWidth: decoded.sourceWidth,
            sourceHeight: decoded.sourceHeight,
            kind: "tiff",
            pageCount: decoded.pageCount,
            bitDepth: decoded.bitsPerSample
          };
        } catch (err) {
          if (err instanceof TiffOversizedError) {
            throw new OversizedImageError(err.sourceWidth, err.sourceHeight, effectiveMaxPixels);
          }
          throw err;
        }
      }

      if (kind === "raw") {
        const [{ RawOversizedError }, s] = await Promise.all([
          import("../worker/rawDecoderClient"),
          ensureRawSession(effectiveSignal)
        ]);
        try {
          const decoded = await s.decode({
            develop: options.raw,
            maxPixels: effectiveMaxPixels,
            maxDim: options.maxDim,
            signal: effectiveSignal
          });
          const fullCanvas = rgbaToCanvas(decoded.rgba, decoded.width, decoded.height);
          const canvas = downscaleCanvasIfNeeded(fullCanvas, options.maxDim);
          return {
            canvas,
            width: canvas.width,
            height: canvas.height,
            sourceWidth: decoded.sourceWidth,
            sourceHeight: decoded.sourceHeight,
            kind: "raw",
            bitDepth: decoded.bitDepth
          };
        } catch (err) {
          if (err instanceof RawOversizedError) {
            throw new OversizedImageError(err.sourceWidth, err.sourceHeight, effectiveMaxPixels);
          }
          throw err;
        }
      }

      return decodeSvgBlob(file, { ...options, signal: effectiveSignal });
    },

    close(): void {
      if (closed) return;
      closed = true;
      sessionAbort.abort();
      if (tiffSession) {
        tiffSession.close();
        tiffSession = null;
      }
      if (rawSession) {
        rawSession.close();
        rawSession = null;
      }
      tiffOpenPromise = null;
      rawOpenPromise = null;
      svgSanitizedPromise = null;
      if (activeImportSession === session) {
        activeImportSession = null;
      }
    }
  };

  activeImportSession = session;
  return session;
}

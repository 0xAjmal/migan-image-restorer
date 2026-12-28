import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  classifyImageFile,
  computeFitDimensions,
  type ImageImportKind
} from "./fileImport";
import type { RawColorSpace, RawDevelopOptions, RawWhiteBalanceMode } from "../worker/rawDecoderClient";
import type { TiffPageSummary } from "../worker/tiffDecoderClient";
import type {
  HeicColorSpace,
  HeicDecoderBackend,
  HeicFrameSummary,
  HeicHdrToneMapMode
} from "../worker/heicDecoderClient";

export type {
  HeicColorSpace,
  HeicDecoderBackend,
  HeicFrameSummary,
  HeicHdrToneMapMode,
  RawColorSpace,
  RawDevelopOptions,
  RawWhiteBalanceMode,
  TiffPageSummary
};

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

export interface HeicImportOptions {
  imageIndex?: number;
  hdrToneMap?: HeicHdrToneMapMode;
  colorSpace?: HeicColorSpace;
}

export interface ImageImportOptions {
  raw?: Partial<RawDevelopOptions>;
  tiff?: TiffImportOptions;
  svg?: SvgImportOptions;
  heic?: HeicImportOptions;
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
  frameCount?: number;
  bitDepth?: number;
  colorSpace?: string;
  isHdr?: boolean;
  decoderBackend?: HeicDecoderBackend;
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
  frameCount?: number;
  primaryFrameIndex?: number;
  frames?: HeicFrameSummary[];
  colorSpace?: HeicColorSpace;
  colorSpaceLabel?: string;
  isHdr?: boolean;
  decoderBackend?: HeicDecoderBackend;
  sanitizedSvg?: string;
  strippedSvgCount?: number;
  cameraMake?: string;
  cameraModel?: string;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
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

  const { sanitizeSvgMarkup, prepareSvgForRasterization } = await import("./svgSanitizer");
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

  try {
    const decoded = await decodeTiffBuffer(buffer, {
      pageIndex: options.tiff?.pageIndex ?? 0,
      maxPixels: options.maxPixels,
      maxDim: options.maxDim,
      signal: options.signal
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
    if (err instanceof TiffOversizedError && options.maxPixels) {
      throw new OversizedImageError(err.sourceWidth, err.sourceHeight, options.maxPixels);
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

  try {
    const decoded = await decodeRawBuffer(buffer, {
      develop: options.raw,
      maxPixels: options.maxDim ? undefined : options.maxPixels,
      signal: options.signal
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
    if (err instanceof RawOversizedError && options.maxPixels) {
      throw new OversizedImageError(err.sourceWidth, err.sourceHeight, options.maxPixels);
    }
    throw err;
  }
}

interface NativeImageDecoderLike {
  decode(options?: { frameIndex?: number }): Promise<{
    image: CanvasImageSource & {
      displayWidth?: number;
      displayHeight?: number;
      codedWidth?: number;
      codedHeight?: number;
      close?: () => void;
    };
  }>;
  close?: () => void;
}

interface NativeImageDecoderCtor {
  new (init: { data: BufferSource; type: string; preferAnimation?: boolean }): NativeImageDecoderLike;
  isTypeSupported(type: string): Promise<boolean>;
}

function getNativeImageDecoderCtor(): NativeImageDecoderCtor | null {
  const ctor = (globalThis as { ImageDecoder?: NativeImageDecoderCtor }).ImageDecoder;
  return typeof ctor === "function" && typeof ctor.isTypeSupported === "function" ? ctor : null;
}

/**
 * Probes whether the current browser advertises native HEIC/HEIF decoding via ImageDecoder.
 */
export async function canDecodeHeicNatively(mimeType = "image/heic"): Promise<boolean> {
  const ImageDecoderCtor = getNativeImageDecoderCtor();
  if (!ImageDecoderCtor) return false;
  try {
    return await ImageDecoderCtor.isTypeSupported(mimeType);
  } catch {
    return false;
  }
}

function drawSourceToCanvas(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  options: DecodeImageOptions
): HTMLCanvasElement {
  if (options.maxPixels && sourceWidth * sourceHeight > options.maxPixels && !options.maxDim) {
    throw new OversizedImageError(sourceWidth, sourceHeight, options.maxPixels);
  }

  let outW = sourceWidth;
  let outH = sourceHeight;
  if (options.maxDim && options.maxDim > 0 && Math.max(sourceWidth, sourceHeight) > options.maxDim) {
    const scale = options.maxDim / Math.max(sourceWidth, sourceHeight);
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
  ctx.drawImage(source, 0, 0, outW, outH);
  return canvas;
}

async function tryDecodeHeicNative(
  blob: Blob,
  options: DecodeImageOptions
): Promise<DecodedImageResult | null> {
  const { signal } = options;
  if (signal?.aborted) throw createAbortError();

  // Only attempt native fast path for primary frame with default Auto SDR tone mapping
  const requestedIndex = options.heic?.imageIndex ?? 0;
  const requestedToneMap = options.heic?.hdrToneMap ?? "auto-sdr";
  if (requestedIndex !== 0 || requestedToneMap !== "auto-sdr") {
    return null;
  }

  const mime =
    blob.type && blob.type.toLowerCase().includes("heif") ? "image/heif" : "image/heic";

  // 1. Try WebCodecs ImageDecoder when browser reports HEIC/HEIF support
  const ImageDecoderCtor = getNativeImageDecoderCtor();
  if (ImageDecoderCtor) {
    try {
      const supported = await ImageDecoderCtor.isTypeSupported(mime);
      if (signal?.aborted) throw createAbortError();
      if (supported) {
        const buffer = await blob.arrayBuffer();
        if (signal?.aborted) throw createAbortError();
        const decoder = new ImageDecoderCtor({ data: buffer, type: mime });
        try {
          const { image } = await decoder.decode({ frameIndex: 0 });
          try {
            if (signal?.aborted) throw createAbortError();
            const sourceWidth = image.displayWidth || image.codedWidth || 0;
            const sourceHeight = image.displayHeight || image.codedHeight || 0;
            if (sourceWidth > 0 && sourceHeight > 0) {
              const canvas = drawSourceToCanvas(image, sourceWidth, sourceHeight, options);
              return {
                canvas,
                width: canvas.width,
                height: canvas.height,
                sourceWidth,
                sourceHeight,
                kind: "heic",
                decoderBackend: "native"
              };
            }
          } finally {
            image.close?.();
          }
        } finally {
          decoder.close?.();
        }
      }
    } catch (err) {
      if (err instanceof OversizedImageError || (err instanceof Error && err.name === "AbortError")) {
        throw err;
      }
      // Native ImageDecoder failed — fall through to createImageBitmap / WASM worker
    }
  }

  // 2. Try createImageBitmap fast path (e.g. Safari/WebKit with native HEIC codec)
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
      try {
        if (signal?.aborted) throw createAbortError();
        const sourceWidth = bitmap.width;
        const sourceHeight = bitmap.height;
        if (sourceWidth > 0 && sourceHeight > 0) {
          const canvas = drawSourceToCanvas(bitmap, sourceWidth, sourceHeight, options);
          return {
            canvas,
            width: canvas.width,
            height: canvas.height,
            sourceWidth,
            sourceHeight,
            kind: "heic",
            decoderBackend: "native"
          };
        }
      } finally {
        if (typeof bitmap.close === "function") {
          bitmap.close();
        }
      }
    } catch (err) {
      if (err instanceof OversizedImageError || (err instanceof Error && err.name === "AbortError")) {
        throw err;
      }
      // Browser does not support native HEIC bitmap decoding — fall back to WASM worker
    }
  }

  return null;
}

async function decodeHeicBlob(
  blob: Blob,
  options: DecodeImageOptions
): Promise<DecodedImageResult> {
  if (options.signal?.aborted) throw createAbortError();

  const nativeResult = await tryDecodeHeicNative(blob, options);
  if (nativeResult) {
    return nativeResult;
  }
  if (options.signal?.aborted) throw createAbortError();

  const { decodeHeicBuffer, HeicOversizedError } = await import("../worker/heicDecoderClient");
  const buffer = await blob.arrayBuffer();
  if (options.signal?.aborted) throw createAbortError();

  try {
    const decoded = await decodeHeicBuffer(buffer, {
      imageIndex: options.heic?.imageIndex ?? 0,
      hdrToneMap: options.heic?.hdrToneMap ?? "auto-sdr",
      colorSpace: options.heic?.colorSpace,
      maxPixels: options.maxPixels,
      maxDim: options.maxDim,
      signal: options.signal
    });
    const canvas = rgbaToCanvas(decoded.rgba, decoded.width, decoded.height);
    return {
      canvas,
      width: decoded.width,
      height: decoded.height,
      sourceWidth: decoded.sourceWidth,
      sourceHeight: decoded.sourceHeight,
      kind: "heic",
      frameCount: decoded.frameCount,
      bitDepth: decoded.bitDepth,
      colorSpace: decoded.colorSpaceLabel,
      isHdr: decoded.isHdr,
      decoderBackend: "worker-wasm"
    };
  } catch (err) {
    if (err instanceof HeicOversizedError && options.maxPixels) {
      throw new OversizedImageError(err.sourceWidth, err.sourceHeight, options.maxPixels);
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
  if (kind === "heic") {
    return { heic: { imageIndex: 0, hdrToneMap: "auto-sdr" } };
  }
  if (kind === "svg") {
    return { svg: { scale: 2, background: "transparent" } };
  }
  return {};
}

/**
 * Unified image decoder routing standard web rasters to native browser decoding
 * and routing HEIC/HEIF, Camera RAW, TIFF, and SVG to lazy-loaded format-specific decoders.
 */
export async function decodeImageFile(
  fileOrBlob: File | Blob,
  options: DecodeImageOptions = {}
): Promise<DecodedImageResult> {
  const kind = detectBlobImportKind(fileOrBlob, options.fileName);

  switch (kind) {
    case "svg":
      return decodeSvgBlob(fileOrBlob, options);
    case "heic":
      return decodeHeicBlob(fileOrBlob, options);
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
    const { sanitizeSvgMarkup } = await import("./svgSanitizer");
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
    const info = await inspectTiffBuffer(buffer, signal);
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

  if (kind === "heic") {
    const { inspectHeicBuffer } = await import("../worker/heicDecoderClient");
    const buffer = await file.arrayBuffer();
    if (signal?.aborted) throw createAbortError();
    const [info, nativeSupported] = await Promise.all([
      inspectHeicBuffer(buffer, signal),
      canDecodeHeicNatively(file.type || "image/heic")
    ]);
    const primaryFrame = info.frames[info.primaryIndex] ?? info.frames[0];
    return {
      kind: "heic",
      width: primaryFrame?.width ?? 0,
      height: primaryFrame?.height ?? 0,
      bitDepth: info.bitDepth,
      frameCount: info.frameCount,
      primaryFrameIndex: info.primaryIndex,
      frames: info.frames,
      colorSpace: info.colorSpace,
      colorSpaceLabel: info.colorSpaceLabel,
      isHdr: info.isHdr,
      decoderBackend: info.frameCount === 1 && nativeSupported ? "native" : "worker-wasm"
    };
  }

  if (kind === "raw") {
    const { inspectRawBuffer } = await import("../worker/rawDecoderClient");
    const buffer = await file.arrayBuffer();
    if (signal?.aborted) throw createAbortError();
    const info = await inspectRawBuffer(buffer, signal);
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

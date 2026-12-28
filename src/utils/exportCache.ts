import type { AvifEncodingSpeed } from "./avifEncoder";
import { resizeCanvas, type ResizeMode } from "./imageOps";
import type { PdfCanvasOptions } from "./pdfPackager";
import { encodeCanvas, type EncodeCanvasOptions, type ExportFormat } from "./exportImage";

export { encodeCanvas, type ExportFormat };

export interface PrepareCanvasParams {
  sourceCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  resizeMode: ResizeMode;
  effectiveBg: string;
}

export interface EncodeExportParams extends PrepareCanvasParams {
  format: ExportFormat;
  quality: number;
  avifSpeed?: AvifEncodingSpeed;
  pdfOptions?: PdfCanvasOptions;
}

export interface FittedExportParams extends EncodeExportParams {
  targetBytes: number;
  dpi?: number;
}

export interface CachedFittedExportResult {
  blob: Blob;
  width: number;
  height: number;
  effectiveQuality: number | null;
  note: string;
}

export type ResizeCanvasFn = (
  src: HTMLCanvasElement,
  targetW: number,
  targetH: number,
  mode: ResizeMode,
  bgColor?: string
) => HTMLCanvasElement;

export type EncodeCanvasFn = (
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  quality?: number,
  options?: EncodeCanvasOptions
) => Promise<Blob>;

export interface ExportCacheDeps {
  resize?: ResizeCanvasFn;
  encode?: EncodeCanvasFn;
}

export interface ExportCache {
  getPreparedCanvas(params: PrepareCanvasParams): HTMLCanvasElement;
  getEncodedBlob(params: EncodeExportParams): Promise<Blob>;
  getFittedResult(params: FittedExportParams): CachedFittedExportResult | undefined;
  setFittedResult(params: FittedExportParams, result: CachedFittedExportResult): void;
  clear(): void;
}

const MAX_FITTED_ENTRIES = 8;

interface PreparedCanvasKey {
  sourceCanvas: HTMLCanvasElement;
  width: number;
  height: number;
  resizeMode: ResizeMode;
  effectiveBg: string;
}

interface PreparedCanvasEntry extends PreparedCanvasKey {
  canvas: HTMLCanvasElement;
}

interface EncodedBlobEntry extends PreparedCanvasKey {
  format: ExportFormat;
  effectiveQuality: number | undefined;
  effectiveAvifSpeed: AvifEncodingSpeed | undefined;
  pdfKey: string;
  promise: Promise<Blob>;
}

function serializePdfOptionsKey(format: ExportFormat, pdfOptions?: PdfCanvasOptions): string {
  if (format !== "application/pdf") return "";
  return JSON.stringify([
    pdfOptions?.pageSize ?? "a4",
    pdfOptions?.orientation ?? "auto",
    pdfOptions?.marginMm ?? 0,
    pdfOptions?.dpi ?? null,
    pdfOptions?.bgColor ?? "",
    pdfOptions?.encoding ?? "auto",
    pdfOptions?.showCaptions ?? false,
    pdfOptions?.caption ?? ""
  ]);
}

function normalizeCanvasKey(params: PrepareCanvasParams): PreparedCanvasKey {
  return {
    sourceCanvas: params.sourceCanvas,
    width: Math.max(1, Math.round(params.width)),
    height: Math.max(1, Math.round(params.height)),
    resizeMode: params.resizeMode,
    effectiveBg: params.effectiveBg
  };
}

function serializeFittedKey(params: FittedExportParams): string {
  const key = normalizeCanvasKey(params);
  const clampedQuality = Math.max(10, Math.min(100, Math.round(params.quality)));
  const effectiveAvifSpeed = params.format === "image/avif" ? (params.avifSpeed ?? "balanced") : "";
  return JSON.stringify([
    key.width,
    key.height,
    key.resizeMode,
    key.effectiveBg,
    params.format,
    clampedQuality,
    params.targetBytes,
    params.dpi ?? null,
    effectiveAvifSpeed
  ]);
}

function sameCanvasKey(a: PreparedCanvasKey, b: PreparedCanvasKey): boolean {
  return (
    a.sourceCanvas === b.sourceCanvas &&
    a.width === b.width &&
    a.height === b.height &&
    a.resizeMode === b.resizeMode &&
    a.effectiveBg === b.effectiveBg
  );
}

export function createExportCache(deps: ExportCacheDeps = {}): ExportCache {
  const resize = deps.resize ?? resizeCanvas;
  const encode = deps.encode ?? encodeCanvas;

  let canvasEntry: PreparedCanvasEntry | null = null;
  let blobEntry: EncodedBlobEntry | null = null;
  let fittedSourceCanvas: HTMLCanvasElement | null = null;
  const fittedEntries = new Map<string, CachedFittedExportResult>();

  function syncFittedSourceCanvas(sourceCanvas: HTMLCanvasElement): void {
    if (fittedSourceCanvas !== null && fittedSourceCanvas !== sourceCanvas) {
      fittedEntries.clear();
      fittedSourceCanvas = null;
    }
  }

  function getPreparedCanvas(params: PrepareCanvasParams): HTMLCanvasElement {
    syncFittedSourceCanvas(params.sourceCanvas);
    const key = normalizeCanvasKey(params);

    if (canvasEntry && sameCanvasKey(canvasEntry, key)) {
      return canvasEntry.canvas;
    }

    const isIdentity =
      key.width === key.sourceCanvas.width &&
      key.height === key.sourceCanvas.height &&
      key.effectiveBg === "transparent";

    const canvas = isIdentity
      ? key.sourceCanvas
      : resize(key.sourceCanvas, key.width, key.height, key.resizeMode, key.effectiveBg);

    canvasEntry = { ...key, canvas };
    return canvas;
  }

  function getEncodedBlob(params: EncodeExportParams): Promise<Blob> {
    syncFittedSourceCanvas(params.sourceCanvas);
    const key = normalizeCanvasKey(params);
    const effectiveQuality = params.format === "image/png" ? undefined : params.quality / 100;
    const effectiveAvifSpeed =
      params.format === "image/avif" ? (params.avifSpeed ?? "balanced") : undefined;
    const pdfKey = serializePdfOptionsKey(params.format, params.pdfOptions);

    if (
      blobEntry &&
      sameCanvasKey(blobEntry, key) &&
      blobEntry.format === params.format &&
      blobEntry.effectiveQuality === effectiveQuality &&
      blobEntry.effectiveAvifSpeed === effectiveAvifSpeed &&
      blobEntry.pdfKey === pdfKey
    ) {
      return blobEntry.promise;
    }

    const canvas = getPreparedCanvas(params);
    let promise: Promise<Blob>;
    try {
      promise = effectiveAvifSpeed
        ? encode(canvas, params.format, effectiveQuality, { avifSpeed: effectiveAvifSpeed })
        : params.format === "application/pdf"
        ? encode(canvas, params.format, effectiveQuality, { pdf: params.pdfOptions })
        : encode(canvas, params.format, effectiveQuality);
    } catch (err) {
      return Promise.reject(err);
    }

    const entry: EncodedBlobEntry = {
      ...key,
      format: params.format,
      effectiveQuality,
      effectiveAvifSpeed,
      pdfKey,
      promise
    };
    blobEntry = entry;

    promise.catch(() => {
      if (blobEntry === entry) {
        blobEntry = null;
      }
    });

    return promise;
  }

  function getFittedResult(params: FittedExportParams): CachedFittedExportResult | undefined {
    syncFittedSourceCanvas(params.sourceCanvas);
    if (fittedSourceCanvas !== params.sourceCanvas || params.targetBytes <= 0) {
      return undefined;
    }

    const cacheKey = serializeFittedKey(params);
    const entry = fittedEntries.get(cacheKey);
    if (!entry) {
      return undefined;
    }

    // Refresh LRU recency.
    fittedEntries.delete(cacheKey);
    fittedEntries.set(cacheKey, entry);
    return { ...entry };
  }

  function setFittedResult(params: FittedExportParams, result: CachedFittedExportResult): void {
    if (params.targetBytes <= 0) {
      return;
    }
    syncFittedSourceCanvas(params.sourceCanvas);
    fittedSourceCanvas = params.sourceCanvas;

    const cacheKey = serializeFittedKey(params);
    if (fittedEntries.has(cacheKey)) {
      fittedEntries.delete(cacheKey);
    }
    fittedEntries.set(cacheKey, { ...result });

    while (fittedEntries.size > MAX_FITTED_ENTRIES) {
      const oldestKey = fittedEntries.keys().next().value;
      if (oldestKey !== undefined) {
        fittedEntries.delete(oldestKey);
      }
    }
  }

  function clear(): void {
    canvasEntry = null;
    blobEntry = null;
    fittedSourceCanvas = null;
    fittedEntries.clear();
  }

  return {
    getPreparedCanvas,
    getEncodedBlob,
    getFittedResult,
    setFittedResult,
    clear
  };
}

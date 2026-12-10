import { resizeCanvas, type ResizeMode } from "./imageOps";

export type ExportFormat = "image/png" | "image/jpeg" | "image/webp";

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
  quality?: number
) => Promise<Blob>;

export interface ExportCacheDeps {
  resize?: ResizeCanvasFn;
  encode?: EncodeCanvasFn;
}

export interface ExportCache {
  getPreparedCanvas(params: PrepareCanvasParams): HTMLCanvasElement;
  getEncodedBlob(params: EncodeExportParams): Promise<Blob>;
  clear(): void;
}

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
  promise: Promise<Blob>;
}

export function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => (blob ? resolve(blob) : reject(new Error("Canvas export failed"))),
      format,
      quality
    );
  });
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

  function getPreparedCanvas(params: PrepareCanvasParams): HTMLCanvasElement {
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
    const key = normalizeCanvasKey(params);
    const effectiveQuality = params.format === "image/png" ? undefined : params.quality / 100;

    if (
      blobEntry &&
      sameCanvasKey(blobEntry, key) &&
      blobEntry.format === params.format &&
      blobEntry.effectiveQuality === effectiveQuality
    ) {
      return blobEntry.promise;
    }

    const canvas = getPreparedCanvas(params);
    let promise: Promise<Blob>;
    try {
      promise = encode(canvas, params.format, effectiveQuality);
    } catch (err) {
      return Promise.reject(err);
    }

    const entry: EncodedBlobEntry = {
      ...key,
      format: params.format,
      effectiveQuality,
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

  function clear(): void {
    canvasEntry = null;
    blobEntry = null;
  }

  return {
    getPreparedCanvas,
    getEncodedBlob,
    clear
  };
}

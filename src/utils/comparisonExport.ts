import { MAX_DIMENSION, MIN_DIMENSION, clampDimension } from "./exportValidation";
import { classifyImageFile } from "./fileImport";
import { decodeImageFile, getBatchDefaultImportOptions } from "./imageDecoder";

export type ComparisonLayout = "side-by-side" | "stacked" | "split";
export type ComparisonAlignMode = "contain" | "cover";

export interface ComparisonExportOptions {
  layout: ComparisonLayout;
  splitPct?: number;
  showLabels?: boolean;
  beforeLabel?: string;
  afterLabel?: string;
  gap?: number;
  bgColor?: string;
  alignMode?: ComparisonAlignMode;
  maxDimension?: number;
}

export interface ComparisonDimensions {
  width: number;
  height: number;
  panelWidth: number;
  panelHeight: number;
  gap: number;
}

export interface AspectSafeDrawRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dx: number;
  dy: number;
  dw: number;
  dh: number;
}

export const MIN_SPLIT_PCT = 5;
export const MAX_SPLIT_PCT = 95;
export const DEFAULT_SPLIT_PCT = 50;

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SPLIT_PCT;
  return Math.max(MIN_SPLIT_PCT, Math.min(MAX_SPLIT_PCT, Math.round(value)));
}

export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

export function computeDefaultGap(panelWidth: number, panelHeight: number): number {
  const minSide = Math.max(1, Math.min(panelWidth, panelHeight));
  return Math.max(4, Math.min(24, Math.round(minSide * 0.01)));
}

export function computeComparisonDimensions(
  _beforeW: number,
  _beforeH: number,
  afterW: number,
  afterH: number,
  layout: ComparisonLayout,
  gapOverride?: number,
  maxDimension = MAX_DIMENSION
): ComparisonDimensions {
  const maxDim = Math.max(MIN_DIMENSION, Math.round(maxDimension));
  const baseW = Math.max(1, Math.round(afterW));
  const baseH = Math.max(1, Math.round(afterH));

  if (layout === "split") {
    const scale = Math.min(1, maxDim / Math.max(baseW, baseH));
    const width = clampDimension(baseW * scale, MIN_DIMENSION, maxDim);
    const height = clampDimension(baseH * scale, MIN_DIMENSION, maxDim);
    return {
      width,
      height,
      panelWidth: width,
      panelHeight: height,
      gap: 0
    };
  }

  const rawGap =
    typeof gapOverride === "number" && Number.isFinite(gapOverride)
      ? Math.max(0, Math.round(gapOverride))
      : computeDefaultGap(baseW, baseH);

  if (layout === "side-by-side") {
    const rawTotalW = baseW * 2 + rawGap;
    const rawTotalH = baseH;
    const scale = Math.min(1, maxDim / Math.max(rawTotalW, rawTotalH));
    const gap = rawGap > 0 ? Math.max(1, Math.round(rawGap * scale)) : 0;
    const maxPanelW = Math.max(1, Math.floor((maxDim - gap) / 2));
    const panelWidth = Math.min(maxPanelW, clampDimension(baseW * scale, MIN_DIMENSION, maxDim));
    const panelHeight = clampDimension(baseH * scale, MIN_DIMENSION, maxDim);
    const width = Math.min(maxDim, panelWidth * 2 + gap);
    return {
      width,
      height: panelHeight,
      panelWidth,
      panelHeight,
      gap
    };
  }

  // Stacked (vertical)
  const rawTotalW = baseW;
  const rawTotalH = baseH * 2 + rawGap;
  const scale = Math.min(1, maxDim / Math.max(rawTotalW, rawTotalH));
  const gap = rawGap > 0 ? Math.max(1, Math.round(rawGap * scale)) : 0;
  const maxPanelH = Math.max(1, Math.floor((maxDim - gap) / 2));
  const panelWidth = clampDimension(baseW * scale, MIN_DIMENSION, maxDim);
  const panelHeight = Math.min(maxPanelH, clampDimension(baseH * scale, MIN_DIMENSION, maxDim));
  const height = Math.min(maxDim, panelHeight * 2 + gap);
  return {
    width: panelWidth,
    height,
    panelWidth,
    panelHeight,
    gap
  };
}

export function computeAspectSafeRect(
  srcW: number,
  srcH: number,
  dstX: number,
  dstY: number,
  dstW: number,
  dstH: number,
  alignMode: ComparisonAlignMode = "contain"
): AspectSafeDrawRect {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const safeDstW = Math.max(1, dstW);
  const safeDstH = Math.max(1, dstH);

  if (alignMode === "cover") {
    const scale = Math.max(safeDstW / safeSrcW, safeDstH / safeSrcH);
    const visibleSrcW = safeDstW / scale;
    const visibleSrcH = safeDstH / scale;
    const sx = (safeSrcW - visibleSrcW) / 2;
    const sy = (safeSrcH - visibleSrcH) / 2;
    return {
      sx,
      sy,
      sw: visibleSrcW,
      sh: visibleSrcH,
      dx: dstX,
      dy: dstY,
      dw: safeDstW,
      dh: safeDstH
    };
  }

  // Contain: preserve full source image centered inside destination without distortion
  const scale = Math.min(safeDstW / safeSrcW, safeDstH / safeSrcH);
  const dw = safeSrcW * scale;
  const dh = safeSrcH * scale;
  const dx = dstX + (safeDstW - dw) / 2;
  const dy = dstY + (safeDstH - dh) / 2;
  return {
    sx: 0,
    sy: 0,
    sw: safeSrcW,
    sh: safeSrcH,
    dx,
    dy,
    dw,
    dh
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawComparisonBadge(
  ctx: CanvasRenderingContext2D,
  text: string,
  panelX: number,
  panelY: number,
  panelW: number,
  panelH: number,
  anchor: "top-left" | "top-right",
  variant: "before" | "after"
): void {
  const minSide = Math.max(1, Math.min(panelW, panelH));
  const fontSize = Math.max(11, Math.min(36, Math.round(minSide * 0.036)));
  const padX = Math.max(8, Math.round(fontSize * 0.65));
  const padY = Math.max(4, Math.round(fontSize * 0.35));
  const margin = Math.max(8, Math.round(minSide * 0.025));
  const radius = Math.max(4, Math.round(fontSize * 0.32));

  ctx.save();
  ctx.font = `600 ${fontSize}px "DM Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  const measured = typeof ctx.measureText === "function" ? ctx.measureText(text).width : text.length * fontSize * 0.62;
  const badgeW = Math.ceil(measured + padX * 2);
  const badgeH = Math.ceil(fontSize + padY * 2);

  const bx = anchor === "top-left" ? panelX + margin : panelX + panelW - margin - badgeW;
  const by = panelY + margin;

  drawRoundedRectPath(ctx, bx, by, badgeW, badgeH, radius);
  if (variant === "after") {
    ctx.fillStyle = "rgba(112, 223, 185, 0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(10, 25, 20, 0.25)";
    ctx.lineWidth = Math.max(1, Math.round(fontSize * 0.08));
    ctx.stroke();
    ctx.fillStyle = "#0a1914";
  } else {
    ctx.fillStyle = "rgba(11, 15, 21, 0.84)";
    ctx.fill();
    ctx.strokeStyle = "rgba(222, 227, 234, 0.25)";
    ctx.lineWidth = Math.max(1, Math.round(fontSize * 0.08));
    ctx.stroke();
    ctx.fillStyle = "#e9edf5";
  }

  ctx.fillText(text, bx + badgeW / 2, by + badgeH / 2 + 0.5);
  ctx.restore();
}

function drawAspectSafeImage(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  dstX: number,
  dstY: number,
  dstW: number,
  dstH: number,
  alignMode: ComparisonAlignMode
): void {
  const rect = computeAspectSafeRect(
    source.width,
    source.height,
    dstX,
    dstY,
    dstW,
    dstH,
    alignMode
  );
  ctx.drawImage(
    source,
    rect.sx,
    rect.sy,
    rect.sw,
    rect.sh,
    rect.dx,
    rect.dy,
    rect.dw,
    rect.dh
  );
}

export interface SplitComparisonFrameOptions {
  splitPct?: number;
  showLabels?: boolean;
  beforeLabel?: string;
  afterLabel?: string;
  bgColor?: string;
  alignMode?: ComparisonAlignMode;
}

export function renderSplitComparisonFrame(
  ctx: CanvasRenderingContext2D,
  beforeCanvas: HTMLCanvasElement,
  afterCanvas: HTMLCanvasElement,
  width: number,
  height: number,
  options: SplitComparisonFrameOptions = {}
): void {
  const {
    splitPct = DEFAULT_SPLIT_PCT,
    showLabels = true,
    beforeLabel = "BEFORE",
    afterLabel = "AFTER",
    bgColor = "#0f1419",
    alignMode = "contain"
  } = options;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (bgColor && bgColor !== "transparent") {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, width, height);
  } else if (typeof ctx.clearRect === "function") {
    ctx.clearRect(0, 0, width, height);
  }

  const safeSplitPct = Number.isFinite(splitPct) ? Math.max(0, Math.min(100, splitPct)) : DEFAULT_SPLIT_PCT;
  const splitX = Math.round((width * safeSplitPct) / 100);

  if (splitX > 0) {
    // Left half: BEFORE
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitX, height);
    ctx.clip();
    drawAspectSafeImage(ctx, beforeCanvas, 0, 0, width, height, alignMode);
    ctx.restore();
  }

  if (splitX < width) {
    // Right half: AFTER
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitX, 0, width - splitX, height);
    ctx.clip();
    drawAspectSafeImage(ctx, afterCanvas, 0, 0, width, height, alignMode);
    ctx.restore();
  }

  // Crisp vertical divider line when both sides are visible
  if (splitX > 0 && splitX < width) {
    const minSide = Math.max(1, Math.min(width, height));
    const lineWidth = Math.max(2, Math.min(8, Math.round(minSide * 0.004)));
    ctx.save();
    ctx.fillStyle = "rgba(11, 15, 21, 0.55)";
    ctx.fillRect(splitX - Math.ceil(lineWidth / 2) - 1, 0, lineWidth + 2, height);
    ctx.fillStyle = "#e9edf5";
    ctx.fillRect(splitX - Math.floor(lineWidth / 2), 0, lineWidth, height);
    ctx.restore();
  }

  if (showLabels) {
    drawComparisonBadge(ctx, beforeLabel, 0, 0, width, height, "top-left", "before");
    drawComparisonBadge(ctx, afterLabel, 0, 0, width, height, "top-right", "after");
  }
}

export function composeComparisonCanvas(
  beforeCanvas: HTMLCanvasElement,
  afterCanvas: HTMLCanvasElement,
  options: ComparisonExportOptions
): HTMLCanvasElement {
  const {
    layout,
    splitPct = DEFAULT_SPLIT_PCT,
    showLabels = true,
    beforeLabel = "BEFORE",
    afterLabel = "AFTER",
    gap: gapOverride,
    bgColor = "#0f1419",
    alignMode = "contain",
    maxDimension = MAX_DIMENSION
  } = options;

  const dims = computeComparisonDimensions(
    beforeCanvas.width,
    beforeCanvas.height,
    afterCanvas.width,
    afterCanvas.height,
    layout,
    gapOverride,
    maxDimension
  );

  const out = document.createElement("canvas");
  out.width = dims.width;
  out.height = dims.height;
  const ctx = out.getContext("2d");
  if (!ctx) {
    throw new Error("Could not create 2D canvas context for comparison export.");
  }

  if (layout === "split") {
    renderSplitComparisonFrame(ctx, beforeCanvas, afterCanvas, dims.width, dims.height, {
      splitPct: clampSplitPercent(splitPct),
      showLabels,
      beforeLabel,
      afterLabel,
      bgColor,
      alignMode
    });
    return out;
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (bgColor && bgColor !== "transparent") {
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, dims.width, dims.height);
  }

  if (layout === "side-by-side") {
    const rightX = dims.panelWidth + dims.gap;
    drawAspectSafeImage(ctx, beforeCanvas, 0, 0, dims.panelWidth, dims.panelHeight, alignMode);
    drawAspectSafeImage(ctx, afterCanvas, rightX, 0, dims.panelWidth, dims.panelHeight, alignMode);

    if (showLabels) {
      drawComparisonBadge(ctx, beforeLabel, 0, 0, dims.panelWidth, dims.panelHeight, "top-left", "before");
      drawComparisonBadge(ctx, afterLabel, rightX, 0, dims.panelWidth, dims.panelHeight, "top-right", "after");
    }
    return out;
  }

  // Stacked (vertical)
  const bottomY = dims.panelHeight + dims.gap;
  drawAspectSafeImage(ctx, beforeCanvas, 0, 0, dims.panelWidth, dims.panelHeight, alignMode);
  drawAspectSafeImage(ctx, afterCanvas, 0, bottomY, dims.panelWidth, dims.panelHeight, alignMode);

  if (showLabels) {
    drawComparisonBadge(ctx, beforeLabel, 0, 0, dims.panelWidth, dims.panelHeight, "top-left", "before");
    drawComparisonBadge(ctx, afterLabel, 0, bottomY, dims.panelWidth, dims.panelHeight, "top-right", "after");
  }
  return out;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

export async function decodeBlobToCanvas(
  blob: Blob,
  signal?: AbortSignal
): Promise<HTMLCanvasElement> {
  if (signal?.aborted) {
    throw createAbortError();
  }

  const fileName = blob instanceof File ? blob.name : "";
  const kind = classifyImageFile({ name: fileName, type: blob.type });
  if (kind && kind !== "native") {
    const decoded = await decodeImageFile(blob, {
      ...getBatchDefaultImportOptions(kind),
      signal
    });
    return decoded.canvas;
  }

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      if (signal?.aborted) {
        throw createAbortError();
      }
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        releaseCanvas(canvas);
        throw new Error("Could not create 2D canvas context.");
      }
      ctx.drawImage(bitmap, 0, 0);
      return canvas;
    } finally {
      if (typeof bitmap.close === "function") {
        bitmap.close();
      }
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      const onAbort = () => {
        image.onload = null;
        image.onerror = null;
        reject(createAbortError());
      };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      }
      image.onload = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve(image);
      };
      image.onerror = () => {
        signal?.removeEventListener("abort", onAbort);
        reject(new Error("Could not decode image blob."));
      };
      image.src = url;
    });

    if (signal?.aborted) {
      throw createAbortError();
    }

    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      releaseCanvas(canvas);
      throw new Error("Could not create 2D canvas context.");
    }
    ctx.drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

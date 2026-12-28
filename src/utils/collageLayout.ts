/**
 * Pure multi-image collage layout engine, aspect-safe cell geometry,
 * memory-cap downscaling, and sequential full-resolution rendering.
 */

import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  computeAspectSafeRect,
  releaseCanvas,
  type AspectSafeDrawRect,
  type ComparisonAlignMode
} from "./comparisonExport";

export const COLLAGE_MIN_IMAGES = 2;
export const COLLAGE_MAX_IMAGES = 16;
export const COLLAGE_PREVIEW_MAX_DIM = 1400;
export const COLLAGE_PROXY_MAX_DIM = 768;
export const COLLAGE_DEFAULT_EXPORT_LONG_EDGE = 2400;

export type CollagePresetId =
  | "2x1"
  | "1x2"
  | "2x2"
  | "3x2"
  | "3x3"
  | "hero-strip"
  | "contact-sheet";

export type CollageAspectRatioId = "1:1" | "4:5" | "16:9" | "3:2" | "a4";

export type CollageCellFit = ComparisonAlignMode;

export interface CollagePresetMeta {
  id: CollagePresetId;
  label: string;
  maxSlots: number;
}

export interface CollageAspectRatioMeta {
  id: CollageAspectRatioId;
  label: string;
  ratioW: number;
  ratioH: number;
}

export const COLLAGE_PRESETS: readonly CollagePresetMeta[] = [
  { id: "2x1", label: "2×1", maxSlots: 2 },
  { id: "1x2", label: "1×2", maxSlots: 2 },
  { id: "2x2", label: "2×2", maxSlots: 4 },
  { id: "3x2", label: "3×2", maxSlots: 6 },
  { id: "3x3", label: "3×3", maxSlots: 9 },
  { id: "hero-strip", label: "Hero Strip", maxSlots: 6 },
  { id: "contact-sheet", label: "Contact Sheet", maxSlots: 16 }
];

export const COLLAGE_ASPECT_RATIOS: readonly CollageAspectRatioMeta[] = [
  { id: "1:1", label: "1:1", ratioW: 1, ratioH: 1 },
  { id: "4:5", label: "4:5", ratioW: 4, ratioH: 5 },
  { id: "16:9", label: "16:9", ratioW: 16, ratioH: 9 },
  { id: "3:2", label: "3:2", ratioW: 3, ratioH: 2 },
  { id: "a4", label: "A4", ratioW: 210, ratioH: 297 }
];

export interface CollageItemMeta {
  id: string;
  name: string;
  naturalWidth: number;
  naturalHeight: number;
  fit: CollageCellFit;
  /** Cell zoom multiplier (1.0 .. 3.0) */
  zoom: number;
  /** Normalized horizontal pan (-1 .. 1) */
  panX: number;
  /** Normalized vertical pan (-1 .. 1) */
  panY: number;
}

export interface CollageLayoutOptions {
  preset: CollagePresetId;
  aspectRatio: CollageAspectRatioId;
  /** Outer canvas padding in px (relative to 1000px reference short edge or direct px) */
  padding: number;
  /** Gutter between cells in px */
  gutter: number;
  /** Rounded corner radius in px */
  cornerRadius: number;
  bgColor: string;
  showCaptions: boolean;
}

export const DEFAULT_COLLAGE_OPTIONS: CollageLayoutOptions = {
  preset: "3x2",
  aspectRatio: "3:2",
  padding: 24,
  gutter: 16,
  cornerRadius: 12,
  bgColor: "#111720",
  showCaptions: false
};

export interface CollageCellRect {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  imageH: number;
  captionH: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function getAspectRatioMeta(id: CollageAspectRatioId): CollageAspectRatioMeta {
  return COLLAGE_ASPECT_RATIOS.find(r => r.id === id) ?? COLLAGE_ASPECT_RATIOS[0];
}

export function getCollagePresetMeta(id: CollagePresetId): CollagePresetMeta {
  return COLLAGE_PRESETS.find(p => p.id === id) ?? COLLAGE_PRESETS[0];
}

/**
 * Computes the active rendered slot capacity for the current preset and item count,
 * bounded by both the preset's `maxSlots` and the actual grid cells rendered.
 */
export function getCollageActiveSlotCapacity(
  options: CollageLayoutOptions,
  itemCount: number
): number {
  const presetMeta = getCollagePresetMeta(options.preset);
  const dims = computeCollageCanvasDimensions(options.aspectRatio, COLLAGE_PREVIEW_MAX_DIM, MAX_SOURCE_PIXELS);
  const cells = computeCollageGridCells(dims.width, dims.height, options, itemCount);
  return Math.min(presetMeta.maxSlots, cells.length);
}

/**
 * Finds the smallest layout preset whose `maxSlots` can accommodate `itemCount`
 * images, or returns `null` if the current preset already fits or none can fit.
 */
export function findFittingCollagePreset(
  itemCount: number,
  currentPreset: CollagePresetId
): CollagePresetMeta | null {
  const currentMeta = getCollagePresetMeta(currentPreset);
  if (itemCount <= currentMeta.maxSlots) return null;
  return COLLAGE_PRESETS.find(preset => preset.maxSlots >= itemCount) ?? null;
}

/**
 * Computes integer canvas dimensions for the requested aspect ratio and target
 * long edge, strictly capped by `maxPixels` (defaults to 64 MP `MAX_SOURCE_PIXELS`).
 */
export function computeCollageCanvasDimensions(
  aspectRatio: CollageAspectRatioId,
  targetLongEdge: number,
  maxPixels = MAX_SOURCE_PIXELS
): { width: number; height: number } {
  const meta = getAspectRatioMeta(aspectRatio);
  const safeLong = Math.max(64, Math.round(Number.isFinite(targetLongEdge) ? targetLongEdge : 1200));
  const safeMaxPixels = Math.max(4096, Math.floor(maxPixels));

  let width: number;
  let height: number;
  if (meta.ratioW >= meta.ratioH) {
    width = safeLong;
    height = Math.max(1, Math.round((safeLong * meta.ratioH) / meta.ratioW));
  } else {
    height = safeLong;
    width = Math.max(1, Math.round((safeLong * meta.ratioW) / meta.ratioH));
  }

  if (width * height > safeMaxPixels) {
    const scale = Math.sqrt(safeMaxPixels / (width * height));
    width = Math.max(1, Math.floor(width * scale));
    height = Math.max(1, Math.floor(height * scale));
  }

  return { width, height };
}

/**
 * Computes downscaled preview proxy dimensions for a single collage item so that
 * holding up to 16 high-resolution images simultaneously stays well within the
 * 64 MP total pixel budget.
 */
export function computeCollageProxyDimensions(
  naturalW: number,
  naturalH: number,
  itemCount = COLLAGE_MAX_IMAGES,
  maxTotalPixels = MAX_SOURCE_PIXELS,
  maxDim = COLLAGE_PROXY_MAX_DIM
): { width: number; height: number; scale: number } {
  const safeW = Math.max(1, Math.round(naturalW));
  const safeH = Math.max(1, Math.round(naturalH));
  const count = clamp(Math.round(itemCount), 1, COLLAGE_MAX_IMAGES);
  const safeMaxDim = Math.max(64, Math.round(maxDim));
  // Reserve half of the 64 MP budget for proxies so preview + canvas headroom stays comfortable
  const perItemPixelBudget = Math.max(65_536, Math.floor((maxTotalPixels * 0.5) / count));

  let scale = Math.min(1, safeMaxDim / Math.max(safeW, safeH));
  const scaledPixels = safeW * scale * (safeH * scale);
  if (scaledPixels > perItemPixelBudget) {
    scale *= Math.sqrt(perItemPixelBudget / scaledPixels);
  }
  return {
    width: Math.max(1, Math.floor(safeW * scale)),
    height: Math.max(1, Math.floor(safeH * scale)),
    scale
  };
}

/**
 * Computes balanced (cols, rows) for a contact sheet holding `count` items (up to 16).
 */
export function computeContactSheetGrid(
  itemCount: number,
  canvasW: number,
  canvasH: number
): { cols: number; rows: number } {
  const count = clamp(Math.round(itemCount), COLLAGE_MIN_IMAGES, COLLAGE_MAX_IMAGES);
  if (count <= 2) {
    return canvasW >= canvasH ? { cols: 2, rows: 1 } : { cols: 1, rows: 2 };
  }
  if (count <= 4) return { cols: 2, rows: 2 };
  if (count <= 6) {
    return canvasW >= canvasH ? { cols: 3, rows: 2 } : { cols: 2, rows: 3 };
  }
  if (count <= 9) return { cols: 3, rows: 3 };
  if (count <= 12) {
    return canvasW >= canvasH ? { cols: 4, rows: 3 } : { cols: 3, rows: 4 };
  }
  return { cols: 4, rows: 4 };
}

function makeCell(
  index: number,
  x: number,
  y: number,
  w: number,
  h: number,
  showCaptions: boolean,
  scaleFactor: number
): CollageCellRect {
  const safeW = Math.max(1, Math.round(w));
  const safeH = Math.max(1, Math.round(h));
  const captionH = showCaptions
    ? Math.min(Math.floor(safeH * 0.28), Math.max(18, Math.round(24 * scaleFactor)))
    : 0;
  const imageH = Math.max(1, safeH - captionH);
  return {
    index,
    x: Math.round(x),
    y: Math.round(y),
    w: safeW,
    h: safeH,
    imageH,
    captionH
  };
}

/**
 * Computes exact pixel cell rectangles for any of the 7 supported collage presets.
 * Padding and gutter scale proportionally with canvas size relative to a 1000px short edge.
 */
export function computeCollageGridCells(
  canvasW: number,
  canvasH: number,
  options: CollageLayoutOptions,
  itemCount: number
): CollageCellRect[] {
  const safeW = Math.max(64, Math.round(canvasW));
  const safeH = Math.max(64, Math.round(canvasH));
  const scaleFactor = Math.min(safeW, safeH) / 1000;
  const pad = clamp(Math.round(options.padding * scaleFactor), 0, Math.floor(Math.min(safeW, safeH) * 0.2));
  const gutter = clamp(Math.round(options.gutter * scaleFactor), 0, Math.floor(Math.min(safeW, safeH) * 0.15));

  const innerX = pad;
  const innerY = pad;
  const innerW = Math.max(1, safeW - pad * 2);
  const innerH = Math.max(1, safeH - pad * 2);

  if (options.preset === "hero-strip") {
    const stripCount = clamp(Math.max(itemCount - 1, 2), 1, 5);
    const cells: CollageCellRect[] = [];
    if (safeW >= safeH) {
      // Landscape / square: large hero left (62%), vertical strip right (38%)
      const heroW = Math.max(1, Math.round((innerW - gutter) * 0.62));
      const stripW = Math.max(1, innerW - gutter - heroW);
      cells.push(makeCell(0, innerX, innerY, heroW, innerH, options.showCaptions, scaleFactor));
      const totalGutterH = gutter * (stripCount - 1);
      const cellH = Math.max(1, (innerH - totalGutterH) / stripCount);
      for (let i = 0; i < stripCount; i++) {
        const cy = innerY + i * (cellH + gutter);
        const isLast = i === stripCount - 1;
        const actualH = isLast ? innerY + innerH - cy : cellH;
        cells.push(makeCell(i + 1, innerX + heroW + gutter, cy, stripW, actualH, options.showCaptions, scaleFactor));
      }
    } else {
      // Portrait: large hero top (62%), horizontal strip bottom (38%)
      const heroH = Math.max(1, Math.round((innerH - gutter) * 0.62));
      const stripH = Math.max(1, innerH - gutter - heroH);
      cells.push(makeCell(0, innerX, innerY, innerW, heroH, options.showCaptions, scaleFactor));
      const totalGutterW = gutter * (stripCount - 1);
      const cellW = Math.max(1, (innerW - totalGutterW) / stripCount);
      for (let i = 0; i < stripCount; i++) {
        const cx = innerX + i * (cellW + gutter);
        const isLast = i === stripCount - 1;
        const actualW = isLast ? innerX + innerW - cx : cellW;
        cells.push(makeCell(i + 1, cx, innerY + heroH + gutter, actualW, stripH, options.showCaptions, scaleFactor));
      }
    }
    return cells;
  }

  let cols = 2;
  let rows = 2;
  switch (options.preset) {
    case "2x1":
      cols = 2;
      rows = 1;
      break;
    case "1x2":
      cols = 1;
      rows = 2;
      break;
    case "2x2":
      cols = 2;
      rows = 2;
      break;
    case "3x2":
      cols = 3;
      rows = 2;
      break;
    case "3x3":
      cols = 3;
      rows = 3;
      break;
    case "contact-sheet": {
      const grid = computeContactSheetGrid(Math.max(COLLAGE_MIN_IMAGES, itemCount), safeW, safeH);
      cols = grid.cols;
      rows = grid.rows;
      break;
    }
  }

  const totalGutterW = gutter * (cols - 1);
  const totalGutterH = gutter * (rows - 1);
  const cellW = Math.max(1, (innerW - totalGutterW) / cols);
  const cellH = Math.max(1, (innerH - totalGutterH) / rows);

  const cells: CollageCellRect[] = [];
  let index = 0;
  for (let r = 0; r < rows; r++) {
    const cy = innerY + r * (cellH + gutter);
    const actualH = r === rows - 1 ? innerY + innerH - cy : cellH;
    for (let c = 0; c < cols; c++) {
      const cx = innerX + c * (cellW + gutter);
      const actualW = c === cols - 1 ? innerX + innerW - cx : cellW;
      cells.push(makeCell(index++, cx, cy, actualW, actualH, options.showCaptions, scaleFactor));
    }
  }
  return cells;
}

/**
 * Extends `computeAspectSafeRect` with per-cell zoom (`1.0..3.0`) and normalized
 * pan (`-1..1`) for both `cover` and `contain` modes.
 */
export function computeCollageCellDrawRect(
  srcW: number,
  srcH: number,
  dstX: number,
  dstY: number,
  dstW: number,
  dstH: number,
  fit: CollageCellFit = "cover",
  zoom = 1,
  panX = 0,
  panY = 0
): AspectSafeDrawRect {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const safeZoom = clamp(Number.isFinite(zoom) ? zoom : 1, 1, 3);
  const safePanX = clamp(Number.isFinite(panX) ? panX : 0, -1, 1);
  const safePanY = clamp(Number.isFinite(panY) ? panY : 0, -1, 1);

  const base = computeAspectSafeRect(safeSrcW, safeSrcH, dstX, dstY, dstW, dstH, fit);

  if (fit === "cover") {
    const sw = base.sw / safeZoom;
    const sh = base.sh / safeZoom;
    const maxOffsetX = Math.max(0, (safeSrcW - sw) / 2);
    const maxOffsetY = Math.max(0, (safeSrcH - sh) / 2);
    const sx = clamp((safeSrcW - sw) / 2 - safePanX * maxOffsetX, 0, Math.max(0, safeSrcW - sw));
    const sy = clamp((safeSrcH - sh) / 2 - safePanY * maxOffsetY, 0, Math.max(0, safeSrcH - sh));
    return {
      sx,
      sy,
      sw,
      sh,
      dx: base.dx,
      dy: base.dy,
      dw: base.dw,
      dh: base.dh
    };
  }

  // Contain mode: scale destination rect around center and shift within cell bounds
  const dw = base.dw * safeZoom;
  const dh = base.dh * safeZoom;
  const maxShiftX = Math.abs(dstW - dw) / 2;
  const maxShiftY = Math.abs(dstH - dh) / 2;
  const dx = dstX + (dstW - dw) / 2 + safePanX * maxShiftX;
  const dy = dstY + (dstH - dh) / 2 + safePanY * maxShiftY;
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

export function swapCollageItems<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= items.length ||
    toIndex >= items.length
  ) {
    return [...items];
  }
  const next = [...items];
  const temp = next[fromIndex];
  next[fromIndex] = next[toIndex];
  next[toIndex] = temp;
  return next;
}

export function hitTestCollageCell(
  pt: { x: number; y: number },
  cells: readonly CollageCellRect[]
): number {
  for (const cell of cells) {
    if (pt.x >= cell.x && pt.x <= cell.x + cell.w && pt.y >= cell.y && pt.y <= cell.y + cell.h) {
      return cell.index;
    }
  }
  return -1;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
): void {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  if (r <= 0) {
    ctx.rect(x, y, w, h);
    return;
  }
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function isLightHexColor(hex: string): boolean {
  const clean = hex.replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(clean)) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luma > 140;
}

function truncateCaption(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

function drawCellImageAndCaption(
  ctx: CanvasRenderingContext2D,
  cell: CollageCellRect,
  source: CanvasImageSource | null,
  srcW: number,
  srcH: number,
  item: CollageItemMeta | undefined,
  options: CollageLayoutOptions,
  scaleFactor: number,
  drawEmptyPlaceholder: boolean
): void {
  const hasImage = Boolean(source && item);
  if (!hasImage && !drawEmptyPlaceholder) {
    return;
  }

  const radius = Math.max(0, Math.round(options.cornerRadius * scaleFactor));

  ctx.save();
  drawRoundedRectPath(ctx, cell.x, cell.y, cell.w, cell.imageH, radius);
  ctx.clip();

  if (source && item) {
    // Fill cell backdrop for contain mode
    ctx.fillStyle = isLightHexColor(options.bgColor) ? "rgba(15, 23, 42, 0.06)" : "rgba(255, 255, 255, 0.04)";
    ctx.fillRect(cell.x, cell.y, cell.w, cell.imageH);

    const drawRect = computeCollageCellDrawRect(
      srcW,
      srcH,
      cell.x,
      cell.y,
      cell.w,
      cell.imageH,
      item.fit,
      item.zoom,
      item.panX,
      item.panY
    );
    ctx.drawImage(
      source,
      drawRect.sx,
      drawRect.sy,
      drawRect.sw,
      drawRect.sh,
      drawRect.dx,
      drawRect.dy,
      drawRect.dw,
      drawRect.dh
    );
  } else if (drawEmptyPlaceholder) {
    // Empty slot placeholder (preview only)
    ctx.fillStyle = isLightHexColor(options.bgColor) ? "rgba(15, 23, 42, 0.08)" : "rgba(255, 255, 255, 0.04)";
    ctx.fillRect(cell.x, cell.y, cell.w, cell.imageH);
    ctx.strokeStyle = isLightHexColor(options.bgColor) ? "rgba(15, 23, 42, 0.22)" : "rgba(148, 163, 184, 0.25)";
    ctx.lineWidth = Math.max(1, 1.5 * scaleFactor);
    ctx.setLineDash([6 * scaleFactor, 4 * scaleFactor]);
    ctx.strokeRect(cell.x + 1, cell.y + 1, cell.w - 2, cell.imageH - 2);
    ctx.setLineDash([]);
  }
  ctx.restore();

  if (options.showCaptions && cell.captionH > 0 && item) {
    ctx.save();
    const fontSize = Math.max(10, Math.round(12 * scaleFactor));
    ctx.font = `500 ${fontSize}px 'DM Mono', monospace`;
    ctx.fillStyle = isLightHexColor(options.bgColor) ? "#1e293b" : "#cbd5e1";
    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    const label = truncateCaption(ctx, item.name, Math.max(24, cell.w - 4));
    ctx.fillText(label, cell.x + 2, cell.y + cell.imageH + cell.captionH / 2);
    ctx.restore();
  }
}

export function renderCollagePreviewToCanvas(
  canvas: HTMLCanvasElement,
  items: readonly CollageItemMeta[],
  options: CollageLayoutOptions,
  getProxySource: (item: CollageItemMeta) => { source: CanvasImageSource; width: number; height: number } | null,
  selectedIndex = -1,
  dragTargetIndex = -1
): CollageCellRect[] {
  const { width, height } = computeCollageCanvasDimensions(
    options.aspectRatio,
    COLLAGE_PREVIEW_MAX_DIM,
    MAX_SOURCE_PIXELS
  );
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return [];

  ctx.save();
  ctx.fillStyle = options.bgColor || "#111720";
  ctx.fillRect(0, 0, width, height);

  const scaleFactor = Math.min(width, height) / 1000;
  const cells = computeCollageGridCells(width, height, options, items.length);

  for (const cell of cells) {
    const item = items[cell.index];
    const proxy = item ? getProxySource(item) : null;
    drawCellImageAndCaption(
      ctx,
      cell,
      proxy?.source ?? null,
      proxy?.width ?? item?.naturalWidth ?? 1,
      proxy?.height ?? item?.naturalHeight ?? 1,
      item,
      options,
      scaleFactor,
      true
    );

    if (cell.index === selectedIndex || cell.index === dragTargetIndex) {
      const radius = Math.max(0, Math.round(options.cornerRadius * scaleFactor));
      ctx.save();
      drawRoundedRectPath(ctx, cell.x, cell.y, cell.w, cell.imageH, radius);
      ctx.strokeStyle = cell.index === dragTargetIndex ? "#fcd34d" : "#70dfb9";
      ctx.lineWidth = Math.max(2, 3 * scaleFactor);
      ctx.stroke();
      ctx.restore();
    }
  }

  ctx.restore();
  return cells;
}

export interface CollageFullResSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  tempCanvas?: HTMLCanvasElement | null;
}

/**
 * Renders the collage at full target resolution (capped at `MAX_SOURCE_PIXELS`),
 * decoding each cell's full-resolution bitmap sequentially and calling `releaseCanvas`
 * immediately after each cell is drawn so memory usage stays bounded.
 */
export async function renderCollageFullResCanvas(
  items: readonly CollageItemMeta[],
  options: CollageLayoutOptions,
  targetLongEdge: number,
  loadFullSource: (item: CollageItemMeta) => Promise<CollageFullResSource | null>,
  maxPixels = MAX_SOURCE_PIXELS
): Promise<HTMLCanvasElement> {
  const { width, height } = computeCollageCanvasDimensions(
    options.aspectRatio,
    targetLongEdge,
    maxPixels
  );
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  if (!ctx) {
    releaseCanvas(out);
    throw new Error("Could not initialize 2D context for collage export.");
  }

  ctx.fillStyle = options.bgColor || "#111720";
  ctx.fillRect(0, 0, width, height);

  const scaleFactor = Math.min(width, height) / 1000;
  const cells = computeCollageGridCells(width, height, options, items.length);

  for (const cell of cells) {
    const item = items[cell.index];
    if (!item) {
      continue;
    }
    const loaded = await loadFullSource(item);
    try {
      drawCellImageAndCaption(
        ctx,
        cell,
        loaded?.source ?? null,
        loaded?.width ?? item.naturalWidth,
        loaded?.height ?? item.naturalHeight,
        item,
        options,
        scaleFactor,
        false
      );
    } finally {
      if (loaded?.tempCanvas) {
        releaseCanvas(loaded.tempCanvas);
      }
    }
  }

  return out;
}

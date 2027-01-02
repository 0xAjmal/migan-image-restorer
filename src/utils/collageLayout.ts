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
export const COLLAGE_THUMB_MAX_DIM = 128;
export const COLLAGE_DEFAULT_EXPORT_LONG_EDGE = 2400;
export const COLLAGE_DEFAULT_HERO_SPLIT = 0.62;
export const COLLAGE_MIN_TRACK_SHARE = 0.12;
export const COLLAGE_DIVIDER_SNAP_STEP = 0.05;
export const COLLAGE_DIVIDER_MIN_HIT_BAND_PX = 12;

export type CollagePresetId =
  | "2x1"
  | "1x2"
  | "2x2"
  | "3x2"
  | "3x3"
  | "hero-strip"
  | "contact-sheet";

export type CollageAspectRatioId = "1:1" | "4:5" | "16:9" | "9:16" | "3:2" | "2:3" | "a4";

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
  { id: "9:16", label: "9:16", ratioW: 9, ratioH: 16 },
  { id: "3:2", label: "3:2", ratioW: 3, ratioH: 2 },
  { id: "2:3", label: "2:3", ratioW: 2, ratioH: 3 },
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
  /** Optional normalized column track weights (sum to 1) */
  colWeights?: number[];
  /** Optional normalized row track weights (sum to 1) */
  rowWeights?: number[];
  /** Optional hero panel split share (0.12..0.88, defaults to 0.62) for hero-strip preset */
  heroSplit?: number;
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

export type CollageDividerKind = "col" | "row" | "hero";
export type CollageDividerOrientation = "vertical" | "horizontal";

export interface CollageDivider {
  id: string;
  kind: CollageDividerKind;
  orientation: CollageDividerOrientation;
  /** Track index immediately before the divider (0 for hero, 0..trackCount-2 for col/row) */
  index: number;
  /** Number of tracks along this divider's resizable axis */
  trackCount: number;
  /** Divider center X in canvas pixels */
  x: number;
  /** Divider center Y in canvas pixels */
  y: number;
  /** Segment start along the divider's length (y for vertical, x for horizontal) */
  start: number;
  /** Segment end along the divider's length (y for vertical, x for horizontal) */
  end: number;
  /** Visual gutter width in canvas pixels */
  gutter: number;
  /** Origin of the resizable track axis in canvas pixels (innerX or innerY) */
  axisOrigin: number;
  /** Total resizable span excluding gutters in canvas pixels */
  axisAvailableSpan: number;
  /** Normalized share (0..1) of the track immediately before the divider */
  beforeShare: number;
  /** Normalized share (0..1) of the track immediately after the divider */
  afterShare: number;
}

export interface CollagePreviewDividerOverlay {
  hoveredId?: string | null;
  activeId?: string | null;
}

export interface CollagePreviewBaseResult {
  cells: CollageCellRect[];
  dividers: CollageDivider[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Normalizes a track-weight array to sum to 1 while enforcing a minimum share
 * per track (defaults to 12%). Falls back to equal weights when undefined or invalid.
 */
export function normalizeTrackWeights(
  weights: readonly number[] | undefined,
  count: number,
  minShare = COLLAGE_MIN_TRACK_SHARE
): number[] {
  if (count <= 0) return [];
  if (count === 1) return [1];

  const safeMin = clamp(minShare, 0, 1 / count);
  if (!weights || weights.length !== count) {
    return Array.from({ length: count }, () => 1 / count);
  }

  let total = 0;
  for (let i = 0; i < count; i++) {
    const w = weights[i];
    if (!Number.isFinite(w) || w <= 0) {
      return Array.from({ length: count }, () => 1 / count);
    }
    total += w;
  }

  const normalized = weights.map(w => w / total);

  // Iteratively enforce safeMin so no track collapses below the minimum share
  for (let pass = 0; pass < count + 1; pass++) {
    let deficit = 0;
    let flexibleSum = 0;
    for (let i = 0; i < count; i++) {
      if (normalized[i] < safeMin) {
        deficit += safeMin - normalized[i];
        normalized[i] = safeMin;
      } else if (normalized[i] > safeMin) {
        flexibleSum += normalized[i] - safeMin;
      }
    }
    if (deficit <= 1e-9) break;
    if (flexibleSum <= 1e-9) {
      return Array.from({ length: count }, () => 1 / count);
    }
    const scale = Math.max(0, (flexibleSum - deficit) / flexibleSum);
    for (let i = 0; i < count; i++) {
      if (normalized[i] > safeMin) {
        normalized[i] = safeMin + (normalized[i] - safeMin) * scale;
      }
    }
  }

  const finalSum = normalized.reduce((acc, v) => acc + v, 0);
  if (finalSum <= 0) {
    return Array.from({ length: count }, () => 1 / count);
  }
  return normalized.map(v => v / finalSum);
}

/**
 * Clamps and normalizes the hero-strip split share to `[minShare, 1 - minShare]`,
 * defaulting to 0.62 when unset.
 */
export function normalizeHeroSplit(
  heroSplit: number | undefined,
  minShare = COLLAGE_MIN_TRACK_SHARE
): number {
  if (heroSplit === undefined || !Number.isFinite(heroSplit)) {
    return COLLAGE_DEFAULT_HERO_SPLIT;
  }
  const safeMin = clamp(minShare, 0.05, 0.49);
  return clamp(heroSplit, safeMin, 1 - safeMin);
}

/**
 * Returns true if the layout options currently contain any non-default custom
 * column/row track weights or hero-strip split.
 */
export function hasCustomCollageSplits(options: CollageLayoutOptions): boolean {
  if (
    options.heroSplit !== undefined &&
    Math.abs(normalizeHeroSplit(options.heroSplit) - COLLAGE_DEFAULT_HERO_SPLIT) > 1e-4
  ) {
    return true;
  }
  const isCustomWeights = (weights: readonly number[] | undefined): boolean => {
    if (!weights || weights.length < 2) return false;
    const norm = normalizeTrackWeights(weights, weights.length);
    const equal = 1 / norm.length;
    return norm.some(w => Math.abs(w - equal) > 1e-4);
  };
  return isCustomWeights(options.colWeights) || isCustomWeights(options.rowWeights);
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
 * Computes aspect-preserving tray thumbnail dimensions capped at `maxDim`
 * (defaults to 128x128 px, 2x Retina for 64x64 px tray slots) without upscaling.
 */
export function computeCollageThumbDimensions(
  sourceW: number,
  sourceH: number,
  maxDim = COLLAGE_THUMB_MAX_DIM
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(Number.isFinite(sourceW) ? sourceW : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(sourceH) ? sourceH : 1));
  const safeMax = Math.max(1, Math.round(Number.isFinite(maxDim) ? maxDim : COLLAGE_THUMB_MAX_DIM));
  const scale = Math.min(1, safeMax / Math.max(safeW, safeH));
  return {
    width: Math.min(safeMax, Math.max(1, Math.round(safeW * scale))),
    height: Math.min(safeMax, Math.max(1, Math.round(safeH * scale)))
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

interface TrackSpan {
  start: number;
  size: number;
}

function computeTrackSpans(
  origin: number,
  innerSpan: number,
  gutter: number,
  weights: readonly number[]
): TrackSpan[] {
  const count = weights.length;
  if (count <= 0) return [];
  const totalGutter = gutter * (count - 1);
  const available = Math.max(count, innerSpan - totalGutter);
  const spans: TrackSpan[] = [];
  let cursor = origin;
  for (let i = 0; i < count; i++) {
    const isLast = i === count - 1;
    const rawSize = available * weights[i];
    const size = isLast
      ? Math.max(1, origin + innerSpan - cursor)
      : Math.max(1, rawSize);
    spans.push({ start: cursor, size });
    cursor += size + gutter;
  }
  return spans;
}

interface ComputedCollageGeometry {
  cells: CollageCellRect[];
  dividers: CollageDivider[];
}

function computeCollageGeometry(
  canvasW: number,
  canvasH: number,
  options: CollageLayoutOptions,
  itemCount: number
): ComputedCollageGeometry {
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
    const split = normalizeHeroSplit(options.heroSplit);
    const cells: CollageCellRect[] = [];
    const dividers: CollageDivider[] = [];

    if (safeW >= safeH) {
      // Landscape / square: large hero left, vertical strip right
      const availableW = Math.max(2, innerW - gutter);
      const heroW = Math.max(1, Math.round(availableW * split));
      const stripW = Math.max(1, innerW - gutter - heroW);
      const stripX = innerX + heroW + gutter;
      cells.push(makeCell(0, innerX, innerY, heroW, innerH, options.showCaptions, scaleFactor));

      dividers.push({
        id: "hero",
        kind: "hero",
        orientation: "vertical",
        index: 0,
        trackCount: 2,
        x: innerX + heroW + gutter / 2,
        y: innerY + innerH / 2,
        start: innerY,
        end: innerY + innerH,
        gutter,
        axisOrigin: innerX,
        axisAvailableSpan: availableW,
        beforeShare: split,
        afterShare: 1 - split
      });

      const stripWeights = normalizeTrackWeights(options.rowWeights, stripCount);
      const stripSpans = computeTrackSpans(innerY, innerH, gutter, stripWeights);
      const stripAvailableH = Math.max(stripCount, innerH - gutter * (stripCount - 1));
      for (let i = 0; i < stripCount; i++) {
        const span = stripSpans[i];
        cells.push(makeCell(i + 1, stripX, span.start, stripW, span.size, options.showCaptions, scaleFactor));
        if (i < stripCount - 1) {
          const dividerY = span.start + span.size + gutter / 2;
          dividers.push({
            id: `row-${i}`,
            kind: "row",
            orientation: "horizontal",
            index: i,
            trackCount: stripCount,
            x: stripX + stripW / 2,
            y: dividerY,
            start: stripX,
            end: stripX + stripW,
            gutter,
            axisOrigin: innerY,
            axisAvailableSpan: stripAvailableH,
            beforeShare: stripWeights[i],
            afterShare: stripWeights[i + 1]
          });
        }
      }
    } else {
      // Portrait: large hero top, horizontal strip bottom
      const availableH = Math.max(2, innerH - gutter);
      const heroH = Math.max(1, Math.round(availableH * split));
      const stripH = Math.max(1, innerH - gutter - heroH);
      const stripY = innerY + heroH + gutter;
      cells.push(makeCell(0, innerX, innerY, innerW, heroH, options.showCaptions, scaleFactor));

      dividers.push({
        id: "hero",
        kind: "hero",
        orientation: "horizontal",
        index: 0,
        trackCount: 2,
        x: innerX + innerW / 2,
        y: innerY + heroH + gutter / 2,
        start: innerX,
        end: innerX + innerW,
        gutter,
        axisOrigin: innerY,
        axisAvailableSpan: availableH,
        beforeShare: split,
        afterShare: 1 - split
      });

      const stripWeights = normalizeTrackWeights(options.colWeights, stripCount);
      const stripSpans = computeTrackSpans(innerX, innerW, gutter, stripWeights);
      const stripAvailableW = Math.max(stripCount, innerW - gutter * (stripCount - 1));
      for (let i = 0; i < stripCount; i++) {
        const span = stripSpans[i];
        cells.push(makeCell(i + 1, span.start, stripY, span.size, stripH, options.showCaptions, scaleFactor));
        if (i < stripCount - 1) {
          const dividerX = span.start + span.size + gutter / 2;
          dividers.push({
            id: `col-${i}`,
            kind: "col",
            orientation: "vertical",
            index: i,
            trackCount: stripCount,
            x: dividerX,
            y: stripY + stripH / 2,
            start: stripY,
            end: stripY + stripH,
            gutter,
            axisOrigin: innerX,
            axisAvailableSpan: stripAvailableW,
            beforeShare: stripWeights[i],
            afterShare: stripWeights[i + 1]
          });
        }
      }
    }
    return { cells, dividers };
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

  const colWeights = normalizeTrackWeights(options.colWeights, cols);
  const rowWeights = normalizeTrackWeights(options.rowWeights, rows);
  const colSpans = computeTrackSpans(innerX, innerW, gutter, colWeights);
  const rowSpans = computeTrackSpans(innerY, innerH, gutter, rowWeights);

  const cells: CollageCellRect[] = [];
  let index = 0;
  for (let r = 0; r < rows; r++) {
    const rowSpan = rowSpans[r];
    for (let c = 0; c < cols; c++) {
      const colSpan = colSpans[c];
      cells.push(makeCell(index++, colSpan.start, rowSpan.start, colSpan.size, rowSpan.size, options.showCaptions, scaleFactor));
    }
  }

  const dividers: CollageDivider[] = [];
  const availableW = Math.max(cols, innerW - gutter * (cols - 1));
  for (let c = 0; c < cols - 1; c++) {
    const span = colSpans[c];
    const dividerX = span.start + span.size + gutter / 2;
    dividers.push({
      id: `col-${c}`,
      kind: "col",
      orientation: "vertical",
      index: c,
      trackCount: cols,
      x: dividerX,
      y: innerY + innerH / 2,
      start: innerY,
      end: innerY + innerH,
      gutter,
      axisOrigin: innerX,
      axisAvailableSpan: availableW,
      beforeShare: colWeights[c],
      afterShare: colWeights[c + 1]
    });
  }

  const availableH = Math.max(rows, innerH - gutter * (rows - 1));
  for (let r = 0; r < rows - 1; r++) {
    const span = rowSpans[r];
    const dividerY = span.start + span.size + gutter / 2;
    dividers.push({
      id: `row-${r}`,
      kind: "row",
      orientation: "horizontal",
      index: r,
      trackCount: rows,
      x: innerX + innerW / 2,
      y: dividerY,
      start: innerX,
      end: innerX + innerW,
      gutter,
      axisOrigin: innerY,
      axisAvailableSpan: availableH,
      beforeShare: rowWeights[r],
      afterShare: rowWeights[r + 1]
    });
  }

  return { cells, dividers };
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
  return computeCollageGeometry(canvasW, canvasH, options, itemCount).cells;
}

/**
 * Computes interactive internal gutter divider segments for grids and hero strips.
 */
export function computeCollageDividers(
  canvasW: number,
  canvasH: number,
  options: CollageLayoutOptions,
  itemCount: number
): CollageDivider[] {
  return computeCollageGeometry(canvasW, canvasH, options, itemCount).dividers;
}

/**
 * Hit-tests interactive collage dividers in canvas coordinates, guaranteeing at
 * least `minHitBandCanvasPx` hit thickness even when `gutter === 0`.
 */
export function hitTestCollageDivider(
  pt: { x: number; y: number },
  dividers: readonly CollageDivider[],
  minHitBandCanvasPx = COLLAGE_DIVIDER_MIN_HIT_BAND_PX
): CollageDivider | null {
  let best: CollageDivider | null = null;
  let bestDist = Infinity;

  for (const divider of dividers) {
    const halfBand = Math.max(divider.gutter / 2, minHitBandCanvasPx / 2);
    let dist = Infinity;
    if (divider.orientation === "vertical") {
      if (pt.y < divider.start || pt.y > divider.end) continue;
      dist = Math.abs(pt.x - divider.x);
    } else {
      if (pt.x < divider.start || pt.x > divider.end) continue;
      dist = Math.abs(pt.y - divider.y);
    }
    if (dist > halfBand) continue;

    // Prioritize the primary hero divider when hovering near a T-junction
    const isHeroPreferred = divider.kind === "hero" && best?.kind !== "hero";
    const isBestHero = best?.kind === "hero" && divider.kind !== "hero";
    if (isBestHero) continue;
    if (isHeroPreferred || dist < bestDist) {
      best = divider;
      bestDist = dist;
    }
  }

  return best;
}

function snapShareValue(
  raw: number,
  minVal: number,
  maxVal: number,
  centerTarget: number,
  snapEnabled: boolean
): number {
  const clamped = clamp(raw, minVal, maxVal);
  if (!snapEnabled) return clamped;

  // Priority 1: center-split snap (equal split between adjacent tracks or 50/50 hero)
  if (Math.abs(clamped - centerTarget) <= 0.02 && centerTarget >= minVal && centerTarget <= maxVal) {
    return centerTarget;
  }

  // Priority 2: magnetic 5% increment snap
  const nearestStep = Math.round(clamped / COLLAGE_DIVIDER_SNAP_STEP) * COLLAGE_DIVIDER_SNAP_STEP;
  if (Math.abs(clamped - nearestStep) <= 0.012 && nearestStep >= minVal && nearestStep <= maxVal) {
    return nearestStep;
  }

  return Math.round(clamped * 1000) / 1000;
}

/**
 * Computes the next `CollageLayoutOptions` patch when dragging a divider to `pt`
 * (in canvas coordinates). Enforces 12% minimum track share and supports 5% snap
 * increments plus center-split snapping.
 */
export function applyCollageDividerDrag(
  divider: CollageDivider,
  pt: { x: number; y: number },
  startWeights: readonly number[],
  snapEnabled = true
): Partial<CollageLayoutOptions> {
  const coord = divider.orientation === "vertical" ? pt.x : pt.y;
  const safeSpan = Math.max(1, divider.axisAvailableSpan);

  if (divider.kind === "hero") {
    const rawSplit = (coord - divider.axisOrigin - divider.gutter / 2) / safeSpan;
    const snapped = snapShareValue(
      rawSplit,
      COLLAGE_MIN_TRACK_SHARE,
      1 - COLLAGE_MIN_TRACK_SHARE,
      0.5,
      snapEnabled
    );
    return { heroSplit: normalizeHeroSplit(snapped) };
  }

  const normalizedStart = normalizeTrackWeights(startWeights, divider.trackCount);
  const idx = clamp(divider.index, 0, Math.max(0, divider.trackCount - 2));
  const pairSum = normalizedStart[idx] + normalizedStart[idx + 1];
  const minTrack = Math.min(COLLAGE_MIN_TRACK_SHARE, pairSum / 2);

  let prefixWeight = 0;
  for (let i = 0; i < idx; i++) {
    prefixWeight += normalizedStart[i];
  }
  const prefixPx = prefixWeight * safeSpan + idx * divider.gutter;
  const rawBefore = (coord - divider.axisOrigin - prefixPx - divider.gutter / 2) / safeSpan;
  const snappedBefore = snapShareValue(
    rawBefore,
    minTrack,
    pairSum - minTrack,
    pairSum / 2,
    snapEnabled
  );

  const nextWeights = [...normalizedStart];
  nextWeights[idx] = snappedBefore;
  nextWeights[idx + 1] = Math.max(minTrack, pairSum - snappedBefore);
  const finalWeights = normalizeTrackWeights(nextWeights, divider.trackCount);

  return divider.kind === "col" ? { colWeights: finalWeights } : { rowWeights: finalWeights };
}

/**
 * Returns the `CollageLayoutOptions` patch to reset a single divider's axis
 * back to its default proportions.
 */
export function resetCollageDivider(divider: Pick<CollageDivider, "kind">): Partial<CollageLayoutOptions> {
  if (divider.kind === "hero") {
    return { heroSplit: undefined };
  }
  return divider.kind === "col" ? { colWeights: undefined } : { rowWeights: undefined };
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

function drawPreviewDividerHandle(
  ctx: CanvasRenderingContext2D,
  divider: CollageDivider,
  isActive: boolean,
  canvasW: number,
  canvasH: number
): void {
  // Scale UI handle and readout relative to the canvas long edge so they stay
  // crisp and readable when CSS fits tall 9:16 or wide 16:9 previews into the stage.
  const uiScale = Math.max(canvasW, canvasH) / 1000;
  const lineThickness = Math.max(3, Math.round((isActive ? 4.5 : 3.5) * uiScale));
  const gripLen = Math.max(48, Math.round((isActive ? 86 : 74) * uiScale));
  const gripThick = Math.max(10, Math.round((isActive ? 15 : 13) * uiScale));

  ctx.save();

  // Mint highlight line across the full gutter segment
  ctx.fillStyle = isActive ? "rgba(112, 223, 185, 0.95)" : "rgba(112, 223, 185, 0.82)";
  if (divider.orientation === "horizontal") {
    const segLen = Math.max(1, divider.end - divider.start);
    drawRoundedRectPath(
      ctx,
      divider.start,
      divider.y - lineThickness / 2,
      segLen,
      lineThickness,
      lineThickness / 2
    );
    ctx.fill();

    // Centered rounded mint pill grip handle with subtle glow
    const actualGripLen = Math.min(gripLen, Math.max(24, segLen * 0.6));
    ctx.shadowColor = "rgba(112, 223, 185, 0.65)";
    ctx.shadowBlur = Math.max(8, 14 * uiScale);
    ctx.fillStyle = "#70dfb9";
    drawRoundedRectPath(
      ctx,
      divider.x - actualGripLen / 2,
      divider.y - gripThick / 2,
      actualGripLen,
      gripThick,
      gripThick / 2
    );
    ctx.fill();
  } else {
    const segLen = Math.max(1, divider.end - divider.start);
    drawRoundedRectPath(
      ctx,
      divider.x - lineThickness / 2,
      divider.start,
      lineThickness,
      segLen,
      lineThickness / 2
    );
    ctx.fill();

    const actualGripLen = Math.min(gripLen, Math.max(24, segLen * 0.6));
    ctx.shadowColor = "rgba(112, 223, 185, 0.65)";
    ctx.shadowBlur = Math.max(8, 14 * uiScale);
    ctx.fillStyle = "#70dfb9";
    drawRoundedRectPath(
      ctx,
      divider.x - gripThick / 2,
      divider.y - actualGripLen / 2,
      gripThick,
      actualGripLen,
      gripThick / 2
    );
    ctx.fill();
  }
  ctx.restore();

  // Floating dark readout pill (e.g. "↕ 68% / 32%" or "↔ 50% / 50%")
  const beforePct = Math.round(divider.beforeShare * 100);
  const afterPct = Math.round(divider.afterShare * 100);
  const arrow = divider.orientation === "horizontal" ? "↕" : "↔";
  const label = `${arrow} ${beforePct}% / ${afterPct}%`;

  ctx.save();
  const fontSize = Math.max(18, Math.round(23 * uiScale));
  ctx.font = `600 ${fontSize}px 'DM Mono', monospace`;
  const textW = ctx.measureText(label).width;
  const padX = Math.max(14, Math.round(18 * uiScale));
  const pillH = Math.max(36, Math.round(44 * uiScale));
  const pillW = textW + padX * 2;
  const margin = Math.max(12, Math.round(16 * uiScale));

  let pillX: number;
  let pillY: number;
  if (divider.orientation === "horizontal") {
    pillX = divider.end - pillW - Math.round(10 * uiScale);
    pillY = divider.y - pillH - Math.max(12, Math.round(16 * uiScale));
    if (pillY < margin) {
      pillY = divider.y + Math.max(12, Math.round(16 * uiScale));
    }
  } else {
    pillX = divider.x + Math.max(12, Math.round(16 * uiScale));
    pillY = divider.y - pillH / 2;
    if (pillX + pillW > canvasW - margin) {
      pillX = divider.x - pillW - Math.max(12, Math.round(16 * uiScale));
    }
  }

  pillX = clamp(pillX, margin, Math.max(margin, canvasW - pillW - margin));
  pillY = clamp(pillY, margin, Math.max(margin, canvasH - pillH - margin));

  drawRoundedRectPath(ctx, pillX, pillY, pillW, pillH, pillH / 2);
  ctx.fillStyle = "rgba(13, 17, 23, 0.94)";
  ctx.fill();
  ctx.strokeStyle = isActive ? "rgba(112, 223, 185, 0.8)" : "rgba(112, 223, 185, 0.5)";
  ctx.lineWidth = Math.max(2, 2.2 * uiScale);
  ctx.stroke();

  ctx.fillStyle = "#e9edf5";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, pillX + pillW / 2, pillY + pillH / 2 + 1);
  ctx.restore();
}

function drawCollagePreviewOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cells: readonly CollageCellRect[],
  dividers: readonly CollageDivider[],
  cornerRadius: number,
  selectedIndex = -1,
  dragTargetIndex = -1,
  dividerOverlay?: CollagePreviewDividerOverlay
): void {
  const scaleFactor = Math.min(width, height) / 1000;
  const radius = Math.max(0, Math.round(cornerRadius * scaleFactor));

  for (const cell of cells) {
    if (cell.index === selectedIndex || cell.index === dragTargetIndex) {
      ctx.save();
      drawRoundedRectPath(ctx, cell.x, cell.y, cell.w, cell.imageH, radius);
      ctx.strokeStyle = cell.index === dragTargetIndex ? "#fcd34d" : "#70dfb9";
      ctx.lineWidth = Math.max(2, 3 * scaleFactor);
      ctx.stroke();
      ctx.restore();
    }
  }

  const highlightId = dividerOverlay?.activeId ?? dividerOverlay?.hoveredId ?? null;
  if (highlightId) {
    const targetDivider = dividers.find(d => d.id === highlightId);
    if (targetDivider) {
      drawPreviewDividerHandle(
        ctx,
        targetDivider,
        dividerOverlay?.activeId === targetDivider.id,
        width,
        height
      );
    }
  }
}

export function renderCollagePreviewBaseToCanvas(
  canvas: HTMLCanvasElement,
  items: readonly CollageItemMeta[],
  options: CollageLayoutOptions,
  getProxySource: (item: CollageItemMeta) => { source: CanvasImageSource; width: number; height: number } | null
): CollagePreviewBaseResult {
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
  if (!ctx) return { cells: [], dividers: [] };

  ctx.save();
  ctx.fillStyle = options.bgColor || "#111720";
  ctx.fillRect(0, 0, width, height);

  const scaleFactor = Math.min(width, height) / 1000;
  const { cells, dividers } = computeCollageGeometry(width, height, options, items.length);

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
  }

  ctx.restore();
  return { cells, dividers };
}

export function renderCollagePreviewOverlayToCanvas(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  cells: readonly CollageCellRect[],
  dividers: readonly CollageDivider[],
  options: Pick<CollageLayoutOptions, "cornerRadius">,
  selectedIndex = -1,
  dragTargetIndex = -1,
  dividerOverlay?: CollagePreviewDividerOverlay
): void {
  const safeW = Math.max(0, Math.round(width));
  const safeH = Math.max(0, Math.round(height));
  if (canvas.width !== safeW || canvas.height !== safeH) {
    canvas.width = safeW;
    canvas.height = safeH;
  }
  if (safeW === 0 || safeH === 0) return;

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.save();
  ctx.clearRect(0, 0, safeW, safeH);
  drawCollagePreviewOverlay(
    ctx,
    safeW,
    safeH,
    cells,
    dividers,
    options.cornerRadius,
    selectedIndex,
    dragTargetIndex,
    dividerOverlay
  );
  ctx.restore();
}

export function renderCollagePreviewToCanvas(
  canvas: HTMLCanvasElement,
  items: readonly CollageItemMeta[],
  options: CollageLayoutOptions,
  getProxySource: (item: CollageItemMeta) => { source: CanvasImageSource; width: number; height: number } | null,
  selectedIndex = -1,
  dragTargetIndex = -1,
  dividerOverlay?: CollagePreviewDividerOverlay
): CollageCellRect[] {
  const { cells, dividers } = renderCollagePreviewBaseToCanvas(
    canvas,
    items,
    options,
    getProxySource
  );
  const ctx = canvas.getContext("2d");
  if (!ctx) return cells;

  ctx.save();
  drawCollagePreviewOverlay(
    ctx,
    canvas.width,
    canvas.height,
    cells,
    dividers,
    options.cornerRadius,
    selectedIndex,
    dragTargetIndex,
    dividerOverlay
  );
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

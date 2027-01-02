/**
 * Pure geometry, hit-testing, transform math, and 2D canvas compositing helpers
 * for the Edit workspace Image Overlay tool.
 */

import { MAX_SOURCE_PIXELS } from "../types/document";
import type { Point2D } from "./annotateRedact";
import { releaseCanvas } from "./comparisonExport";

export type OverlayBlendMode = "normal" | "multiply" | "screen" | "overlay";

export type OverlayHandle = "move" | "nw" | "ne" | "sw" | "se" | "rotate";

export interface OverlayItem {
  id: string;
  name: string;
  /** Center X in document canvas pixels */
  x: number;
  /** Center Y in document canvas pixels */
  y: number;
  /** Rendered width in document canvas pixels */
  width: number;
  /** Rendered height in document canvas pixels */
  height: number;
  naturalWidth: number;
  naturalHeight: number;
  /** Rotation in degrees (-180..180) */
  rotationDeg: number;
  /** Opacity percentage (0..100) */
  opacity: number;
  blendMode: OverlayBlendMode;
  flipH: boolean;
  flipV: boolean;
}

export interface OverlayMetrics {
  corners: [Point2D, Point2D, Point2D, Point2D];
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
  center: Point2D;
  topMid: Point2D;
  rotHandle: Point2D;
}

export interface OverlayHit {
  id: string;
  handle: OverlayHandle;
}

export interface TransformHandleGeometry {
  /** Four transformed bounding-box corner coordinates [tl, tr, br, bl]. */
  corners: readonly Point2D[];
  topMid: Point2D;
  rotHandle: Point2D;
}

export interface TransformHandleStyle {
  /** Accent stroke color for the bounding box, rotation stem, knob, and corner handles. Defaults to "#70dfb9". */
  strokeColor?: string;
  /** Fill color for the rotation knob and corner handles. Defaults to "#f4f4f5". */
  fillColor?: string;
}

export const OVERLAY_BLEND_MODES: ReadonlyArray<{ id: OverlayBlendMode; label: string }> = [
  { id: "normal", label: "Normal" },
  { id: "multiply", label: "Multiply" },
  { id: "screen", label: "Screen" },
  { id: "overlay", label: "Overlay" }
];

export const MIN_OVERLAY_SIZE = 16;
export const OVERLAY_PREVIEW_MAX_DIM = 1024;
export const OVERLAY_ROTATION_STEM_PX = 26;
export const OVERLAY_ROTATION_SNAP_DEG = 15;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let n = ((deg + 180) % 360 + 360) % 360 - 180;
  if (n <= -180) n += 360;
  return Math.round(n * 10) / 10;
}

export function mapBlendModeToCompositeOp(mode: OverlayBlendMode): GlobalCompositeOperation {
  switch (mode) {
    case "multiply":
      return "multiply";
    case "screen":
      return "screen";
    case "overlay":
      return "overlay";
    case "normal":
    default:
      return "source-over";
  }
}

/**
 * Computes bounded dimensions for an overlay preview proxy, respecting both
 * the preview dimension cap and the global 64 MP memory budget.
 */
export function computeOverlayProxyDimensions(
  naturalW: number,
  naturalH: number,
  maxDim = OVERLAY_PREVIEW_MAX_DIM,
  maxPixels = MAX_SOURCE_PIXELS
): { width: number; height: number; scale: number } {
  const safeW = Math.max(1, Math.round(naturalW));
  const safeH = Math.max(1, Math.round(naturalH));
  const safeMaxDim = Math.max(1, Math.round(maxDim));
  const safeMaxPixels = Math.max(1, Math.floor(maxPixels));

  let scale = Math.min(1, safeMaxDim / Math.max(safeW, safeH));
  const scaledPixels = safeW * scale * (safeH * scale);
  if (scaledPixels > safeMaxPixels) {
    scale *= Math.sqrt(safeMaxPixels / scaledPixels);
  }
  const width = Math.max(1, Math.floor(safeW * scale));
  const height = Math.max(1, Math.floor(safeH * scale));
  return {
    width,
    height,
    scale
  };
}

/**
 * Computes initial placement for a newly added foreground overlay so it fits
 * comfortably inside the document canvas and staggers slightly when multiple
 * overlays are added.
 */
export function createInitialOverlayPlacement(
  naturalW: number,
  naturalH: number,
  canvasW: number,
  canvasH: number,
  existingCount = 0
): { x: number; y: number; width: number; height: number } {
  const safeNatW = Math.max(1, naturalW);
  const safeNatH = Math.max(1, naturalH);
  const safeCanvasW = Math.max(1, canvasW);
  const safeCanvasH = Math.max(1, canvasH);

  const maxTargetW = safeCanvasW * 0.42;
  const maxTargetH = safeCanvasH * 0.42;
  const fitScale = Math.min(1, maxTargetW / safeNatW, maxTargetH / safeNatH);
  const width = Math.max(MIN_OVERLAY_SIZE, Math.round(safeNatW * fitScale));
  const height = Math.max(MIN_OVERLAY_SIZE, Math.round(safeNatH * fitScale));

  const stagger = (existingCount % 5) * Math.round(Math.min(safeCanvasW, safeCanvasH) * 0.03);
  const x = clamp(Math.round(safeCanvasW / 2 + stagger), width / 2, Math.max(width / 2, safeCanvasW - width / 2));
  const y = clamp(Math.round(safeCanvasH / 2 + stagger), height / 2, Math.max(height / 2, safeCanvasH - height / 2));

  return { x, y, width, height };
}

function localToWorld(item: Pick<OverlayItem, "x" | "y" | "rotationDeg">, lx: number, ly: number): Point2D {
  const rad = (item.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: item.x + lx * cos - ly * sin,
    y: item.y + lx * sin + ly * cos
  };
}

function worldToLocal(item: Pick<OverlayItem, "x" | "y" | "rotationDeg">, pt: Point2D): Point2D {
  const dx = pt.x - item.x;
  const dy = pt.y - item.y;
  const rad = (-item.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: dx * cos - dy * sin,
    y: dx * sin + dy * cos
  };
}

export function computeOverlayMetrics(item: OverlayItem, displayScale = 1): OverlayMetrics {
  const safeScale = Math.max(0.05, displayScale);
  const hw = item.width / 2;
  const hh = item.height / 2;
  const tl = localToWorld(item, -hw, -hh);
  const tr = localToWorld(item, hw, -hh);
  const br = localToWorld(item, hw, hh);
  const bl = localToWorld(item, -hw, hh);
  const center: Point2D = { x: item.x, y: item.y };
  const topMid = localToWorld(item, 0, -hh);
  const stemPx = OVERLAY_ROTATION_STEM_PX / safeScale;
  const rotHandle = localToWorld(item, 0, -hh - stemPx);

  return {
    corners: [tl, tr, br, bl],
    tl,
    tr,
    br,
    bl,
    center,
    topMid,
    rotHandle
  };
}

export function hitTestOverlay(
  pt: Point2D,
  items: readonly OverlayItem[],
  displayScale = 1,
  selectedId: string | null = null
): OverlayHit | null {
  const safeScale = Math.max(0.05, displayScale);
  const hitR = 11 / safeScale;
  const hitRSq = hitR * hitR;
  const distSq = (a: Point2D, b: Point2D) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

  // 1. Check handles of the currently selected item first
  if (selectedId) {
    const sel = items.find(i => i.id === selectedId);
    if (sel) {
      const m = computeOverlayMetrics(sel, safeScale);
      if (distSq(pt, m.rotHandle) <= hitRSq) return { id: sel.id, handle: "rotate" };
      if (distSq(pt, m.tl) <= hitRSq) return { id: sel.id, handle: "nw" };
      if (distSq(pt, m.tr) <= hitRSq) return { id: sel.id, handle: "ne" };
      if (distSq(pt, m.bl) <= hitRSq) return { id: sel.id, handle: "sw" };
      if (distSq(pt, m.br) <= hitRSq) return { id: sel.id, handle: "se" };
    }
  }

  // 2. Hit-test bodies from top-most (last) to bottom-most (first)
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const local = worldToLocal(item, pt);
    const hw = item.width / 2 + 4 / safeScale;
    const hh = item.height / 2 + 4 / safeScale;
    if (Math.abs(local.x) <= hw && Math.abs(local.y) <= hh) {
      return { id: item.id, handle: "move" };
    }
  }

  return null;
}

export function moveOverlayItem(
  item: OverlayItem,
  dx: number,
  dy: number,
  canvasW: number,
  canvasH: number
): OverlayItem {
  const pad = Math.max(24, Math.min(item.width, item.height) * 0.25);
  return {
    ...item,
    x: clamp(item.x + dx, -item.width / 2 + pad, canvasW + item.width / 2 - pad),
    y: clamp(item.y + dy, -item.height / 2 + pad, canvasH + item.height / 2 - pad)
  };
}

export function getOverlayBounds(
  item: Pick<OverlayItem, "width" | "height">,
  canvasW: number,
  canvasH: number
): { minX: number; maxX: number; minY: number; maxY: number } {
  const safeW = Math.max(1, canvasW);
  const safeH = Math.max(1, canvasH);
  const pad = Math.max(24, Math.min(item.width, item.height) * 0.25);
  const minX = Math.round(-item.width / 2 + pad);
  const maxX = Math.round(safeW + item.width / 2 - pad);
  const minY = Math.round(-item.height / 2 + pad);
  const maxY = Math.round(safeH + item.height / 2 - pad);
  return {
    minX: Math.min(minX, maxX),
    maxX: Math.max(minX, maxX),
    minY: Math.min(minY, maxY),
    maxY: Math.max(minY, maxY)
  };
}

export function setOverlayPosition(
  item: OverlayItem,
  nextX: number,
  nextY: number,
  canvasW: number,
  canvasH: number
): OverlayItem {
  const safeX = Number.isFinite(nextX) ? nextX : item.x;
  const safeY = Number.isFinite(nextY) ? nextY : item.y;
  return moveOverlayItem(item, safeX - item.x, safeY - item.y, canvasW, canvasH);
}

export function getOverlayScalePercent(
  item: Pick<OverlayItem, "width" | "naturalWidth">
): number {
  const safeNatW = Math.max(1, item.naturalWidth);
  return Math.max(1, Math.round((item.width / safeNatW) * 100));
}

export function getOverlayScaleRange(
  item: Pick<OverlayItem, "naturalWidth" | "naturalHeight">,
  canvasW: number,
  canvasH: number
): { min: number; max: number } {
  const safeNatW = Math.max(1, item.naturalWidth);
  const safeNatH = Math.max(1, item.naturalHeight);
  const maxW = Math.max(canvasW * 2, safeNatW * 2, MIN_OVERLAY_SIZE);
  const maxH = Math.max(canvasH * 2, safeNatH * 2, MIN_OVERLAY_SIZE);
  const minScale = Math.max(MIN_OVERLAY_SIZE / safeNatW, MIN_OVERLAY_SIZE / safeNatH);
  const maxScale = Math.min(maxW / safeNatW, maxH / safeNatH);
  const min = Math.max(1, Math.ceil(minScale * 100));
  const max = Math.max(min, Math.min(400, Math.floor(maxScale * 100)));
  return { min, max };
}

/**
 * Scales an overlay to a target percentage of its natural dimensions while
 * preserving the natural aspect ratio, clamping to MIN_OVERLAY_SIZE and
 * canvas/natural upper bounds, and keeping its center within canvas bounds.
 */
export function scaleOverlayItem(
  item: OverlayItem,
  scalePercent: number,
  canvasW: number,
  canvasH: number
): OverlayItem {
  const safeNatW = Math.max(1, item.naturalWidth);
  const safeNatH = Math.max(1, item.naturalHeight);
  const aspect = Math.max(0.05, safeNatW / safeNatH);
  const maxW = Math.max(canvasW * 2, safeNatW * 2, MIN_OVERLAY_SIZE);
  const maxH = Math.max(canvasH * 2, safeNatH * 2, MIN_OVERLAY_SIZE);
  const factor = Number.isFinite(scalePercent) ? Math.max(0.01, scalePercent / 100) : 1;

  let nextW = Math.max(MIN_OVERLAY_SIZE, safeNatW * factor);
  let nextH = nextW / aspect;

  if (nextH < MIN_OVERLAY_SIZE) {
    nextH = MIN_OVERLAY_SIZE;
    nextW = nextH * aspect;
  }
  if (nextW > maxW) {
    nextW = maxW;
    nextH = nextW / aspect;
  }
  if (nextH > maxH) {
    nextH = maxH;
    nextW = nextH * aspect;
  }

  const resized: OverlayItem = {
    ...item,
    width: Math.max(MIN_OVERLAY_SIZE, Math.round(nextW)),
    height: Math.max(MIN_OVERLAY_SIZE, Math.round(nextH))
  };
  return moveOverlayItem(resized, 0, 0, canvasW, canvasH);
}

export function centerOverlayItem(
  item: OverlayItem,
  canvasW: number,
  canvasH: number
): OverlayItem {
  const safeW = Math.max(1, canvasW);
  const safeH = Math.max(1, canvasH);
  return setOverlayPosition(item, Math.round(safeW / 2), Math.round(safeH / 2), safeW, safeH);
}

export function resetOverlaySize(
  item: OverlayItem,
  canvasW: number,
  canvasH: number
): OverlayItem {
  const placement = createInitialOverlayPlacement(
    item.naturalWidth,
    item.naturalHeight,
    canvasW,
    canvasH,
    0
  );
  const resized: OverlayItem = {
    ...item,
    width: placement.width,
    height: placement.height
  };
  return moveOverlayItem(resized, 0, 0, canvasW, canvasH);
}

/**
 * Resizes an overlay from one of its four corners in rotated local space,
 * keeping the opposite corner anchored and preserving the natural aspect ratio.
 */
export function resizeOverlayItem(
  origItem: OverlayItem,
  handle: Exclude<OverlayHandle, "move" | "rotate">,
  pointer: Point2D,
  canvasW: number,
  canvasH: number
): OverlayItem {
  const aspect = Math.max(0.05, origItem.naturalWidth / Math.max(1, origItem.naturalHeight));
  const localPtr = worldToLocal(origItem, pointer);
  const hw = origItem.width / 2;
  const hh = origItem.height / 2;

  // Opposite anchor corner in origItem's local space
  const anchorLocalX = handle === "nw" || handle === "sw" ? hw : -hw;
  const anchorLocalY = handle === "nw" || handle === "ne" ? hh : -hh;

  const signX = handle === "nw" || handle === "sw" ? -1 : 1;
  const signY = handle === "nw" || handle === "ne" ? -1 : 1;

  const rawW = (localPtr.x - anchorLocalX) * signX;
  const rawH = (localPtr.y - anchorLocalY) * signY;

  const maxW = Math.max(canvasW * 2, origItem.naturalWidth * 2, MIN_OVERLAY_SIZE);
  const maxH = Math.max(canvasH * 2, origItem.naturalHeight * 2, MIN_OVERLAY_SIZE);

  // Project onto aspect-preserving diagonal
  const candidateWFromX = Math.max(MIN_OVERLAY_SIZE, rawW);
  const candidateWFromY = Math.max(MIN_OVERLAY_SIZE, rawH * aspect);
  let nextW = Math.max(candidateWFromX, candidateWFromY);
  let nextH = nextW / aspect;

  if (nextH < MIN_OVERLAY_SIZE) {
    nextH = MIN_OVERLAY_SIZE;
    nextW = nextH * aspect;
  }
  if (nextW > maxW) {
    nextW = maxW;
    nextH = nextW / aspect;
  }
  if (nextH > maxH) {
    nextH = maxH;
    nextW = nextH * aspect;
  }

  const newCenterLocalX = anchorLocalX + signX * (nextW / 2);
  const newCenterLocalY = anchorLocalY + signY * (nextH / 2);
  const newCenterWorld = localToWorld(origItem, newCenterLocalX, newCenterLocalY);

  return {
    ...origItem,
    x: newCenterWorld.x,
    y: newCenterWorld.y,
    width: Math.max(MIN_OVERLAY_SIZE, nextW),
    height: Math.max(MIN_OVERLAY_SIZE, nextH)
  };
}

export function rotateOverlayItem(
  origItem: OverlayItem,
  startPointer: Point2D,
  currentPointer: Point2D,
  snapToIncrement = false
): OverlayItem {
  const startAngle = Math.atan2(startPointer.y - origItem.y, startPointer.x - origItem.x);
  const currAngle = Math.atan2(currentPointer.y - origItem.y, currentPointer.x - origItem.x);
  const deltaDeg = ((currAngle - startAngle) * 180) / Math.PI;
  const rawDeg = origItem.rotationDeg + deltaDeg;
  const nextDeg = snapToIncrement
    ? Math.round(rawDeg / OVERLAY_ROTATION_SNAP_DEG) * OVERLAY_ROTATION_SNAP_DEG
    : rawDeg;
  return {
    ...origItem,
    rotationDeg: normalizeRotationDeg(nextDeg)
  };
}

export function reorderOverlayItem(
  items: readonly OverlayItem[],
  id: string,
  direction: "up" | "down"
): OverlayItem[] {
  const idx = items.findIndex(i => i.id === id);
  if (idx < 0) return [...items];
  // Higher index = closer to front ("up" moves toward end of array)
  const targetIdx = direction === "up" ? idx + 1 : idx - 1;
  if (targetIdx < 0 || targetIdx >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(idx, 1);
  next.splice(targetIdx, 0, moved);
  return next;
}

export function renderOverlaysToContext(
  ctx: CanvasRenderingContext2D,
  items: readonly OverlayItem[],
  getImageSource: (item: OverlayItem) => CanvasImageSource | null | undefined
): void {
  for (const item of items) {
    const src = getImageSource(item);
    if (!src) continue;
    const alpha = clamp(item.opacity, 0, 100) / 100;
    if (alpha <= 0 || item.width <= 0 || item.height <= 0) continue;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = mapBlendModeToCompositeOp(item.blendMode);
    ctx.translate(item.x, item.y);
    if (item.rotationDeg !== 0) {
      ctx.rotate((item.rotationDeg * Math.PI) / 180);
    }
    if (item.flipH || item.flipV) {
      ctx.scale(item.flipH ? -1 : 1, item.flipV ? -1 : 1);
    }
    ctx.drawImage(src, -item.width / 2, -item.height / 2, item.width, item.height);
    ctx.restore();
  }
}

export function renderTransformSelectionHandles(
  ctx: CanvasRenderingContext2D,
  geometry: TransformHandleGeometry,
  displayScale = 1,
  style?: TransformHandleStyle
): void {
  const { corners, topMid, rotHandle } = geometry;
  if (corners.length < 4) return;
  const safeScale = Math.max(0.05, displayScale);
  const invScale = 1 / safeScale;
  const strokeColor = style?.strokeColor ?? "#70dfb9";
  const fillColor = style?.fillColor ?? "#f4f4f5";

  ctx.save();
  // Bounding box outline
  ctx.strokeStyle = strokeColor;
  ctx.lineWidth = Math.max(1, 1.5 * invScale);
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  ctx.lineTo(corners[1].x, corners[1].y);
  ctx.lineTo(corners[2].x, corners[2].y);
  ctx.lineTo(corners[3].x, corners[3].y);
  ctx.closePath();
  ctx.stroke();

  // Rotation stem + circular handle
  ctx.beginPath();
  ctx.moveTo(topMid.x, topMid.y);
  ctx.lineTo(rotHandle.x, rotHandle.y);
  ctx.stroke();

  const rotRadius = 5.5 * invScale;
  ctx.beginPath();
  ctx.arc(rotHandle.x, rotHandle.y, rotRadius, 0, Math.PI * 2);
  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.lineWidth = Math.max(1.2, 2 * invScale);
  ctx.strokeStyle = strokeColor;
  ctx.stroke();

  // Four square corner resize handles
  const handleHalf = 4.5 * invScale;
  ctx.lineWidth = Math.max(1, 1.5 * invScale);
  for (const c of corners) {
    ctx.fillStyle = fillColor;
    ctx.strokeStyle = strokeColor;
    ctx.fillRect(c.x - handleHalf, c.y - handleHalf, handleHalf * 2, handleHalf * 2);
    ctx.strokeRect(c.x - handleHalf, c.y - handleHalf, handleHalf * 2, handleHalf * 2);
  }
  ctx.restore();
}

export function renderOverlaySelectionHandles(
  ctx: CanvasRenderingContext2D,
  item: OverlayItem | null | undefined,
  displayScale = 1
): void {
  if (!item) return;
  const safeScale = Math.max(0.05, displayScale);
  const metrics = computeOverlayMetrics(item, safeScale);
  renderTransformSelectionHandles(ctx, metrics, safeScale);
}

/**
 * Composites overlays onto a base canvas, returning a new HTMLCanvasElement.
 * If an async source loader is provided, each overlay bitmap is decoded and
 * released sequentially to keep peak memory bounded.
 */
export async function compositeOverlaysSequentially(
  baseCanvas: HTMLCanvasElement,
  items: readonly OverlayItem[],
  loadOverlaySource: (item: OverlayItem) => Promise<{ source: CanvasImageSource; tempCanvas?: HTMLCanvasElement | null } | null>
): Promise<HTMLCanvasElement> {
  const out = document.createElement("canvas");
  out.width = baseCanvas.width;
  out.height = baseCanvas.height;
  const ctx = out.getContext("2d");
  if (!ctx) {
    releaseCanvas(out);
    throw new Error("Could not initialize 2D context for overlay compositing.");
  }
  ctx.drawImage(baseCanvas, 0, 0);

  for (const item of items) {
    const loaded = await loadOverlaySource(item);
    if (!loaded) continue;
    try {
      renderOverlaysToContext(ctx, [item], () => loaded.source);
    } finally {
      if (loaded.tempCanvas) {
        releaseCanvas(loaded.tempCanvas);
      }
    }
  }

  return out;
}

export interface LiveEditExportMaterializeOptions {
  baseCanvas: HTMLCanvasElement;
  buildBaseLayer: () => HTMLCanvasElement | null;
  items: readonly OverlayItem[];
  loadOverlaySource: (
    item: OverlayItem
  ) => Promise<{ source: CanvasImageSource; tempCanvas?: HTMLCanvasElement | null } | null>;
  shouldCancel?: () => boolean;
}

export interface MaterializedEditExportResult {
  canvas: HTMLCanvasElement;
  owned: boolean;
}

/**
 * Materializes a full-resolution live Edit canvas by running the synchronous
 * Color & Tone / Geometry / Redact / Annotate base layer builder and then
 * sequentially compositing any staged overlays at full resolution.
 * Releases intermediate canvases and aborts cleanly if `shouldCancel` triggers.
 */
export async function materializeLiveEditExportCanvas(
  options: LiveEditExportMaterializeOptions
): Promise<MaterializedEditExportResult | null> {
  const { baseCanvas, buildBaseLayer, items, loadOverlaySource, shouldCancel } = options;
  if (shouldCancel?.()) return null;

  const baseLayer = buildBaseLayer();
  if (!baseLayer) return null;
  const baseLayerOwned = baseLayer !== baseCanvas;

  if (shouldCancel?.()) {
    if (baseLayerOwned) releaseCanvas(baseLayer);
    return null;
  }

  if (items.length === 0) {
    return { canvas: baseLayer, owned: baseLayerOwned };
  }

  try {
    const composited = await compositeOverlaysSequentially(baseLayer, items, async item => {
      if (shouldCancel?.()) return null;
      const loaded = await loadOverlaySource(item);
      if (!loaded) return null;
      if (shouldCancel?.()) {
        if (loaded.tempCanvas) releaseCanvas(loaded.tempCanvas);
        return null;
      }
      return loaded;
    });
    if (shouldCancel?.()) {
      releaseCanvas(composited);
      return null;
    }
    return { canvas: composited, owned: true };
  } finally {
    if (baseLayerOwned) {
      releaseCanvas(baseLayer);
    }
  }
}

export interface OverlayImportOutcome {
  status: "ready" | "error";
  message: string;
}

/**
 * Resolves the workspace status and user-facing summary message after importing
 * one or more foreground overlay files, ensuring partial failures recover status
 * back to "ready" while reporting skipped files.
 */
export function resolveOverlayImportOutcome(
  addedCount: number,
  failedNames: readonly string[],
  lastErrorMessage?: string | null
): OverlayImportOutcome {
  if (addedCount > 0) {
    const layerWord = addedCount === 1 ? "overlay" : "overlays";
    if (failedNames.length === 0) {
      return {
        status: "ready",
        message: `Added ${addedCount} foreground ${layerWord}. Drag handles to position, then click Apply Overlay.`
      };
    }
    if (failedNames.length === 1) {
      return {
        status: "ready",
        message: `Added ${addedCount} foreground ${layerWord}; skipped "${failedNames[0]}" (could not decode).`
      };
    }
    return {
      status: "ready",
      message: `Added ${addedCount} foreground ${layerWord}; skipped ${failedNames.length} unreadable files.`
    };
  }

  if (failedNames.length > 1) {
    return {
      status: "error",
      message: `Could not decode ${failedNames.length} overlay files.`
    };
  }
  return {
    status: "error",
    message:
      lastErrorMessage ||
      (failedNames.length === 1
        ? `Could not decode overlay "${failedNames[0]}".`
        : "Could not decode overlay image.")
  };
}

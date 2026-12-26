import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";

export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type CropHitTarget = CropHandle | "move" | "outside";
export type CropAspectPreset = "free" | "original" | "1:1" | "4:5" | "16:9" | "9:16" | "4:3" | "3:2";

export interface CropPresetOption {
  id: CropAspectPreset;
  label: string;
  ratio: number | null;
}

export const MIN_CROP_SIZE = 16;
export const MIN_HANDLE_HIT_SCREEN_PX = 12;
export const DEFAULT_HANDLE_HIT_SCREEN_PX = 14;

export const CROP_PRESETS: readonly CropPresetOption[] = [
  { id: "free", label: "Free", ratio: null },
  { id: "original", label: "Original", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 }
];

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function resolvePresetRatio(preset: CropAspectPreset, imageW: number, imageH: number): number | null {
  if (preset === "free") return null;
  if (preset === "original") return imageW / Math.max(1, imageH);
  const found = CROP_PRESETS.find(p => p.id === preset);
  return found ? found.ratio : null;
}

export function findMatchingPreset(
  ratio: number | null,
  imageW: number,
  imageH: number,
  tolerance = 0.015
): CropAspectPreset | null {
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) return "free";
  for (const preset of CROP_PRESETS) {
    if (preset.id === "free" || preset.id === "original" || preset.ratio === null) continue;
    if (Math.abs(preset.ratio - ratio) / preset.ratio <= tolerance) {
      return preset.id;
    }
  }
  const origRatio = imageW / Math.max(1, imageH);
  if (Math.abs(origRatio - ratio) / origRatio <= tolerance) {
    return "original";
  }
  return null;
}

/**
 * Computes the handle hit-test half-size (radius) in image pixel coordinates so that
 * the total interactive target width stays at least `MIN_HANDLE_HIT_SCREEN_PX` (12) screen px
 * at any rendered canvas scale.
 */
export function computeHandleHitRadius(
  renderedScale: number,
  screenHitWidth: number = DEFAULT_HANDLE_HIT_SCREEN_PX
): number {
  const safeScale = Math.max(0.01, Number.isFinite(renderedScale) ? renderedScale : 1);
  const widthPx = Math.max(MIN_HANDLE_HIT_SCREEN_PX, screenHitWidth);
  return widthPx / 2 / safeScale;
}

export function getCropHandlePositions(rect: Rect): Record<CropHandle, Point> {
  const x0 = rect.x;
  const x1 = rect.x + rect.w / 2;
  const x2 = rect.x + rect.w;
  const y0 = rect.y;
  const y1 = rect.y + rect.h / 2;
  const y2 = rect.y + rect.h;
  return {
    nw: { x: x0, y: y0 },
    n: { x: x1, y: y0 },
    ne: { x: x2, y: y0 },
    e: { x: x2, y: y1 },
    se: { x: x2, y: y2 },
    s: { x: x1, y: y2 },
    sw: { x: x0, y: y2 },
    w: { x: x0, y: y1 }
  };
}

const CORNER_HANDLES: readonly CropHandle[] = ["nw", "ne", "se", "sw"];

export function hitTestCrop(
  point: Point,
  rect: Rect | null,
  renderedScale: number,
  screenHitWidth: number = DEFAULT_HANDLE_HIT_SCREEN_PX
): CropHitTarget {
  if (!rect || rect.w <= 0 || rect.h <= 0) return "outside";

  const r = computeHandleHitRadius(renderedScale, screenHitWidth);
  const handles = getCropHandlePositions(rect);

  // 1. Prioritize corners first (choose closest if multiple overlap on small boxes)
  let bestCorner: CropHandle | null = null;
  let bestCornerDistSq = Infinity;
  for (const key of CORNER_HANDLES) {
    const h = handles[key];
    const dx = Math.abs(point.x - h.x);
    const dy = Math.abs(point.y - h.y);
    if (dx <= r && dy <= r) {
      const distSq = dx * dx + dy * dy;
      if (distSq < bestCornerDistSq) {
        bestCornerDistSq = distSq;
        bestCorner = key;
      }
    }
  }
  if (bestCorner) return bestCorner;

  // 2. Check edges (both midpoint handle and full edge line segment)
  const left = rect.x;
  const right = rect.x + rect.w;
  const top = rect.y;
  const bottom = rect.y + rect.h;

  const edgeCandidates: { target: CropHandle; dist: number }[] = [];
  if (point.x >= left - r && point.x <= right + r) {
    const dTop = Math.abs(point.y - top);
    if (dTop <= r) edgeCandidates.push({ target: "n", dist: dTop });
    const dBottom = Math.abs(point.y - bottom);
    if (dBottom <= r) edgeCandidates.push({ target: "s", dist: dBottom });
  }
  if (point.y >= top - r && point.y <= bottom + r) {
    const dLeft = Math.abs(point.x - left);
    if (dLeft <= r) edgeCandidates.push({ target: "w", dist: dLeft });
    const dRight = Math.abs(point.x - right);
    if (dRight <= r) edgeCandidates.push({ target: "e", dist: dRight });
  }
  if (edgeCandidates.length > 0) {
    edgeCandidates.sort((a, b) => a.dist - b.dist);
    return edgeCandidates[0].target;
  }

  // 3. Interior
  if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) {
    return "move";
  }

  return "outside";
}

export function cursorForCropTarget(target: CropHitTarget, dragging = false): string {
  switch (target) {
    case "nw":
    case "se":
      return "nwse-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "move":
      return dragging ? "grabbing" : "move";
    case "outside":
    default:
      return "crosshair";
  }
}

export function clampCropRect(
  rect: Rect,
  imageW: number,
  imageH: number,
  minSize: number = MIN_CROP_SIZE
): Rect {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  const effMinW = Math.min(minSize, safeW);
  const effMinH = Math.min(minSize, safeH);

  const w = Math.round(clamp(rect.w, effMinW, safeW));
  const h = Math.round(clamp(rect.h, effMinH, safeH));
  const x = Math.round(clamp(rect.x, 0, safeW - w));
  const y = Math.round(clamp(rect.y, 0, safeH - h));
  return { x, y, w, h };
}

function ratioMinDims(ratio: number, effMinW: number, effMinH: number): { minW: number; minH: number } {
  if (ratio >= 1) {
    const minH = effMinH;
    const minW = Math.max(effMinW, minH * ratio);
    return { minW, minH: minW / ratio };
  }
  const minW = effMinW;
  const minH = Math.max(effMinH, minW / ratio);
  return { minW: minH * ratio, minH };
}

export function createInitialCropRect(
  imageW: number,
  imageH: number,
  ratio: number | null,
  minSize: number = MIN_CROP_SIZE
): Rect {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) {
    return { x: 0, y: 0, w: safeW, h: safeH };
  }

  let w: number;
  let h: number;
  if (safeW / safeH > ratio) {
    h = safeH;
    w = Math.round(h * ratio);
  } else {
    w = safeW;
    h = Math.round(w / ratio);
  }

  const effMinW = Math.min(minSize, safeW);
  const effMinH = Math.min(minSize, safeH);
  w = Math.round(clamp(w, effMinW, safeW));
  h = Math.round(clamp(h, effMinH, safeH));
  const x = Math.floor((safeW - w) / 2);
  const y = Math.floor((safeH - h) / 2);
  return { x, y, w, h };
}

export function moveCropRect(
  startRect: Rect,
  dx: number,
  dy: number,
  imageW: number,
  imageH: number
): Rect {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  const w = Math.min(safeW, Math.max(1, Math.round(startRect.w)));
  const h = Math.min(safeH, Math.max(1, Math.round(startRect.h)));
  const x = Math.round(clamp(startRect.x + dx, 0, Math.max(0, safeW - w)));
  const y = Math.round(clamp(startRect.y + dy, 0, Math.max(0, safeH - h)));
  return { x, y, w, h };
}

export function nudgeCropRect(
  rect: Rect,
  dx: number,
  dy: number,
  imageW: number,
  imageH: number
): Rect {
  return moveCropRect(rect, dx, dy, imageW, imageH);
}

export function resizeCropRect(
  startRect: Rect,
  handle: CropHandle,
  point: Point,
  imageW: number,
  imageH: number,
  ratio: number | null,
  minSize: number = MIN_CROP_SIZE
): Rect {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  const effMinW = Math.min(minSize, safeW);
  const effMinH = Math.min(minSize, safeH);

  const startLeft = startRect.x;
  const startTop = startRect.y;
  const startRight = startRect.x + startRect.w;
  const startBottom = startRect.y + startRect.h;

  // Freeform resize: only move the dragged edge(s), keeping opposite edge(s) fixed.
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) {
    let left = startLeft;
    let right = startRight;
    let top = startTop;
    let bottom = startBottom;

    if (handle === "nw" || handle === "w" || handle === "sw") {
      left = Math.round(clamp(point.x, 0, right - effMinW));
    }
    if (handle === "ne" || handle === "e" || handle === "se") {
      right = Math.round(clamp(point.x, left + effMinW, safeW));
    }
    if (handle === "nw" || handle === "n" || handle === "ne") {
      top = Math.round(clamp(point.y, 0, bottom - effMinH));
    }
    if (handle === "sw" || handle === "s" || handle === "se") {
      bottom = Math.round(clamp(point.y, top + effMinH, safeH));
    }

    return {
      x: left,
      y: top,
      w: Math.max(effMinW, right - left),
      h: Math.max(effMinH, bottom - top)
    };
  }

  // Ratio-locked resize
  const { minW, minH } = ratioMinDims(ratio, effMinW, effMinH);
  const clampedPx = clamp(point.x, 0, safeW);
  const clampedPy = clamp(point.y, 0, safeH);

  // Corner handles: anchor opposite corner
  if (handle === "nw" || handle === "ne" || handle === "se" || handle === "sw") {
    const moveLeft = handle === "nw" || handle === "sw";
    const moveTop = handle === "nw" || handle === "ne";

    const anchorX = moveLeft ? startRight : startLeft;
    const anchorY = moveTop ? startBottom : startTop;

    const maxAvailW = moveLeft ? anchorX : safeW - anchorX;
    const maxAvailH = moveTop ? anchorY : safeH - anchorY;
    const boundW = Math.min(maxAvailW, maxAvailH * ratio);
    const boundH = boundW / ratio;

    const rawW = moveLeft ? Math.max(0, anchorX - clampedPx) : Math.max(0, clampedPx - anchorX);
    const rawH = moveTop ? Math.max(0, anchorY - clampedPy) : Math.max(0, clampedPy - anchorY);

    let desiredW = rawW / ratio >= rawH ? rawW : rawH * ratio;
    const lowerW = Math.min(minW, boundW);
    desiredW = clamp(desiredW, lowerW, boundW);

    let w = Math.max(1, Math.round(desiredW));
    let h = Math.max(1, Math.round(w / ratio));

    if (w > maxAvailW) {
      w = Math.floor(maxAvailW);
      h = Math.max(1, Math.round(w / ratio));
    }
    if (h > maxAvailH) {
      h = Math.floor(maxAvailH);
      w = Math.max(1, Math.round(h * ratio));
    }
    // Enforce bounds safely
    w = Math.min(w, Math.floor(boundW) || maxAvailW);
    h = Math.min(h, Math.floor(boundH) || maxAvailH);
    w = Math.max(1, Math.min(safeW, w));
    h = Math.max(1, Math.min(safeH, h));

    const x = moveLeft ? Math.round(clamp(anchorX - w, 0, safeW - w)) : Math.round(clamp(anchorX, 0, safeW - w));
    const y = moveTop ? Math.round(clamp(anchorY - h, 0, safeH - h)) : Math.round(clamp(anchorY, 0, safeH - h));
    return { x, y, w, h };
  }

  // Edge handles with locked ratio: anchor opposite edge & keep center along perpendicular axis
  if (handle === "e" || handle === "w") {
    const moveLeft = handle === "w";
    const anchorX = moveLeft ? startRight : startLeft;
    const cy = startTop + startRect.h / 2;

    const maxAvailW = Math.min(moveLeft ? anchorX : safeW - anchorX, safeH * ratio);
    const rawW = moveLeft ? Math.max(0, anchorX - clampedPx) : Math.max(0, clampedPx - anchorX);
    const desiredW = clamp(rawW, Math.min(minW, maxAvailW), maxAvailW);

    let w = Math.max(1, Math.round(desiredW));
    let h = Math.max(1, Math.round(w / ratio));
    if (h > safeH) {
      h = safeH;
      w = Math.max(1, Math.round(h * ratio));
    }
    if (w > maxAvailW) {
      w = Math.max(1, Math.floor(maxAvailW));
      h = Math.max(1, Math.min(safeH, Math.round(w / ratio)));
    }

    const x = moveLeft ? Math.round(clamp(anchorX - w, 0, safeW - w)) : Math.round(clamp(anchorX, 0, safeW - w));
    const y = Math.round(clamp(cy - h / 2, 0, Math.max(0, safeH - h)));
    return { x, y, w, h };
  }

  // handle === "n" || handle === "s"
  const moveTop = handle === "n";
  const anchorY = moveTop ? startBottom : startTop;
  const cx = startLeft + startRect.w / 2;

  const maxAvailH = Math.min(moveTop ? anchorY : safeH - anchorY, safeW / ratio);
  const rawH = moveTop ? Math.max(0, anchorY - clampedPy) : Math.max(0, clampedPy - anchorY);
  const desiredH = clamp(rawH, Math.min(minH, maxAvailH), maxAvailH);

  let h = Math.max(1, Math.round(desiredH));
  let w = Math.max(1, Math.round(h * ratio));
  if (w > safeW) {
    w = safeW;
    h = Math.max(1, Math.round(w / ratio));
  }
  if (h > maxAvailH) {
    h = Math.max(1, Math.floor(maxAvailH));
    w = Math.max(1, Math.min(safeW, Math.round(h * ratio)));
  }

  const x = Math.round(clamp(cx - w / 2, 0, Math.max(0, safeW - w)));
  const y = moveTop ? Math.round(clamp(anchorY - h, 0, safeH - h)) : Math.round(clamp(anchorY, 0, safeH - h));
  return { x, y, w, h };
}

export function createCropRectFromDrag(
  start: Point,
  current: Point,
  imageW: number,
  imageH: number,
  ratio: number | null
): Rect {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  const sx = clamp(start.x, 0, safeW);
  const sy = clamp(start.y, 0, safeH);
  const cx = clamp(current.x, 0, safeW);
  const cy = clamp(current.y, 0, safeH);

  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) {
    const x = Math.round(Math.min(sx, cx));
    const y = Math.round(Math.min(sy, cy));
    const x2 = Math.round(Math.max(sx, cx));
    const y2 = Math.round(Math.max(sy, cy));
    return { x, y, w: x2 - x, h: y2 - y };
  }

  const dirX = cx >= sx ? 1 : -1;
  const dirY = cy >= sy ? 1 : -1;
  const maxW = dirX > 0 ? safeW - sx : sx;
  const maxH = dirY > 0 ? safeH - sy : sy;
  const boundW = Math.min(maxW, maxH * ratio);

  const rawW = Math.abs(cx - sx);
  const rawH = Math.abs(cy - sy);
  const desiredW = Math.min(boundW, rawW / ratio >= rawH ? rawW : rawH * ratio);
  const w = Math.round(desiredW);
  const h = Math.round(desiredW / ratio);

  const x = dirX > 0 ? Math.round(sx) : Math.round(Math.max(0, sx - w));
  const y = dirY > 0 ? Math.round(sy) : Math.round(Math.max(0, sy - h));
  return {
    x: clamp(x, 0, Math.max(0, safeW - w)),
    y: clamp(y, 0, Math.max(0, safeH - h)),
    w: Math.min(safeW, w),
    h: Math.min(safeH, h)
  };
}

export function swapCropOrientation(
  rect: Rect,
  imageW: number,
  imageH: number,
  currentRatio: number | null,
  minSize: number = MIN_CROP_SIZE
): { rect: Rect; ratio: number | null } {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  const effMinW = Math.min(minSize, safeW);
  const effMinH = Math.min(minSize, safeH);

  const nextRatio = currentRatio !== null && currentRatio > 0 ? 1 / currentRatio : null;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;

  let targetW = rect.h;
  let targetH = rect.w;

  if (nextRatio !== null) {
    // Fit swapped dimensions within image bounds while keeping aspect ratio
    const scale = Math.min(1, safeW / Math.max(1, targetW), safeH / Math.max(1, targetH));
    targetW = Math.round(targetW * scale);
    targetH = Math.round(targetW / nextRatio);
    if (targetH > safeH) {
      targetH = safeH;
      targetW = Math.round(targetH * nextRatio);
    }
    if (targetW > safeW) {
      targetW = safeW;
      targetH = Math.round(targetW / nextRatio);
    }
  } else {
    targetW = Math.round(clamp(targetW, effMinW, safeW));
    targetH = Math.round(clamp(targetH, effMinH, safeH));
  }

  targetW = Math.round(clamp(targetW, effMinW, safeW));
  targetH = Math.round(clamp(targetH, effMinH, safeH));
  const x = Math.round(clamp(cx - targetW / 2, 0, Math.max(0, safeW - targetW)));
  const y = Math.round(clamp(cy - targetH / 2, 0, Math.max(0, safeH - targetH)));

  return {
    rect: { x, y, w: targetW, h: targetH },
    ratio: nextRatio
  };
}

export function updateCropDimension(
  rect: Rect,
  axis: "w" | "h",
  value: number,
  imageW: number,
  imageH: number,
  ratio: number | null,
  minSize: number = MIN_CROP_SIZE
): Rect {
  const safeW = Math.max(1, Math.round(imageW));
  const safeH = Math.max(1, Math.round(imageH));
  const effMinW = Math.min(minSize, safeW);
  const effMinH = Math.min(minSize, safeH);

  const requested = Math.round(value);
  if (!Number.isFinite(requested)) return rect;

  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0) {
    if (axis === "w") {
      const w = Math.round(clamp(requested, effMinW, safeW));
      const x = Math.round(clamp(rect.x, 0, safeW - w));
      return { x, y: rect.y, w, h: rect.h };
    }
    const h = Math.round(clamp(requested, effMinH, safeH));
    const y = Math.round(clamp(rect.y, 0, safeH - h));
    return { x: rect.x, y, w: rect.w, h };
  }

  const { minW, minH } = ratioMinDims(ratio, effMinW, effMinH);
  const maxW = Math.min(safeW, safeH * ratio);
  const maxH = Math.min(safeH, safeW / ratio);

  let w: number;
  let h: number;
  if (axis === "w") {
    const clampedW = clamp(requested, Math.min(minW, maxW), maxW);
    w = Math.max(1, Math.round(clampedW));
    h = Math.max(1, Math.min(safeH, Math.round(w / ratio)));
  } else {
    const clampedH = clamp(requested, Math.min(minH, maxH), maxH);
    h = Math.max(1, Math.round(clampedH));
    w = Math.max(1, Math.min(safeW, Math.round(h * ratio)));
  }

  const x = Math.round(clamp(rect.x, 0, Math.max(0, safeW - w)));
  const y = Math.round(clamp(rect.y, 0, Math.max(0, safeH - h)));
  return { x, y, w, h };
}

export type CropOverlayGuide = "thirds" | "golden" | "diagonal" | "center" | "grid" | "none";
export type ActiveCropOverlayGuide = Exclude<CropOverlayGuide, "none">;

export interface CropOverlayGuideOption {
  id: CropOverlayGuide;
  label: string;
}

export interface CropGuideSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type CropGuideStorageLike = Pick<Storage, "getItem" | "setItem">;

export const DEFAULT_CROP_OVERLAY_GUIDE: ActiveCropOverlayGuide = "thirds";
export const CROP_OVERLAY_GUIDE_STORAGE_KEY = "kroma:crop:overlay-guide:v1";

export const CROP_OVERLAY_GUIDES: readonly CropOverlayGuideOption[] = [
  { id: "thirds", label: "Rule of thirds" },
  { id: "golden", label: "Golden ratio" },
  { id: "diagonal", label: "Diagonal" },
  { id: "center", label: "Center" },
  { id: "grid", label: "Grid" },
  { id: "none", label: "Off" }
];

const CROP_OVERLAY_GUIDE_SET = new Set<CropOverlayGuide>(CROP_OVERLAY_GUIDES.map(g => g.id));
const PHI = (1 + Math.sqrt(5)) / 2;
const GOLDEN_MINOR = 1 - 1 / PHI; // ~0.381966
const GOLDEN_MAJOR = 1 / PHI; // ~0.618034
const FINE_GRID_DIVISIONS = 6;

function resolveCropGuideStorage(storage?: CropGuideStorageLike | null): CropGuideStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function sanitizeCropOverlayGuide(value: unknown): CropOverlayGuide {
  if (typeof value === "string" && CROP_OVERLAY_GUIDE_SET.has(value as CropOverlayGuide)) {
    return value as CropOverlayGuide;
  }
  return DEFAULT_CROP_OVERLAY_GUIDE;
}

export function loadCropOverlayGuide(storage?: CropGuideStorageLike | null): CropOverlayGuide {
  const store = resolveCropGuideStorage(storage);
  if (!store) return DEFAULT_CROP_OVERLAY_GUIDE;
  try {
    return sanitizeCropOverlayGuide(store.getItem(CROP_OVERLAY_GUIDE_STORAGE_KEY));
  } catch {
    return DEFAULT_CROP_OVERLAY_GUIDE;
  }
}

export function saveCropOverlayGuide(
  guide: CropOverlayGuide,
  storage?: CropGuideStorageLike | null
): void {
  const store = resolveCropGuideStorage(storage);
  if (!store) return;
  try {
    store.setItem(CROP_OVERLAY_GUIDE_STORAGE_KEY, sanitizeCropOverlayGuide(guide));
  } catch {
    // Ignore storage quota / security errors.
  }
}

export function getCropOverlayGuideLabel(guide: CropOverlayGuide): string {
  const found = CROP_OVERLAY_GUIDES.find(g => g.id === guide);
  return found ? found.label : "Rule of thirds";
}

export function cycleCropOverlayGuide(
  current: CropOverlayGuide,
  direction: 1 | -1 = 1
): CropOverlayGuide {
  const idx = CROP_OVERLAY_GUIDES.findIndex(g => g.id === current);
  const safeIdx = idx >= 0 ? idx : 0;
  const count = CROP_OVERLAY_GUIDES.length;
  const nextIdx = (safeIdx + direction + count) % count;
  return CROP_OVERLAY_GUIDES[nextIdx].id;
}

export function toggleCropOverlayGuideVisibility(
  current: CropOverlayGuide,
  lastActive: ActiveCropOverlayGuide = DEFAULT_CROP_OVERLAY_GUIDE
): { guide: CropOverlayGuide; lastActive: ActiveCropOverlayGuide } {
  const safeLast: ActiveCropOverlayGuide = lastActive || DEFAULT_CROP_OVERLAY_GUIDE;
  if (current === "none") {
    return { guide: safeLast, lastActive: safeLast };
  }
  return { guide: "none", lastActive: current };
}

export function getCropGuideSegments(rect: Rect, guide: CropOverlayGuide): CropGuideSegment[] {
  if (guide === "none" || rect.w < MIN_CROP_SIZE || rect.h < MIN_CROP_SIZE) {
    return [];
  }
  const { x, y, w, h } = rect;
  const xEnd = x + w;
  const yEnd = y + h;

  switch (guide) {
    case "thirds": {
      const x1 = x + w / 3;
      const x2 = x + (w * 2) / 3;
      const y1 = y + h / 3;
      const y2 = y + (h * 2) / 3;
      return [
        { x1, y1: y, x2: x1, y2: yEnd },
        { x1: x2, y1: y, x2, y2: yEnd },
        { x1: x, y1, x2: xEnd, y2: y1 },
        { x1: x, y1: y2, x2: xEnd, y2 }
      ];
    }
    case "golden": {
      const x1 = x + w * GOLDEN_MINOR;
      const x2 = x + w * GOLDEN_MAJOR;
      const y1 = y + h * GOLDEN_MINOR;
      const y2 = y + h * GOLDEN_MAJOR;
      return [
        { x1, y1: y, x2: x1, y2: yEnd },
        { x1: x2, y1: y, x2, y2: yEnd },
        { x1: x, y1, x2: xEnd, y2: y1 },
        { x1: x, y1: y2, x2: xEnd, y2 }
      ];
    }
    case "diagonal":
      return [
        { x1: x, y1: y, x2: xEnd, y2: yEnd },
        { x1: xEnd, y1: y, x2: x, y2: yEnd }
      ];
    case "center": {
      const cx = x + w / 2;
      const cy = y + h / 2;
      return [
        { x1: cx, y1: y, x2: cx, y2: yEnd },
        { x1: x, y1: cy, x2: xEnd, y2: cy }
      ];
    }
    case "grid": {
      const segments: CropGuideSegment[] = [];
      for (let i = 1; i < FINE_GRID_DIVISIONS; i++) {
        const gx = x + (w * i) / FINE_GRID_DIVISIONS;
        segments.push({ x1: gx, y1: y, x2: gx, y2: yEnd });
      }
      for (let j = 1; j < FINE_GRID_DIVISIONS; j++) {
        const gy = y + (h * j) / FINE_GRID_DIVISIONS;
        segments.push({ x1: x, y1: gy, x2: xEnd, y2: gy });
      }
      return segments;
    }
    default:
      return [];
  }
}

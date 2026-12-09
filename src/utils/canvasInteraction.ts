import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";

export type AspectPreset = "free" | "1:1" | "4:3" | "16:9" | "4:5" | "3:2";
export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "move";
export type OutpaintEdge = "left" | "right" | "top" | "bottom";

export interface Bounds {
  width: number;
  height: number;
}

export interface OutpaintBorders {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const MIN_CROP_SIZE = 16;

export const ASPECT_PRESETS: ReadonlyArray<{ id: AspectPreset; label: string; ratio: number | null }> = [
  { id: "free", label: "Free", ratio: null },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 }
];

export function getAspectRatio(preset: AspectPreset): number | null {
  const found = ASPECT_PRESETS.find(p => p.id === preset);
  return found ? found.ratio : null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Hit-tests crop handles in image pixel space. Corners are prioritized over edge
 * midpoints, followed by the draggable interior region.
 */
export function hitTestCropHandle(point: Point, rect: Rect, hitRadius: number): CropHandle | null {
  const x1 = rect.x;
  const y1 = rect.y;
  const x2 = rect.x + rect.w;
  const y2 = rect.y + rect.h;
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  const r2 = hitRadius * hitRadius;

  const corners: Array<{ handle: CropHandle; x: number; y: number }> = [
    { handle: "nw", x: x1, y: y1 },
    { handle: "ne", x: x2, y: y1 },
    { handle: "se", x: x2, y: y2 },
    { handle: "sw", x: x1, y: y2 }
  ];
  for (const c of corners) {
    const dx = point.x - c.x;
    const dy = point.y - c.y;
    if (dx * dx + dy * dy <= r2) return c.handle;
  }

  const edges: Array<{ handle: CropHandle; x: number; y: number }> = [
    { handle: "n", x: cx, y: y1 },
    { handle: "s", x: cx, y: y2 },
    { handle: "w", x: x1, y: cy },
    { handle: "e", x: x2, y: cy }
  ];
  for (const e of edges) {
    const dx = point.x - e.x;
    const dy = point.y - e.y;
    if (dx * dx + dy * dy <= r2) return e.handle;
  }

  if (point.x >= x1 && point.x <= x2 && point.y >= y1 && point.y <= y2) {
    return "move";
  }
  return null;
}

/**
 * Builds a crop rectangle from an initial drag gesture, clamped to image bounds
 * and optionally locked to an aspect ratio.
 */
export function createCropRectFromDrag(
  start: Point,
  current: Point,
  bounds: Bounds,
  aspectRatio: number | null
): Rect {
  const sx = clamp(start.x, 0, bounds.width);
  const sy = clamp(start.y, 0, bounds.height);
  const cx = clamp(current.x, 0, bounds.width);
  const cy = clamp(current.y, 0, bounds.height);

  if (!aspectRatio) {
    const x = Math.round(Math.min(sx, cx));
    const y = Math.round(Math.min(sy, cy));
    const w = Math.round(Math.abs(cx - sx));
    const h = Math.round(Math.abs(cy - sy));
    return { x, y, w, h };
  }

  const signX = cx >= sx ? 1 : -1;
  const signY = cy >= sy ? 1 : -1;
  const maxW = signX > 0 ? bounds.width - sx : sx;
  const maxH = signY > 0 ? bounds.height - sy : sy;

  let w = Math.abs(cx - sx);
  let h = Math.abs(cy - sy);

  if (w === 0 && h === 0) {
    return { x: Math.round(sx), y: Math.round(sy), w: 0, h: 0 };
  }

  if (w / aspectRatio >= h) {
    h = w / aspectRatio;
  } else {
    w = h * aspectRatio;
  }

  if (w > maxW) {
    w = maxW;
    h = w / aspectRatio;
  }
  if (h > maxH) {
    h = maxH;
    w = h * aspectRatio;
  }

  const x = signX > 0 ? sx : sx - w;
  const y = signY > 0 ? sy : sy - h;

  return {
    x: Math.round(clamp(x, 0, bounds.width)),
    y: Math.round(clamp(y, 0, bounds.height)),
    w: Math.round(w),
    h: Math.round(h)
  };
}

/**
 * Fits an existing crop rectangle to a target aspect ratio while preserving its
 * center as closely as possible within image bounds.
 */
export function fitCropRectToAspect(
  rect: Rect,
  aspectRatio: number,
  bounds: Bounds,
  minSize: number = MIN_CROP_SIZE
): Rect {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;

  let w = rect.w;
  let h = w / aspectRatio;
  if (h > rect.h) {
    h = rect.h;
    w = h * aspectRatio;
  }

  const minW = Math.min(bounds.width, Math.max(minSize, minSize * aspectRatio));
  const minH = Math.min(bounds.height, Math.max(minSize, minSize / aspectRatio));
  if (w < minW) {
    w = minW;
    h = w / aspectRatio;
  }
  if (h < minH) {
    h = minH;
    w = h * aspectRatio;
  }

  if (w > bounds.width) {
    w = bounds.width;
    h = w / aspectRatio;
  }
  if (h > bounds.height) {
    h = bounds.height;
    w = h * aspectRatio;
  }

  const rw = Math.max(1, Math.round(w));
  const rh = Math.max(1, Math.round(h));
  const x = Math.round(clamp(cx - rw / 2, 0, Math.max(0, bounds.width - rw)));
  const y = Math.round(clamp(cy - rh / 2, 0, Math.max(0, bounds.height - rh)));
  return { x, y, w: rw, h: rh };
}

/**
 * Resizes or moves a crop rectangle given an initial rect, dragged handle, and
 * pointer delta in image pixel space. Respects image bounds, minimum size, and
 * optional aspect ratio locking.
 */
export function resizeCropRect(
  initial: Rect,
  handle: CropHandle,
  delta: Point,
  bounds: Bounds,
  aspectRatio: number | null,
  minSize: number = MIN_CROP_SIZE
): Rect {
  const effMinW = Math.min(bounds.width, minSize);
  const effMinH = Math.min(bounds.height, minSize);

  if (handle === "move") {
    const x = Math.round(clamp(initial.x + delta.x, 0, Math.max(0, bounds.width - initial.w)));
    const y = Math.round(clamp(initial.y + delta.y, 0, Math.max(0, bounds.height - initial.h)));
    return { x, y, w: initial.w, h: initial.h };
  }

  const initLeft = initial.x;
  const initTop = initial.y;
  const initRight = initial.x + initial.w;
  const initBottom = initial.y + initial.h;

  if (!aspectRatio) {
    let left = initLeft;
    let top = initTop;
    let right = initRight;
    let bottom = initBottom;

    if (handle.includes("w")) left = clamp(initLeft + delta.x, 0, initRight - effMinW);
    if (handle.includes("e")) right = clamp(initRight + delta.x, initLeft + effMinW, bounds.width);
    if (handle.includes("n")) top = clamp(initTop + delta.y, 0, initBottom - effMinH);
    if (handle.includes("s")) bottom = clamp(initBottom + delta.y, initTop + effMinH, bounds.height);

    const x = Math.round(left);
    const y = Math.round(top);
    const w = Math.max(effMinW, Math.round(right - left));
    const h = Math.max(effMinH, Math.round(bottom - top));
    return {
      x: clamp(x, 0, Math.max(0, bounds.width - w)),
      y: clamp(y, 0, Math.max(0, bounds.height - h)),
      w: Math.min(w, bounds.width),
      h: Math.min(h, bounds.height)
    };
  }

  // Aspect-locked resize
  const minW = Math.min(bounds.width, Math.max(effMinW, effMinH * aspectRatio));
  const minH = Math.min(bounds.height, Math.max(effMinH, effMinW / aspectRatio));

  // Corner handles anchor the opposite corner
  if (handle === "nw" || handle === "ne" || handle === "se" || handle === "sw") {
    const anchorX = handle.includes("w") ? initRight : initLeft;
    const anchorY = handle.includes("n") ? initBottom : initTop;
    const signX = handle.includes("w") ? -1 : 1;
    const signY = handle.includes("n") ? -1 : 1;

    const maxW = signX > 0 ? bounds.width - anchorX : anchorX;
    const maxH = signY > 0 ? bounds.height - anchorY : anchorY;

    const candW = Math.max(minW, initial.w + signX * delta.x);
    const candH = Math.max(minH, initial.h + signY * delta.y);

    // Pick the axis with larger proportional change
    let w: number;
    let h: number;
    if (Math.abs(candW - initial.w) / Math.max(1, initial.w) >= Math.abs(candH - initial.h) / Math.max(1, initial.h)) {
      w = candW;
      h = w / aspectRatio;
    } else {
      h = candH;
      w = h * aspectRatio;
    }

    if (w < minW) {
      w = minW;
      h = w / aspectRatio;
    }
    if (h < minH) {
      h = minH;
      w = h * aspectRatio;
    }
    if (w > maxW) {
      w = maxW;
      h = w / aspectRatio;
    }
    if (h > maxH) {
      h = maxH;
      w = h * aspectRatio;
    }

    const x = signX > 0 ? anchorX : anchorX - w;
    const y = signY > 0 ? anchorY : anchorY - h;

    return {
      x: Math.round(clamp(x, 0, bounds.width)),
      y: Math.round(clamp(y, 0, bounds.height)),
      w: Math.max(1, Math.round(w)),
      h: Math.max(1, Math.round(h))
    };
  }

  // Edge handles anchor opposite edge and keep perpendicular center
  const cx = initLeft + initial.w / 2;
  const cy = initTop + initial.h / 2;

  if (handle === "e" || handle === "w") {
    const signX = handle === "e" ? 1 : -1;
    const anchorX = handle === "e" ? initLeft : initRight;
    const maxWFromEdge = handle === "e" ? bounds.width - anchorX : anchorX;
    const maxHFromCenter = Math.min(cy, bounds.height - cy) * 2;
    const maxW = Math.min(maxWFromEdge, bounds.width, Math.max(minW, bounds.height * aspectRatio));

    let w = clamp(initial.w + signX * delta.x, minW, maxW);
    let h = w / aspectRatio;
    if (h > bounds.height) {
      h = bounds.height;
      w = h * aspectRatio;
    }
    const rw = Math.max(1, Math.round(w));
    const rh = Math.max(1, Math.round(h));
    const x = handle === "e" ? anchorX : anchorX - rw;
    const y = rh <= maxHFromCenter ? cy - rh / 2 : clamp(cy - rh / 2, 0, bounds.height - rh);
    return {
      x: Math.round(clamp(x, 0, Math.max(0, bounds.width - rw))),
      y: Math.round(clamp(y, 0, Math.max(0, bounds.height - rh))),
      w: rw,
      h: rh
    };
  }

  // "n" or "s"
  const signY = handle === "s" ? 1 : -1;
  const anchorY = handle === "s" ? initTop : initBottom;
  const maxHFromEdge = handle === "s" ? bounds.height - anchorY : anchorY;
  const maxWFromCenter = Math.min(cx, bounds.width - cx) * 2;
  const maxH = Math.min(maxHFromEdge, bounds.height, Math.max(minH, bounds.width / aspectRatio));

  let h = clamp(initial.h + signY * delta.y, minH, maxH);
  let w = h * aspectRatio;
  if (w > bounds.width) {
    w = bounds.width;
    h = w / aspectRatio;
  }
  const rw = Math.max(1, Math.round(w));
  const rh = Math.max(1, Math.round(h));
  const y = handle === "s" ? anchorY : anchorY - rh;
  const x = rw <= maxWFromCenter ? cx - rw / 2 : clamp(cx - rw / 2, 0, bounds.width - rw);
  return {
    x: Math.round(clamp(x, 0, Math.max(0, bounds.width - rw))),
    y: Math.round(clamp(y, 0, Math.max(0, bounds.height - rh))),
    w: rw,
    h: rh
  };
}

/**
 * Computes a clamped Outpaint border offset in pixels when dragging one of the
 * four edge handles outward, enforcing [0, maxBorder] and MAX_SOURCE_PIXELS.
 */
export function computeOutpaintDelta(
  edge: OutpaintEdge,
  initialValue: number,
  pointerDeltaImagePx: number,
  srcWidth: number,
  srcHeight: number,
  otherBorders: OutpaintBorders,
  maxPixels: number,
  maxBorder: number = 2048
): number {
  const outwardDelta = edge === "left" || edge === "top" ? -pointerDeltaImagePx : pointerDeltaImagePx;
  const raw = Math.round(initialValue + outwardDelta);
  const clamped = clamp(raw, 0, maxBorder);

  if (edge === "left" || edge === "right") {
    const fixedH = Math.max(1, srcHeight + otherBorders.top + otherBorders.bottom);
    const otherX = edge === "left" ? otherBorders.right : otherBorders.left;
    const maxTotalW = Math.floor(maxPixels / fixedH);
    const maxAllowed = Math.max(0, maxTotalW - srcWidth - otherX);
    return Math.min(clamped, maxAllowed);
  }

  const fixedW = Math.max(1, srcWidth + otherBorders.left + otherBorders.right);
  const otherY = edge === "top" ? otherBorders.bottom : otherBorders.top;
  const maxTotalH = Math.floor(maxPixels / fixedW);
  const maxAllowed = Math.max(0, maxTotalH - srcHeight - otherY);
  return Math.min(clamped, maxAllowed);
}

/**
 * Steps brush size up or down cleanly for '[' and ']' keyboard shortcuts.
 */
export function stepBrushSize(current: number, direction: -1 | 1, min: number = 4, max: number = 160): number {
  const step = current <= 24 ? 4 : current <= 64 ? 8 : 12;
  return clamp(current + direction * step, min, max);
}

/**
 * Computes the rendered diameter of the brush preview ring for a given brush
 * size in image pixels and the canvas's rendered-to-intrinsic width ratio.
 */
export function computeBrushRingDiameter(
  brushPx: number,
  renderedCanvasWidth: number,
  intrinsicCanvasWidth: number
): number {
  if (intrinsicCanvasWidth <= 0 || renderedCanvasWidth <= 0) return 0;
  return brushPx * (renderedCanvasWidth / intrinsicCanvasWidth);
}

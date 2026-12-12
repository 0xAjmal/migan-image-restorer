import type { Point } from "../types/document";
import type { OutpaintBorders } from "./imageOps";
import {
  computeHandleHitRadius,
  cursorForCropTarget,
  DEFAULT_HANDLE_HIT_SCREEN_PX,
  getCropHandlePositions,
  type CropHandle
} from "./cropGeometry";

export type OutpaintHandle = CropHandle;
export type OutpaintHitTarget = OutpaintHandle | "move" | "outside";

export interface OutpaintAnchor {
  x: 0 | 1 | 2;
  y: 0 | 1 | 2;
}

export interface OutpaintResizeResult {
  borders: OutpaintBorders;
  clamped: boolean;
}

export interface OutpaintOverlayBox {
  frame: { leftPct: number; topPct: number; widthPct: number; heightPct: number };
  source: { leftPct: number; topPct: number; widthPct: number; heightPct: number };
}

export const ZERO_OUTPAINT_BORDERS: OutpaintBorders = {
  left: 0,
  right: 0,
  top: 0,
  bottom: 0
};

export function hasOutpaintPadding(borders: OutpaintBorders): boolean {
  return borders.left + borders.right + borders.top + borders.bottom > 0;
}

export function sanitizeOutpaintBorders(borders: OutpaintBorders): OutpaintBorders {
  return {
    left: Math.max(0, Math.round(Number.isFinite(borders.left) ? borders.left : 0)),
    right: Math.max(0, Math.round(Number.isFinite(borders.right) ? borders.right : 0)),
    top: Math.max(0, Math.round(Number.isFinite(borders.top) ? borders.top : 0)),
    bottom: Math.max(0, Math.round(Number.isFinite(borders.bottom) ? borders.bottom : 0))
  };
}

export function distributeOutpaintByAnchor(
  totalX: number,
  totalY: number,
  anchorX: 0 | 1 | 2,
  anchorY: 0 | 1 | 2
): OutpaintBorders {
  const safeX = Math.max(0, Math.round(Number.isFinite(totalX) ? totalX : 0));
  const safeY = Math.max(0, Math.round(Number.isFinite(totalY) ? totalY : 0));
  const left = anchorX === 0 ? 0 : anchorX === 2 ? safeX : Math.floor(safeX / 2);
  const right = safeX - left;
  const top = anchorY === 0 ? 0 : anchorY === 2 ? safeY : Math.floor(safeY / 2);
  const bottom = safeY - top;
  return { left, right, top, bottom };
}

/**
 * Infers the discrete 3x3 anchor cell matching the current pixel borders.
 * Returns `null` when either axis has a custom asymmetric split so the UI can
 * clear the active highlight in the 3x3 anchor grid.
 */
export function inferOutpaintAnchor(
  borders: OutpaintBorders,
  fallback: OutpaintAnchor
): OutpaintAnchor | null {
  const b = sanitizeOutpaintBorders(borders);
  const totalX = b.left + b.right;
  const totalY = b.top + b.bottom;

  let ax: 0 | 1 | 2 | null = fallback.x;
  if (totalX > 0) {
    if (b.left === 0) ax = 0;
    else if (b.right === 0) ax = 2;
    else if (b.left === Math.floor(totalX / 2)) ax = 1;
    else ax = null;
  }

  let ay: 0 | 1 | 2 | null = fallback.y;
  if (totalY > 0) {
    if (b.top === 0) ay = 0;
    else if (b.bottom === 0) ay = 2;
    else if (b.top === Math.floor(totalY / 2)) ay = 1;
    else ay = null;
  }

  if (ax === null || ay === null) return null;
  return { x: ax, y: ay };
}

/**
 * Moves the source image inside the expanded canvas by `(deltaX, deltaY)` image pixels
 * while keeping total expanded width (`left + right`) and height (`top + bottom`) unchanged.
 */
export function moveOutpaintSource(
  startBorders: OutpaintBorders,
  deltaX: number,
  deltaY: number
): OutpaintBorders {
  const start = sanitizeOutpaintBorders(startBorders);
  const totalX = start.left + start.right;
  const totalY = start.top + start.bottom;
  const left = Math.max(0, Math.min(totalX, Math.round(start.left + deltaX)));
  const top = Math.max(0, Math.min(totalY, Math.round(start.top + deltaY)));
  return {
    left,
    right: totalX - left,
    top,
    bottom: totalY - top
  };
}

/**
 * Resizes the outpaint borders from `startBorders` when dragging one of the 8 handles
 * by `(deltaX, deltaY)` image pixels. Clamps each border to >= 0 and smoothly enforces
 * `maxPixels` on total expanded area.
 */
export function resizeOutpaintBorders(
  startBorders: OutpaintBorders,
  handle: OutpaintHandle,
  deltaX: number,
  deltaY: number,
  srcW: number,
  srcH: number,
  maxPixels: number
): OutpaintResizeResult {
  const start = sanitizeOutpaintBorders(startBorders);
  const safeSrcW = Math.max(1, Math.round(srcW));
  const safeSrcH = Math.max(1, Math.round(srcH));
  const safeMaxPixels = Math.max(safeSrcW * safeSrcH, Math.floor(maxPixels));

  const moveLeft = handle === "nw" || handle === "w" || handle === "sw";
  const moveRight = handle === "ne" || handle === "e" || handle === "se";
  const moveTop = handle === "nw" || handle === "n" || handle === "ne";
  const moveBottom = handle === "sw" || handle === "s" || handle === "se";

  let left = moveLeft ? Math.max(0, Math.round(start.left - deltaX)) : start.left;
  let right = moveRight ? Math.max(0, Math.round(start.right + deltaX)) : start.right;
  let top = moveTop ? Math.max(0, Math.round(start.top - deltaY)) : start.top;
  let bottom = moveBottom ? Math.max(0, Math.round(start.bottom + deltaY)) : start.bottom;

  const totalW = safeSrcW + left + right;
  const totalH = safeSrcH + top + bottom;

  if (totalW * totalH <= safeMaxPixels) {
    return { borders: { left, right, top, bottom }, clamped: false };
  }

  const movesH = moveLeft || moveRight;
  const movesV = moveTop || moveBottom;

  if (movesH && !movesV) {
    const maxW = Math.max(safeSrcW, Math.floor(safeMaxPixels / Math.max(1, totalH)));
    if (moveLeft) {
      left = Math.max(0, maxW - safeSrcW - right);
    } else {
      right = Math.max(0, maxW - safeSrcW - left);
    }
    return { borders: { left, right, top, bottom }, clamped: true };
  }

  if (movesV && !movesH) {
    const maxH = Math.max(safeSrcH, Math.floor(safeMaxPixels / Math.max(1, totalW)));
    if (moveTop) {
      top = Math.max(0, maxH - safeSrcH - bottom);
    } else {
      bottom = Math.max(0, maxH - safeSrcH - top);
    }
    return { borders: { left, right, top, bottom }, clamped: true };
  }

  // Corner handle: scale the two active border additions proportionally so clamping feels smooth
  const fixedW = safeSrcW + (moveLeft ? right : left);
  const fixedH = safeSrcH + (moveTop ? bottom : top);
  let activeH = moveLeft ? left : right;
  let activeV = moveTop ? top : bottom;

  if (fixedW * fixedH >= safeMaxPixels) {
    activeH = 0;
    activeV = 0;
  } else if (activeH === 0) {
    activeV = Math.max(0, Math.floor(safeMaxPixels / fixedW) - fixedH);
  } else if (activeV === 0) {
    activeH = Math.max(0, Math.floor(safeMaxPixels / fixedH) - fixedW);
  } else {
    // Solve (fixedW + t * activeH) * (fixedH + t * activeV) = safeMaxPixels for t in [0, 1]
    const a = activeH * activeV;
    const b = fixedW * activeV + fixedH * activeH;
    const c = fixedW * fixedH - safeMaxPixels;
    const disc = Math.max(0, b * b - 4 * a * c);
    const t = Math.max(0, Math.min(1, (-b + Math.sqrt(disc)) / (2 * a)));
    activeH = Math.max(0, Math.floor(activeH * t));
    activeV = Math.max(0, Math.floor(activeV * t));
    while ((fixedW + activeH) * (fixedH + activeV) > safeMaxPixels && (activeH > 0 || activeV > 0)) {
      if (activeH >= activeV && activeH > 0) activeH -= 1;
      else if (activeV > 0) activeV -= 1;
    }
  }

  if (moveLeft) left = activeH;
  if (moveRight) right = activeH;
  if (moveTop) top = activeV;
  if (moveBottom) bottom = activeV;

  return { borders: { left, right, top, bottom }, clamped: true };
}

const CORNER_HANDLES: readonly OutpaintHandle[] = ["nw", "ne", "se", "sw"];

/**
 * Scale-aware hit testing for the 8-handle Outpaint frame and draggable source region.
 * Uses `computeHandleHitRadius` so handle hit targets stay at least 12 screen px wide
 * at any stage zoom level.
 */
export function hitTestOutpaint(
  point: Point,
  canvasW: number,
  canvasH: number,
  srcW: number,
  srcH: number,
  borders: OutpaintBorders,
  renderedScale: number,
  screenHitWidth: number = DEFAULT_HANDLE_HIT_SCREEN_PX
): OutpaintHitTarget {
  if (canvasW <= 0 || canvasH <= 0) return "outside";

  const frameRect = { x: 0, y: 0, w: canvasW, h: canvasH };
  const r = computeHandleHitRadius(renderedScale, screenHitWidth);
  const handles = getCropHandlePositions(frameRect);

  // 1. Prioritize corners
  let bestCorner: OutpaintHandle | null = null;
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

  // 2. Check edges
  const edgeCandidates: { target: OutpaintHandle; dist: number }[] = [];
  if (point.x >= -r && point.x <= canvasW + r) {
    const dTop = Math.abs(point.y);
    if (dTop <= r) edgeCandidates.push({ target: "n", dist: dTop });
    const dBottom = Math.abs(point.y - canvasH);
    if (dBottom <= r) edgeCandidates.push({ target: "s", dist: dBottom });
  }
  if (point.y >= -r && point.y <= canvasH + r) {
    const dLeft = Math.abs(point.x);
    if (dLeft <= r) edgeCandidates.push({ target: "w", dist: dLeft });
    const dRight = Math.abs(point.x - canvasW);
    if (dRight <= r) edgeCandidates.push({ target: "e", dist: dRight });
  }
  if (edgeCandidates.length > 0) {
    edgeCandidates.sort((a, b) => a.dist - b.dist);
    return edgeCandidates[0].target;
  }

  // 3. Source image interior (only draggable when at least one border > 0)
  const b = sanitizeOutpaintBorders(borders);
  if (
    hasOutpaintPadding(b) &&
    point.x >= b.left &&
    point.x <= b.left + srcW &&
    point.y >= b.top &&
    point.y <= b.top + srcH
  ) {
    return "move";
  }

  return "outside";
}

export function cursorForOutpaintTarget(target: OutpaintHitTarget, dragging = false): string {
  if (target === "outside") return "default";
  return cursorForCropTarget(target, dragging);
}

/**
 * Computes CSS percentage boxes for the outer framing box and the source image box
 * relative to the currently rendered working canvas (`baseBorders`).
 * During a resize drag, the source image stays anchored while the outer frame expands/shrinks.
 * During a move drag, the outer frame stays fixed while the source box slides inside it.
 */
export function computeOutpaintOverlayBox(
  baseBorders: OutpaintBorders,
  activeBorders: OutpaintBorders,
  srcW: number,
  srcH: number,
  mode: "idle" | "resize" | "move"
): OutpaintOverlayBox {
  const base = sanitizeOutpaintBorders(baseBorders);
  const active = sanitizeOutpaintBorders(activeBorders);
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const baseCanvasW = safeSrcW + base.left + base.right;
  const baseCanvasH = safeSrcH + base.top + base.bottom;

  if (mode === "move") {
    return {
      frame: { leftPct: 0, topPct: 0, widthPct: 100, heightPct: 100 },
      source: {
        leftPct: (active.left / baseCanvasW) * 100,
        topPct: (active.top / baseCanvasH) * 100,
        widthPct: (safeSrcW / baseCanvasW) * 100,
        heightPct: (safeSrcH / baseCanvasH) * 100
      }
    };
  }

  const frameLeftPx = base.left - active.left;
  const frameTopPx = base.top - active.top;
  const frameWidthPx = safeSrcW + active.left + active.right;
  const frameHeightPx = safeSrcH + active.top + active.bottom;

  return {
    frame: {
      leftPct: (frameLeftPx / baseCanvasW) * 100,
      topPct: (frameTopPx / baseCanvasH) * 100,
      widthPct: (frameWidthPx / baseCanvasW) * 100,
      heightPct: (frameHeightPx / baseCanvasH) * 100
    },
    source: {
      leftPct: (base.left / baseCanvasW) * 100,
      topPct: (base.top / baseCanvasH) * 100,
      widthPct: (safeSrcW / baseCanvasW) * 100,
      heightPct: (safeSrcH / baseCanvasH) * 100
    }
  };
}

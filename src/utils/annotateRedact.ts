/**
 * Pure, DOM-free geometry, pixel-level redaction, and 2D canvas rendering helpers
 * for the Edit workspace Annotate and Redact sections.
 */

import type { DetectedFace } from "./faceRestore";
import type { Rect } from "./maskRoi";

export interface Point2D {
  x: number;
  y: number;
}

export type AnnotationTool =
  | "arrow"
  | "rect"
  | "ellipse"
  | "line"
  | "highlighter"
  | "callout";

export interface AnnotationItem {
  id: string;
  kind: AnnotationTool;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  points?: Point2D[];
  strokeColor: string;
  fillColor: string;
  fillEnabled: boolean;
  strokeWidth: number;
  opacity: number; // 0..100
  calloutNumber?: number;
}

export type AnnotationHandle = "move" | "nw" | "ne" | "sw" | "se" | "start" | "end";

export interface AnnotationHit {
  id: string;
  handle: AnnotationHandle;
}

export type RedactTool = "box" | "ellipse" | "brush";
export type RedactStyle = "pixelate" | "blur" | "blackout";

export interface RedactionRegion {
  id: string;
  kind: RedactTool;
  rect: Rect;
  points?: Point2D[];
  brushSize?: number;
  active: boolean;
  source: "face" | "manual";
  score?: number;
  faceIndex?: number;
}

export type RedactionHandle = "toggle" | "move" | "nw" | "ne" | "sw" | "se";

export interface RedactionHit {
  id: string;
  handle: RedactionHandle;
}

export const MIN_SHAPE_SIZE = 6;
export const DEFAULT_BLACKOUT_RGB: readonly [number, number, number] = [11, 16, 22];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function snapAnglePoint(
  anchor: Point2D,
  pt: Point2D,
  maxW: number,
  maxH: number,
  stepDeg = 15
): Point2D {
  const ax = clamp(anchor.x, 0, maxW);
  const ay = clamp(anchor.y, 0, maxH);
  const dx = pt.x - ax;
  const dy = pt.y - ay;
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist) || dist <= 1e-6) {
    return { x: ax, y: ay };
  }
  const safeStep = Number.isFinite(stepDeg) && stepDeg > 0 ? stepDeg : 15;
  const stepRad = (safeStep * Math.PI) / 180;
  const snappedAngle = Math.round(Math.atan2(dy, dx) / stepRad) * stepRad;
  let cos = Math.cos(snappedAngle);
  let sin = Math.sin(snappedAngle);
  if (Math.abs(cos) < 1e-12) cos = 0;
  if (Math.abs(sin) < 1e-12) sin = 0;

  let maxDist = dist;
  if (cos > 0) {
    maxDist = Math.min(maxDist, (maxW - ax) / cos);
  } else if (cos < 0) {
    maxDist = Math.min(maxDist, -ax / cos);
  }
  if (sin > 0) {
    maxDist = Math.min(maxDist, (maxH - ay) / sin);
  } else if (sin < 0) {
    maxDist = Math.min(maxDist, -ay / sin);
  }
  maxDist = Math.max(0, maxDist);

  return {
    x: clamp(ax + cos * maxDist, 0, maxW),
    y: clamp(ay + sin * maxDist, 0, maxH)
  };
}

export function constrainSquarePoint(
  anchor: Point2D,
  pt: Point2D,
  maxW: number,
  maxH: number
): Point2D {
  const ax = clamp(anchor.x, 0, maxW);
  const ay = clamp(anchor.y, 0, maxH);
  const dx = pt.x - ax;
  const dy = pt.y - ay;
  const rawSide = Math.max(Math.abs(dx), Math.abs(dy));
  if (!Number.isFinite(rawSide) || rawSide <= 1e-6) {
    return { x: ax, y: ay };
  }
  const sx = dx < 0 ? -1 : dx > 0 ? 1 : ax < maxW ? 1 : -1;
  const sy = dy < 0 ? -1 : dy > 0 ? 1 : ay < maxH ? 1 : -1;
  const availX = sx > 0 ? maxW - ax : ax;
  const availY = sy > 0 ? maxH - ay : ay;
  const maxSide = Math.max(0, Math.min(availX, availY));
  const side = Math.min(rawSide, maxSide);
  return {
    x: clamp(ax + sx * side, 0, maxW),
    y: clamp(ay + sy * side, 0, maxH)
  };
}

export function normalizeBox(
  p1: Point2D,
  p2: Point2D,
  maxW: number,
  maxH: number,
  constrain = false
): Rect {
  if (constrain) {
    const ax = clamp(p1.x, 0, maxW);
    const ay = clamp(p1.y, 0, maxH);
    const end = constrainSquarePoint({ x: ax, y: ay }, p2, maxW, maxH);
    const x1 = Math.min(ax, end.x);
    const y1 = Math.min(ay, end.y);
    const x2 = Math.max(ax, end.x);
    const y2 = Math.max(ay, end.y);
    const rx = Math.round(x1);
    const ry = Math.round(y1);
    const rawSide = Math.max(0, Math.round(x2 - x1));
    const side = Math.min(rawSide, Math.max(0, maxW - rx), Math.max(0, maxH - ry));
    return { x: rx, y: ry, w: side, h: side };
  }
  const x1 = clamp(Math.min(p1.x, p2.x), 0, maxW);
  const y1 = clamp(Math.min(p1.y, p2.y), 0, maxH);
  const x2 = clamp(Math.max(p1.x, p2.x), 0, maxW);
  const y2 = clamp(Math.max(p1.y, p2.y), 0, maxH);
  return {
    x: Math.round(x1),
    y: Math.round(y1),
    w: Math.max(0, Math.round(x2 - x1)),
    h: Math.max(0, Math.round(y2 - y1))
  };
}

export function getAnnotationBounds(item: AnnotationItem): Rect {
  if (item.kind === "highlighter" && item.points && item.points.length > 0) {
    let minX = item.points[0].x;
    let minY = item.points[0].y;
    let maxX = item.points[0].x;
    let maxY = item.points[0].y;
    for (let i = 1; i < item.points.length; i++) {
      const pt = item.points[i];
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    const pad = Math.max(4, item.strokeWidth * 0.5);
    return {
      x: minX - pad,
      y: minY - pad,
      w: Math.max(1, maxX - minX + pad * 2),
      h: Math.max(1, maxY - minY + pad * 2)
    };
  }
  if (item.kind === "callout") {
    const r = Math.max(12, Math.hypot(item.x2 - item.x1, item.y2 - item.y1));
    return { x: item.x1 - r, y: item.y1 - r, w: r * 2, h: r * 2 };
  }
  const minX = Math.min(item.x1, item.x2);
  const minY = Math.min(item.y1, item.y2);
  const maxX = Math.max(item.x1, item.x2);
  const maxY = Math.max(item.y1, item.y2);
  return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

function pointToSegmentDistSq(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    const ex = p.x - a.x;
    const ey = p.y - a.y;
    return ex * ex + ey * ey;
  }
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq, 0, 1);
  const px = a.x + t * dx;
  const py = a.y + t * dy;
  const ex = p.x - px;
  const ey = p.y - py;
  return ex * ex + ey * ey;
}

export function hitTestAnnotation(
  pt: Point2D,
  items: readonly AnnotationItem[],
  displayScale = 1,
  selectedId: string | null = null
): AnnotationHit | null {
  const safeScale = Math.max(0.1, displayScale);
  const handleRadius = 9 / safeScale;
  const handleRadiusSq = handleRadius * handleRadius;

  // Check handles of currently selected item first
  if (selectedId) {
    const sel = items.find(i => i.id === selectedId);
    if (sel) {
      if (sel.kind === "arrow" || sel.kind === "line") {
        const dStart = (pt.x - sel.x1) ** 2 + (pt.y - sel.y1) ** 2;
        if (dStart <= handleRadiusSq) return { id: sel.id, handle: "start" };
        const dEnd = (pt.x - sel.x2) ** 2 + (pt.y - sel.y2) ** 2;
        if (dEnd <= handleRadiusSq) return { id: sel.id, handle: "end" };
      } else if (sel.kind === "rect" || sel.kind === "ellipse" || sel.kind === "callout") {
        const b = getAnnotationBounds(sel);
        const corners: Array<{ handle: AnnotationHandle; x: number; y: number }> = [
          { handle: "nw", x: b.x, y: b.y },
          { handle: "ne", x: b.x + b.w, y: b.y },
          { handle: "sw", x: b.x, y: b.y + b.h },
          { handle: "se", x: b.x + b.w, y: b.y + b.h }
        ];
        for (const c of corners) {
          if ((pt.x - c.x) ** 2 + (pt.y - c.y) ** 2 <= handleRadiusSq) {
            return { id: sel.id, handle: c.handle };
          }
        }
      }
    }
  }

  // Hit test body from topmost (last) to bottommost
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    const tol = Math.max(8 / safeScale, item.strokeWidth * 0.65 + 4 / safeScale);
    if (item.kind === "arrow" || item.kind === "line") {
      if (pointToSegmentDistSq(pt, { x: item.x1, y: item.y1 }, { x: item.x2, y: item.y2 }) <= tol * tol) {
        return { id: item.id, handle: "move" };
      }
    } else if (item.kind === "highlighter" && item.points && item.points.length > 0) {
      const pts = item.points;
      if (pts.length === 1) {
        if ((pt.x - pts[0].x) ** 2 + (pt.y - pts[0].y) ** 2 <= tol * tol) {
          return { id: item.id, handle: "move" };
        }
      } else {
        for (let k = 1; k < pts.length; k++) {
          if (pointToSegmentDistSq(pt, pts[k - 1], pts[k]) <= tol * tol) {
            return { id: item.id, handle: "move" };
          }
        }
      }
    } else if (item.kind === "callout") {
      const r = Math.max(12, Math.hypot(item.x2 - item.x1, item.y2 - item.y1));
      if ((pt.x - item.x1) ** 2 + (pt.y - item.y1) ** 2 <= (r + 4 / safeScale) ** 2) {
        return { id: item.id, handle: "move" };
      }
    } else {
      const b = getAnnotationBounds(item);
      if (
        pt.x >= b.x - tol &&
        pt.x <= b.x + b.w + tol &&
        pt.y >= b.y - tol &&
        pt.y <= b.y + b.h + tol
      ) {
        return { id: item.id, handle: "move" };
      }
    }
  }
  return null;
}

export function moveAnnotation(
  item: AnnotationItem,
  dx: number,
  dy: number,
  maxW: number,
  maxH: number
): AnnotationItem {
  const b = getAnnotationBounds(item);
  const clampedDx = clamp(dx, -b.x, maxW - (b.x + b.w));
  const clampedDy = clamp(dy, -b.y, maxH - (b.y + b.h));
  if (item.kind === "highlighter" && item.points) {
    return {
      ...item,
      x1: item.x1 + clampedDx,
      y1: item.y1 + clampedDy,
      x2: item.x2 + clampedDx,
      y2: item.y2 + clampedDy,
      points: item.points.map(p => ({ x: p.x + clampedDx, y: p.y + clampedDy }))
    };
  }
  return {
    ...item,
    x1: item.x1 + clampedDx,
    y1: item.y1 + clampedDy,
    x2: item.x2 + clampedDx,
    y2: item.y2 + clampedDy
  };
}

export function resizeAnnotation(
  item: AnnotationItem,
  handle: AnnotationHandle,
  pt: Point2D,
  maxW: number,
  maxH: number,
  constrain = false
): AnnotationItem {
  const px = clamp(pt.x, 0, maxW);
  const py = clamp(pt.y, 0, maxH);
  if (item.kind === "arrow" || item.kind === "line") {
    if (handle === "start") {
      if (constrain) {
        const snapped = snapAnglePoint({ x: item.x2, y: item.y2 }, pt, maxW, maxH);
        return { ...item, x1: snapped.x, y1: snapped.y };
      }
      return { ...item, x1: px, y1: py };
    }
    if (handle === "end") {
      if (constrain) {
        const snapped = snapAnglePoint({ x: item.x1, y: item.y1 }, pt, maxW, maxH);
        return { ...item, x2: snapped.x, y2: snapped.y };
      }
      return { ...item, x2: px, y2: py };
    }
    return item;
  }
  if (item.kind === "callout") {
    const r = Math.max(12, Math.min(Math.min(maxW, maxH) * 0.4, Math.hypot(px - item.x1, py - item.y1)));
    return { ...item, x2: item.x1 + r, y2: item.y1 };
  }
  const minX = Math.min(item.x1, item.x2);
  const minY = Math.min(item.y1, item.y2);
  const maxX = Math.max(item.x1, item.x2);
  const maxY = Math.max(item.y1, item.y2);
  let nx1 = minX;
  let ny1 = minY;
  let nx2 = maxX;
  let ny2 = maxY;
  if (constrain && (handle === "nw" || handle === "ne" || handle === "sw" || handle === "se")) {
    if (handle === "nw") {
      const maxSide = Math.max(0, Math.min(maxX, maxY));
      const minSide = Math.min(MIN_SHAPE_SIZE, maxSide);
      const side = clamp(Math.max(maxX - px, maxY - py), minSide, maxSide);
      nx1 = maxX - side;
      ny1 = maxY - side;
    } else if (handle === "ne") {
      const maxSide = Math.max(0, Math.min(maxW - minX, maxY));
      const minSide = Math.min(MIN_SHAPE_SIZE, maxSide);
      const side = clamp(Math.max(px - minX, maxY - py), minSide, maxSide);
      nx2 = minX + side;
      ny1 = maxY - side;
    } else if (handle === "sw") {
      const maxSide = Math.max(0, Math.min(maxX, maxH - minY));
      const minSide = Math.min(MIN_SHAPE_SIZE, maxSide);
      const side = clamp(Math.max(maxX - px, py - minY), minSide, maxSide);
      nx1 = maxX - side;
      ny2 = minY + side;
    } else {
      const maxSide = Math.max(0, Math.min(maxW - minX, maxH - minY));
      const minSide = Math.min(MIN_SHAPE_SIZE, maxSide);
      const side = clamp(Math.max(px - minX, py - minY), minSide, maxSide);
      nx2 = minX + side;
      ny2 = minY + side;
    }
    return { ...item, x1: nx1, y1: ny1, x2: nx2, y2: ny2 };
  }
  if (handle === "nw") {
    nx1 = Math.min(px, maxX - MIN_SHAPE_SIZE);
    ny1 = Math.min(py, maxY - MIN_SHAPE_SIZE);
  } else if (handle === "ne") {
    nx2 = Math.max(px, minX + MIN_SHAPE_SIZE);
    ny1 = Math.min(py, maxY - MIN_SHAPE_SIZE);
  } else if (handle === "sw") {
    nx1 = Math.min(px, maxX - MIN_SHAPE_SIZE);
    ny2 = Math.max(py, minY + MIN_SHAPE_SIZE);
  } else if (handle === "se") {
    nx2 = Math.max(px, minX + MIN_SHAPE_SIZE);
    ny2 = Math.max(py, minY + MIN_SHAPE_SIZE);
  }
  return { ...item, x1: nx1, y1: ny1, x2: nx2, y2: ny2 };
}

export function getToggleBadgeCenter(rect: Rect): Point2D {
  return { x: rect.x + rect.w, y: rect.y };
}

export function hitTestRedaction(
  pt: Point2D,
  regions: readonly RedactionRegion[],
  displayScale = 1,
  selectedId: string | null = null
): RedactionHit | null {
  const safeScale = Math.max(0.1, displayScale);
  const badgeRadius = 11 / safeScale;
  const badgeRadiusSq = badgeRadius * badgeRadius;
  const handleRadius = 9 / safeScale;
  const handleRadiusSq = handleRadius * handleRadius;

  // 1. Check toggle checkmark badges first (topmost first) so clicking a face badge always toggles it
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (r.kind === "brush") continue;
    const badge = getToggleBadgeCenter(r.rect);
    if ((pt.x - badge.x) ** 2 + (pt.y - badge.y) ** 2 <= badgeRadiusSq) {
      return { id: r.id, handle: "toggle" };
    }
  }

  // 2. Check resize handles on selected region (excluding NE if overlapping badge already handled above)
  if (selectedId) {
    const sel = regions.find(r => r.id === selectedId);
    if (sel && sel.kind !== "brush") {
      const b = sel.rect;
      const corners: Array<{ handle: RedactionHandle; x: number; y: number }> = [
        { handle: "nw", x: b.x, y: b.y },
        { handle: "sw", x: b.x, y: b.y + b.h },
        { handle: "se", x: b.x + b.w, y: b.y + b.h }
      ];
      for (const c of corners) {
        if ((pt.x - c.x) ** 2 + (pt.y - c.y) ** 2 <= handleRadiusSq) {
          return { id: sel.id, handle: c.handle };
        }
      }
    }
  }

  // 3. Hit test region bodies from topmost to bottommost
  for (let i = regions.length - 1; i >= 0; i--) {
    const r = regions[i];
    if (r.kind === "brush" && r.points && r.points.length > 0) {
      const rad = Math.max(8 / safeScale, (r.brushSize ?? 28) * 0.5);
      const radSq = rad * rad;
      const pts = r.points;
      if (pts.length === 1) {
        if ((pt.x - pts[0].x) ** 2 + (pt.y - pts[0].y) ** 2 <= radSq) {
          return { id: r.id, handle: "move" };
        }
      } else {
        for (let k = 1; k < pts.length; k++) {
          if (pointToSegmentDistSq(pt, pts[k - 1], pts[k]) <= radSq) {
            return { id: r.id, handle: "move" };
          }
        }
      }
    } else if (r.kind === "ellipse") {
      const cx = r.rect.x + r.rect.w / 2;
      const cy = r.rect.y + r.rect.h / 2;
      const rx = Math.max(1, r.rect.w / 2);
      const ry = Math.max(1, r.rect.h / 2);
      const nx = (pt.x - cx) / rx;
      const ny = (pt.y - cy) / ry;
      if (nx * nx + ny * ny <= 1.05) {
        return { id: r.id, handle: "move" };
      }
    } else {
      if (
        pt.x >= r.rect.x &&
        pt.x <= r.rect.x + r.rect.w &&
        pt.y >= r.rect.y &&
        pt.y <= r.rect.y + r.rect.h
      ) {
        return { id: r.id, handle: "move" };
      }
    }
  }
  return null;
}

export function moveRedaction(
  region: RedactionRegion,
  dx: number,
  dy: number,
  maxW: number,
  maxH: number
): RedactionRegion {
  const b = region.rect;
  const clampedDx = clamp(dx, -b.x, maxW - (b.x + b.w));
  const clampedDy = clamp(dy, -b.y, maxH - (b.y + b.h));
  const nextRect: Rect = {
    x: Math.round(b.x + clampedDx),
    y: Math.round(b.y + clampedDy),
    w: b.w,
    h: b.h
  };
  if (region.kind === "brush" && region.points) {
    return {
      ...region,
      rect: nextRect,
      points: region.points.map(p => ({ x: p.x + clampedDx, y: p.y + clampedDy }))
    };
  }
  return { ...region, rect: nextRect };
}

export function resizeRedaction(
  region: RedactionRegion,
  handle: RedactionHandle,
  pt: Point2D,
  maxW: number,
  maxH: number,
  constrain = false
): RedactionRegion {
  if (region.kind === "brush") return region;
  const px = clamp(pt.x, 0, maxW);
  const py = clamp(pt.y, 0, maxH);
  const b = region.rect;
  let x1 = b.x;
  let y1 = b.y;
  let x2 = b.x + b.w;
  let y2 = b.y + b.h;
  if (constrain && (handle === "nw" || handle === "ne" || handle === "sw" || handle === "se")) {
    let maxSide: number;
    let rawSide: number;
    if (handle === "nw") {
      maxSide = Math.max(0, Math.floor(Math.min(x2, y2)));
      rawSide = Math.max(x2 - px, y2 - py);
    } else if (handle === "ne") {
      maxSide = Math.max(0, Math.floor(Math.min(maxW - x1, y2)));
      rawSide = Math.max(px - x1, y2 - py);
    } else if (handle === "sw") {
      maxSide = Math.max(0, Math.floor(Math.min(x2, maxH - y1)));
      rawSide = Math.max(x2 - px, py - y1);
    } else {
      maxSide = Math.max(0, Math.floor(Math.min(maxW - x1, maxH - y1)));
      rawSide = Math.max(px - x1, py - y1);
    }
    const minSide = Math.min(MIN_SHAPE_SIZE, maxSide);
    const side = Math.round(clamp(rawSide, minSide, maxSide));
    if (handle === "nw") {
      x1 = x2 - side;
      y1 = y2 - side;
    } else if (handle === "ne") {
      x2 = x1 + side;
      y1 = y2 - side;
    } else if (handle === "sw") {
      x1 = x2 - side;
      y2 = y1 + side;
    } else {
      x2 = x1 + side;
      y2 = y1 + side;
    }
    return {
      ...region,
      rect: {
        x: Math.round(x1),
        y: Math.round(y1),
        w: side,
        h: side
      }
    };
  }
  if (handle === "nw") {
    x1 = Math.min(px, x2 - MIN_SHAPE_SIZE);
    y1 = Math.min(py, y2 - MIN_SHAPE_SIZE);
  } else if (handle === "ne") {
    x2 = Math.max(px, x1 + MIN_SHAPE_SIZE);
    y1 = Math.min(py, y2 - MIN_SHAPE_SIZE);
  } else if (handle === "sw") {
    x1 = Math.min(px, x2 - MIN_SHAPE_SIZE);
    y2 = Math.max(py, y1 + MIN_SHAPE_SIZE);
  } else if (handle === "se") {
    x2 = Math.max(px, x1 + MIN_SHAPE_SIZE);
    y2 = Math.max(py, y1 + MIN_SHAPE_SIZE);
  }
  return {
    ...region,
    rect: {
      x: Math.round(x1),
      y: Math.round(y1),
      w: Math.max(MIN_SHAPE_SIZE, Math.round(x2 - x1)),
      h: Math.max(MIN_SHAPE_SIZE, Math.round(y2 - y1))
    }
  };
}

export function computeBrushBounds(points: readonly Point2D[], brushSize: number, maxW: number, maxH: number): Rect {
  if (points.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let minX = points[0].x;
  let minY = points[0].y;
  let maxX = points[0].x;
  let maxY = points[0].y;
  for (let i = 1; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const r = Math.ceil(Math.max(2, brushSize) / 2);
  const x1 = Math.max(0, Math.floor(minX - r));
  const y1 = Math.max(0, Math.floor(minY - r));
  const x2 = Math.min(maxW, Math.ceil(maxX + r));
  const y2 = Math.min(maxH, Math.ceil(maxY + r));
  return { x: x1, y: y1, w: Math.max(1, x2 - x1), h: Math.max(1, y2 - y1) };
}

/**
 * Converts a YuNet DetectedFace into an active RedactionRegion with a modest padding margin
 * so chin, forehead, and cheeks are covered cleanly.
 */
export function faceToRedactionRegion(
  face: DetectedFace,
  index: number,
  maxW: number,
  maxH: number,
  idPrefix = "face"
): RedactionRegion {
  const rawW = Math.max(1, face.x2 - face.x1);
  const rawH = Math.max(1, face.y2 - face.y1);
  const padX = Math.round(rawW * 0.08);
  const padY = Math.round(rawH * 0.08);
  const x1 = clamp(Math.floor(face.x1 - padX), 0, maxW);
  const y1 = clamp(Math.floor(face.y1 - padY), 0, maxH);
  const x2 = clamp(Math.ceil(face.x2 + padX), 0, maxW);
  const y2 = clamp(Math.ceil(face.y2 + padY), 0, maxH);
  return {
    id: `${idPrefix}-${index + 1}`,
    kind: "box",
    rect: {
      x: x1,
      y: y1,
      w: Math.max(MIN_SHAPE_SIZE, x2 - x1),
      h: Math.max(MIN_SHAPE_SIZE, y2 - y1)
    },
    active: true,
    source: "face",
    score: face.score,
    faceIndex: index + 1
  };
}

/**
 * Builds a binary mask (0 or 255) of size `width * height` covering all active redaction regions.
 */
export function buildRedactionMask(
  width: number,
  height: number,
  regions: readonly RedactionRegion[]
): Uint8Array {
  const mask = new Uint8Array(width * height);
  for (const region of regions) {
    if (!region.active) continue;
    if (region.kind === "box") {
      const x0 = clamp(Math.floor(region.rect.x), 0, width);
      const y0 = clamp(Math.floor(region.rect.y), 0, height);
      const x1 = clamp(Math.ceil(region.rect.x + region.rect.w), 0, width);
      const y1 = clamp(Math.ceil(region.rect.y + region.rect.h), 0, height);
      for (let y = y0; y < y1; y++) {
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          mask[row + x] = 255;
        }
      }
    } else if (region.kind === "ellipse") {
      const x0 = clamp(Math.floor(region.rect.x), 0, width);
      const y0 = clamp(Math.floor(region.rect.y), 0, height);
      const x1 = clamp(Math.ceil(region.rect.x + region.rect.w), 0, width);
      const y1 = clamp(Math.ceil(region.rect.y + region.rect.h), 0, height);
      const cx = region.rect.x + region.rect.w / 2;
      const cy = region.rect.y + region.rect.h / 2;
      const invRx = region.rect.w > 0 ? 2 / region.rect.w : 0;
      const invRy = region.rect.h > 0 ? 2 / region.rect.h : 0;
      for (let y = y0; y < y1; y++) {
        const dy = (y + 0.5 - cy) * invRy;
        const dy2 = dy * dy;
        const row = y * width;
        for (let x = x0; x < x1; x++) {
          const dx = (x + 0.5 - cx) * invRx;
          if (dx * dx + dy2 <= 1) {
            mask[row + x] = 255;
          }
        }
      }
    } else if (region.kind === "brush" && region.points && region.points.length > 0) {
      const radius = Math.max(1, (region.brushSize ?? 28) / 2);
      const rSq = radius * radius;
      const pts = region.points;
      const stampDisk = (cx: number, cy: number) => {
        const x0 = clamp(Math.floor(cx - radius), 0, width);
        const y0 = clamp(Math.floor(cy - radius), 0, height);
        const x1 = clamp(Math.ceil(cx + radius), 0, width);
        const y1 = clamp(Math.ceil(cy + radius), 0, height);
        for (let y = y0; y < y1; y++) {
          const dy = y + 0.5 - cy;
          const dy2 = dy * dy;
          const row = y * width;
          for (let x = x0; x < x1; x++) {
            const dx = x + 0.5 - cx;
            if (dx * dx + dy2 <= rSq) {
              mask[row + x] = 255;
            }
          }
        }
      };
      stampDisk(pts[0].x, pts[0].y);
      const step = Math.max(1, radius * 0.45);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1];
        const b = pts[i];
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const steps = Math.max(1, Math.ceil(dist / step));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          stampDisk(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
        }
      }
    }
  }
  return mask;
}

export function computeRedactionRegionBounds(
  regions: readonly RedactionRegion[],
  width: number,
  height: number
): Rect[] {
  if (width <= 0 || height <= 0) return [];
  const bounds: Rect[] = [];
  for (const region of regions) {
    if (!region.active) continue;
    if (region.kind === "box" || region.kind === "ellipse") {
      const x0 = clamp(Math.floor(region.rect.x), 0, width);
      const y0 = clamp(Math.floor(region.rect.y), 0, height);
      const x1 = clamp(Math.ceil(region.rect.x + region.rect.w), 0, width);
      const y1 = clamp(Math.ceil(region.rect.y + region.rect.h), 0, height);
      if (x1 > x0 && y1 > y0) {
        bounds.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
    } else if (region.kind === "brush" && region.points && region.points.length > 0) {
      const raw = computeBrushBounds(region.points, region.brushSize ?? 28, width, height);
      const x0 = clamp(Math.floor(raw.x), 0, width);
      const y0 = clamp(Math.floor(raw.y), 0, height);
      const x1 = clamp(Math.ceil(raw.x + raw.w), 0, width);
      const y1 = clamp(Math.ceil(raw.y + raw.h), 0, height);
      if (x1 > x0 && y1 > y0) {
        bounds.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      }
    }
  }
  return bounds;
}

export function mergeRedactionBounds(
  rects: readonly Rect[],
  width: number,
  height: number,
  pad = 0
): Rect[] {
  if (width <= 0 || height <= 0 || rects.length === 0) return [];
  const safePad = Math.max(0, Math.round(pad));
  const merged: Rect[] = [];
  for (const r of rects) {
    const x0 = clamp(Math.floor(r.x), 0, width);
    const y0 = clamp(Math.floor(r.y), 0, height);
    const x1 = clamp(Math.ceil(r.x + r.w), 0, width);
    const y1 = clamp(Math.ceil(r.y + r.h), 0, height);
    if (x1 > x0 && y1 > y0) {
      merged.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
    }
  }

  let changed = true;
  while (changed && merged.length > 1) {
    changed = false;
    for (let i = 0; i < merged.length; i++) {
      const a = merged[i];
      for (let j = i + 1; j < merged.length; j++) {
        const b = merged[j];
        if (
          a.x - safePad < b.x + b.w + safePad &&
          b.x - safePad < a.x + a.w + safePad &&
          a.y - safePad < b.y + b.h + safePad &&
          b.y - safePad < a.y + a.h + safePad
        ) {
          const nx0 = Math.min(a.x, b.x);
          const ny0 = Math.min(a.y, b.y);
          const nx1 = Math.max(a.x + a.w, b.x + b.w);
          const ny1 = Math.max(a.y + a.h, b.y + b.h);
          merged[i] = { x: nx0, y: ny0, w: nx1 - nx0, h: ny1 - ny0 };
          merged.splice(j, 1);
          changed = true;
          break;
        }
      }
      if (changed) break;
    }
  }
  return merged;
}

export function scaleRedactionRegionsForProxy(
  regions: readonly RedactionRegion[],
  scaleX: number,
  scaleY: number,
  proxyWidth: number,
  proxyHeight: number
): RedactionRegion[] {
  const sx = Number.isFinite(scaleX) && scaleX > 0 ? scaleX : 1;
  const sy = Number.isFinite(scaleY) && scaleY > 0 ? scaleY : 1;
  const avgScale = (sx + sy) * 0.5;
  return regions.map(region => {
    if (region.kind === "brush" && region.points && region.points.length > 0) {
      const scaledPoints = region.points.map(p => ({ x: p.x * sx, y: p.y * sy }));
      const scaledBrushSize = Math.max(2, (region.brushSize ?? 28) * avgScale);
      return {
        ...region,
        rect: computeBrushBounds(scaledPoints, scaledBrushSize, proxyWidth, proxyHeight),
        points: scaledPoints,
        brushSize: scaledBrushSize
      };
    }
    const x = clamp(region.rect.x * sx, 0, proxyWidth);
    const y = clamp(region.rect.y * sy, 0, proxyHeight);
    const rawW = region.rect.w > 0 ? Math.max(1, region.rect.w * sx) : 0;
    const rawH = region.rect.h > 0 ? Math.max(1, region.rect.h * sy) : 0;
    const w = Math.min(Math.max(0, proxyWidth - x), rawW);
    const h = Math.min(Math.max(0, proxyHeight - y), rawH);
    const scaled: RedactionRegion = {
      ...region,
      rect: { x, y, w, h }
    };
    if (region.points) {
      scaled.points = region.points.map(p => ({ x: p.x * sx, y: p.y * sy }));
    }
    if (region.brushSize !== undefined) {
      scaled.brushSize = Math.max(2, region.brushSize * avgScale);
    }
    return scaled;
  });
}

export function scaleRedactStrengthForProxy(
  style: RedactStyle,
  strength: number,
  scale: number
): number {
  const safeScale = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1;
  if (style === "blackout") return strength;
  if (style === "blur") return Math.max(1, Math.round(strength * safeScale));
  return Math.max(2, Math.round(strength * safeScale));
}

function getMaskTightBounds(mask: Uint8Array, width: number, height: number): Rect | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

/**
 * True block-averaged pixelation: averages all pixels inside each `blockSize × blockSize` cell
 * and overwrites strictly those pixels where `regionMask[i] > 0`.
 * Unmasked pixels are copied bit-for-bit from `srcRgba`.
 */
export function applyBlockAveragedPixelateRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  blockSize: number,
  regionMask: Uint8Array,
  regionBounds?: readonly Rect[]
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(srcRgba);
  const block = Math.max(2, Math.round(blockSize));
  let clusters: Rect[];
  if (regionBounds !== undefined) {
    const snapped: Rect[] = [];
    for (const r of regionBounds) {
      const x0 = clamp(Math.floor(r.x), 0, width);
      const y0 = clamp(Math.floor(r.y), 0, height);
      const x1 = clamp(Math.ceil(r.x + r.w), 0, width);
      const y1 = clamp(Math.ceil(r.y + r.h), 0, height);
      if (x1 <= x0 || y1 <= y0) continue;
      const bx0 = Math.floor(x0 / block) * block;
      const by0 = Math.floor(y0 / block) * block;
      const bx1 = Math.min(width, Math.ceil(x1 / block) * block);
      const by1 = Math.min(height, Math.ceil(y1 / block) * block);
      snapped.push({ x: bx0, y: by0, w: bx1 - bx0, h: by1 - by0 });
    }
    clusters = mergeRedactionBounds(snapped, width, height, 0);
  } else {
    const bounds = getMaskTightBounds(regionMask, width, height);
    clusters = bounds ? [bounds] : [];
  }
  if (clusters.length === 0) return out;

  for (const bounds of clusters) {
    const startBx = Math.floor(bounds.x / block) * block;
    const startBy = Math.floor(bounds.y / block) * block;
    const endBx = bounds.x + bounds.w;
    const endBy = bounds.y + bounds.h;

    for (let by = startBy; by < endBy; by += block) {
      const yEnd = Math.min(height, by + block);
      for (let bx = startBx; bx < endBx; bx += block) {
        const xEnd = Math.min(width, bx + block);
        let hasMasked = false;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        let count = 0;

        for (let y = by; y < yEnd; y++) {
          const row = y * width;
          for (let x = bx; x < xEnd; x++) {
            const pIdx = row + x;
            if (regionMask[pIdx] > 0) hasMasked = true;
            const idx = pIdx * 4;
            sumR += srcRgba[idx];
            sumG += srcRgba[idx + 1];
            sumB += srcRgba[idx + 2];
            sumA += srcRgba[idx + 3];
            count++;
          }
        }

        if (!hasMasked || count === 0) continue;

        const avgR = Math.round(sumR / count);
        const avgG = Math.round(sumG / count);
        const avgB = Math.round(sumB / count);
        const avgA = Math.round(sumA / count);

        for (let y = by; y < yEnd; y++) {
          const row = y * width;
          for (let x = bx; x < xEnd; x++) {
            const pIdx = row + x;
            if (regionMask[pIdx] === 0) continue;
            const idx = pIdx * 4;
            out[idx] = avgR;
            out[idx + 1] = avgG;
            out[idx + 2] = avgB;
            out[idx + 3] = avgA;
          }
        }
      }
    }
  }
  return out;
}

/**
 * Region-clipped 3-pass separable box blur (Gaussian approximation) that runs only on each
 * disjoint cluster ROI bounding the active mask and composites strictly inside `regionMask[i] > 0`.
 * Pixels outside `regionMask` remain bit-for-bit identical to `srcRgba`.
 */
export function applyRegionClippedBlurRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  regionMask: Uint8Array,
  regionBounds?: readonly Rect[]
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(srcRgba);
  const r = Math.max(1, Math.round(radius));
  // Expand ROI by blur radius so interior pixels blur naturally against surrounding context
  const pad = r * 2;
  let clusters: Rect[];
  if (regionBounds !== undefined) {
    clusters = mergeRedactionBounds(regionBounds, width, height, pad);
  } else {
    const bounds = getMaskTightBounds(regionMask, width, height);
    clusters = bounds ? [bounds] : [];
  }
  if (clusters.length === 0) return out;

  // 3-pass separable box blur with radius `passR` approximates Gaussian sigma ≈ radius * 0.6
  const passR = Math.max(1, Math.round(r * 0.65));
  const win = passR * 2 + 1;
  const invWin = 1 / win;

  for (const bounds of clusters) {
    const rx0 = Math.max(0, bounds.x - pad);
    const ry0 = Math.max(0, bounds.y - pad);
    const rx1 = Math.min(width, bounds.x + bounds.w + pad);
    const ry1 = Math.min(height, bounds.y + bounds.h + pad);
    const rw = rx1 - rx0;
    const rh = ry1 - ry0;
    if (rw <= 0 || rh <= 0) continue;

    const cur = new Float32Array(rw * rh * 4);
    const tmp = new Float32Array(rw * rh * 4);

    for (let y = 0; y < rh; y++) {
      const srcRow = (ry0 + y) * width + rx0;
      const dstRow = y * rw;
      for (let x = 0; x < rw; x++) {
        const si = (srcRow + x) * 4;
        const di = (dstRow + x) * 4;
        cur[di] = srcRgba[si];
        cur[di + 1] = srcRgba[si + 1];
        cur[di + 2] = srcRgba[si + 2];
        cur[di + 3] = srcRgba[si + 3];
      }
    }

    for (let pass = 0; pass < 3; pass++) {
      // Horizontal pass: cur -> tmp
      for (let y = 0; y < rh; y++) {
        const rowOff = y * rw;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        for (let k = -passR; k <= passR; k++) {
          const sx = clamp(k, 0, rw - 1);
          const si = (rowOff + sx) * 4;
          sumR += cur[si];
          sumG += cur[si + 1];
          sumB += cur[si + 2];
          sumA += cur[si + 3];
        }
        for (let x = 0; x < rw; x++) {
          const di = (rowOff + x) * 4;
          tmp[di] = sumR * invWin;
          tmp[di + 1] = sumG * invWin;
          tmp[di + 2] = sumB * invWin;
          tmp[di + 3] = sumA * invWin;

          const addX = clamp(x + passR + 1, 0, rw - 1);
          const remX = clamp(x - passR, 0, rw - 1);
          const addI = (rowOff + addX) * 4;
          const remI = (rowOff + remX) * 4;
          sumR += cur[addI] - cur[remI];
          sumG += cur[addI + 1] - cur[remI + 1];
          sumB += cur[addI + 2] - cur[remI + 2];
          sumA += cur[addI + 3] - cur[remI + 3];
        }
      }

      // Vertical pass: tmp -> cur
      for (let x = 0; x < rw; x++) {
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumA = 0;
        for (let k = -passR; k <= passR; k++) {
          const sy = clamp(k, 0, rh - 1);
          const si = (sy * rw + x) * 4;
          sumR += tmp[si];
          sumG += tmp[si + 1];
          sumB += tmp[si + 2];
          sumA += tmp[si + 3];
        }
        for (let y = 0; y < rh; y++) {
          const di = (y * rw + x) * 4;
          cur[di] = sumR * invWin;
          cur[di + 1] = sumG * invWin;
          cur[di + 2] = sumB * invWin;
          cur[di + 3] = sumA * invWin;

          const addY = clamp(y + passR + 1, 0, rh - 1);
          const remY = clamp(y - passR, 0, rh - 1);
          const addI = (addY * rw + x) * 4;
          const remI = (remY * rw + x) * 4;
          sumR += tmp[addI] - tmp[remI];
          sumG += tmp[addI + 1] - tmp[remI + 1];
          sumB += tmp[addI + 2] - tmp[remI + 2];
          sumA += tmp[addI + 3] - tmp[remI + 3];
        }
      }
    }

    // Composite strictly inside active mask
    for (let y = bounds.y; y < bounds.y + bounds.h; y++) {
      const row = y * width;
      const roiRow = (y - ry0) * rw;
      for (let x = bounds.x; x < bounds.x + bounds.w; x++) {
        const pIdx = row + x;
        if (regionMask[pIdx] === 0) continue;
        const outIdx = pIdx * 4;
        const roiIdx = (roiRow + (x - rx0)) * 4;
        out[outIdx] = clamp(Math.round(cur[roiIdx]), 0, 255);
        out[outIdx + 1] = clamp(Math.round(cur[roiIdx + 1]), 0, 255);
        out[outIdx + 2] = clamp(Math.round(cur[roiIdx + 2]), 0, 255);
        out[outIdx + 3] = srcRgba[outIdx + 3];
      }
    }
  }

  return out;
}

/**
 * Permanently overwrites masked pixels with a solid opaque color.
 */
export function applyBlackoutRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  regionMask: Uint8Array,
  fillRgb: readonly [number, number, number] = DEFAULT_BLACKOUT_RGB,
  regionBounds?: readonly Rect[]
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(srcRgba);
  const [fr, fg, fb] = fillRgb;
  if (regionBounds !== undefined) {
    const clusters = mergeRedactionBounds(regionBounds, width, height, 0);
    for (const bounds of clusters) {
      for (let y = bounds.y; y < bounds.y + bounds.h; y++) {
        const row = y * width;
        for (let x = bounds.x; x < bounds.x + bounds.w; x++) {
          const pIdx = row + x;
          if (regionMask[pIdx] === 0) continue;
          const idx = pIdx * 4;
          out[idx] = fr;
          out[idx + 1] = fg;
          out[idx + 2] = fb;
          out[idx + 3] = 255;
        }
      }
    }
    return out;
  }
  const total = width * height;
  for (let i = 0; i < total; i++) {
    if (regionMask[i] === 0) continue;
    const idx = i * 4;
    out[idx] = fr;
    out[idx + 1] = fg;
    out[idx + 2] = fb;
    out[idx + 3] = 255;
  }
  return out;
}

/**
 * Applies all active redaction regions onto an RGBA buffer using the requested style & strength.
 */
export function applyRedactionsToRgba(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  regions: readonly RedactionRegion[],
  style: RedactStyle,
  strength: number
): Uint8ClampedArray<ArrayBuffer> {
  const regionBounds = computeRedactionRegionBounds(regions, width, height);
  if (regionBounds.length === 0) {
    return new Uint8ClampedArray(srcRgba);
  }
  const mask = buildRedactionMask(width, height, regions);
  if (style === "blackout") {
    return applyBlackoutRgba(srcRgba, width, height, mask, DEFAULT_BLACKOUT_RGB, regionBounds);
  }
  if (style === "blur") {
    return applyRegionClippedBlurRgba(srcRgba, width, height, strength, mask, regionBounds);
  }
  return applyBlockAveragedPixelateRgba(srcRgba, width, height, strength, mask, regionBounds);
}

/**
 * Draws a single annotation item onto a 2D canvas context.
 */
export function drawAnnotationItem(ctx: CanvasRenderingContext2D, item: AnnotationItem): void {
  ctx.save();
  const baseAlpha = clamp(item.opacity / 100, 0.05, 1);
  ctx.globalAlpha = item.kind === "highlighter" ? Math.min(baseAlpha, 0.42) : baseAlpha;
  ctx.strokeStyle = item.strokeColor;
  ctx.fillStyle = item.fillColor;
  ctx.lineWidth = Math.max(1, item.strokeWidth);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (item.kind === "line") {
    ctx.beginPath();
    ctx.moveTo(item.x1, item.y1);
    ctx.lineTo(item.x2, item.y2);
    ctx.stroke();
  } else if (item.kind === "arrow") {
    const dx = item.x2 - item.x1;
    const dy = item.y2 - item.y1;
    const len = Math.hypot(dx, dy);
    const angle = Math.atan2(dy, dx);
    const headLen = Math.min(len * 0.45, Math.max(12, item.strokeWidth * 3.4));
    const headAngle = Math.PI / 6;
    const shaftEndX = item.x2 - Math.cos(angle) * (headLen * 0.65);
    const shaftEndY = item.y2 - Math.sin(angle) * (headLen * 0.65);

    ctx.beginPath();
    ctx.moveTo(item.x1, item.y1);
    ctx.lineTo(len > headLen ? shaftEndX : item.x2, len > headLen ? shaftEndY : item.y2);
    ctx.stroke();

    if (len >= 4) {
      ctx.fillStyle = item.strokeColor;
      ctx.beginPath();
      ctx.moveTo(item.x2, item.y2);
      ctx.lineTo(
        item.x2 - headLen * Math.cos(angle - headAngle),
        item.y2 - headLen * Math.sin(angle - headAngle)
      );
      ctx.lineTo(
        item.x2 - headLen * Math.cos(angle + headAngle),
        item.y2 - headLen * Math.sin(angle + headAngle)
      );
      ctx.closePath();
      ctx.fill();
    }
  } else if (item.kind === "rect") {
    const x = Math.min(item.x1, item.x2);
    const y = Math.min(item.y1, item.y2);
    const w = Math.abs(item.x2 - item.x1);
    const h = Math.abs(item.y2 - item.y1);
    if (item.fillEnabled) {
      ctx.fillRect(x, y, w, h);
    }
    ctx.strokeRect(x, y, w, h);
  } else if (item.kind === "ellipse") {
    const cx = (item.x1 + item.x2) / 2;
    const cy = (item.y1 + item.y2) / 2;
    const rx = Math.max(1, Math.abs(item.x2 - item.x1) / 2);
    const ry = Math.max(1, Math.abs(item.y2 - item.y1) / 2);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    if (item.fillEnabled) {
      ctx.fill();
    }
    ctx.stroke();
  } else if (item.kind === "highlighter" && item.points && item.points.length > 0) {
    ctx.lineWidth = Math.max(8, item.strokeWidth * 3);
    ctx.beginPath();
    ctx.moveTo(item.points[0].x, item.points[0].y);
    if (item.points.length === 1) {
      ctx.lineTo(item.points[0].x + 0.1, item.points[0].y);
    } else {
      for (let i = 1; i < item.points.length; i++) {
        ctx.lineTo(item.points[i].x, item.points[i].y);
      }
    }
    ctx.stroke();
  } else if (item.kind === "callout") {
    const r = Math.max(12, Math.hypot(item.x2 - item.x1, item.y2 - item.y1));
    ctx.beginPath();
    ctx.arc(item.x1, item.y1, r, 0, Math.PI * 2);
    ctx.fillStyle = item.fillEnabled ? item.fillColor : item.strokeColor;
    ctx.fill();
    ctx.lineWidth = Math.max(2, item.strokeWidth * 0.6);
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();

    const numStr = String(item.calloutNumber ?? 1);
    ctx.fillStyle = "#0a1914";
    ctx.font = `700 ${Math.round(r * 1.05)}px "DM Sans", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(numStr, item.x1, item.y1 + 1);
  }

  ctx.restore();
}

/**
 * Renders staged annotations onto a canvas context; when `selectedId` is provided,
 * draws selection outline and resize handles scaled to `displayScale`.
 */
export function renderAnnotationsToContext(
  ctx: CanvasRenderingContext2D,
  items: readonly AnnotationItem[],
  selectedId: string | null = null,
  displayScale = 1
): void {
  for (const item of items) {
    drawAnnotationItem(ctx, item);
  }
  if (!selectedId) return;
  const sel = items.find(i => i.id === selectedId);
  if (!sel) return;

  const inv = 1 / Math.max(0.1, displayScale);
  ctx.save();
  ctx.strokeStyle = "#70dfb9";
  ctx.lineWidth = 1.5 * inv;
  ctx.setLineDash([5 * inv, 4 * inv]);

  const drawHandle = (hx: number, hy: number) => {
    const s = 5 * inv;
    ctx.fillStyle = "#0b0f15";
    ctx.strokeStyle = "#70dfb9";
    ctx.lineWidth = 1.5 * inv;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(hx, hy, s, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  };

  if (sel.kind === "arrow" || sel.kind === "line") {
    drawHandle(sel.x1, sel.y1);
    drawHandle(sel.x2, sel.y2);
  } else {
    const b = getAnnotationBounds(sel);
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    if (sel.kind !== "highlighter") {
      drawHandle(b.x, b.y);
      drawHandle(b.x + b.w, b.y);
      drawHandle(b.x, b.y + b.h);
      drawHandle(b.x + b.w, b.y + b.h);
    }
  }
  ctx.restore();
}

/**
 * Renders interactive redaction overlays (dashed mint borders for active regions,
 * muted borders for excluded regions, top-right toggle checkmark badges, and resize handles).
 */
export function renderRedactionOverlay(
  ctx: CanvasRenderingContext2D,
  regions: readonly RedactionRegion[],
  selectedId: string | null,
  displayScale = 1
): void {
  const inv = 1 / Math.max(0.1, displayScale);
  const dash = [6 * inv, 4 * inv];

  for (const region of regions) {
    const isSel = region.id === selectedId;
    ctx.save();
    ctx.lineWidth = (isSel ? 2 : 1.5) * inv;
    ctx.setLineDash(dash);
    ctx.strokeStyle = region.active ? "#70dfb9" : "rgba(154, 168, 185, 0.75)";
    ctx.fillStyle = region.active ? "rgba(112, 223, 185, 0.08)" : "rgba(15, 22, 31, 0.14)";

    if (region.kind === "box") {
      ctx.fillRect(region.rect.x, region.rect.y, region.rect.w, region.rect.h);
      ctx.strokeRect(region.rect.x, region.rect.y, region.rect.w, region.rect.h);
    } else if (region.kind === "ellipse") {
      const cx = region.rect.x + region.rect.w / 2;
      const cy = region.rect.y + region.rect.h / 2;
      const rx = Math.max(1, region.rect.w / 2);
      const ry = Math.max(1, region.rect.h / 2);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (region.kind === "brush" && region.points && region.points.length > 0) {
      ctx.setLineDash([]);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = Math.max(2, region.brushSize ?? 28);
      ctx.strokeStyle = region.active ? "rgba(112, 223, 185, 0.25)" : "rgba(154, 168, 185, 0.18)";
      ctx.beginPath();
      ctx.moveTo(region.points[0].x, region.points[0].y);
      if (region.points.length === 1) {
        ctx.lineTo(region.points[0].x + 0.1, region.points[0].y);
      } else {
        for (let i = 1; i < region.points.length; i++) {
          ctx.lineTo(region.points[i].x, region.points[i].y);
        }
      }
      ctx.stroke();
    }

    // Draw top-right toggle checkmark badge for box & ellipse regions
    if (region.kind !== "brush") {
      const badge = getToggleBadgeCenter(region.rect);
      const size = 16 * inv;
      const half = size / 2;
      const r = 4 * inv;
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.roundRect(badge.x - half, badge.y - half, size, size, r);
      if (region.active) {
        ctx.fillStyle = "#70dfb9";
        ctx.fill();
        ctx.strokeStyle = "#0a1914";
        ctx.lineWidth = 1.8 * inv;
        ctx.beginPath();
        ctx.moveTo(badge.x - size * 0.24, badge.y + size * 0.02);
        ctx.lineTo(badge.x - size * 0.05, badge.y + size * 0.22);
        ctx.lineTo(badge.x + size * 0.26, badge.y - size * 0.2);
        ctx.stroke();
      } else {
        ctx.fillStyle = "#151d27";
        ctx.fill();
        ctx.strokeStyle = "#72849c";
        ctx.lineWidth = 1.2 * inv;
        ctx.stroke();
      }

      // Draw resize handles on NW, SW, SE when selected
      if (isSel) {
        const corners = [
          { x: region.rect.x, y: region.rect.y },
          { x: region.rect.x, y: region.rect.y + region.rect.h },
          { x: region.rect.x + region.rect.w, y: region.rect.y + region.rect.h }
        ];
        const hr = 4.5 * inv;
        for (const c of corners) {
          ctx.beginPath();
          ctx.arc(c.x, c.y, hr, 0, Math.PI * 2);
          ctx.fillStyle = "#0b0f15";
          ctx.fill();
          ctx.strokeStyle = "#70dfb9";
          ctx.lineWidth = 1.5 * inv;
          ctx.stroke();
        }
      }
    }

    ctx.restore();
  }
}

export interface LiveAnnotateRedactOptions {
  redactRegions: readonly RedactionRegion[];
  redactStyle: RedactStyle;
  redactStrength: number;
  annotateItems: readonly AnnotationItem[];
}

/**
 * Composites active redaction regions (pixel-level) and annotation items (vector overlay)
 * onto a canvas copy of `source`. Returns `source` directly if neither is active.
 */
export function compositeAnnotateAndRedactOnCanvas(
  source: HTMLCanvasElement,
  options: LiveAnnotateRedactOptions
): HTMLCanvasElement {
  const { redactRegions, redactStyle, redactStrength, annotateItems } = options;
  const activeRedactions = redactRegions.filter(r => r.active);
  const hasRedactions = activeRedactions.length > 0;
  const hasAnnotations = annotateItems.length > 0;
  if ((!hasRedactions && !hasAnnotations) || source.width <= 0 || source.height <= 0) {
    return source;
  }

  const out = document.createElement("canvas");
  out.width = source.width;
  out.height = source.height;
  const ctx = out.getContext("2d");
  if (!ctx) return source;

  if (hasRedactions) {
    const sctx = source.getContext("2d", { willReadFrequently: true });
    if (sctx) {
      const srcData = sctx.getImageData(0, 0, source.width, source.height);
      const redacted = applyRedactionsToRgba(
        srcData.data,
        source.width,
        source.height,
        activeRedactions,
        redactStyle,
        redactStrength
      );
      ctx.putImageData(new ImageData(redacted, source.width, source.height), 0, 0);
    } else {
      ctx.drawImage(source, 0, 0);
    }
  } else {
    ctx.drawImage(source, 0, 0);
  }

  if (hasAnnotations) {
    renderAnnotationsToContext(ctx, annotateItems, null, 1);
  }

  return out;
}


import { MAX_MASK_COMMANDS, type MaskCommand, type Point } from "../types/document";
import type { Rect } from "./maskRoi";
import {
  applyFeatherToCanvas,
  applyLinearGradientToCanvas,
  applyMaskPatchToCanvas,
  applyMorphToCanvas,
  applyRadialGradientToCanvas,
  computeMaskBoundsFromRgba,
  mergeBounds
} from "./maskSelection";

export const MAX_STROKE_SEGMENT_STEPS = 4_096;
export const MAX_STROKE_TOTAL_STEPS = 16_384;

export function clampRect(r: Rect, maxW: number, maxH: number): Rect | null {
  if (
    !Number.isFinite(r.x) ||
    !Number.isFinite(r.y) ||
    !Number.isFinite(r.w) ||
    !Number.isFinite(r.h) ||
    !Number.isFinite(maxW) ||
    !Number.isFinite(maxH)
  ) {
    return null;
  }
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const x2 = Math.min(maxW, Math.ceil(r.x + r.w));
  const y2 = Math.min(maxH, Math.ceil(r.y + r.h));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

export function drawDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  eraser: boolean,
  hardnessPct: number,
  opacityPct: number
) {
  const val = eraser ? 255 : 0;
  const alpha = Math.max(0, Math.min(100, opacityPct)) / 100;
  if (hardnessPct >= 98) {
    ctx.fillStyle = `rgba(${val},${val},${val},${alpha})`;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const innerR = radius * (hardnessPct / 100);
  const grad = ctx.createRadialGradient(x, y, innerR, x, y, radius);
  grad.addColorStop(0, `rgba(${val},${val},${val},${alpha})`);
  grad.addColorStop(1, `rgba(${val},${val},${val},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

export function drawStrokePath(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  brush: number,
  eraser: boolean,
  hardness: number,
  opacity: number,
  skipStartDab = false
) {
  if (
    !Array.isArray(points) ||
    points.length === 0 ||
    !Number.isFinite(brush) ||
    brush <= 0 ||
    !Number.isFinite(hardness) ||
    !Number.isFinite(opacity)
  ) {
    return;
  }
  const validPoints = points.filter(
    p => p != null && Number.isFinite(p.x) && Number.isFinite(p.y)
  );
  if (validPoints.length === 0) return;
  if (skipStartDab && validPoints.length < 2) return;

  const safeHardness = Math.max(0, Math.min(100, hardness));
  const safeOpacity = Math.max(0, Math.min(100, opacity));
  const radius = brush / 2;
  if (safeHardness >= 98 && safeOpacity >= 99) {
    const color = eraser ? "white" : "black";
    if (validPoints.length === 1) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(validPoints[0].x, validPoints[0].y, radius, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = brush;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(validPoints[0].x, validPoints[0].y);
      for (let i = 1; i < validPoints.length; i++) ctx.lineTo(validPoints[i].x, validPoints[i].y);
      ctx.stroke();
    }
    return;
  }

  const step = Math.max(1, radius * 0.35);
  if (!skipStartDab) {
    drawDab(ctx, validPoints[0].x, validPoints[0].y, radius, eraser, safeHardness, safeOpacity);
  }
  let totalSteps = 0;
  for (let i = 1; i < validPoints.length; i++) {
    const remaining = MAX_STROKE_TOTAL_STEPS - totalSteps;
    if (remaining <= 0) break;
    const a = validPoints[i - 1];
    const b = validPoints[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    if (!Number.isFinite(dist)) continue;
    const rawSteps = Math.max(1, Math.ceil(dist / step));
    const steps = Math.min(rawSteps, MAX_STROKE_SEGMENT_STEPS, remaining);
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      drawDab(
        ctx,
        a.x + (b.x - a.x) * t,
        a.y + (b.y - a.y) * t,
        radius,
        eraser,
        safeHardness,
        safeOpacity
      );
    }
    totalSteps += steps;
  }
}

export interface DrawCommandResult {
  dirtyRect?: Rect | null;
  nextBounds?: Rect | null;
}

export function drawCommand(
  ctx: CanvasRenderingContext2D,
  cmd: MaskCommand,
  w: number,
  h: number,
  knownBounds?: Rect | null
): DrawCommandResult {
  if (cmd.kind === "clear") {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, w, h);
    return { dirtyRect: w > 0 && h > 0 ? { x: 0, y: 0, w, h } : null, nextBounds: null };
  } else if (cmd.kind === "selectAll") {
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, w, h);
    const full = w > 0 && h > 0 ? { x: 0, y: 0, w, h } : null;
    return { dirtyRect: full, nextBounds: full };
  } else if (cmd.kind === "invert") {
    const img = ctx.getImageData(0, 0, w, h);
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const i = (row + x) * 4;
        const v = 255 - img.data[i];
        img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
        img.data[i + 3] = 255;
        if (v < 250) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    const nextBounds =
      maxX >= minX && maxY >= minY
        ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
        : null;
    return { dirtyRect: w > 0 && h > 0 ? { x: 0, y: 0, w, h } : null, nextBounds };
  } else if (cmd.kind === "box") {
    ctx.fillStyle = "black";
    ctx.fillRect(cmd.rect.x, cmd.rect.y, cmd.rect.w, cmd.rect.h);
    return { dirtyRect: clampRect(cmd.rect, w, h) };
  } else if (cmd.kind === "lasso" && cmd.points.length >= 3) {
    ctx.fillStyle = "black";
    ctx.beginPath();
    ctx.moveTo(cmd.points[0].x, cmd.points[0].y);
    let minX = cmd.points[0].x;
    let minY = cmd.points[0].y;
    let maxX = cmd.points[0].x;
    let maxY = cmd.points[0].y;
    for (let i = 1; i < cmd.points.length; i++) {
      ctx.lineTo(cmd.points[i].x, cmd.points[i].y);
      if (cmd.points[i].x < minX) minX = cmd.points[i].x;
      if (cmd.points[i].x > maxX) maxX = cmd.points[i].x;
      if (cmd.points[i].y < minY) minY = cmd.points[i].y;
      if (cmd.points[i].y > maxY) maxY = cmd.points[i].y;
    }
    ctx.closePath();
    ctx.fill();
    return {
      dirtyRect: clampRect(
        { x: Math.floor(minX), y: Math.floor(minY), w: Math.ceil(maxX - minX) + 1, h: Math.ceil(maxY - minY) + 1 },
        w,
        h
      )
    };
  } else if (cmd.kind === "stroke") {
    drawStrokePath(ctx, cmd.points, cmd.brush, cmd.eraser, cmd.hardness, cmd.opacity);
    if (cmd.points.length === 0) return { dirtyRect: null };
    let minX = cmd.points[0].x;
    let minY = cmd.points[0].y;
    let maxX = cmd.points[0].x;
    let maxY = cmd.points[0].y;
    for (let i = 1; i < cmd.points.length; i++) {
      if (cmd.points[i].x < minX) minX = cmd.points[i].x;
      if (cmd.points[i].x > maxX) maxX = cmd.points[i].x;
      if (cmd.points[i].y < minY) minY = cmd.points[i].y;
      if (cmd.points[i].y > maxY) maxY = cmd.points[i].y;
    }
    const pad = Math.ceil(cmd.brush / 2) + 2;
    return {
      dirtyRect: clampRect(
        { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 },
        w,
        h
      )
    };
  } else if (cmd.kind === "patch") {
    const applied = applyMaskPatchToCanvas(ctx, w, h, { rect: cmd.rect, data: cmd.data }, cmd.mode);
    return { dirtyRect: applied };
  } else if (cmd.kind === "morph") {
    const { dirtyRect, nextBounds } = applyMorphToCanvas(ctx, w, h, cmd.op, cmd.radius, knownBounds);
    return { dirtyRect, nextBounds };
  } else if (cmd.kind === "linearGradient") {
    const { dirtyRect, nextBounds } = applyLinearGradientToCanvas(
      ctx,
      w,
      h,
      cmd.start,
      cmd.end,
      cmd.feather ?? 0,
      cmd.inverted ?? false
    );
    return { dirtyRect, nextBounds };
  } else if (cmd.kind === "radialGradient") {
    const { dirtyRect, nextBounds } = applyRadialGradientToCanvas(
      ctx,
      w,
      h,
      cmd.center,
      cmd.radius,
      cmd.feather,
      cmd.inverted ?? false,
      {
        radiusX: cmd.radiusX ?? cmd.radius,
        radiusY: cmd.radiusY ?? cmd.radius,
        rotationDeg: cmd.rotationDeg ?? 0
      }
    );
    return { dirtyRect, nextBounds };
  } else if (cmd.kind === "feather") {
    const { dirtyRect, nextBounds } = applyFeatherToCanvas(ctx, w, h, cmd.radius, knownBounds);
    return { dirtyRect, nextBounds };
  } else if (cmd.kind === "replaceMask") {
    if (w <= 0 || h <= 0) return { dirtyRect: null, nextBounds: null };
    const img =
      typeof ctx.createImageData === "function"
        ? ctx.createImageData(w, h)
        : ctx.getImageData(0, 0, w, h);
    const out = img.data;
    out.fill(255);
    const srcW = Math.max(0, Math.floor(cmd.width));
    const srcH = Math.max(0, Math.floor(cmd.height));
    const copyW = Math.min(w, srcW);
    const copyH = Math.min(h, srcH);
    const src = cmd.data;
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < copyH; y++) {
      const srcRow = y * srcW;
      const dstRow = y * w;
      for (let x = 0; x < copyW; x++) {
        const idx = srcRow + x;
        if (idx >= src.length) break;
        const v = src[idx];
        const off = (dstRow + x) * 4;
        out[off] = v;
        out[off + 1] = v;
        out[off + 2] = v;
        out[off + 3] = 255;
        if (v < 250) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    const nextBounds: Rect | null =
      maxX >= minX && maxY >= minY
        ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
        : null;
    return { dirtyRect: { x: 0, y: 0, w, h }, nextBounds };
  }
  return {};
}

/**
 * Scans a mask canvas for tight selected bounds (R < 250).
 * - If `searchRect === undefined`, scans the full canvas.
 * - If `searchRect === null`, returns `null` without reading any pixels.
 * - If `searchRect` is a Rect, reads and scans only `clampRect(searchRect, w, h)`.
 */
export function scanMaskBoundsFromCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  searchRect?: Rect | null
): Rect | null {
  if (w <= 0 || h <= 0) return null;
  const region =
    searchRect === undefined
      ? { x: 0, y: 0, w, h }
      : searchRect
        ? clampRect(searchRect, w, h)
        : null;
  if (!region) return null;

  const data = ctx.getImageData(region.x, region.y, region.w, region.h).data;
  const local = computeMaskBoundsFromRgba(data, region.w, region.h);
  return local
    ? { x: region.x + local.x, y: region.y + local.y, w: local.w, h: local.h }
    : null;
}

export interface TrackedBoundsState {
  /** Current known superset or exact bounding box (meaningful only when `known` is true). */
  bounds: Rect | null;
  /** Whether `bounds` is known to bound all selected pixels on the canvas. */
  known: boolean;
  /** Whether a destructive or conservative step requires a bounded scan at the end of replay. */
  needsRescan: boolean;
}

/**
 * Executes a single MaskCommand on `ctx` while maintaining tracked bounds state.
 */
export function stepMaskCommand(
  ctx: CanvasRenderingContext2D,
  cmd: MaskCommand,
  w: number,
  h: number,
  state: TrackedBoundsState
): TrackedBoundsState {
  if (cmd.kind === "clear") {
    drawCommand(ctx, cmd, w, h);
    return { bounds: null, known: true, needsRescan: false };
  }

  if (cmd.kind === "selectAll") {
    const res = drawCommand(ctx, cmd, w, h);
    return { bounds: res.nextBounds ?? null, known: true, needsRescan: false };
  }

  if (cmd.kind === "invert") {
    const res = drawCommand(ctx, cmd, w, h);
    return {
      bounds: res.nextBounds ?? null,
      known: true,
      needsRescan: false
    };
  }

  if (cmd.kind === "morph") {
    if (state.known && state.bounds === null) {
      return { bounds: null, known: true, needsRescan: false };
    }
    const res = drawCommand(ctx, cmd, w, h, state.known ? state.bounds : undefined);
    return { bounds: res.nextBounds ?? null, known: true, needsRescan: false };
  }

  if (cmd.kind === "feather") {
    if (state.known && state.bounds === null) {
      return { bounds: null, known: true, needsRescan: false };
    }
    const res = drawCommand(ctx, cmd, w, h, state.known ? state.bounds : undefined);
    return { bounds: res.nextBounds ?? null, known: true, needsRescan: false };
  }

  if (cmd.kind === "linearGradient" || cmd.kind === "radialGradient" || cmd.kind === "replaceMask") {
    const res = drawCommand(ctx, cmd, w, h);
    return { bounds: res.nextBounds ?? null, known: true, needsRescan: false };
  }

  const res = drawCommand(ctx, cmd, w, h);
  const dirty = res.dirtyRect ?? null;

  if (cmd.kind === "box") {
    if (!state.known) return state;
    return {
      bounds: dirty ? mergeBounds(state.bounds, dirty) : state.bounds,
      known: true,
      needsRescan: state.needsRescan
    };
  }

  if (cmd.kind === "lasso") {
    if (!state.known) return state;
    return {
      bounds: dirty ? mergeBounds(state.bounds, dirty) : state.bounds,
      known: true,
      needsRescan: state.needsRescan || dirty !== null
    };
  }

  if (cmd.kind === "stroke") {
    if (!state.known) return state;
    if (cmd.eraser) {
      return {
        bounds: state.bounds,
        known: true,
        needsRescan: state.needsRescan || state.bounds !== null
      };
    }
    return {
      bounds: dirty ? mergeBounds(state.bounds, dirty) : state.bounds,
      known: true,
      needsRescan: state.needsRescan || dirty !== null
    };
  }

  if (cmd.kind === "patch") {
    if (!state.known) return state;
    if (cmd.mode === "subtract") {
      return {
        bounds: state.bounds,
        known: true,
        needsRescan: state.needsRescan || state.bounds !== null
      };
    }
    return {
      bounds: dirty ? mergeBounds(state.bounds, dirty) : state.bounds,
      known: true,
      needsRescan: state.needsRescan
    };
  }

  return state;
}

export interface ReplayMaskOptions {
  checkpointMask?: HTMLCanvasElement | null;
  /**
   * Known bounds of `checkpointMask`:
   * - `Rect`: tight/superset bounds of the checkpoint mask
   * - `null`: checkpoint mask is known empty (or absent)
   * - `undefined`: checkpoint mask exists but bounds are unknown (forces fallback)
   */
  checkpointBounds?: Rect | null;
}

/**
 * Replays a sequence of MaskCommands onto `ctx`, passing tracked `knownBounds` into
 * `morph` commands and bounding any final rescan to the active region instead of the full canvas.
 */
export function replayMaskCommands(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  commands: readonly MaskCommand[],
  options: ReplayMaskOptions = {}
): Rect | null {
  const { checkpointMask, checkpointBounds } = options;
  let state: TrackedBoundsState;

  if (checkpointMask && checkpointMask.width === w && checkpointMask.height === h) {
    ctx.drawImage(checkpointMask, 0, 0);
    if (checkpointBounds !== undefined) {
      state = { bounds: checkpointBounds, known: true, needsRescan: false };
    } else {
      state = { bounds: null, known: false, needsRescan: true };
    }
  } else {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, w, h);
    state = { bounds: null, known: true, needsRescan: false };
  }

  const cappedCommands =
    commands.length > MAX_MASK_COMMANDS ? commands.slice(0, MAX_MASK_COMMANDS) : commands;

  for (const cmd of cappedCommands) {
    state = stepMaskCommand(ctx, cmd, w, h, state);
  }

  if (!state.known) {
    return scanMaskBoundsFromCanvas(ctx, w, h);
  }
  if (state.needsRescan) {
    return scanMaskBoundsFromCanvas(ctx, w, h, state.bounds);
  }
  return state.bounds;
}

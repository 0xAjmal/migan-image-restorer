import type { Point } from "../types/document";
import { computeHandleHitRadius, DEFAULT_HANDLE_HIT_SCREEN_PX } from "./cropGeometry";

export type WarpMode = "liquify" | "mesh";
export type LiquifyBrush = "push" | "bloat" | "pucker" | "reconstruct";
export type WarpGridSize = 3 | 4 | 5;
export type WarpMeshPreset = "none" | "arch" | "bulge";

export interface LiquifyField {
  width: number;
  height: number;
  /** Interleaved inverse displacements [dx0, dy0, dx1, dy1, ...] in normalized [0..1] image coords. */
  data: Float32Array;
}

export interface WarpMeshSpec {
  gridSize: WarpGridSize;
  /** Row-major (gridSize + 1) x (gridSize + 1) control points in normalized [0..1] image coords. */
  points: Point[];
}

export interface LiquifyBrushStampParams {
  brush: LiquifyBrush;
  /** Brush center in normalized [0..1] image coords. */
  centerX: number;
  centerY: number;
  /** Movement delta in normalized [0..1] image coords (used by Push). */
  deltaX: number;
  deltaY: number;
  /** Brush radius in normalized image coordinates (relative to min(imageW, imageH)). */
  radiusPx: number;
  imageWidth: number;
  imageHeight: number;
  /** 1..100 */
  strength: number;
  /** 1..100 (controls falloff curve: lower = softer edge, higher = fuller core). */
  density: number;
}

export interface WarpFieldOptions {
  mesh?: WarpMeshSpec | null;
  liquify?: LiquifyField | null;
}

export const DEFAULT_LIQUIFY_FIELD_MAX_EDGE = 192;
const MESH_INVERSE_FIELD_MAX_EDGE = 96;
const MAX_LIQUIFY_DISPLACEMENT = 0.65;
const EPS = 1e-6;

/**
 * Creates a flat identity control grid of (gridSize + 1) x (gridSize + 1) normalized points.
 */
export function createDefaultMeshPoints(gridSize: WarpGridSize): Point[] {
  const n = gridSize + 1;
  const points: Point[] = new Array(n * n);
  for (let row = 0; row < n; row++) {
    const v = row / gridSize;
    for (let col = 0; col < n; col++) {
      const u = col / gridSize;
      points[row * n + col] = { x: u, y: v };
    }
  }
  return points;
}

/**
 * Generates curved mesh preset control points ("none", "arch", or "bulge").
 */
export function createPresetMeshPoints(gridSize: WarpGridSize, preset: WarpMeshPreset): Point[] {
  const points = createDefaultMeshPoints(gridSize);
  if (preset === "none") return points;

  const n = gridSize + 1;
  if (preset === "arch") {
    for (let row = 0; row < n; row++) {
      const v = row / gridSize;
      // Smooth upward arch across X, strongest near vertical middle and gentler at top/bottom
      const vWeight = 0.55 + 0.45 * Math.sin(Math.PI * v);
      for (let col = 0; col < n; col++) {
        const u = col / gridSize;
        const arch = Math.sin(Math.PI * u);
        const idx = row * n + col;
        points[idx] = {
          x: u,
          y: v - 0.085 * arch * vWeight
        };
      }
    }
    return points;
  }

  // "bulge": smooth radial outward expansion strongest in the interior
  for (let row = 0; row < n; row++) {
    const v = row / gridSize;
    for (let col = 0; col < n; col++) {
      const u = col / gridSize;
      const dx = u - 0.5;
      const dy = v - 0.5;
      const dist = Math.hypot(dx, dy);
      // Keep corners anchored; bulge interior & mid-edges smoothly
      const edgeFade = Math.sin(Math.PI * u) * Math.sin(Math.PI * v);
      if (dist > EPS && edgeFade > EPS) {
        const factor = 0.14 * edgeFade;
        const idx = row * n + col;
        points[idx] = {
          x: u + dx * factor / Math.max(0.25, dist),
          y: v + dy * factor / Math.max(0.25, dist)
        };
      }
    }
  }
  return points;
}

/**
 * Returns true if any mesh control point deviates from its identity rest position.
 */
export function isMeshModified(
  points: readonly Point[] | null | undefined,
  gridSize: WarpGridSize,
  tolerance = 1e-4
): boolean {
  if (!points) return false;
  const n = gridSize + 1;
  if (points.length !== n * n) return false;
  for (let row = 0; row < n; row++) {
    const v0 = row / gridSize;
    for (let col = 0; col < n; col++) {
      const u0 = col / gridSize;
      const pt = points[row * n + col];
      if (Math.abs(pt.x - u0) > tolerance || Math.abs(pt.y - v0) > tolerance) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 1D Catmull-Rom cubic basis evaluation for 4 evenly spaced samples p0, p1, p2, p3 at t in [0, 1].
 */
function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

/**
 * Evaluates a separable 2D bicubic Catmull-Rom surface through the (gridSize + 1)^2 control points
 * at normalized parameter (u, v) in [0, 1]^2. Passes exactly through every control point.
 */
export function evaluateBicubicMesh(
  points: readonly Point[],
  gridSize: WarpGridSize,
  u: number,
  v: number
): Point {
  const n = gridSize + 1;
  const cu = Math.max(0, Math.min(1, u)) * gridSize;
  const cv = Math.max(0, Math.min(1, v)) * gridSize;

  const col1 = Math.min(gridSize - 1, Math.floor(cu));
  const row1 = Math.min(gridSize - 1, Math.floor(cv));
  const tu = cu - col1;
  const tv = cv - row1;

  const c0 = Math.max(0, col1 - 1);
  const c1 = col1;
  const c2 = Math.min(n - 1, col1 + 1);
  const c3 = Math.min(n - 1, col1 + 2);

  const r0 = Math.max(0, row1 - 1);
  const r1 = row1;
  const r2 = Math.min(n - 1, row1 + 1);
  const r3 = Math.min(n - 1, row1 + 2);

  const rowX0 = catmullRom1D(
    points[r0 * n + c0].x,
    points[r0 * n + c1].x,
    points[r0 * n + c2].x,
    points[r0 * n + c3].x,
    tu
  );
  const rowX1 = catmullRom1D(
    points[r1 * n + c0].x,
    points[r1 * n + c1].x,
    points[r1 * n + c2].x,
    points[r1 * n + c3].x,
    tu
  );
  const rowX2 = catmullRom1D(
    points[r2 * n + c0].x,
    points[r2 * n + c1].x,
    points[r2 * n + c2].x,
    points[r2 * n + c3].x,
    tu
  );
  const rowX3 = catmullRom1D(
    points[r3 * n + c0].x,
    points[r3 * n + c1].x,
    points[r3 * n + c2].x,
    points[r3 * n + c3].x,
    tu
  );

  const rowY0 = catmullRom1D(
    points[r0 * n + c0].y,
    points[r0 * n + c1].y,
    points[r0 * n + c2].y,
    points[r0 * n + c3].y,
    tu
  );
  const rowY1 = catmullRom1D(
    points[r1 * n + c0].y,
    points[r1 * n + c1].y,
    points[r1 * n + c2].y,
    points[r1 * n + c3].y,
    tu
  );
  const rowY2 = catmullRom1D(
    points[r2 * n + c0].y,
    points[r2 * n + c1].y,
    points[r2 * n + c2].y,
    points[r2 * n + c3].y,
    tu
  );
  const rowY3 = catmullRom1D(
    points[r3 * n + c0].y,
    points[r3 * n + c1].y,
    points[r3 * n + c2].y,
    points[r3 * n + c3].y,
    tu
  );

  return {
    x: catmullRom1D(rowX0, rowX1, rowX2, rowX3, tv),
    y: catmullRom1D(rowY0, rowY1, rowY2, rowY3, tv)
  };
}

/**
 * Resamples an existing control grid onto a new grid resolution (e.g. 3x3 -> 4x4 -> 5x5)
 * while preserving the smooth curved deformation.
 */
export function resampleMeshPoints(
  points: readonly Point[],
  oldGridSize: WarpGridSize,
  newGridSize: WarpGridSize
): Point[] {
  if (oldGridSize === newGridSize) {
    return points.map(p => ({ x: p.x, y: p.y }));
  }
  const n = newGridSize + 1;
  const next: Point[] = new Array(n * n);
  for (let row = 0; row < n; row++) {
    const v = row / newGridSize;
    for (let col = 0; col < n; col++) {
      const u = col / newGridSize;
      next[row * n + col] = evaluateBicubicMesh(points, oldGridSize, u, v);
    }
  }
  return next;
}

/**
 * Samples a smooth curved polyline along a given grid row or column for overlay visualization.
 */
export function sampleMeshCurvePath(
  points: readonly Point[],
  gridSize: WarpGridSize,
  axis: "row" | "col",
  lineIndex: number,
  segments = 28
): Point[] {
  const clampedLine = Math.max(0, Math.min(gridSize, lineIndex));
  const fixedParam = clampedLine / gridSize;
  const out: Point[] = new Array(segments + 1);
  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    out[i] =
      axis === "row"
        ? evaluateBicubicMesh(points, gridSize, t, fixedParam)
        : evaluateBicubicMesh(points, gridSize, fixedParam, t);
  }
  return out;
}

/**
 * Hit-tests mesh warp control points in canvas pixel coordinates.
 * Returns the flat index into `points` or -1 if none hit.
 */
export function hitTestMeshHandle(
  point: Point,
  meshPoints: readonly Point[] | null | undefined,
  canvasWidth: number,
  canvasHeight: number,
  renderedScale: number,
  hitScreenPx = DEFAULT_HANDLE_HIT_SCREEN_PX
): number {
  if (!meshPoints || meshPoints.length === 0) return -1;
  const radius = computeHandleHitRadius(renderedScale, hitScreenPx);
  const maxDistSq = radius * radius;
  let bestIdx = -1;
  let bestDistSq = maxDistSq;

  for (let i = 0; i < meshPoints.length; i++) {
    const hx = meshPoints[i].x * canvasWidth;
    const hy = meshPoints[i].y * canvasHeight;
    const dx = point.x - hx;
    const dy = point.y - hy;
    const d2 = dx * dx + dy * dy;
    if (d2 <= bestDistSq) {
      bestDistSq = d2;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Computes a compact inverse-mapping displacement field for a bicubic mesh warp using
 * damped Newton-Raphson inversion of `evaluateBicubicMesh(s, t) = (u, v)`.
 * The returned Float32Array stores `[su - u, sv - v]` per lattice sample.
 */
export function buildMeshInverseField(
  points: readonly Point[],
  gridSize: WarpGridSize,
  aspectWidth: number,
  aspectHeight: number,
  maxEdge = MESH_INVERSE_FIELD_MAX_EDGE
): LiquifyField {
  const safeW = Math.max(1, aspectWidth);
  const safeH = Math.max(1, aspectHeight);
  const scale = Math.min(1, maxEdge / Math.max(safeW, safeH));
  const fw = Math.max(8, Math.round(safeW * scale));
  const fh = Math.max(8, Math.round(safeH * scale));
  const data = new Float32Array(fw * fh * 2);
  const h = 1e-3;

  for (let y = 0; y < fh; y++) {
    const v = fh > 1 ? y / (fh - 1) : 0.5;
    for (let x = 0; x < fw; x++) {
      const u = fw > 1 ? x / (fw - 1) : 0.5;

      // Initial guess: linear shift from forward offset at (u, v)
      const fwd0 = evaluateBicubicMesh(points, gridSize, u, v);
      let s = u - (fwd0.x - u);
      let t = v - (fwd0.y - v);

      for (let iter = 0; iter < 5; iter++) {
        const sc = Math.max(0, Math.min(1, s));
        const tc = Math.max(0, Math.min(1, t));
        const p = evaluateBicubicMesh(points, gridSize, sc, tc);
        const ex = p.x - u;
        const ey = p.y - v;
        if (ex * ex + ey * ey < 1e-10) break;

        // Finite-difference Jacobian
        const sPlus = Math.min(1, sc + h);
        const sMinus = Math.max(0, sc - h);
        const tPlus = Math.min(1, tc + h);
        const tMinus = Math.max(0, tc - h);
        const ds = Math.max(EPS, sPlus - sMinus);
        const dt = Math.max(EPS, tPlus - tMinus);

        const psPlus = evaluateBicubicMesh(points, gridSize, sPlus, tc);
        const psMinus = evaluateBicubicMesh(points, gridSize, sMinus, tc);
        const ptPlus = evaluateBicubicMesh(points, gridSize, sc, tPlus);
        const ptMinus = evaluateBicubicMesh(points, gridSize, sc, tMinus);

        const j00 = (psPlus.x - psMinus.x) / ds;
        const j01 = (ptPlus.x - ptMinus.x) / dt;
        const j10 = (psPlus.y - psMinus.y) / ds;
        const j11 = (ptPlus.y - ptMinus.y) / dt;

        const det = j00 * j11 - j01 * j10;
        if (Math.abs(det) < 1e-7) break;

        const invDet = 1 / det;
        const stepS = (j11 * ex - j01 * ey) * invDet;
        const stepT = (-j10 * ex + j00 * ey) * invDet;

        // Clamp step magnitude to keep Newton iteration stable under strong folds
        const maxStep = 0.25;
        s -= Math.max(-maxStep, Math.min(maxStep, stepS));
        t -= Math.max(-maxStep, Math.min(maxStep, stepT));
      }

      const off = (y * fw + x) * 2;
      data[off] = s - u;
      data[off + 1] = t - v;
    }
  }

  return { width: fw, height: fh, data };
}

/**
 * Allocates a zeroed Liquify inverse displacement field sized proportionally to the image.
 */
export function createLiquifyField(
  imageWidth: number,
  imageHeight: number,
  maxEdge = DEFAULT_LIQUIFY_FIELD_MAX_EDGE
): LiquifyField {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const scale = Math.min(1, maxEdge / Math.max(safeW, safeH));
  const width = Math.max(16, Math.round(safeW * scale));
  const height = Math.max(16, Math.round(safeH * scale));
  return {
    width,
    height,
    data: new Float32Array(width * height * 2)
  };
}

export function resetLiquifyField(field: LiquifyField): void {
  field.data.fill(0);
}

export function isLiquifyFieldModified(
  field: LiquifyField | null | undefined,
  tolerance = 1e-5
): boolean {
  if (!field) return false;
  const data = field.data;
  for (let i = 0; i < data.length; i++) {
    if (Math.abs(data[i]) > tolerance) return true;
  }
  return false;
}

/**
 * Bilinearly samples a 2-channel displacement field at normalized (u, v) in [0, 1]^2.
 */
function sampleDisplacementField(
  data: Float32Array,
  fw: number,
  fh: number,
  u: number,
  v: number
): [number, number] {
  const gx = Math.max(0, Math.min(1, u)) * (fw - 1);
  const gy = Math.max(0, Math.min(1, v)) * (fh - 1);
  const x0 = gx | 0;
  const y0 = gy | 0;
  const x1 = x0 < fw - 1 ? x0 + 1 : fw - 1;
  const y1 = y0 < fh - 1 ? y0 + 1 : fh - 1;
  const fx = gx - x0;
  const fy = gy - y0;
  const invFx = 1 - fx;
  const invFy = 1 - fy;

  const w00 = invFx * invFy;
  const w10 = fx * invFy;
  const w01 = invFx * fy;
  const w11 = fx * fy;

  const i00 = (y0 * fw + x0) * 2;
  const i10 = (y0 * fw + x1) * 2;
  const i01 = (y1 * fw + x0) * 2;
  const i11 = (y1 * fw + x1) * 2;

  const dx =
    data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11;
  const dy =
    data[i00 + 1] * w00 +
    data[i10 + 1] * w10 +
    data[i01 + 1] * w01 +
    data[i11 + 1] * w11;
  return [dx, dy];
}

/**
 * Applies a single interactive Liquify brush stamp (Push, Bloat, Pucker, or Reconstruct)
 * directly to the normalized inverse displacement field.
 * Returns true if any displacement cell changed.
 */
export function applyLiquifyBrushStamp(
  field: LiquifyField,
  params: LiquifyBrushStampParams
): boolean {
  const { width: fw, height: fh, data } = field;
  const imgW = Math.max(1, params.imageWidth);
  const imgH = Math.max(1, params.imageHeight);
  const radiusPx = Math.max(2, params.radiusPx);
  const rxNorm = radiusPx / imgW;
  const ryNorm = radiusPx / imgH;

  const strengthNorm = Math.max(0.01, Math.min(1, params.strength / 100));
  const densityNorm = Math.max(0.01, Math.min(1, params.density / 100));
  // Lower density => higher exponent (softer edge falloff); higher density => fuller brush core
  const falloffExp = 2.6 - densityNorm * 1.6;

  if (params.brush === "push" && Math.hypot(params.deltaX, params.deltaY) < 1e-6) {
    return false;
  }

  const minX = Math.max(0, Math.floor((params.centerX - rxNorm) * (fw - 1)));
  const maxX = Math.min(fw - 1, Math.ceil((params.centerX + rxNorm) * (fw - 1)));
  const minY = Math.max(0, Math.floor((params.centerY - ryNorm) * (fh - 1)));
  const maxY = Math.min(fh - 1, Math.ceil((params.centerY + ryNorm) * (fh - 1)));
  if (minX > maxX || minY > maxY) return false;

  const invFw = fw > 1 ? 1 / (fw - 1) : 1;
  const invFh = fh > 1 ? 1 / (fh - 1) : 1;

  if (params.brush === "reconstruct") {
    let changed = false;
    const rate = 0.08 + strengthNorm * 0.42;
    for (let y = minY; y <= maxY; y++) {
      const v = y * invFh;
      const dyNorm = (v - params.centerY) / ryNorm;
      const dy2 = dyNorm * dyNorm;
      if (dy2 >= 1) continue;
      for (let x = minX; x <= maxX; x++) {
        const u = x * invFw;
        const dxNorm = (u - params.centerX) / rxNorm;
        const r2 = dxNorm * dxNorm + dy2;
        if (r2 >= 1) continue;
        const falloff = Math.pow(1 - r2, falloffExp);
        const keep = Math.max(0, 1 - falloff * rate);
        const off = (y * fw + x) * 2;
        if (Math.abs(data[off]) > 1e-7 || Math.abs(data[off + 1]) > 1e-7) {
          data[off] *= keep;
          data[off + 1] *= keep;
          if (Math.abs(data[off]) < 1e-6) data[off] = 0;
          if (Math.abs(data[off + 1]) < 1e-6) data[off + 1] = 0;
          changed = true;
        }
      }
    }
    return changed;
  }

  // Snapshot affected region (plus a small margin) for semi-Lagrangian advection
  const pad = 4;
  const snapMinX = Math.max(0, minX - pad);
  const snapMaxX = Math.min(fw - 1, maxX + pad);
  const snapMinY = Math.max(0, minY - pad);
  const snapMaxY = Math.min(fh - 1, maxY + pad);
  const snapW = snapMaxX - snapMinX + 1;
  const snapH = snapMaxY - snapMinY + 1;
  const snapshot = new Float32Array(snapW * snapH * 2);
  for (let sy = 0; sy < snapH; sy++) {
    const srcStart = ((snapMinY + sy) * fw + snapMinX) * 2;
    const dstStart = sy * snapW * 2;
    snapshot.set(data.subarray(srcStart, srcStart + snapW * 2), dstStart);
  }

  const sampleSnapshot = (u: number, v: number): [number, number] => {
    const gx = Math.max(0, Math.min(1, u)) * (fw - 1) - snapMinX;
    const gy = Math.max(0, Math.min(1, v)) * (fh - 1) - snapMinY;
    const cx = Math.max(0, Math.min(snapW - 1, gx));
    const cy = Math.max(0, Math.min(snapH - 1, gy));
    const x0 = cx | 0;
    const y0 = cy | 0;
    const x1 = x0 < snapW - 1 ? x0 + 1 : snapW - 1;
    const y1 = y0 < snapH - 1 ? y0 + 1 : snapH - 1;
    const fx = cx - x0;
    const fy = cy - y0;
    const invFx = 1 - fx;
    const invFy = 1 - fy;
    const w00 = invFx * invFy;
    const w10 = fx * invFy;
    const w01 = invFx * fy;
    const w11 = fx * fy;
    const i00 = (y0 * snapW + x0) * 2;
    const i10 = (y0 * snapW + x1) * 2;
    const i01 = (y1 * snapW + x0) * 2;
    const i11 = (y1 * snapW + x1) * 2;
    return [
      snapshot[i00] * w00 + snapshot[i10] * w10 + snapshot[i01] * w01 + snapshot[i11] * w11,
      snapshot[i00 + 1] * w00 +
        snapshot[i10 + 1] * w10 +
        snapshot[i01 + 1] * w01 +
        snapshot[i11 + 1] * w11
    ];
  };

  let changed = false;
  const radialScale = 0.08 + strengthNorm * 0.22;
  const pushScale = 0.3 + strengthNorm * 0.7;

  for (let y = minY; y <= maxY; y++) {
    const v = y * invFh;
    const dyNorm = (v - params.centerY) / ryNorm;
    const dy2 = dyNorm * dyNorm;
    if (dy2 >= 1) continue;
    for (let x = minX; x <= maxX; x++) {
      const u = x * invFw;
      const dxNorm = (u - params.centerX) / rxNorm;
      const r2 = dxNorm * dxNorm + dy2;
      if (r2 >= 1) continue;

      const falloff = Math.pow(1 - r2, falloffExp);
      let vx = 0;
      let vy = 0;
      if (params.brush === "push") {
        vx = params.deltaX * falloff * pushScale;
        vy = params.deltaY * falloff * pushScale;
      } else if (params.brush === "bloat") {
        // Outward forward displacement
        vx = (u - params.centerX) * falloff * radialScale;
        vy = (v - params.centerY) * falloff * radialScale;
      } else {
        // "pucker": inward forward displacement
        vx = -(u - params.centerX) * falloff * radialScale;
        vy = -(v - params.centerY) * falloff * radialScale;
      }

      if (Math.abs(vx) < 1e-7 && Math.abs(vy) < 1e-7) continue;

      // Semi-Lagrangian inverse composition: D_new(p) = D_old(p - v) - v
      const [prevDx, prevDy] = sampleSnapshot(u - vx, v - vy);
      const nextDx = Math.max(-MAX_LIQUIFY_DISPLACEMENT, Math.min(MAX_LIQUIFY_DISPLACEMENT, prevDx - vx));
      const nextDy = Math.max(-MAX_LIQUIFY_DISPLACEMENT, Math.min(MAX_LIQUIFY_DISPLACEMENT, prevDy - vy));

      const off = (y * fw + x) * 2;
      data[off] = nextDx;
      data[off + 1] = nextDy;
      changed = true;
    }
  }

  return changed;
}

/**
 * Resamples an RGBA buffer using a non-linear Liquify displacement field and/or a bicubic
 * Mesh Warp control lattice with bilinear pixel interpolation. Out-of-bounds samples are
 * written as transparent `(0, 0, 0, 0)`. Supports optional reusable `outBuffer`.
 */
export function warpFieldRgba(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
  options: WarpFieldOptions,
  outBuffer?: Uint8ClampedArray
): Uint8ClampedArray {
  const requiredLen = outW * outH * 4;
  const reused = Boolean(outBuffer && outBuffer.length === requiredLen);
  const dst = reused ? outBuffer! : new Uint8ClampedArray(requiredLen);

  const hasMesh = Boolean(options.mesh && isMeshModified(options.mesh.points, options.mesh.gridSize));
  const hasLiquify = Boolean(options.liquify && isLiquifyFieldModified(options.liquify));

  if (!hasMesh && !hasLiquify && srcW === outW && srcH === outH) {
    dst.set(srcRgba.subarray(0, requiredLen));
    return dst;
  }

  const meshInvField = hasMesh
    ? buildMeshInverseField(options.mesh!.points, options.mesh!.gridSize, outW, outH)
    : null;
  const liqField = hasLiquify ? options.liquify! : null;

  const maxX = srcW - 1;
  const maxY = srcH - 1;
  const maxXBound = maxX + 0.5;
  const maxYBound = maxY + 0.5;
  const invOutW = 1 / Math.max(1, outW);
  const invOutH = 1 / Math.max(1, outH);

  for (let dy = 0; dy < outH; dy++) {
    const v = (dy + 0.5) * invOutH;
    let outIdx = dy * outW * 4;

    for (let dx = 0; dx < outW; dx++) {
      let su = (dx + 0.5) * invOutW;
      let sv = v;

      if (liqField) {
        const [ldx, ldy] = sampleDisplacementField(liqField.data, liqField.width, liqField.height, su, sv);
        su += ldx;
        sv += ldy;
      }

      if (meshInvField) {
        const [mdx, mdy] = sampleDisplacementField(
          meshInvField.data,
          meshInvField.width,
          meshInvField.height,
          su,
          sv
        );
        su += mdx;
        sv += mdy;
      }

      const sx = su * srcW - 0.5;
      const sy = sv * srcH - 0.5;

      if (sx >= -0.5 && sx <= maxXBound && sy >= -0.5 && sy <= maxYBound) {
        const cx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
        const cy = sy < 0 ? 0 : sy > maxY ? maxY : sy;

        const x0 = cx | 0;
        const y0 = cy | 0;
        const x1 = x0 < maxX ? x0 + 1 : maxX;
        const y1 = y0 < maxY ? y0 + 1 : maxY;

        const fx = cx - x0;
        const fy = cy - y0;
        const invFx = 1 - fx;
        const invFy = 1 - fy;

        const w00 = invFx * invFy;
        const w10 = fx * invFy;
        const w01 = invFx * fy;
        const w11 = fx * fy;

        const row0 = y0 * srcW;
        const row1 = y1 * srcW;
        const i00 = (row0 + x0) << 2;
        const i10 = (row0 + x1) << 2;
        const i01 = (row1 + x0) << 2;
        const i11 = (row1 + x1) << 2;

        dst[outIdx] =
          (srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11 + 0.5) | 0;
        dst[outIdx + 1] =
          (srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11 + 0.5) | 0;
        dst[outIdx + 2] =
          (srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11 + 0.5) | 0;
        dst[outIdx + 3] =
          (srcRgba[i00 + 3] * w00 + srcRgba[i10 + 3] * w10 + srcRgba[i01 + 3] * w01 + srcRgba[i11 + 3] * w11 + 0.5) | 0;
      } else if (reused) {
        dst[outIdx] = 0;
        dst[outIdx + 1] = 0;
        dst[outIdx + 2] = 0;
        dst[outIdx + 3] = 0;
      }

      outIdx += 4;
    }
  }

  return dst;
}

/**
 * Synchronous canvas fallback for environments where Web Workers are unavailable
 * (e.g. live export canvas composition or unit tests).
 */
export function warpFieldCanvas(
  src: HTMLCanvasElement,
  options: WarpFieldOptions,
  outWidth = src.width,
  outHeight = src.height
): HTMLCanvasElement {
  const outW = Math.max(1, Math.round(outWidth));
  const outH = Math.max(1, Math.round(outHeight));
  const srcCtx = src.getContext("2d", { willReadFrequently: true })!;
  const srcData = srcCtx.getImageData(0, 0, src.width, src.height);
  const warpedRgba = warpFieldRgba(srcData.data, src.width, src.height, outW, outH, options);
  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  out.getContext("2d", { willReadFrequently: true })!.putImageData(
    new ImageData(new Uint8ClampedArray(warpedRgba.buffer as ArrayBuffer), outW, outH),
    0,
    0
  );
  return out;
}

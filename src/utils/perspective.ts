import type { Point } from "../types/document";
import type { Rect } from "./maskRoi";
import { computeHandleHitRadius, DEFAULT_HANDLE_HIT_SCREEN_PX } from "./cropGeometry";

export type Quad = [Point, Point, Point, Point];
export type PerspectiveCornerKey = "nw" | "ne" | "se" | "sw";
export type EdgeFillMode = "auto-crop" | "ai-fill" | "transparent";

/** Row-major 3x3 projective homography matrix: [h0, h1, h2, h3, h4, h5, h6, h7, h8]. */
export type Matrix3x3 = [
  number, number, number,
  number, number, number,
  number, number, number
];

export const IDENTITY_MATRIX_3X3: Matrix3x3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export const PERSPECTIVE_CORNER_KEYS: readonly PerspectiveCornerKey[] = ["nw", "ne", "se", "sw"];

export interface QuadValidationResult {
  valid: boolean;
  reason?: string;
}

export interface LensCorrectionParams {
  /** Primary radial distortion (-100..100). Negative corrects barrel distortion, positive corrects pincushion distortion. */
  distortion: number;
  /** Secondary r^4 edge curvature (-100..100). */
  edgeCurvature: number;
  /** Lateral chromatic aberration Red/Cyan radial shift (-100..100). Shifts red channel radially from image center. */
  caRedCyan: number;
  /** Lateral chromatic aberration Blue/Yellow radial shift (-100..100). Shifts blue channel radially from image center. */
  caBlueYellow: number;
  /** Optical vignette compensation (-100..100). Positive brightens dark corners, negative darkens corners. */
  vignette: number;
}

export const DEFAULT_LENS_CORRECTION: LensCorrectionParams = {
  distortion: 0,
  edgeCurvature: 0,
  caRedCyan: 0,
  caBlueYellow: 0,
  vignette: 0
};

export interface GeometryTransformParams {
  straightenDeg: number;
  verticalKeystone: number;
  horizontalKeystone: number;
  dewarpEnabled: boolean;
  dewarpQuad: Quad | null;
  edgeFill: EdgeFillMode;
  lens?: LensCorrectionParams;
}

export interface ComposedGeometryResult {
  valid: boolean;
  error?: string;
  /** Inverse homography mapping destination pixel (x, y) -> source pixel (sx, sy). */
  dstToSrc: Matrix3x3;
  /** Forward homography mapping source pixel (sx, sy) -> destination pixel (x, y). */
  srcToDst: Matrix3x3;
  outWidth: number;
  outHeight: number;
  /** Inscribed crop rect in source-centered coordinates (useful for overlay visualization). */
  inscribedRect: Rect;
}

const EPS = 1e-10;
const MIN_EDGE_LEN = 4;
const MIN_QUAD_AREA = 64;
const MAX_KEYSTONE_FRACTION = 0.25;
const LENS_K1_SCALE = 0.25;
const LENS_K2_SCALE = 0.048;
const LENS_CA_SCALE = 0.02;
const LENS_VIGNETTE_GAIN = 0.9;

function clampLensSlider(val: number | undefined): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return 0;
  return Math.max(-100, Math.min(100, val));
}

export function hasLensCorrection(lens?: LensCorrectionParams | null): boolean {
  if (!lens) return false;
  return (
    Math.abs(clampLensSlider(lens.distortion)) > 1e-6 ||
    Math.abs(clampLensSlider(lens.edgeCurvature)) > 1e-6 ||
    Math.abs(clampLensSlider(lens.caRedCyan)) > 1e-6 ||
    Math.abs(clampLensSlider(lens.caBlueYellow)) > 1e-6 ||
    Math.abs(clampLensSlider(lens.vignette)) > 1e-6
  );
}

export function hasRadialLensDistortion(lens?: LensCorrectionParams | null): boolean {
  if (!lens) return false;
  return (
    Math.abs(clampLensSlider(lens.distortion)) > 1e-6 ||
    Math.abs(clampLensSlider(lens.edgeCurvature)) > 1e-6
  );
}

/**
 * Applies the Brown-Conrady radial distortion mapping from undistorted source-space
 * coordinates `(pt.x, pt.y)` to distorted source image coordinates.
 */
export function applyRadialDistortionPoint(
  pt: Point,
  width: number,
  height: number,
  lens?: LensCorrectionParams | null
): Point {
  if (!lens) return pt;
  const k1 = (clampLensSlider(lens.distortion) / 100) * LENS_K1_SCALE;
  const k2 = (clampLensSlider(lens.edgeCurvature) / 100) * LENS_K2_SCALE;
  if (Math.abs(k1) <= 1e-9 && Math.abs(k2) <= 1e-9) return pt;
  const cx = width * 0.5;
  const cy = height * 0.5;
  const normR = Math.max(1, Math.hypot(cx, cy));
  const invNormR = 1 / normR;
  const dx = pt.x - cx;
  const dy = pt.y - cy;
  const nx = dx * invNormR;
  const ny = dy * invNormR;
  const r2 = nx * nx + ny * ny;
  const radialScale = 1 + k1 * r2 + k2 * r2 * r2;
  return {
    x: cx + dx * radialScale,
    y: cy + dy * radialScale
  };
}

export function createDefaultDewarpQuad(width: number, height: number): Quad {
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  return [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h }
  ];
}

export function isDewarpQuadModified(
  quad: Quad | null,
  width: number,
  height: number,
  tolerance = 0.5
): boolean {
  if (!quad) return false;
  const def = createDefaultDewarpQuad(width, height);
  for (let i = 0; i < 4; i++) {
    if (
      Math.abs(quad[i].x - def[i].x) > tolerance ||
      Math.abs(quad[i].y - def[i].y) > tolerance
    ) {
      return true;
    }
  }
  return false;
}

export function scaleQuad(quad: Quad, scaleX: number, scaleY: number): Quad {
  return [
    { x: quad[0].x * scaleX, y: quad[0].y * scaleY },
    { x: quad[1].x * scaleX, y: quad[1].y * scaleY },
    { x: quad[2].x * scaleX, y: quad[2].y * scaleY },
    { x: quad[3].x * scaleX, y: quad[3].y * scaleY }
  ];
}

export function multiplyMatrix3x3(a: Matrix3x3, b: Matrix3x3): Matrix3x3 {
  return [
    a[0] * b[0] + a[1] * b[3] + a[2] * b[6],
    a[0] * b[1] + a[1] * b[4] + a[2] * b[7],
    a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
    a[3] * b[0] + a[4] * b[3] + a[5] * b[6],
    a[3] * b[1] + a[4] * b[4] + a[5] * b[7],
    a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
    a[6] * b[0] + a[7] * b[3] + a[8] * b[6],
    a[6] * b[1] + a[7] * b[4] + a[8] * b[7],
    a[6] * b[2] + a[7] * b[5] + a[8] * b[8]
  ];
}

export function invertMatrix3x3(m: Matrix3x3): Matrix3x3 | null {
  const [a, b, c, d, e, f, g, h, i] = m;
  const c00 = e * i - f * h;
  const c01 = -(d * i - f * g);
  const c02 = d * h - e * g;
  const c10 = -(b * i - c * h);
  const c11 = a * i - c * g;
  const c12 = -(a * h - b * g);
  const c20 = b * f - c * e;
  const c21 = -(a * f - c * d);
  const c22 = a * e - b * d;

  const det = a * c00 + b * c01 + c * c02;
  if (!Number.isFinite(det) || Math.abs(det) < EPS) return null;

  const invDet = 1 / det;
  return [
    c00 * invDet, c10 * invDet, c20 * invDet,
    c01 * invDet, c11 * invDet, c21 * invDet,
    c02 * invDet, c12 * invDet, c22 * invDet
  ];
}

export function applyHomographyPoint(H: Matrix3x3, pt: Point): Point | null {
  const w = H[6] * pt.x + H[7] * pt.y + H[8];
  if (!Number.isFinite(w) || Math.abs(w) < EPS) return null;
  return {
    x: (H[0] * pt.x + H[1] * pt.y + H[2]) / w,
    y: (H[3] * pt.x + H[4] * pt.y + H[5]) / w
  };
}

function cross2(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

function dist(a: Point, b: Point): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function segmentsProperlyIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d2 = (b.x - a.x) * (d.y - a.y) - (b.y - a.y) * (d.x - a.x);
  const d3 = (d.x - c.x) * (a.y - c.y) - (d.y - c.y) * (a.x - c.x);
  const d4 = (d.x - c.x) * (b.y - c.y) - (d.y - c.y) * (b.x - c.x);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * Validates that four corner points form a non-degenerate, strictly convex,
 * non-self-intersecting quadrilateral suitable for projective homography solving.
 */
export function validateQuad(quad: Quad): QuadValidationResult {
  if (!Array.isArray(quad) || quad.length !== 4) {
    return { valid: false, reason: "Perspective quad must have exactly 4 corner points." };
  }

  for (let i = 0; i < 4; i++) {
    const p = quad[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return { valid: false, reason: "Perspective corners contain invalid coordinates." };
    }
  }

  // Check minimum edge lengths
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    if (dist(a, b) < MIN_EDGE_LEN) {
      return { valid: false, reason: "Perspective corners are too close together." };
    }
  }

  // Check self-intersection of opposite edges
  if (
    segmentsProperlyIntersect(quad[0], quad[1], quad[2], quad[3]) ||
    segmentsProperlyIntersect(quad[1], quad[2], quad[3], quad[0])
  ) {
    return { valid: false, reason: "Perspective edges cannot cross each other." };
  }

  // Check strict convexity (all 4 consecutive cross products share the same non-zero sign)
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross2(quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]);
    if (Math.abs(c) < 1e-3) {
      return { valid: false, reason: "Perspective corners cannot be collinear." };
    }
    const s = c > 0 ? 1 : -1;
    if (sign === 0) {
      sign = s;
    } else if (s !== sign) {
      return { valid: false, reason: "Perspective corners must form a convex quadrilateral." };
    }
  }

  // Shoelace area check
  let area2 = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    area2 += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(area2) * 0.5 < MIN_QUAD_AREA) {
    return { valid: false, reason: "Perspective quadrilateral area is too small." };
  }

  return { valid: true };
}

/**
 * Solves the 3x3 projective homography H such that H * src[i] ~ dst[i] for i = 0..3.
 * Returns null if either quad is degenerate/non-convex or the linear system is singular.
 */
export function solveHomography(src: Quad, dst: Quad): Matrix3x3 | null {
  if (!validateQuad(src).valid || !validateQuad(dst).valid) {
    return null;
  }

  // Build 8x9 augmented matrix for A * h = b with h8 = 1
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const sx = src[i].x;
    const sy = src[i].y;
    const dx = dst[i].x;
    const dy = dst[i].y;
    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy, dx]);
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy, dy]);
  }

  // Gaussian elimination with partial pivoting
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(A[col][col]);
    for (let row = col + 1; row < n; row++) {
      const val = Math.abs(A[row][col]);
      if (val > maxVal) {
        maxVal = val;
        pivotRow = row;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < EPS) {
      return null;
    }
    if (pivotRow !== col) {
      const tmp = A[col];
      A[col] = A[pivotRow];
      A[pivotRow] = tmp;
    }

    const pivot = A[col][col];
    for (let row = col + 1; row < n; row++) {
      const factor = A[row][col] / pivot;
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) {
        A[row][j] -= factor * A[col][j];
      }
    }
  }

  // Back-substitution
  const h = new Array<number>(9);
  h[8] = 1;
  for (let row = n - 1; row >= 0; row--) {
    let sum = A[row][n];
    for (let col = row + 1; col < n; col++) {
      sum -= A[row][col] * h[col];
    }
    const val = sum / A[row][row];
    if (!Number.isFinite(val)) return null;
    h[row] = val;
  }

  return [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8]];
}

/**
 * Computes the largest axis-aligned rectangle inscribed inside a rectangle of size
 * `width × height` rotated by `angleDeg`, centered in `[0, width] × [0, height]`.
 * Dimensions are floored to guarantee zero transparent corner pixels after rotation.
 */
export function computeInscribedRect(width: number, height: number, angleDeg: number): Rect {
  const safeW = Math.max(1, Math.round(width));
  const safeH = Math.max(1, Math.round(height));
  const norm = ((angleDeg % 180) + 180) % 180;
  const effDeg = norm > 90 ? 180 - norm : norm;

  if (effDeg < 1e-6) {
    return { x: 0, y: 0, w: safeW, h: safeH };
  }
  if (Math.abs(effDeg - 90) < 1e-6) {
    const side = Math.min(safeW, safeH);
    return {
      x: Math.floor((safeW - side) / 2),
      y: Math.floor((safeH - side) / 2),
      w: side,
      h: side
    };
  }

  const rad = (effDeg * Math.PI) / 180;
  const sinA = Math.sin(rad);
  const cosA = Math.cos(rad);

  const widthIsLonger = safeW >= safeH;
  const sideLong = widthIsLonger ? safeW : safeH;
  const sideShort = widthIsLonger ? safeH : safeW;

  let wr: number;
  let hr: number;
  if (sideShort <= 2 * sinA * cosA * sideLong) {
    const halfShort = 0.5 * sideShort;
    wr = widthIsLonger ? halfShort / sinA : halfShort / cosA;
    hr = widthIsLonger ? halfShort / cosA : halfShort / sinA;
  } else {
    const cos2A = cosA * cosA - sinA * sinA;
    wr = (safeW * cosA - safeH * sinA) / cos2A;
    hr = (safeH * cosA - safeW * sinA) / cos2A;
  }

  let rw = Math.max(1, Math.min(safeW, Math.floor(wr)));
  let rh = Math.max(1, Math.min(safeH, Math.floor(hr)));

  // Verify all four pixel-center corners map strictly inside [0, safeW] x [0, safeH]
  // to avoid sub-pixel rounding leaks on the boundary.
  while (rw > 1 && rh > 1) {
    const hx = rw / 2;
    const hy = rh / 2;
    const maxSrcX = hx * cosA + hy * sinA;
    const maxSrcY = hx * sinA + hy * cosA;
    if (maxSrcX <= safeW / 2 - 1e-4 && maxSrcY <= safeH / 2 - 1e-4) {
      break;
    }
    if (maxSrcX > safeW / 2 - 1e-4) rw -= 1;
    if (maxSrcY > safeH / 2 - 1e-4) rh -= 1;
  }

  return {
    x: Math.floor((safeW - rw) / 2),
    y: Math.floor((safeH - rh) / 2),
    w: Math.max(1, rw),
    h: Math.max(1, rh)
  };
}

/**
 * Computes a straightening angle in degrees (clamped to [-45, 45], rounded to 0.1°)
 * from a user-drawn 2-point horizon or vertical reference line.
 */
export function computeHorizonAngleDeg(p1: Point, p2: Point): number {
  let dx = p2.x - p1.x;
  let dy = p2.y - p1.y;
  if (Math.hypot(dx, dy) < 2) return 0;

  // Normalize so dx >= 0
  if (dx < 0) {
    dx = -dx;
    dy = -dy;
  }
  const rawDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
  // If line is closer to vertical than horizontal, level it to vertical
  let levelDeg: number;
  if (Math.abs(rawDeg) > 45) {
    levelDeg = rawDeg > 0 ? 90 - rawDeg : -(90 + rawDeg);
  } else {
    levelDeg = -rawDeg;
  }
  const clamped = Math.max(-45, Math.min(45, levelDeg));
  return Math.round(clamped * 10) / 10;
}

function makeTranslationMatrix(tx: number, ty: number): Matrix3x3 {
  return [1, 0, tx, 0, 1, ty, 0, 0, 1];
}

function makeRotationAroundCenterMatrix(cx: number, cy: number, angleDeg: number): Matrix3x3 {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const t1 = makeTranslationMatrix(-cx, -cy);
  const r: Matrix3x3 = [c, -s, 0, s, c, 0, 0, 0, 1];
  const t2 = makeTranslationMatrix(cx, cy);
  return multiplyMatrix3x3(t2, multiplyMatrix3x3(r, t1));
}

function makeKeystoneHomography(
  width: number,
  height: number,
  verticalKeystone: number,
  horizontalKeystone: number
): Matrix3x3 {
  const clampedV = Math.max(-45, Math.min(45, verticalKeystone));
  const clampedH = Math.max(-45, Math.min(45, horizontalKeystone));
  if (Math.abs(clampedV) < 1e-6 && Math.abs(clampedH) < 1e-6) {
    return IDENTITY_MATRIX_3X3;
  }

  const kv = (clampedV / 45) * MAX_KEYSTONE_FRACTION;
  const kh = (clampedH / 45) * MAX_KEYSTONE_FRACTION;

  const topInset = kv > 0 ? kv * width : 0;
  const botInset = kv < 0 ? -kv * width : 0;
  const leftInset = kh > 0 ? kh * height : 0;
  const rightInset = kh < 0 ? -kh * height : 0;

  const srcQuad: Quad = [
    { x: topInset, y: leftInset },
    { x: width - topInset, y: rightInset },
    { x: width - botInset, y: height - rightInset },
    { x: botInset, y: height - leftInset }
  ];
  const dstRect: Quad = [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height }
  ];
  return solveHomography(srcQuad, dstRect) ?? IDENTITY_MATRIX_3X3;
}

/**
 * Finds the largest centered axis-aligned rectangle (preserving source aspect ratio
 * or bounded by [width, height]) whose perimeter maps strictly inside [0, width] x [0, height]
 * under `dstToSrc` and optional Brown-Conrady radial distortion.
 */
function findLargestInscribedRectForHomography(
  width: number,
  height: number,
  dstToSrc: Matrix3x3,
  lens?: LensCorrectionParams | null
): Rect {
  const cx = width / 2;
  const cy = height / 2;
  const margin = 0.5;
  const checkRadial = hasRadialLensDistortion(lens);
  const edgeSteps = checkRadial ? 16 : 1;

  const pointFits = (pt: Point): boolean => {
    const mapped = applyHomographyPoint(dstToSrc, pt);
    if (!mapped) return false;
    const srcPt = checkRadial ? applyRadialDistortionPoint(mapped, width, height, lens) : mapped;
    return (
      srcPt.x >= margin &&
      srcPt.x <= width - margin &&
      srcPt.y >= margin &&
      srcPt.y <= height - margin
    );
  };

  const rectFits = (rw: number, rh: number): boolean => {
    const x0 = Math.floor((width - rw) / 2);
    const y0 = Math.floor((height - rh) / 2);
    const left = x0 + 0.5;
    const right = x0 + rw - 0.5;
    const top = y0 + 0.5;
    const bottom = y0 + rh - 0.5;
    for (let i = 0; i <= edgeSteps; i++) {
      const t = i / edgeSteps;
      const x = left + (right - left) * t;
      const y = top + (bottom - top) * t;
      if (
        !pointFits({ x, y: top }) ||
        !pointFits({ x, y: bottom }) ||
        !pointFits({ x: left, y }) ||
        !pointFits({ x: right, y })
      ) {
        return false;
      }
    }
    return true;
  };

  const fits = (scale: number): boolean => {
    const hw = (width * scale) / 2;
    const hh = (height * scale) / 2;
    const left = cx - hw;
    const right = cx + hw;
    const top = cy - hh;
    const bottom = cy + hh;
    for (let i = 0; i <= edgeSteps; i++) {
      const t = i / edgeSteps;
      const x = left + (right - left) * t;
      const y = top + (bottom - top) * t;
      if (
        !pointFits({ x, y: top }) ||
        !pointFits({ x, y: bottom }) ||
        !pointFits({ x: left, y }) ||
        !pointFits({ x: right, y })
      ) {
        return false;
      }
    }
    return true;
  };

  if (fits(1)) {
    return { x: 0, y: 0, w: width, h: height };
  }

  let lo = 0.05;
  let hi = 1.0;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    if (fits(mid)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  let rw = Math.max(1, Math.min(width, Math.floor(width * lo)));
  let rh = Math.max(1, Math.min(height, Math.floor(height * lo)));
  while (rw > 1 && rh > 1 && !rectFits(rw, rh)) {
    rw -= 1;
    rh -= 1;
  }

  return {
    x: Math.floor((width - rw) / 2),
    y: Math.floor((height - rh) / 2),
    w: Math.max(1, rw),
    h: Math.max(1, rh)
  };
}

/**
 * Composes rotation (`straightenDeg`), vertical/horizontal keystone, and optional
 * 4-corner dewarp quad into a single projective homography and output dimensions.
 */
export function composeGeometryHomography(
  width: number,
  height: number,
  params: GeometryTransformParams
): ComposedGeometryResult {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const angleDeg = Number.isFinite(params.straightenDeg) ? params.straightenDeg : 0;
  const vKey = Number.isFinite(params.verticalKeystone) ? params.verticalKeystone : 0;
  const hKey = Number.isFinite(params.horizontalKeystone) ? params.horizontalKeystone : 0;

  const hasRot = Math.abs(angleDeg) > 1e-6;
  const hasKeystone = Math.abs(vKey) > 1e-6 || Math.abs(hKey) > 1e-6;
  const hasRadialLens = hasRadialLensDistortion(params.lens);
  const useDewarp = Boolean(params.dewarpEnabled && params.dewarpQuad);

  let baseSrcToDst: Matrix3x3 = IDENTITY_MATRIX_3X3;

  if (useDewarp && params.dewarpQuad) {
    const check = validateQuad(params.dewarpQuad);
    if (!check.valid) {
      return {
        valid: false,
        error: check.reason ?? "Invalid perspective quadrilateral.",
        dstToSrc: IDENTITY_MATRIX_3X3,
        srcToDst: IDENTITY_MATRIX_3X3,
        outWidth: w,
        outHeight: h,
        inscribedRect: { x: 0, y: 0, w, h }
      };
    }
    const dstRect: Quad = [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h }
    ];
    const dewarpH = solveHomography(params.dewarpQuad, dstRect);
    if (!dewarpH) {
      return {
        valid: false,
        error: "Could not solve perspective matrix for these corners.",
        dstToSrc: IDENTITY_MATRIX_3X3,
        srcToDst: IDENTITY_MATRIX_3X3,
        outWidth: w,
        outHeight: h,
        inscribedRect: { x: 0, y: 0, w, h }
      };
    }
    baseSrcToDst = dewarpH;
  }

  // Compose rotation around center and keystone tilt on top
  if (hasRot) {
    const rotH = makeRotationAroundCenterMatrix(w / 2, h / 2, angleDeg);
    baseSrcToDst = multiplyMatrix3x3(rotH, baseSrcToDst);
  }

  if (hasKeystone) {
    const keyH = makeKeystoneHomography(w, h, vKey, hKey);
    baseSrcToDst = multiplyMatrix3x3(keyH, baseSrcToDst);
  }

  const baseDstToSrc = invertMatrix3x3(baseSrcToDst);
  if (!baseDstToSrc) {
    return {
      valid: false,
      error: "Combined geometry transform is singular.",
      dstToSrc: IDENTITY_MATRIX_3X3,
      srcToDst: IDENTITY_MATRIX_3X3,
      outWidth: w,
      outHeight: h,
      inscribedRect: { x: 0, y: 0, w, h }
    };
  }

  // Pure rotation with Auto-crop uses exact analytical inscribed rectangle (when no radial distortion)
  if (!useDewarp && !hasKeystone && !hasRadialLens && hasRot) {
    const inscribed = computeInscribedRect(w, h, angleDeg);
    if (params.edgeFill === "auto-crop") {
      // Shift output so (0, 0) corresponds to (inscribed.x, inscribed.y) in rotated center frame
      const cropShift = makeTranslationMatrix(-inscribed.x, -inscribed.y);
      const srcToDst = multiplyMatrix3x3(cropShift, baseSrcToDst);
      const dstToSrc = invertMatrix3x3(srcToDst) ?? baseDstToSrc;
      return {
        valid: true,
        dstToSrc,
        srcToDst,
        outWidth: inscribed.w,
        outHeight: inscribed.h,
        inscribedRect: inscribed
      };
    }

    // Transparent or AI Fill: expand bounding box so zero source corners are clipped
    const rad = (angleDeg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const outW = Math.max(1, Math.round(w * cos + h * sin));
    const outH = Math.max(1, Math.round(w * sin + h * cos));
    const expandShift = makeTranslationMatrix((outW - w) / 2, (outH - h) / 2);
    const srcToDst = multiplyMatrix3x3(expandShift, baseSrcToDst);
    const dstToSrc = invertMatrix3x3(srcToDst) ?? baseDstToSrc;
    return {
      valid: true,
      dstToSrc,
      srcToDst,
      outWidth: outW,
      outHeight: outH,
      inscribedRect: inscribed
    };
  }

  // Combined rotation, keystone, and/or radial lens distortion (without dewarp) with Auto-crop
  if (!useDewarp && (hasRot || hasKeystone || hasRadialLens) && params.edgeFill === "auto-crop") {
    const inscribed = findLargestInscribedRectForHomography(w, h, baseDstToSrc, params.lens);
    const cropShift = makeTranslationMatrix(-inscribed.x, -inscribed.y);
    const srcToDst = multiplyMatrix3x3(cropShift, baseSrcToDst);
    const dstToSrc = invertMatrix3x3(srcToDst) ?? baseDstToSrc;
    return {
      valid: true,
      dstToSrc,
      srcToDst,
      outWidth: inscribed.w,
      outHeight: inscribed.h,
      inscribedRect: inscribed
    };
  }

  // Default / 4-Corner Dewarp / Transparent / AI Fill with keystone
  return {
    valid: true,
    dstToSrc: baseDstToSrc,
    srcToDst: baseSrcToDst,
    outWidth: w,
    outHeight: h,
    inscribedRect: { x: 0, y: 0, w, h }
  };
}

/**
 * Returns true when a 3x3 homography has zero projective terms (`|h6| <= EPS && |h7| <= EPS`)
 * and a non-zero homogeneous scale (`|h8| > EPS`), meaning it is a pure 2D affine transform.
 */
export function isAffineHomography(matrix: Matrix3x3): boolean {
  return (
    Math.abs(matrix[8]) > EPS &&
    Math.abs(matrix[6]) <= EPS &&
    Math.abs(matrix[7]) <= EPS
  );
}

export interface WarpCanvasScratch {
  canvas: HTMLCanvasElement;
  imageData: ImageData | null;
}

export interface WarpPerspectiveCanvasOptions {
  /** Optional forward homography (`srcToDst`) to avoid inverting `dstToSrc` for affine detection. */
  srcToDst?: Matrix3x3;
  /** Optional reusable scratch canvas and ImageData buffer to avoid per-frame allocations. */
  scratch?: WarpCanvasScratch;
  /** Optional optical lens correction parameters (radial distortion, chromatic aberration, vignette). */
  lens?: LensCorrectionParams;
}

function sampleChannelBilinear(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  maxX: number,
  maxY: number,
  sx: number,
  sy: number,
  channelOffset: number
): number {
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
  const row0 = y0 * srcW;
  const row1 = y1 * srcW;
  return (
    srcRgba[((row0 + x0) << 2) + channelOffset] * (invFx * invFy) +
    srcRgba[((row0 + x1) << 2) + channelOffset] * (fx * invFy) +
    srcRgba[((row1 + x0) << 2) + channelOffset] * (invFx * fy) +
    srcRgba[((row1 + x1) << 2) + channelOffset] * (fx * fy)
  );
}

/**
 * Resamples an RGBA buffer using inverse projective homography (`dstToSrc`) with
 * bilinear interpolation, optional Brown-Conrady radial undistortion, per-channel
 * lateral chromatic aberration, and optical vignette compensation.
 * Out-of-bounds pixels are written as transparent `(0,0,0,0)`.
 * Accepts an optional reusable `outBuffer` of length `outW * outH * 4`.
 */
export function warpPerspectiveRgba(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstToSrc: Matrix3x3,
  outW: number,
  outH: number,
  outBuffer?: Uint8ClampedArray,
  lens?: LensCorrectionParams
): Uint8ClampedArray {
  const requiredLen = outW * outH * 4;
  const reused = Boolean(outBuffer && outBuffer.length === requiredLen);
  const dst = reused ? outBuffer! : new Uint8ClampedArray(requiredLen);
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = dstToSrc;
  const maxX = srcW - 1;
  const maxY = srcH - 1;
  const maxXBound = maxX + 0.5;
  const maxYBound = maxY + 0.5;

  if (hasLensCorrection(lens)) {
    const k1 = (clampLensSlider(lens?.distortion) / 100) * LENS_K1_SCALE;
    const k2 = (clampLensSlider(lens?.edgeCurvature) / 100) * LENS_K2_SCALE;
    const hasRadial = Math.abs(k1) > 1e-9 || Math.abs(k2) > 1e-9;
    const caRedSlider = clampLensSlider(lens?.caRedCyan);
    const caBlueSlider = clampLensSlider(lens?.caBlueYellow);
    const hasCaRed = Math.abs(caRedSlider) > 1e-6;
    const hasCaBlue = Math.abs(caBlueSlider) > 1e-6;
    const caRedScale = 1 + (caRedSlider / 100) * LENS_CA_SCALE;
    const caBlueScale = 1 + (caBlueSlider / 100) * LENS_CA_SCALE;
    const vigStrength = clampLensSlider(lens?.vignette) / 100;
    const hasVignette = Math.abs(vigStrength) > 1e-6;

    const cx = srcW * 0.5;
    const cy = srcH * 0.5;
    const normR = Math.max(1, Math.hypot(cx, cy));
    const invNormR2 = 1 / (normR * normR);
    const isAffine = Math.abs(h8) > EPS && Math.abs(h6) <= EPS && Math.abs(h7) <= EPS;
    const invH8 = isAffine ? 1 / h8 : 1;
    const a0 = h0 * invH8;
    const a1 = h1 * invH8;
    const a2 = h2 * invH8;
    const a3 = h3 * invH8;
    const a4 = h4 * invH8;
    const a5 = h5 * invH8;

    for (let dy = 0; dy < outH; dy++) {
      const py = dy + 0.5;
      let pNumX = isAffine ? a0 * 0.5 + a1 * py + a2 : h0 * 0.5 + h1 * py + h2;
      let pNumY = isAffine ? a3 * 0.5 + a4 * py + a5 : h3 * 0.5 + h4 * py + h5;
      let den = isAffine ? 1 : h6 * 0.5 + h7 * py + h8;
      let outIdx = dy * outW * 4;

      for (let dx = 0; dx < outW; dx++) {
        let validDen = true;
        let ux: number;
        let uy: number;
        if (isAffine) {
          ux = pNumX;
          uy = pNumY;
        } else if (den > EPS || den < -EPS) {
          const invDen = 1 / den;
          ux = pNumX * invDen;
          uy = pNumY * invDen;
        } else {
          validDen = false;
          ux = 0;
          uy = 0;
        }

        if (validDen) {
          const relX = ux - cx;
          const relY = uy - cy;
          const r2 = (relX * relX + relY * relY) * invNormR2;

          let gxRel = relX;
          let gyRel = relY;
          if (hasRadial) {
            const radialScale = 1 + k1 * r2 + k2 * r2 * r2;
            gxRel = relX * radialScale;
            gyRel = relY * radialScale;
          }

          const gSx = cx + gxRel - 0.5;
          const gSy = cy + gyRel - 0.5;

          if (gSx >= -0.5 && gSx <= maxXBound && gSy >= -0.5 && gSy <= maxYBound) {
            const clampGx = gSx < 0 ? 0 : gSx > maxX ? maxX : gSx;
            const clampGy = gSy < 0 ? 0 : gSy > maxY ? maxY : gSy;
            const x0 = clampGx | 0;
            const y0 = clampGy | 0;
            const x1 = x0 < maxX ? x0 + 1 : maxX;
            const y1 = y0 < maxY ? y0 + 1 : maxY;
            const fx = clampGx - x0;
            const fy = clampGy - y0;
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

            let rVal = hasCaRed
              ? sampleChannelBilinear(
                  srcRgba,
                  srcW,
                  maxX,
                  maxY,
                  cx + gxRel * caRedScale - 0.5,
                  cy + gyRel * caRedScale - 0.5,
                  0
                )
              : srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11;

            let gVal =
              srcRgba[i00 + 1] * w00 +
              srcRgba[i10 + 1] * w10 +
              srcRgba[i01 + 1] * w01 +
              srcRgba[i11 + 1] * w11;

            let bVal = hasCaBlue
              ? sampleChannelBilinear(
                  srcRgba,
                  srcW,
                  maxX,
                  maxY,
                  cx + gxRel * caBlueScale - 0.5,
                  cy + gyRel * caBlueScale - 0.5,
                  2
                )
              : srcRgba[i00 + 2] * w00 +
                srcRgba[i10 + 2] * w10 +
                srcRgba[i01 + 2] * w01 +
                srcRgba[i11 + 2] * w11;

            const aVal =
              srcRgba[i00 + 3] * w00 +
              srcRgba[i10 + 3] * w10 +
              srcRgba[i01 + 3] * w01 +
              srcRgba[i11 + 3] * w11;

            if (hasVignette) {
              const factor = Math.max(0, 1 + vigStrength * r2 * LENS_VIGNETTE_GAIN);
              rVal *= factor;
              gVal *= factor;
              bVal *= factor;
            }

            dst[outIdx] = rVal <= 0 ? 0 : rVal >= 255 ? 255 : (rVal + 0.5) | 0;
            dst[outIdx + 1] = gVal <= 0 ? 0 : gVal >= 255 ? 255 : (gVal + 0.5) | 0;
            dst[outIdx + 2] = bVal <= 0 ? 0 : bVal >= 255 ? 255 : (bVal + 0.5) | 0;
            dst[outIdx + 3] = aVal <= 0 ? 0 : aVal >= 255 ? 255 : (aVal + 0.5) | 0;
          } else if (reused) {
            dst[outIdx] = 0;
            dst[outIdx + 1] = 0;
            dst[outIdx + 2] = 0;
            dst[outIdx + 3] = 0;
          }
        } else if (reused) {
          dst[outIdx] = 0;
          dst[outIdx + 1] = 0;
          dst[outIdx + 2] = 0;
          dst[outIdx + 3] = 0;
        }

        if (isAffine) {
          pNumX += a0;
          pNumY += a3;
        } else {
          pNumX += h0;
          pNumY += h3;
          den += h6;
        }
        outIdx += 4;
      }
    }

    return dst;
  }

  if (Math.abs(h8) > EPS && Math.abs(h6) <= EPS && Math.abs(h7) <= EPS) {
    // Pure affine specialization: constant denominator h8, zero per-pixel divisions
    const invH8 = 1 / h8;
    const a0 = h0 * invH8;
    const a1 = h1 * invH8;
    const a2 = h2 * invH8;
    const a3 = h3 * invH8;
    const a4 = h4 * invH8;
    const a5 = h5 * invH8;

    for (let dy = 0; dy < outH; dy++) {
      const py = dy + 0.5;
      let sx = a0 * 0.5 + a1 * py + a2 - 0.5;
      let sy = a3 * 0.5 + a4 * py + a5 - 0.5;
      let outIdx = dy * outW * 4;

      for (let dx = 0; dx < outW; dx++) {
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

        sx += a0;
        sy += a3;
        outIdx += 4;
      }
    }

    return dst;
  }

  for (let dy = 0; dy < outH; dy++) {
    const py = dy + 0.5;
    let numX = h0 * 0.5 + h1 * py + h2;
    let numY = h3 * 0.5 + h4 * py + h5;
    let den = h6 * 0.5 + h7 * py + h8;
    let outIdx = dy * outW * 4;

    for (let dx = 0; dx < outW; dx++) {
      if (den > EPS || den < -EPS) {
        const invDen = 1 / den;
        const sx = numX * invDen - 0.5;
        const sy = numY * invDen - 0.5;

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
      } else if (reused) {
        dst[outIdx] = 0;
        dst[outIdx + 1] = 0;
        dst[outIdx + 2] = 0;
        dst[outIdx + 3] = 0;
      }

      numX += h0;
      numY += h3;
      den += h6;
      outIdx += 4;
    }
  }

  return dst;
}

/**
 * Warps an HTMLCanvasElement. Uses a native Canvas 2D `setTransform` + `drawImage`
 * fast path for pure affine homographies, falling back to `warpPerspectiveRgba`
 * for projective transforms. Optionally reuses a scratch canvas and ImageData buffer.
 */
export function warpPerspectiveCanvas(
  src: HTMLCanvasElement,
  dstToSrc: Matrix3x3,
  outWidth: number,
  outHeight: number,
  options?: WarpPerspectiveCanvasOptions
): HTMLCanvasElement {
  const outW = Math.max(1, Math.round(outWidth));
  const outH = Math.max(1, Math.round(outHeight));

  const scratch = options?.scratch;
  let out: HTMLCanvasElement;
  if (scratch?.canvas) {
    out = scratch.canvas;
    if (out.width !== outW || out.height !== outH) {
      out.width = outW;
      out.height = outH;
    }
  } else {
    out = document.createElement("canvas");
    out.width = outW;
    out.height = outH;
  }

  const outCtx = out.getContext("2d", { willReadFrequently: true })!;

  const hasActiveLens = hasLensCorrection(options?.lens);
  const affineSrcToDst =
    hasActiveLens
      ? null
      : options?.srcToDst !== undefined
        ? isAffineHomography(options.srcToDst)
          ? options.srcToDst
          : null
        : isAffineHomography(dstToSrc)
          ? invertMatrix3x3(dstToSrc)
          : null;

  if (
    affineSrcToDst &&
    isAffineHomography(affineSrcToDst) &&
    typeof outCtx.setTransform === "function" &&
    typeof outCtx.drawImage === "function"
  ) {
    const invH8 = 1 / affineSrcToDst[8];
    outCtx.setTransform(1, 0, 0, 1, 0, 0);
    outCtx.clearRect(0, 0, outW, outH);
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = "high";
    outCtx.setTransform(
      affineSrcToDst[0] * invH8,
      affineSrcToDst[3] * invH8,
      affineSrcToDst[1] * invH8,
      affineSrcToDst[4] * invH8,
      affineSrcToDst[2] * invH8,
      affineSrcToDst[5] * invH8
    );
    outCtx.drawImage(src, 0, 0);
    outCtx.setTransform(1, 0, 0, 1, 0, 0);
    return out;
  }

  const srcCtx = src.getContext("2d", { willReadFrequently: true })!;
  const srcData = srcCtx.getImageData(0, 0, src.width, src.height);

  let outImageData: ImageData;
  if (scratch) {
    if (
      !scratch.imageData ||
      scratch.imageData.width !== outW ||
      scratch.imageData.height !== outH
    ) {
      scratch.imageData =
        typeof outCtx.createImageData === "function"
          ? outCtx.createImageData(outW, outH)
          : new ImageData(outW, outH);
    }
    outImageData = scratch.imageData;
    warpPerspectiveRgba(
      srcData.data,
      src.width,
      src.height,
      dstToSrc,
      outW,
      outH,
      outImageData.data,
      options?.lens
    );
  } else {
    const warpedRgba = warpPerspectiveRgba(
      srcData.data,
      src.width,
      src.height,
      dstToSrc,
      outW,
      outH,
      undefined,
      options?.lens
    );
    outImageData = new ImageData(warpedRgba, outW, outH);
  }

  outCtx.putImageData(outImageData, 0, 0);
  return out;
}

/**
 * Hit-tests the four perspective corner handles using `computeHandleHitRadius` so
 * interactive targets stay at least 12 screen pixels wide at any zoom level.
 */
export function hitTestPerspectiveHandle(
  point: Point,
  quad: Quad | null,
  renderedScale: number,
  screenHitWidth: number = DEFAULT_HANDLE_HIT_SCREEN_PX
): PerspectiveCornerKey | null {
  if (!quad) return null;
  const r = computeHandleHitRadius(renderedScale, screenHitWidth);
  let bestKey: PerspectiveCornerKey | null = null;
  let bestDistSq = Infinity;

  for (let i = 0; i < 4; i++) {
    const corner = quad[i];
    const dx = point.x - corner.x;
    const dy = point.y - corner.y;
    if (Math.abs(dx) <= r && Math.abs(dy) <= r) {
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        bestKey = PERSPECTIVE_CORNER_KEYS[i];
      }
    }
  }

  return bestKey;
}

/**
 * Builds an exact binary inpaint mask (black = transparent corners to fill,
 * white = preserved opaque pixels) for MI-GAN AI Fill edge mode.
 * Returns `{ mask, hasTransparentPixels, bounds }`.
 */
export function buildTransparentCornerMask(canvas: HTMLCanvasElement): {
  mask: HTMLCanvasElement;
  hasTransparentPixels: boolean;
  bounds: Rect | null;
} {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  const src = ctx.getImageData(0, 0, w, h).data;

  const mask = document.createElement("canvas");
  mask.width = w;
  mask.height = h;
  const mctx = mask.getContext("2d", { willReadFrequently: true })!;
  const maskData = mctx.createImageData(w, h);
  const out = maskData.data;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  let hasTransparent = false;

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const isTransparent = src[idx + 3] < 250;
      if (isTransparent) {
        hasTransparent = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = 255;
      } else {
        out[idx] = 255;
        out[idx + 1] = 255;
        out[idx + 2] = 255;
        out[idx + 3] = 255;
      }
    }
  }

  mctx.putImageData(maskData, 0, 0);
  const bounds: Rect | null = hasTransparent
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;
  return { mask, hasTransparentPixels: hasTransparent, bounds };
}

export const STRAIGHTEN_MIN_DEG = -45;
export const STRAIGHTEN_MAX_DEG = 45;

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/** Clamp a straighten angle to [-45, 45] rounded to 0.1 degree, normalizing -0 to 0. */
export function clampStraightenDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  const clamped = Math.max(STRAIGHTEN_MIN_DEG, Math.min(STRAIGHTEN_MAX_DEG, Math.round(deg * 10) / 10));
  return clamped === 0 ? 0 : clamped;
}

/**
 * Parse a Straighten numeric text draft while typing.
 * Returns null for empty or partial numeric strings ("", "-", "-.", ".", "+", "+.")
 * so callers can preserve the user's draft without snapping to 0 mid-edit.
 */
export function parseStraightenDraft(raw: string): number | null {
  const trimmed = raw.trim();
  if (!STRICT_DECIMAL_RE.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return clampStraightenDeg(parsed);
}

/** Commit a Straighten draft on blur/Enter, normalizing to a clamped value and formatted string. */
export function commitStraightenDraft(raw: string, fallbackDeg: number): { value: number; draft: string } {
  const parsed = parseStraightenDraft(raw);
  const value = parsed !== null ? parsed : clampStraightenDeg(fallbackDeg);
  return { value, draft: String(value) };
}


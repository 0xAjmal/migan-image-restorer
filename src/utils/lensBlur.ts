/**
 * Pure, DOM-free monocular depth preprocessing, normalization, and progressive
 * depth-of-field lens blur renderer for Kroma Studio.
 * Safe to import in both Web Workers and unit tests.
 */

export const DEPTH_INPUT_SIZE = 518;
export const LENS_BLUR_PROXY_MAX_EDGE = 640;

const IMAGENET_MEAN = [0.485, 0.456, 0.406] as const;
const IMAGENET_STD = [0.229, 0.224, 0.225] as const;

export interface LensBlurParams {
  /** Aperture blur intensity in [0, 100]. */
  aperturePct: number;
  /** Target focal depth in [0, 100], where 0 = near (closest) and 100 = far (farthest). */
  focusDepthPct: number;
  /** Depth-of-field sharp zone width in [0, 100]. */
  focusRangePct: number;
  /** Specular highlight bokeh boost in [0, 100]. */
  bokehBoostPct: number;
}

export type LensBlurTool = "rack" | "focus" | "blur" | "erase";
export type LensBlurBrushMode = "focus" | "blur" | "erase";

export interface LensBlurBrushParams {
  /** Target refinement strength in [0, 100]. */
  amountPct: number;
  /** Brush diameter in native image pixels. */
  sizePx: number;
  /** Edge softness in [0, 100] (0 = hard edge, 100 = full radial falloff). */
  featherPct: number;
  /** Per-dab build-up rate in [1, 100]. */
  flowPct: number;
  /** Edge-aware luminance & color similarity gating against the brush center. */
  autoMask: boolean;
}

export const DEFAULT_LENS_BLUR_PARAMS: LensBlurParams = {
  aperturePct: 68,
  focusDepthPct: 28,
  focusRangePct: 22,
  bokehBoostPct: 40
};

export const DEFAULT_LENS_BLUR_BRUSH_PARAMS: LensBlurBrushParams = {
  amountPct: 100,
  sizePx: 44,
  featherPct: 60,
  flowPct: 80,
  autoMask: true
};

/**
 * Builds a deterministic cache key for a full-resolution materialized Lens Blur canvas
 * scoped to the active document, source image version, all four blur sliders, and
 * optional depth refinement revision.
 */
export function buildLensBlurCacheKey(
  docId: number | string | null,
  imageVersion: number,
  params: LensBlurParams,
  refineVersion = 0
): string {
  return `${docId ?? ""}:${imageVersion}:${params.aperturePct}:${params.focusDepthPct}:${params.focusRangePct}:${params.bokehBoostPct}:${refineVersion}`;
}

/**
 * Returns true when all four Lens Blur parameters match DEFAULT_LENS_BLUR_PARAMS.
 */
export function isDefaultLensBlurParams(params: LensBlurParams): boolean {
  return (
    params.aperturePct === DEFAULT_LENS_BLUR_PARAMS.aperturePct &&
    params.focusDepthPct === DEFAULT_LENS_BLUR_PARAMS.focusDepthPct &&
    params.focusRangePct === DEFAULT_LENS_BLUR_PARAMS.focusRangePct &&
    params.bokehBoostPct === DEFAULT_LENS_BLUR_PARAMS.bokehBoostPct
  );
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Downscales an RGBA image via bilinear interpolation to `inputSize × inputSize`,
 * applies ImageNet mean/std normalization, and packs into NCHW Float32Array [1, 3, H, W].
 */
export function prepareDepthInput(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  inputSize: number = DEPTH_INPUT_SIZE
): Float32Array<ArrayBuffer> {
  const dstW = Math.max(14, Math.round(inputSize));
  const dstH = Math.max(14, Math.round(inputSize));
  const planeSize = dstW * dstH;
  const tensor = new Float32Array(3 * planeSize);

  if (srcW <= 0 || srcH <= 0 || rgba.length < srcW * srcH * 4) {
    return tensor;
  }

  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;
  const inv255 = 1 / 255;

  const meanR = IMAGENET_MEAN[0];
  const meanG = IMAGENET_MEAN[1];
  const meanB = IMAGENET_MEAN[2];
  const invStdR = 1 / IMAGENET_STD[0];
  const invStdG = 1 / IMAGENET_STD[1];
  const invStdB = 1 / IMAGENET_STD[2];

  for (let dy = 0; dy < dstH; dy++) {
    const sy = clamp((dy + 0.5) * scaleY - 0.5, 0, maxSrcY);
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = clamp((dx + 0.5) * scaleX - 0.5, 0, maxSrcX);
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const r = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) * inv255;
      const g = (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) * inv255;
      const b = (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) * inv255;

      const p = dstRow + dx;
      tensor[p] = (r - meanR) * invStdR;
      tensor[planeSize + p] = (g - meanG) * invStdG;
      tensor[2 * planeSize + p] = (b - meanB) * invStdB;
    }
  }

  return tensor;
}

/**
 * Computes compact aspect-preserving dimensions for storing a normalized depth map
 * (capped at `maxEdge` on the longest side).
 */
export function computeDepthMapDimensions(
  srcW: number,
  srcH: number,
  maxEdge: number = DEPTH_INPUT_SIZE
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(srcW));
  const safeH = Math.max(1, Math.round(srcH));
  const longest = Math.max(safeW, safeH);
  if (longest <= maxEdge) {
    return { width: safeW, height: safeH };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale))
  };
}

/**
 * Normalizes raw monocular inverse-depth predictions (higher = closer, as output by
 * Depth Anything V2) into a single-channel Float32Array in [0, 1] where:
 *   0.0 = nearest (foreground)
 *   1.0 = farthest (background)
 * Resamples bilinearly to `dstW × dstH`.
 */
export function normalizeDepthMap(
  rawDepth: Float32Array,
  rawW: number,
  rawH: number,
  dstW: number,
  dstH: number
): Float32Array<ArrayBuffer> {
  const outW = Math.max(1, Math.round(dstW));
  const outH = Math.max(1, Math.round(dstH));
  const out = new Float32Array(outW * outH);
  const rawCount = rawW * rawH;

  if (rawW <= 0 || rawH <= 0 || rawDepth.length < rawCount) {
    out.fill(0.5);
    return out;
  }

  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < rawCount; i++) {
    const v = rawDepth[i];
    if (!Number.isFinite(v)) continue;
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }

  const range = maxVal - minVal;
  if (!Number.isFinite(range) || range < 1e-6) {
    out.fill(0.5);
    return out;
  }
  const invRange = 1 / range;

  const scaleX = rawW / outW;
  const scaleY = rawH / outH;
  const maxRawX = rawW - 1;
  const maxRawY = rawH - 1;

  for (let y = 0; y < outH; y++) {
    const sy = clamp((y + 0.5) * scaleY - 0.5, 0, maxRawY);
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxRawY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const r0 = y0 * rawW;
    const r1 = y1 * rawW;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sx = clamp((x + 0.5) * scaleX - 0.5, 0, maxRawX);
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxRawX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const v00 = rawDepth[r0 + x0];
      const v10 = rawDepth[r0 + x1];
      const v01 = rawDepth[r1 + x0];
      const v11 = rawDepth[r1 + x1];

      const interp =
        (Number.isFinite(v00) ? v00 : minVal) * wx0 * wy0 +
        (Number.isFinite(v10) ? v10 : minVal) * fx * wy0 +
        (Number.isFinite(v01) ? v01 : minVal) * wx0 * fy +
        (Number.isFinite(v11) ? v11 : minVal) * fx * fy;

      // Invert disparity: high raw value = near (0.0), low raw value = far (1.0)
      out[dstRow + x] = clamp(1 - (interp - minVal) * invRange, 0, 1);
    }
  }

  return out;
}

/**
 * Resamples a normalized [0, 1] depth map to `(dstW, dstH)` via bilinear interpolation.
 */
export function resampleDepthMap(
  depth: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array<ArrayBuffer> {
  const outW = Math.max(1, Math.round(dstW));
  const outH = Math.max(1, Math.round(dstH));
  if (srcW === outW && srcH === outH && depth.length >= outW * outH) {
    return new Float32Array(depth.subarray(0, outW * outH));
  }
  const out = new Float32Array(outW * outH);
  if (srcW <= 0 || srcH <= 0 || depth.length < srcW * srcH) {
    out.fill(0.5);
    return out;
  }

  const scaleX = srcW / outW;
  const scaleY = srcH / outH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let y = 0; y < outH; y++) {
    const sy = clamp((y + 0.5) * scaleY - 0.5, 0, maxSrcY);
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const r0 = y0 * srcW;
    const r1 = y1 * srcW;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sx = clamp((x + 0.5) * scaleX - 0.5, 0, maxSrcX);
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      out[dstRow + x] = clamp(
        depth[r0 + x0] * wx0 * wy0 +
          depth[r0 + x1] * fx * wy0 +
          depth[r1 + x0] * wx0 * fy +
          depth[r1 + x1] * fx * fy,
        0,
        1
      );
    }
  }
  return out;
}

/**
 * Samples the normalized depth [0, 1] at a normalized image coordinate `(normX, normY)`
 * using a 3×3 neighborhood average for stable click-to-focus.
 */
export function sampleDepthAt(
  depth: Float32Array,
  depthW: number,
  depthH: number,
  normX: number,
  normY: number
): number {
  if (depthW <= 0 || depthH <= 0 || depth.length < depthW * depthH) {
    return 0.5;
  }
  const cx = Math.round(clamp(normX, 0, 1) * (depthW - 1));
  const cy = Math.round(clamp(normY, 0, 1) * (depthH - 1));
  let sum = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const y = cy + dy;
    if (y < 0 || y >= depthH) continue;
    const row = y * depthW;
    for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= depthW) continue;
      sum += depth[row + x];
      count += 1;
    }
  }
  return count > 0 ? clamp(sum / count, 0, 1) : 0.5;
}

/**
 * Finds an initial focus point on the closest prominent foreground subject within the
 * central 70% of the frame, returning normalized coordinates and sampled depth.
 */
export function findForegroundFocusPoint(
  depth: Float32Array,
  depthW: number,
  depthH: number
): { x: number; y: number; depth: number } {
  if (depthW <= 0 || depthH <= 0 || depth.length < depthW * depthH) {
    return { x: 0.5, y: 0.5, depth: 0.28 };
  }
  const xMin = Math.floor(depthW * 0.15);
  const xMax = Math.max(xMin + 1, Math.ceil(depthW * 0.85));
  const yMin = Math.floor(depthH * 0.15);
  const yMax = Math.max(yMin + 1, Math.ceil(depthH * 0.85));

  let minDepth = Infinity;
  for (let y = yMin; y < yMax; y++) {
    const row = y * depthW;
    for (let x = xMin; x < xMax; x++) {
      const d = depth[row + x];
      if (d < minDepth) minDepth = d;
    }
  }

  const threshold = Math.min(1, minDepth + 0.08);
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (let y = yMin; y < yMax; y++) {
    const row = y * depthW;
    for (let x = xMin; x < xMax; x++) {
      if (depth[row + x] <= threshold) {
        sumX += x;
        sumY += y;
        count += 1;
      }
    }
  }

  const normX = count > 0 ? clamp(sumX / count / Math.max(1, depthW - 1), 0.1, 0.9) : 0.5;
  const normY = count > 0 ? clamp(sumY / count / Math.max(1, depthH - 1), 0.1, 0.9) : 0.5;
  return {
    x: normX,
    y: normY,
    depth: sampleDepthAt(depth, depthW, depthH, normX, normY)
  };
}

/**
 * Formats a concise focal-plane label for the canvas crosshair badge.
 */
export function formatFocusDepthLabel(focusDepthPct: number): string {
  const pct = clamp(Number.isFinite(focusDepthPct) ? focusDepthPct : 50, 0, 100);
  if (pct < 34) return "Focus · Near";
  if (pct <= 66) return "Focus · Mid";
  return "Focus · Far";
}

/**
 * Resamples a signed [-1, 1] refinement mask to `(dstW, dstH)` via bilinear interpolation.
 */
export function resampleSignedMask(
  mask: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array<ArrayBuffer> {
  const outW = Math.max(1, Math.round(dstW));
  const outH = Math.max(1, Math.round(dstH));
  if (srcW === outW && srcH === outH && mask.length >= outW * outH) {
    const copy = new Float32Array(outW * outH);
    for (let i = 0; i < outW * outH; i++) {
      copy[i] = clamp(mask[i], -1, 1);
    }
    return copy;
  }
  const out = new Float32Array(outW * outH);
  if (srcW <= 0 || srcH <= 0 || mask.length < srcW * srcH) {
    return out;
  }

  const scaleX = srcW / outW;
  const scaleY = srcH / outH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let y = 0; y < outH; y++) {
    const sy = clamp((y + 0.5) * scaleY - 0.5, 0, maxSrcY);
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const r0 = y0 * srcW;
    const r1 = y1 * srcW;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sx = clamp((x + 0.5) * scaleX - 0.5, 0, maxSrcX);
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      out[dstRow + x] = clamp(
        mask[r0 + x0] * wx0 * wy0 +
          mask[r0 + x1] * fx * wy0 +
          mask[r1 + x0] * wx0 * fy +
          mask[r1 + x1] * fx * fy,
        -1,
        1
      );
    }
  }
  return out;
}

/**
 * Returns true if any entry in a signed refinement mask has non-negligible magnitude.
 */
export function hasNonZeroRefinement(mask: Float32Array | null | undefined): boolean {
  if (!mask) return false;
  for (let i = 0; i < mask.length; i++) {
    if (Math.abs(mask[i]) > 1e-4) return true;
  }
  return false;
}

/**
 * Blends a signed refinement value in [-1, 1] into a computed circle-of-confusion radius:
 *  - Negative values (Focus brush) pull CoC smoothly toward 0 (sharp).
 *  - Positive values (Blur brush) push CoC smoothly toward `maxRadiusPx`.
 *  - Zero leaves `baseCoc` unchanged.
 */
export function applyRefinementToCoc(
  baseCoc: number,
  refineValue: number,
  maxRadiusPx: number
): number {
  if (maxRadiusPx <= 0) return 0;
  const r = clamp(Number.isFinite(refineValue) ? refineValue : 0, -1, 1);
  if (r < -1e-4) {
    return clamp(baseCoc * (1 + r), 0, maxRadiusPx);
  }
  if (r > 1e-4) {
    return clamp(baseCoc + (maxRadiusPx - baseCoc) * r, 0, maxRadiusPx);
  }
  return clamp(baseCoc, 0, maxRadiusPx);
}

/**
 * Stamps a single soft circular brush dab into a depth-map-sized signed refinement mask
 * (`Float32Array` in [-1, 1]), optionally gated by Auto Mask color & luminance similarity
 * against the brush center pixel. Returns true if any pixel changed.
 */
export function stampLensBlurRefinementDab(
  mask: Float32Array,
  maskW: number,
  maskH: number,
  imageW: number,
  imageH: number,
  centerNormX: number,
  centerNormY: number,
  mode: LensBlurBrushMode,
  brush: LensBlurBrushParams,
  guideRgba?: Uint8ClampedArray | null,
  guideW?: number,
  guideH?: number
): boolean {
  if (maskW <= 0 || maskH <= 0 || mask.length < maskW * maskH) return false;
  const safeImgW = Math.max(1, imageW);
  const safeImgH = Math.max(1, imageH);
  const radiusPx = Math.max(1, brush.sizePx * 0.5);
  const amount = clamp(Number.isFinite(brush.amountPct) ? brush.amountPct : 100, 0, 100) / 100;
  const feather = clamp(Number.isFinite(brush.featherPct) ? brush.featherPct : 60, 0, 100) / 100;
  const flow = clamp(Number.isFinite(brush.flowPct) ? brush.flowPct : 80, 1, 100) / 100;

  const target = mode === "focus" ? -amount : mode === "blur" ? amount : 0;
  const cxNorm = clamp(centerNormX, 0, 1);
  const cyNorm = clamp(centerNormY, 0, 1);
  const cxImg = cxNorm * safeImgW;
  const cyImg = cyNorm * safeImgH;

  const radiusMaskX = (radiusPx / safeImgW) * maskW;
  const radiusMaskY = (radiusPx / safeImgH) * maskH;
  const xMin = Math.max(0, Math.floor(cxNorm * maskW - radiusMaskX - 1));
  const xMax = Math.min(maskW - 1, Math.ceil(cxNorm * maskW + radiusMaskX + 1));
  const yMin = Math.max(0, Math.floor(cyNorm * maskH - radiusMaskY - 1));
  const yMax = Math.min(maskH - 1, Math.ceil(cyNorm * maskH + radiusMaskY + 1));

  const useAutoMask =
    Boolean(brush.autoMask) &&
    Boolean(guideRgba) &&
    typeof guideW === "number" &&
    typeof guideH === "number" &&
    guideW > 0 &&
    guideH > 0 &&
    (guideRgba?.length ?? 0) >= guideW * guideH * 4;

  let centerR = 0;
  let centerG = 0;
  let centerB = 0;
  let centerLuma = 0;
  const gW = useAutoMask ? (guideW as number) : 0;
  const gH = useAutoMask ? (guideH as number) : 0;
  const gRgba = useAutoMask ? (guideRgba as Uint8ClampedArray) : null;

  if (gRgba) {
    const gx = Math.round(cxNorm * (gW - 1));
    const gy = Math.round(cyNorm * (gH - 1));
    const gIdx = (gy * gW + gx) * 4;
    centerR = gRgba[gIdx] / 255;
    centerG = gRgba[gIdx + 1] / 255;
    centerB = gRgba[gIdx + 2] / 255;
    centerLuma = 0.2126 * centerR + 0.7152 * centerG + 0.0722 * centerB;
  }

  const hardRadius = 1 - feather;
  const invMaskW = 1 / maskW;
  const invMaskH = 1 / maskH;
  const invRadiusPx = 1 / radiusPx;
  let changed = false;

  for (let y = yMin; y <= yMax; y++) {
    const pyNorm = (y + 0.5) * invMaskH;
    const dyPx = pyNorm * safeImgH - cyImg;
    const row = y * maskW;
    const gy = gRgba ? Math.min(gH - 1, Math.max(0, Math.round(pyNorm * (gH - 1)))) : 0;
    const gRow = gy * gW;

    for (let x = xMin; x <= xMax; x++) {
      const pxNorm = (x + 0.5) * invMaskW;
      const dxPx = pxNorm * safeImgW - cxImg;
      const normDist = Math.hypot(dxPx, dyPx) * invRadiusPx;
      if (normDist >= 1) continue;

      const radialWeight =
        normDist <= hardRadius ? 1 : 1 - smoothstep(hardRadius, 1, normDist);
      if (radialWeight <= 1e-4) continue;

      let edgeGate = 1;
      if (gRgba) {
        const gx = Math.min(gW - 1, Math.max(0, Math.round(pxNorm * (gW - 1))));
        const gIdx = (gRow + gx) * 4;
        const pr = gRgba[gIdx] / 255;
        const pg = gRgba[gIdx + 1] / 255;
        const pb = gRgba[gIdx + 2] / 255;
        const dr = pr - centerR;
        const dg = pg - centerG;
        const db = pb - centerB;
        const colorDist = Math.sqrt(0.299 * dr * dr + 0.587 * dg * dg + 0.114 * db * db);
        const pLuma = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
        const lumaDist = Math.abs(pLuma - centerLuma);
        const diff = Math.max(colorDist, lumaDist * 0.85);
        edgeGate = 1 - smoothstep(0.08, 0.24, diff);
        if (edgeGate <= 1e-4) continue;
      }

      const alpha = radialWeight * flow * edgeGate;
      const idx = row + x;
      const prev = mask[idx];
      let next = clamp(prev + (target - prev) * alpha, -1, 1);
      if (mode === "erase" && Math.abs(next) < 1e-3) {
        next = 0;
      }
      if (Math.abs(next - prev) > 1e-5) {
        mask[idx] = next;
        changed = true;
      }
    }
  }

  return changed;
}

/**
 * Stamps interpolated brush dabs along a normalized stroke segment from
 * `(fromNormX, fromNormY)` to `(toNormX, toNormY)` so fast pointer movement
 * produces smooth, continuous refinement strokes.
 */
export function stampLensBlurRefinementStroke(
  mask: Float32Array,
  maskW: number,
  maskH: number,
  imageW: number,
  imageH: number,
  fromNormX: number,
  fromNormY: number,
  toNormX: number,
  toNormY: number,
  mode: LensBlurBrushMode,
  brush: LensBlurBrushParams,
  guideRgba?: Uint8ClampedArray | null,
  guideW?: number,
  guideH?: number
): boolean {
  const safeImgW = Math.max(1, imageW);
  const safeImgH = Math.max(1, imageH);
  const dxPx = (toNormX - fromNormX) * safeImgW;
  const dyPx = (toNormY - fromNormY) * safeImgH;
  const distPx = Math.hypot(dxPx, dyPx);
  const stepPx = Math.max(2, brush.sizePx * 0.22);
  const steps = Math.max(1, Math.ceil(distPx / stepPx));

  let changed = false;
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    const nx = fromNormX + (toNormX - fromNormX) * t;
    const ny = fromNormY + (toNormY - fromNormY) * t;
    if (
      stampLensBlurRefinementDab(
        mask,
        maskW,
        maskH,
        safeImgW,
        safeImgH,
        nx,
        ny,
        mode,
        brush,
        guideRgba,
        guideW,
        guideH
      )
    ) {
      changed = true;
    }
  }
  return changed;
}

/**
 * Renders the normalized depth map as a three-zone color-coded Visualize Depth
 * overlay:
 *  - Near depth (closer than focal plane): warm amber
 *  - Active in-focus band: bright cyan
 *  - Far depth (farther than focal plane): deep violet
 * Reflects painted Focus and Blur refinement strokes live when `refineMask` is provided.
 */
export function renderDepthMapPreview(
  depth: Float32Array,
  depthW: number,
  depthH: number,
  outW: number,
  outH: number,
  params: Pick<LensBlurParams, "focusDepthPct" | "focusRangePct"> = DEFAULT_LENS_BLUR_PARAMS,
  refineMask?: Float32Array | null
): Uint8ClampedArray<ArrayBuffer> {
  const w = Math.max(1, Math.round(outW));
  const h = Math.max(1, Math.round(outH));
  const resampled = resampleDepthMap(depth, depthW, depthH, w, h);
  const hasRefine = Boolean(refineMask && refineMask.length >= depthW * depthH);
  const resampledRefine = hasRefine
    ? resampleSignedMask(refineMask as Float32Array, depthW, depthH, w, h)
    : null;

  const focusDepth01 = clamp(Number.isFinite(params.focusDepthPct) ? params.focusDepthPct : 28, 0, 100) / 100;
  const focusRange01 = clamp(Number.isFinite(params.focusRangePct) ? params.focusRangePct : 22, 0, 100) / 100;
  const halfRange = clamp(focusRange01, 0, 1) * 0.45;
  const span = Math.max(0.05, 1 - halfRange);

  // Palette (RGB): In Focus = bright cyan, Near = warm amber, Far = deep violet
  const cyanR = 34;
  const cyanG = 211;
  const cyanB = 238;

  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const d = resampled[i];
    const dist = Math.abs(d - focusDepth01);
    const baseOof = dist <= halfRange ? 0 : clamp((dist - halfRange) / span, 0, 1);
    const r = resampledRefine ? resampledRefine[i] : 0;

    let effectiveOof = baseOof;
    if (r < -1e-4) {
      effectiveOof = baseOof * (1 + r);
    } else if (r > 1e-4) {
      effectiveOof = baseOof + (1 - baseOof) * r;
    }

    const zoneBlend = smoothstep(0.02, 0.24, effectiveOof);
    const isNear = d < focusDepth01;

    let zoneR: number;
    let zoneG: number;
    let zoneB: number;
    if (isNear) {
      // Warm amber gradient: brighter gold near focal edge -> richer warm amber closest to camera
      const nearT = clamp(1 - d / Math.max(0.05, focusDepth01), 0, 1);
      zoneR = 251 - nearT * 16;
      zoneG = 191 - nearT * 42;
      zoneB = 36 - nearT * 20;
    } else {
      // Deep violet gradient: luminous violet near focal edge -> deeper violet farthest away
      const farT = clamp((d - focusDepth01) / Math.max(0.05, 1 - focusDepth01), 0, 1);
      zoneR = 139 - farT * 52;
      zoneG = 92 - farT * 56;
      zoneB = 246 - farT * 68;
    }

    const idx = i * 4;
    rgba[idx] = clamp(Math.round(cyanR + (zoneR - cyanR) * zoneBlend), 0, 255);
    rgba[idx + 1] = clamp(Math.round(cyanG + (zoneG - cyanG) * zoneBlend), 0, 255);
    rgba[idx + 2] = clamp(Math.round(cyanB + (zoneB - cyanB) * zoneBlend), 0, 255);
    rgba[idx + 3] = 255;
  }
  return rgba;
}

/**
 * Computes the circle-of-confusion radius (in pixels) for a pixel at `depth01`
 * given `focusDepth01`, `focusRange01`, and `maxRadiusPx`.
 */
export function computeCircleOfConfusion(
  depth01: number,
  focusDepth01: number,
  focusRange01: number,
  maxRadiusPx: number
): number {
  if (maxRadiusPx <= 0) return 0;
  const dist = Math.abs(depth01 - focusDepth01);
  const halfRange = clamp(focusRange01, 0, 1) * 0.45;
  if (dist <= halfRange) return 0;
  const span = Math.max(0.05, 1 - halfRange);
  const t = clamp((dist - halfRange) / span, 0, 1);
  return Math.pow(t, 1.15) * maxRadiusPx;
}

// Precomputed concentric-ring disc tap coordinates in unit circle [-1, 1]^2,
// stored as flattened Float32Array offset tables to avoid per-tap object lookups.
interface FlattenedDiscTaps {
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  readonly count: number;
}

function buildFlattenedDiscTaps(
  rings: readonly { radius: number; count: number; angleOffset: number }[]
): FlattenedDiscTaps {
  let total = 0;
  for (const ring of rings) total += ring.count;
  const dx = new Float32Array(total);
  const dy = new Float32Array(total);
  let offset = 0;
  for (const ring of rings) {
    for (let i = 0; i < ring.count; i++) {
      const angle = ring.angleOffset + (i / ring.count) * Math.PI * 2;
      dx[offset] = Math.cos(angle) * ring.radius;
      dy[offset] = Math.sin(angle) * ring.radius;
      offset += 1;
    }
  }
  return { dx, dy, count: total };
}

const SMALL_DISC_TAPS = buildFlattenedDiscTaps([
  { radius: 0.65, count: 6, angleOffset: 0.25 }
]);

const MEDIUM_DISC_TAPS = buildFlattenedDiscTaps([
  { radius: 0.45, count: 6, angleOffset: 0.2 },
  { radius: 0.88, count: 12, angleOffset: 0.45 }
]);

const LARGE_DISC_TAPS = buildFlattenedDiscTaps([
  { radius: 0.34, count: 6, angleOffset: 0.15 },
  { radius: 0.68, count: 12, angleOffset: 0.35 },
  { radius: 0.96, count: 18, angleOffset: 0.55 }
]);

const HALF_RES_DISC_TAPS = buildFlattenedDiscTaps([
  { radius: 0.45, count: 4, angleOffset: 0.2 },
  { radius: 0.88, count: 8, angleOffset: 0.45 }
]);

// 2048-entry LUT for t^1.15 on [0, 1] to avoid millions of Math.pow calls per frame.
const COC_POW_LUT_SIZE = 2048;
const COC_POW_LUT_MAX = COC_POW_LUT_SIZE - 1;
const COC_POW_LUT = (() => {
  const lut = new Float32Array(COC_POW_LUT_SIZE);
  for (let i = 0; i < COC_POW_LUT_SIZE; i++) {
    lut[i] = Math.pow(i / COC_POW_LUT_MAX, 1.15);
  }
  return lut;
})();

const DEPTH_TOLERANCE = 0.045;
const INV_BLEED_SPAN = 1 / 0.6; // 1 / (0.85 - 0.25)
const LARGE_COC_THRESHOLD = 6.5;
const HALF_RES_GATHER_MIN_COC = 4.5;
const MIN_HALF_RES_EDGE = 8;

export interface LensBlurContext {
  /**
   * Renders depth-of-field lens blur reusing cached depth maps, highlight luminance
   * ramps, CoC buffers, half-res bokeh buffers, and the output RGBA buffer across
   * repeated calls with the same source image and depth map.
   */
  render(
    srcRgba: Uint8ClampedArray,
    width: number,
    height: number,
    depth: Float32Array,
    depthW: number,
    depthH: number,
    params: LensBlurParams,
    shouldCancel?: () => boolean,
    refineMask?: Float32Array | null
  ): Uint8ClampedArray<ArrayBuffer>;
  /** Clears all cached source/depth associations and forces recomputation on the next call. */
  reset(): void;
}

export interface LensBlurChunkedOptions {
  rowsPerChunk?: number;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (completedRows: number, totalRows: number) => void;
  context?: LensBlurContext;
  refineMask?: Float32Array | null;
}

interface LensBlurPreparedState {
  w: number;
  h: number;
  hw: number;
  hh: number;
  pixelCount: number;
  srcRgba: Uint8ClampedArray;
  depthMap: Float32Array;
  refineMap: Float32Array | null;
  cocMap: Float32Array;
  highlightWeight: Float32Array | null;
  /** Interleaved premultiplied half-res samples: [r*w, g*w, b*w, w] per half-res texel. */
  halfPre: Float32Array;
  halfDepth: Float32Array;
  halfCoc: Float32Array;
  /** Interleaved 4-byte-aligned [r, g, b, 0] half-res bokeh gather output. */
  halfOutRgba: Uint8Array;
  out: Uint8ClampedArray<ArrayBuffer>;
  useHalfRes: boolean;
  passthrough: boolean;
}

interface LensBlurContextInternal extends LensBlurContext {
  prepare(
    srcRgba: Uint8ClampedArray,
    width: number,
    height: number,
    depth: Float32Array,
    depthW: number,
    depthH: number,
    params: LensBlurParams,
    refineMask?: Float32Array | null
  ): LensBlurPreparedState;
}

function createLensBlurAbortError(): Error {
  const err = new Error("Lens blur cancelled.");
  err.name = "AbortError";
  return err;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

function resampleDepthMapInto(
  depth: Float32Array,
  srcW: number,
  srcH: number,
  out: Float32Array,
  outW: number,
  outH: number
): void {
  const pixelCount = outW * outH;
  if (srcW === outW && srcH === outH && depth.length >= pixelCount) {
    out.set(depth.subarray(0, pixelCount));
    return;
  }
  if (srcW <= 0 || srcH <= 0 || depth.length < srcW * srcH) {
    out.fill(0.5, 0, pixelCount);
    return;
  }

  const scaleX = srcW / outW;
  const scaleY = srcH / outH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let y = 0; y < outH; y++) {
    const sy = clamp((y + 0.5) * scaleY - 0.5, 0, maxSrcY);
    const y0 = Math.floor(sy);
    const y1 = y0 + 1 <= maxSrcY ? y0 + 1 : maxSrcY;
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const r0 = y0 * srcW;
    const r1 = y1 * srcW;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sx = clamp((x + 0.5) * scaleX - 0.5, 0, maxSrcX);
      const x0 = Math.floor(sx);
      const x1 = x0 + 1 <= maxSrcX ? x0 + 1 : maxSrcX;
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const v =
        depth[r0 + x0] * wx0 * wy0 +
        depth[r0 + x1] * fx * wy0 +
        depth[r1 + x0] * wx0 * fy +
        depth[r1 + x1] * fx * fy;
      out[dstRow + x] = v < 0 ? 0 : v > 1 ? 1 : v;
    }
  }
}

function computeHighlightWeightDirectInto(
  srcRgba: Uint8ClampedArray,
  highlightWeight: Float32Array,
  pixelCount: number,
  bokehGain: number
): void {
  const inv255 = 1 / 255;
  const invSpan = 1 / 0.3; // 1 / (0.98 - 0.68)
  for (let i = 0; i < pixelCount; i++) {
    const idx = i << 2;
    const luma = (0.2126 * srcRgba[idx] + 0.7152 * srcRgba[idx + 1] + 0.0722 * srcRgba[idx + 2]) * inv255;
    if (luma <= 0.68) {
      highlightWeight[i] = 1;
    } else if (luma >= 0.98) {
      highlightWeight[i] = 1 + bokehGain;
    } else {
      const t = (luma - 0.68) * invSpan;
      const s = t * t * (3 - 2 * t);
      highlightWeight[i] = 1 + bokehGain * s * s;
    }
  }
}

function computeHighlightRampSqInto(
  srcRgba: Uint8ClampedArray,
  rampSq: Float32Array,
  pixelCount: number
): void {
  const inv255 = 1 / 255;
  const invSpan = 1 / 0.3; // 1 / (0.98 - 0.68)
  for (let i = 0; i < pixelCount; i++) {
    const idx = i << 2;
    const luma = (0.2126 * srcRgba[idx] + 0.7152 * srcRgba[idx + 1] + 0.0722 * srcRgba[idx + 2]) * inv255;
    if (luma <= 0.68) {
      rampSq[i] = 0;
    } else if (luma >= 0.98) {
      rampSq[i] = 1;
    } else {
      const t = (luma - 0.68) * invSpan;
      const s = t * t * (3 - 2 * t);
      rampSq[i] = s * s;
    }
  }
}

function resampleSignedMaskInto(
  mask: Float32Array,
  srcW: number,
  srcH: number,
  out: Float32Array,
  outW: number,
  outH: number
): void {
  const pixelCount = outW * outH;
  if (srcW === outW && srcH === outH && mask.length >= pixelCount) {
    out.set(mask.subarray(0, pixelCount));
    return;
  }
  if (srcW <= 0 || srcH <= 0 || mask.length < srcW * srcH) {
    out.fill(0, 0, pixelCount);
    return;
  }

  const scaleX = srcW / outW;
  const scaleY = srcH / outH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let y = 0; y < outH; y++) {
    const sy = clamp((y + 0.5) * scaleY - 0.5, 0, maxSrcY);
    const y0 = Math.floor(sy);
    const y1 = y0 + 1 <= maxSrcY ? y0 + 1 : maxSrcY;
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const r0 = y0 * srcW;
    const r1 = y1 * srcW;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sx = clamp((x + 0.5) * scaleX - 0.5, 0, maxSrcX);
      const x0 = Math.floor(sx);
      const x1 = x0 + 1 <= maxSrcX ? x0 + 1 : maxSrcX;
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const v =
        mask[r0 + x0] * wx0 * wy0 +
        mask[r0 + x1] * fx * wy0 +
        mask[r1 + x0] * wx0 * fy +
        mask[r1 + x1] * fx * fy;
      out[dstRow + x] = v < -1 ? -1 : v > 1 ? 1 : v;
    }
  }
}

function computeCocMapInto(
  depthMap: Float32Array,
  cocMap: Float32Array,
  pixelCount: number,
  focusDepth01: number,
  focusRange01: number,
  maxRadiusPx: number,
  refineMap?: Float32Array | null
): boolean {
  const halfRange = clamp(focusRange01, 0, 1) * 0.45;
  const span = Math.max(0.05, 1 - halfRange);
  const invSpan = 1 / span;
  let hasLargeCoc = false;

  if (refineMap) {
    for (let i = 0; i < pixelCount; i++) {
      const dist = Math.abs(depthMap[i] - focusDepth01);
      let baseCoc = 0;
      if (dist > halfRange) {
        let t = (dist - halfRange) * invSpan;
        if (t > 1) t = 1;
        baseCoc = COC_POW_LUT[(t * COC_POW_LUT_MAX + 0.5) | 0] * maxRadiusPx;
      }
      const coc = applyRefinementToCoc(baseCoc, refineMap[i], maxRadiusPx);
      cocMap[i] = coc;
      if (coc >= LARGE_COC_THRESHOLD) {
        hasLargeCoc = true;
      }
    }
    return hasLargeCoc;
  }

  for (let i = 0; i < pixelCount; i++) {
    const dist = Math.abs(depthMap[i] - focusDepth01);
    if (dist <= halfRange) {
      cocMap[i] = 0;
    } else {
      let t = (dist - halfRange) * invSpan;
      if (t > 1) t = 1;
      const coc = COC_POW_LUT[(t * COC_POW_LUT_MAX + 0.5) | 0] * maxRadiusPx;
      cocMap[i] = coc;
      if (coc >= LARGE_COC_THRESHOLD) {
        hasLargeCoc = true;
      }
    }
  }
  return hasLargeCoc;
}

/**
 * Downsamples full-res RGBA, depth, CoC, and optional highlight weights 2x2 into
 * half-resolution premultiplied buffers `[r*w, g*w, b*w, w]`. Sharp foreground
 * pixels (CoC < 0.35) are excluded from mixed blocks so foreground color cannot
 * contaminate blurred background texels.
 */
function downsampleHalfResStrip(
  state: LensBlurPreparedState,
  hyStart: number,
  hyEnd: number
): void {
  const {
    w,
    h,
    hw,
    srcRgba,
    depthMap,
    cocMap,
    highlightWeight,
    halfPre,
    halfDepth,
    halfCoc
  } = state;
  const maxX = w - 1;
  const maxY = h - 1;

  for (let hy = hyStart; hy < hyEnd; hy++) {
    const y0 = hy << 1;
    const y1 = y0 + 1 <= maxY ? y0 + 1 : maxY;
    const row0 = y0 * w;
    const row1 = y1 * w;
    const halfRow = hy * hw;

    for (let hx = 0; hx < hw; hx++) {
      const x0 = hx << 1;
      const x1 = x0 + 1 <= maxX ? x0 + 1 : maxX;
      const p0 = row0 + x0;
      const p1 = row0 + x1;
      const p2 = row1 + x0;
      const p3 = row1 + x1;

      const c0 = cocMap[p0];
      const c1 = cocMap[p1];
      const c2 = cocMap[p2];
      const c3 = cocMap[p3];

      const hp = halfRow + hx;
      const h4 = hp << 2;

      // Fast path 1: all 4 pixels are blurred (interior background/foreground)
      if (c0 >= 0.35 && c1 >= 0.35 && c2 >= 0.35 && c3 >= 0.35) {
        const i0 = p0 << 2;
        const i1 = p1 << 2;
        const i2 = p2 << 2;
        const i3 = p3 << 2;
        if (highlightWeight) {
          const w0 = c0 > 0.5 ? highlightWeight[p0] : 1;
          const w1 = c1 > 0.5 ? highlightWeight[p1] : 1;
          const w2 = c2 > 0.5 ? highlightWeight[p2] : 1;
          const w3 = c3 > 0.5 ? highlightWeight[p3] : 1;
          halfPre[h4] = (srcRgba[i0] * w0 + srcRgba[i1] * w1 + srcRgba[i2] * w2 + srcRgba[i3] * w3) * 0.25;
          halfPre[h4 + 1] = (srcRgba[i0 + 1] * w0 + srcRgba[i1 + 1] * w1 + srcRgba[i2 + 1] * w2 + srcRgba[i3 + 1] * w3) * 0.25;
          halfPre[h4 + 2] = (srcRgba[i0 + 2] * w0 + srcRgba[i1 + 2] * w1 + srcRgba[i2 + 2] * w2 + srcRgba[i3 + 2] * w3) * 0.25;
          halfPre[h4 + 3] = (w0 + w1 + w2 + w3) * 0.25;
        } else {
          halfPre[h4] = (srcRgba[i0] + srcRgba[i1] + srcRgba[i2] + srcRgba[i3]) * 0.25;
          halfPre[h4 + 1] = (srcRgba[i0 + 1] + srcRgba[i1 + 1] + srcRgba[i2 + 1] + srcRgba[i3 + 1]) * 0.25;
          halfPre[h4 + 2] = (srcRgba[i0 + 2] + srcRgba[i1 + 2] + srcRgba[i2 + 2] + srcRgba[i3 + 2]) * 0.25;
          halfPre[h4 + 3] = 1;
        }
        halfDepth[hp] = (depthMap[p0] + depthMap[p1] + depthMap[p2] + depthMap[p3]) * 0.25;
        halfCoc[hp] = (c0 + c1 + c2 + c3) * 0.25;
        continue;
      }

      // Fast path 2: all 4 pixels are sharp (in-focus subject)
      if (c0 < 0.35 && c1 < 0.35 && c2 < 0.35 && c3 < 0.35) {
        const d0 = depthMap[p0];
        const d1 = depthMap[p1];
        const d2 = depthMap[p2];
        const d3 = depthMap[p3];
        let minD = d0 < d1 ? d0 : d1;
        if (d2 < minD) minD = d2;
        if (d3 < minD) minD = d3;
        halfDepth[hp] = minD;
        halfCoc[hp] = 0;

        const i0 = p0 << 2;
        const i1 = p1 << 2;
        const i2 = p2 << 2;
        const i3 = p3 << 2;
        halfPre[h4] = (srcRgba[i0] + srcRgba[i1] + srcRgba[i2] + srcRgba[i3]) * 0.25;
        halfPre[h4 + 1] = (srcRgba[i0 + 1] + srcRgba[i1 + 1] + srcRgba[i2 + 1] + srcRgba[i3 + 1]) * 0.25;
        halfPre[h4 + 2] = (srcRgba[i0 + 2] + srcRgba[i1 + 2] + srcRgba[i2 + 2] + srcRgba[i3 + 2]) * 0.25;
        halfPre[h4 + 3] = 1;
        continue;
      }

      // Boundary block: accumulate only blurred pixels so sharp foreground does not bleed
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumW = 0;
      let sumD = 0;
      let sumC = 0;
      let blurredCount = 0;

      if (c0 >= 0.35) {
        const w0 = highlightWeight && c0 > 0.5 ? highlightWeight[p0] : 1;
        const i0 = p0 << 2;
        sumR += srcRgba[i0] * w0;
        sumG += srcRgba[i0 + 1] * w0;
        sumB += srcRgba[i0 + 2] * w0;
        sumW += w0;
        sumD += depthMap[p0];
        sumC += c0;
        blurredCount += 1;
      }
      if (c1 >= 0.35) {
        const w1 = highlightWeight && c1 > 0.5 ? highlightWeight[p1] : 1;
        const i1 = p1 << 2;
        sumR += srcRgba[i1] * w1;
        sumG += srcRgba[i1 + 1] * w1;
        sumB += srcRgba[i1 + 2] * w1;
        sumW += w1;
        sumD += depthMap[p1];
        sumC += c1;
        blurredCount += 1;
      }
      if (c2 >= 0.35) {
        const w2 = highlightWeight && c2 > 0.5 ? highlightWeight[p2] : 1;
        const i2 = p2 << 2;
        sumR += srcRgba[i2] * w2;
        sumG += srcRgba[i2 + 1] * w2;
        sumB += srcRgba[i2 + 2] * w2;
        sumW += w2;
        sumD += depthMap[p2];
        sumC += c2;
        blurredCount += 1;
      }
      if (c3 >= 0.35) {
        const w3 = highlightWeight && c3 > 0.5 ? highlightWeight[p3] : 1;
        const i3 = p3 << 2;
        sumR += srcRgba[i3] * w3;
        sumG += srcRgba[i3 + 1] * w3;
        sumB += srcRgba[i3 + 2] * w3;
        sumW += w3;
        sumD += depthMap[p3];
        sumC += c3;
        blurredCount += 1;
      }

      const invCount = 1 / blurredCount;
      halfPre[h4] = sumR * invCount;
      halfPre[h4 + 1] = sumG * invCount;
      halfPre[h4 + 2] = sumB * invCount;
      halfPre[h4 + 3] = sumW * invCount;
      halfDepth[hp] = sumD * invCount;
      halfCoc[hp] = sumC * invCount;
    }
  }
}

/**
 * Evaluates the large-CoC bokeh disc gather on a horizontal strip of the
 * half-resolution premultiplied buffer. Each half-res texel covers a 2x2 area,
 * so the 12-tap half-res disc kernel spans an equivalent footprint to 48
 * full-res pixels while eliminating per-tap highlight multiplications.
 */
function gatherHalfResBokehStrip(
  state: LensBlurPreparedState,
  hyStart: number,
  hyEnd: number
): void {
  const { hw, hh, halfPre, halfDepth, halfCoc, halfOutRgba, refineMap } = state;
  const hasRefine = refineMap !== null;
  const maxHx = hw - 1;
  const maxHy = hh - 1;
  const tapDx = HALF_RES_DISC_TAPS.dx;
  const tapDy = HALF_RES_DISC_TAPS.dy;
  const tapCount = HALF_RES_DISC_TAPS.count;

  for (let hy = hyStart; hy < hyEnd; hy++) {
    const row = hy * hw;
    for (let hx = 0; hx < hw; hx++) {
      const hp = row + hx;
      const centerCoc = halfCoc[hp];
      if (centerCoc < HALF_RES_GATHER_MIN_COC) continue;

      const depthCutoff = halfDepth[hp] - DEPTH_TOLERANCE;
      const invCenterCoc = 1 / centerCoc;
      const radiusHalf = centerCoc * 0.5;
      const h4 = hp << 2;

      let sumR = halfPre[h4];
      let sumG = halfPre[h4 + 1];
      let sumB = halfPre[h4 + 2];
      let sumW = halfPre[h4 + 3];

      for (let t = 0; t < tapCount; t++) {
        let cx = (hx + tapDx[t] * radiusHalf + 0.5) | 0;
        let cy = (hy + tapDy[t] * radiusHalf + 0.5) | 0;
        if (cx < 0) cx = 0;
        else if (cx > maxHx) cx = maxHx;
        if (cy < 0) cy = 0;
        else if (cy > maxHy) cy = maxHy;
        const q = cy * hw + cx;
        const q4 = q << 2;

        if (halfDepth[q] >= depthCutoff && (!hasRefine || halfCoc[q] >= 0.35)) {
          sumR += halfPre[q4];
          sumG += halfPre[q4 + 1];
          sumB += halfPre[q4 + 2];
          sumW += halfPre[q4 + 3];
        } else {
          const u = (halfCoc[q] * invCenterCoc - 0.25) * INV_BLEED_SPAN;
          if (u <= 0.0185) continue;
          const gate = u >= 1 ? 1 : u * u * (3 - 2 * u);
          sumR += halfPre[q4] * gate;
          sumG += halfPre[q4 + 1] * gate;
          sumB += halfPre[q4 + 2] * gate;
          sumW += halfPre[q4 + 3] * gate;
        }
      }

      const invW = 1 / (sumW > 1e-6 ? sumW : 1e-6);
      const r = (sumR * invW + 0.5) | 0;
      const g = (sumG * invW + 0.5) | 0;
      const b = (sumB * invW + 0.5) | 0;
      halfOutRgba[h4] = r < 0 ? 0 : r > 255 ? 255 : r;
      halfOutRgba[h4 + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      halfOutRgba[h4 + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  }
}

function gatherFullResPixel(
  srcRgba: Uint8ClampedArray,
  depthMap: Float32Array,
  refineMap: Float32Array | null,
  cocMap: Float32Array,
  highlightWeight: Float32Array | null,
  out: Uint8ClampedArray,
  w: number,
  maxX: number,
  maxY: number,
  x: number,
  y: number,
  p: number,
  idx: number,
  centerCoc: number,
  centerDepth: number,
  taps: FlattenedDiscTaps
): void {
  const depthCutoff = centerDepth - DEPTH_TOLERANCE;
  const centerRefine = refineMap ? refineMap[p] : 0;
  const invCenterCoc = 1 / (centerCoc > 0.5 ? centerCoc : 0.5);
  const centerBoost = highlightWeight && centerCoc > 0.5 ? highlightWeight[p] : 1;

  let sumR = srcRgba[idx] * centerBoost;
  let sumG = srcRgba[idx + 1] * centerBoost;
  let sumB = srcRgba[idx + 2] * centerBoost;
  let sumW = centerBoost;

  const tapDx = taps.dx;
  const tapDy = taps.dy;
  const tapCount = taps.count;

  for (let t = 0; t < tapCount; t++) {
    let cx = Math.round(x + tapDx[t] * centerCoc);
    let cy = Math.round(y + tapDy[t] * centerCoc);
    if (cx < 0) cx = 0;
    else if (cx > maxX) cx = maxX;
    if (cy < 0) cy = 0;
    else if (cy > maxY) cy = maxY;
    const q = cy * w + cx;

    const sampleDepth = depthMap[q];
    let weight = 1;
    const isSharpEdgeNeighbor =
      sampleDepth < depthCutoff ||
      (refineMap !== null &&
        ((refineMap[q] < -0.25 && centerRefine >= -0.05) ||
          (centerRefine > 0.15 && refineMap[q] < centerRefine - 0.15)));
    if (isSharpEdgeNeighbor) {
      const u = (cocMap[q] * invCenterCoc - 0.25) * INV_BLEED_SPAN;
      if (u <= 0.0185) continue;
      weight = u >= 1 ? 1 : u * u * (3 - 2 * u);
    }

    const qIdx = q << 2;
    if (highlightWeight && cocMap[q] > 0.5) {
      weight *= highlightWeight[q];
      sumR += srcRgba[qIdx] * weight;
      sumG += srcRgba[qIdx + 1] * weight;
      sumB += srcRgba[qIdx + 2] * weight;
      sumW += weight;
    } else if (weight === 1) {
      sumR += srcRgba[qIdx];
      sumG += srcRgba[qIdx + 1];
      sumB += srcRgba[qIdx + 2];
      sumW += 1;
    } else {
      sumR += srcRgba[qIdx] * weight;
      sumG += srcRgba[qIdx + 1] * weight;
      sumB += srcRgba[qIdx + 2] * weight;
      sumW += weight;
    }
  }

  const invW = 1 / (sumW > 1e-6 ? sumW : 1e-6);
  const r = (sumR * invW + 0.5) | 0;
  const g = (sumG * invW + 0.5) | 0;
  const b = (sumB * invW + 0.5) | 0;
  out[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
  out[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
  out[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  out[idx + 3] = srcRgba[idx + 3];
}

function processFullResStrip(
  state: LensBlurPreparedState,
  yStart: number,
  yEnd: number,
  shouldCancel?: () => boolean
): boolean {
  const {
    w,
    h,
    hw,
    hh,
    srcRgba,
    depthMap,
    refineMap,
    cocMap,
    highlightWeight,
    halfDepth,
    halfCoc,
    halfOutRgba,
    out,
    useHalfRes
  } = state;
  const maxX = w - 1;
  const maxY = h - 1;
  const maxHx = hw - 1;
  const maxHy = hh - 1;
  const src32 =
    srcRgba.byteOffset % 4 === 0 && srcRgba.byteLength >= w * h * 4
      ? new Uint32Array(srcRgba.buffer, srcRgba.byteOffset, w * h)
      : null;
  const out32 = src32 ? new Uint32Array(out.buffer, out.byteOffset, w * h) : null;

  for (let y = yStart; y < yEnd; y++) {
    if (shouldCancel && (y & 31) === 0 && shouldCancel()) {
      return false;
    }
    const row = y * w;

    // Precompute integer half-res bilinear Y coordinates (quarter-pixel weights in {0,1,3,4})
    let hy0 = 0;
    let hy1 = 0;
    let fy4 = 0;
    let wy0_4 = 4;
    let hRow0 = 0;
    let hRow1 = 0;
    if (useHalfRes) {
      if (y === 0) {
        hy0 = 0;
        hy1 = 0;
        fy4 = 0;
        wy0_4 = 4;
      } else {
        hy0 = (y - 1) >> 1;
        if (hy0 >= maxHy) {
          hy0 = maxHy;
          hy1 = maxHy;
          fy4 = 0;
          wy0_4 = 4;
        } else {
          hy1 = hy0 + 1;
          fy4 = (y & 1) !== 0 ? 1 : 3;
          wy0_4 = 4 - fy4;
        }
      }
      hRow0 = hy0 * hw;
      hRow1 = hy1 * hw;
    }

    for (let x = 0; x < w; x++) {
      const p = row + x;
      const centerCoc = cocMap[p];

      if (centerCoc < 0.35) {
        if (src32 && out32) {
          out32[p] = src32[p];
        } else {
          const idx = p << 2;
          out[idx] = srcRgba[idx];
          out[idx + 1] = srcRgba[idx + 1];
          out[idx + 2] = srcRgba[idx + 2];
          out[idx + 3] = srcRgba[idx + 3];
        }
        continue;
      }

      const idx = p << 2;
      const centerDepth = depthMap[p];

      if (useHalfRes && centerCoc >= LARGE_COC_THRESHOLD) {
        let hx0: number;
        let hx1: number;
        let fx4: number;
        let wx0_4: number;
        if (x === 0) {
          hx0 = 0;
          hx1 = 0;
          fx4 = 0;
          wx0_4 = 4;
        } else {
          hx0 = (x - 1) >> 1;
          if (hx0 >= maxHx) {
            hx0 = maxHx;
            hx1 = maxHx;
            fx4 = 0;
            wx0_4 = 4;
          } else {
            hx1 = hx0 + 1;
            fx4 = (x & 1) !== 0 ? 1 : 3;
            wx0_4 = 4 - fx4;
          }
        }

        const q00 = hRow0 + hx0;
        const q10 = hRow0 + hx1;
        const q01 = hRow1 + hx0;
        const q11 = hRow1 + hx1;

        const c00 = halfCoc[q00];
        const c10 = halfCoc[q10];
        const c01 = halfCoc[q01];
        const c11 = halfCoc[q11];

        const depthCutoff = centerDepth - DEPTH_TOLERANCE;

        // Fast integer path for interior blurred pixels: weights sum to 16
        if (
          c00 >= HALF_RES_GATHER_MIN_COC &&
          c10 >= HALF_RES_GATHER_MIN_COC &&
          c01 >= HALF_RES_GATHER_MIN_COC &&
          c11 >= HALF_RES_GATHER_MIN_COC &&
          halfDepth[q00] >= depthCutoff &&
          halfDepth[q10] >= depthCutoff &&
          halfDepth[q01] >= depthCutoff &&
          halfDepth[q11] >= depthCutoff
        ) {
          const w00 = wx0_4 * wy0_4;
          const w10 = fx4 * wy0_4;
          const w01 = wx0_4 * fy4;
          const w11 = fx4 * fy4;
          const o00 = q00 << 2;
          const o10 = q10 << 2;
          const o01 = q01 << 2;
          const o11 = q11 << 2;
          out[idx] = (halfOutRgba[o00] * w00 + halfOutRgba[o10] * w10 + halfOutRgba[o01] * w01 + halfOutRgba[o11] * w11 + 8) >> 4;
          out[idx + 1] = (halfOutRgba[o00 + 1] * w00 + halfOutRgba[o10 + 1] * w10 + halfOutRgba[o01 + 1] * w01 + halfOutRgba[o11 + 1] * w11 + 8) >> 4;
          out[idx + 2] = (halfOutRgba[o00 + 2] * w00 + halfOutRgba[o10 + 2] * w10 + halfOutRgba[o01 + 2] * w01 + halfOutRgba[o11 + 2] * w11 + 8) >> 4;
          out[idx + 3] = srcRgba[idx + 3];
          continue;
        }

        // Depth- and CoC-gated bilinear upsampling near foreground/background discontinuities
        const invCenterCoc = 1 / centerCoc;
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let sumW = 0;

        if (c00 >= HALF_RES_GATHER_MIN_COC) {
          let bw = wx0_4 * wy0_4;
          if (halfDepth[q00] < depthCutoff) {
            const u = (c00 * invCenterCoc - 0.25) * INV_BLEED_SPAN;
            bw *= u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
          }
          if (bw > 0.016) {
            const o = q00 << 2;
            sumR += halfOutRgba[o] * bw;
            sumG += halfOutRgba[o + 1] * bw;
            sumB += halfOutRgba[o + 2] * bw;
            sumW += bw;
          }
        }

        if (c10 >= HALF_RES_GATHER_MIN_COC) {
          let bw = fx4 * wy0_4;
          if (halfDepth[q10] < depthCutoff) {
            const u = (c10 * invCenterCoc - 0.25) * INV_BLEED_SPAN;
            bw *= u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
          }
          if (bw > 0.016) {
            const o = q10 << 2;
            sumR += halfOutRgba[o] * bw;
            sumG += halfOutRgba[o + 1] * bw;
            sumB += halfOutRgba[o + 2] * bw;
            sumW += bw;
          }
        }

        if (c01 >= HALF_RES_GATHER_MIN_COC) {
          let bw = wx0_4 * fy4;
          if (halfDepth[q01] < depthCutoff) {
            const u = (c01 * invCenterCoc - 0.25) * INV_BLEED_SPAN;
            bw *= u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
          }
          if (bw > 0.016) {
            const o = q01 << 2;
            sumR += halfOutRgba[o] * bw;
            sumG += halfOutRgba[o + 1] * bw;
            sumB += halfOutRgba[o + 2] * bw;
            sumW += bw;
          }
        }

        if (c11 >= HALF_RES_GATHER_MIN_COC) {
          let bw = fx4 * fy4;
          if (halfDepth[q11] < depthCutoff) {
            const u = (c11 * invCenterCoc - 0.25) * INV_BLEED_SPAN;
            bw *= u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u);
          }
          if (bw > 0.016) {
            const o = q11 << 2;
            sumR += halfOutRgba[o] * bw;
            sumG += halfOutRgba[o + 1] * bw;
            sumB += halfOutRgba[o + 2] * bw;
            sumW += bw;
          }
        }

        if (sumW > 1e-3) {
          const invW = 1 / sumW;
          const r = (sumR * invW + 0.5) | 0;
          const g = (sumG * invW + 0.5) | 0;
          const b = (sumB * invW + 0.5) | 0;
          out[idx] = r < 0 ? 0 : r > 255 ? 255 : r;
          out[idx + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          out[idx + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
          out[idx + 3] = srcRgba[idx + 3];
          continue;
        }
      }

      const taps =
        centerCoc < 2.2
          ? SMALL_DISC_TAPS
          : centerCoc < LARGE_COC_THRESHOLD
            ? MEDIUM_DISC_TAPS
            : LARGE_DISC_TAPS;

      gatherFullResPixel(
        srcRgba,
        depthMap,
        refineMap,
        cocMap,
        highlightWeight,
        out,
        w,
        maxX,
        maxY,
        x,
        y,
        p,
        idx,
        centerCoc,
        centerDepth,
        taps
      );
    }
  }
  return true;
}

const EMPTY_F32 = new Float32Array(0);
const EMPTY_U8 = new Uint8Array(0);

function createLensBlurContextInternal(cacheHighlightRamp: boolean): LensBlurContextInternal {
  let cachedW = 0;
  let cachedH = 0;
  let cachedHw = 0;
  let cachedHh = 0;

  let cachedSrc: Uint8ClampedArray | null = null;
  let cachedDepthRef: Float32Array | null = null;
  let cachedDepthW = 0;
  let cachedDepthH = 0;

  let resampledDepthMap: Float32Array | null = null;
  let activeDepthMap: Float32Array | null = null;
  let resampledRefineMap: Float32Array | null = null;
  let hadRefineMask = false;
  let cocMap: Float32Array | null = null;
  let highlightRampSq: Float32Array | null = null;
  let highlightWeight: Float32Array | null = null;
  let outRgba: Uint8ClampedArray<ArrayBuffer> | null = null;

  let halfPre: Float32Array | null = null;
  let halfDepth: Float32Array | null = null;
  let halfCoc: Float32Array | null = null;
  let halfOutRgba: Uint8Array | null = null;

  let hasDepthMap = false;
  let hasHighlightRamp = false;
  let cachedBokehGain = -1;
  let cachedFocusDepth01 = -1;
  let cachedFocusRange01 = -1;
  let cachedMaxRadiusPx = -1;
  let cachedHasLargeCoc = false;

  function ensureBaseBuffers(w: number, h: number) {
    if (cachedW === w && cachedH === h && outRgba) {
      return;
    }

    cachedW = w;
    cachedH = h;
    cachedHw = (w + 1) >> 1;
    cachedHh = (h + 1) >> 1;

    const pixelCount = w * h;
    outRgba = new Uint8ClampedArray(pixelCount * 4);
    resampledDepthMap = null;
    activeDepthMap = null;
    resampledRefineMap = null;
    hadRefineMask = false;
    cocMap = null;
    highlightRampSq = null;
    highlightWeight = null;
    halfPre = null;
    halfDepth = null;
    halfCoc = null;
    halfOutRgba = null;

    hasDepthMap = false;
    hasHighlightRamp = false;
    cachedBokehGain = -1;
    cachedFocusDepth01 = -1;
    cachedFocusRange01 = -1;
    cachedMaxRadiusPx = -1;
    cachedHasLargeCoc = false;
  }

  function ensureHalfBuffers() {
    if (halfPre && halfDepth && halfCoc && halfOutRgba) {
      return;
    }
    const halfCount = cachedHw * cachedHh;
    halfPre = new Float32Array(halfCount * 4);
    halfDepth = new Float32Array(halfCount);
    halfCoc = new Float32Array(halfCount);
    halfOutRgba = new Uint8Array(halfCount * 4);
  }

  function reset() {
    cachedSrc = null;
    cachedDepthRef = null;
    cachedDepthW = 0;
    cachedDepthH = 0;
    activeDepthMap = null;
    hadRefineMask = false;
    hasDepthMap = false;
    hasHighlightRamp = false;
    cachedBokehGain = -1;
    cachedFocusDepth01 = -1;
    cachedFocusRange01 = -1;
    cachedMaxRadiusPx = -1;
    cachedHasLargeCoc = false;
  }

  function prepare(
    srcRgba: Uint8ClampedArray,
    width: number,
    height: number,
    depth: Float32Array,
    depthW: number,
    depthH: number,
    params: LensBlurParams,
    refineMask?: Float32Array | null
  ): LensBlurPreparedState {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const pixelCount = w * h;

    ensureBaseBuffers(w, h);

    const out = outRgba!;
    if (srcRgba.length < pixelCount * 4) {
      out.fill(0);
      return {
        w,
        h,
        hw: cachedHw,
        hh: cachedHh,
        pixelCount,
        srcRgba,
        depthMap: EMPTY_F32,
        refineMap: null,
        cocMap: EMPTY_F32,
        highlightWeight: null,
        halfPre: EMPTY_F32,
        halfDepth: EMPTY_F32,
        halfCoc: EMPTY_F32,
        halfOutRgba: EMPTY_U8,
        out,
        useHalfRes: false,
        passthrough: true
      };
    }

    const aperturePct = clamp(Number.isFinite(params.aperturePct) ? params.aperturePct : 0, 0, 100);
    const aperture = aperturePct / 100;
    if (aperturePct <= 0.1 || aperture <= 0.001) {
      out.set(srcRgba.subarray(0, pixelCount * 4));
      return {
        w,
        h,
        hw: cachedHw,
        hh: cachedHh,
        pixelCount,
        srcRgba,
        depthMap: EMPTY_F32,
        refineMap: null,
        cocMap: EMPTY_F32,
        highlightWeight: null,
        halfPre: EMPTY_F32,
        halfDepth: EMPTY_F32,
        halfCoc: EMPTY_F32,
        halfOutRgba: EMPTY_U8,
        out,
        useHalfRes: false,
        passthrough: true
      };
    }

    const focusDepth01 = clamp(Number.isFinite(params.focusDepthPct) ? params.focusDepthPct : 28, 0, 100) / 100;
    const focusRange01 = clamp(Number.isFinite(params.focusRangePct) ? params.focusRangePct : 22, 0, 100) / 100;
    const bokehBoost = clamp(Number.isFinite(params.bokehBoostPct) ? params.bokehBoostPct : 0, 0, 100) / 100;

    const longestEdge = Math.max(w, h);
    const maxRadiusPx = clamp(longestEdge * 0.028 * aperture, 1, 36);

    const depthChanged =
      !hasDepthMap || cachedDepthRef !== depth || cachedDepthW !== depthW || cachedDepthH !== depthH;
    if (depthChanged) {
      if (depthW === w && depthH === h && depth.length >= pixelCount) {
        activeDepthMap = depth;
      } else {
        if (!resampledDepthMap) {
          resampledDepthMap = new Float32Array(pixelCount);
        }
        resampleDepthMapInto(depth, depthW, depthH, resampledDepthMap, w, h);
        activeDepthMap = resampledDepthMap;
      }
      cachedDepthRef = depth;
      cachedDepthW = depthW;
      cachedDepthH = depthH;
      hasDepthMap = true;
      cachedFocusDepth01 = -1;
    }

    const srcChanged = cachedSrc !== srcRgba;
    if (srcChanged) {
      cachedSrc = srcRgba;
      hasHighlightRamp = false;
      cachedBokehGain = -1;
    }

    let activeHighlightWeight: Float32Array | null = null;
    if (bokehBoost > 0.001) {
      const bokehGain = bokehBoost * 4.5;
      if (!highlightWeight) {
        highlightWeight = new Float32Array(pixelCount);
      }
      if (cacheHighlightRamp) {
        if (!highlightRampSq) {
          highlightRampSq = new Float32Array(pixelCount);
        }
        if (!hasHighlightRamp) {
          computeHighlightRampSqInto(srcRgba, highlightRampSq, pixelCount);
          hasHighlightRamp = true;
          cachedBokehGain = -1;
        }
        if (cachedBokehGain !== bokehGain) {
          for (let i = 0; i < pixelCount; i++) {
            highlightWeight[i] = 1 + bokehGain * highlightRampSq[i];
          }
          cachedBokehGain = bokehGain;
        }
      } else if (cachedBokehGain !== bokehGain) {
        computeHighlightWeightDirectInto(srcRgba, highlightWeight, pixelCount, bokehGain);
        cachedBokehGain = bokehGain;
      }
      activeHighlightWeight = highlightWeight;
    }

    const hasRefine = Boolean(refineMask && refineMask.length >= depthW * depthH);
    let activeRefineMap: Float32Array | null = null;
    if (hasRefine) {
      if (depthW === w && depthH === h) {
        activeRefineMap = refineMask!;
      } else {
        if (!resampledRefineMap) {
          resampledRefineMap = new Float32Array(pixelCount);
        }
        resampleSignedMaskInto(refineMask!, depthW, depthH, resampledRefineMap, w, h);
        activeRefineMap = resampledRefineMap;
      }
      hadRefineMask = true;
      // Refine masks may be mutated in place across brush strokes, so always refresh CoC.
      cachedFocusDepth01 = -1;
    } else if (hadRefineMask) {
      hadRefineMask = false;
      cachedFocusDepth01 = -1;
    }

    if (!cocMap) {
      cocMap = new Float32Array(pixelCount);
      cachedFocusDepth01 = -1;
    }

    if (
      cachedFocusDepth01 !== focusDepth01 ||
      cachedFocusRange01 !== focusRange01 ||
      cachedMaxRadiusPx !== maxRadiusPx
    ) {
      cachedHasLargeCoc = computeCocMapInto(
        activeDepthMap!,
        cocMap,
        pixelCount,
        focusDepth01,
        focusRange01,
        maxRadiusPx,
        activeRefineMap
      );
      cachedFocusDepth01 = focusDepth01;
      cachedFocusRange01 = focusRange01;
      cachedMaxRadiusPx = maxRadiusPx;
    }

    const useHalfRes =
      w >= MIN_HALF_RES_EDGE &&
      h >= MIN_HALF_RES_EDGE &&
      maxRadiusPx >= LARGE_COC_THRESHOLD &&
      cachedHasLargeCoc;

    if (useHalfRes) {
      ensureHalfBuffers();
    }

    return {
      w,
      h,
      hw: cachedHw,
      hh: cachedHh,
      pixelCount,
      srcRgba,
      depthMap: activeDepthMap!,
      refineMap: activeRefineMap,
      cocMap,
      highlightWeight: activeHighlightWeight,
      halfPre: useHalfRes ? halfPre! : EMPTY_F32,
      halfDepth: useHalfRes ? halfDepth! : EMPTY_F32,
      halfCoc: useHalfRes ? halfCoc! : EMPTY_F32,
      halfOutRgba: useHalfRes ? halfOutRgba! : EMPTY_U8,
      out,
      useHalfRes,
      passthrough: false
    };
  }

  function render(
    srcRgba: Uint8ClampedArray,
    width: number,
    height: number,
    depth: Float32Array,
    depthW: number,
    depthH: number,
    params: LensBlurParams,
    shouldCancel?: () => boolean,
    refineMask?: Float32Array | null
  ): Uint8ClampedArray<ArrayBuffer> {
    const state = prepare(srcRgba, width, height, depth, depthW, depthH, params, refineMask);
    if (state.passthrough) {
      return state.out;
    }

    if (state.useHalfRes) {
      downsampleHalfResStrip(state, 0, state.hh);
      if (shouldCancel?.()) {
        return state.out;
      }
      gatherHalfResBokehStrip(state, 0, state.hh);
      if (shouldCancel?.()) {
        return state.out;
      }
    }

    processFullResStrip(state, 0, state.h, shouldCancel);
    return state.out;
  }

  return {
    render,
    reset,
    prepare
  };
}

/**
 * Creates a reusable, pure DOM-free Lens Blur rendering context that caches
 * resampled depth maps, base highlight luminance ramps, CoC maps, half-res
 * scratch buffers, and the output RGBA buffer across slider adjustments.
 */
export function createLensBlurContext(): LensBlurContext {
  return createLensBlurContextInternal(true);
}

/**
 * Renders progressive depth-of-field lens blur using a circle-of-confusion gated
 * concentric disc-kernel gather that suppresses sharp foreground color bleeding
 * onto blurred backgrounds and boosts bright specular bokeh highlights.
 * Accepts an optional signed refinement mask (`[-1, 1]`) at `(depthW, depthH)`.
 * Preserves source alpha.
 */
export function renderDepthLensBlur(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  depth: Float32Array,
  depthW: number,
  depthH: number,
  params: LensBlurParams,
  shouldCancel?: () => boolean,
  refineMask?: Float32Array | null
): Uint8ClampedArray<ArrayBuffer> {
  const ctx = createLensBlurContextInternal(false);
  return ctx.render(srcRgba, width, height, depth, depthW, depthH, params, shouldCancel, refineMask);
}

/**
 * Chunked, abort-aware CPU depth-of-field lens blur renderer for Web Workers.
 * Produces bit-for-bit identical RGBA output to `renderDepthLensBlur` while
 * yielding between row strips and reporting monotonic progress.
 */
export async function renderDepthLensBlurChunked(
  srcRgba: Uint8ClampedArray,
  width: number,
  height: number,
  depth: Float32Array,
  depthW: number,
  depthH: number,
  params: LensBlurParams,
  options?: LensBlurChunkedOptions
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { signal, shouldCancel, onProgress, refineMask } = options ?? {};
  const checkCancelled = () => {
    if (signal?.aborted || shouldCancel?.()) {
      throw createLensBlurAbortError();
    }
  };

  checkCancelled();

  const ctx = (options?.context ?? createLensBlurContextInternal(false)) as LensBlurContextInternal;
  const state = ctx.prepare(srcRgba, width, height, depth, depthW, depthH, params, refineMask);
  checkCancelled();

  if (state.passthrough) {
    onProgress?.(state.h, state.h);
    return state.out;
  }

  const defaultRowsPerChunk = Math.max(32, Math.min(256, Math.floor(262_144 / Math.max(1, state.w))));
  const rowsPerChunk = Math.max(1, Math.floor(options?.rowsPerChunk ?? defaultRowsPerChunk));

  if (state.useHalfRes) {
    downsampleHalfResStrip(state, 0, state.hh);
    checkCancelled();

    const halfRowsPerChunk = Math.max(1, Math.ceil(rowsPerChunk / 2));
    for (let hyStart = 0; hyStart < state.hh; hyStart += halfRowsPerChunk) {
      checkCancelled();
      const hyEnd = Math.min(state.hh, hyStart + halfRowsPerChunk);
      gatherHalfResBokehStrip(state, hyStart, hyEnd);
      const halfProgressRows = Math.max(1, Math.min(state.h - 1, Math.round((hyEnd / state.hh) * (state.h * 0.5))));
      onProgress?.(halfProgressRows, state.h);
      await yieldToEventLoop();
    }
  }

  const fullResBaseProgress = state.useHalfRes ? state.h * 0.5 : 0;
  const fullResSpan = state.h - fullResBaseProgress;

  for (let yStart = 0; yStart < state.h; yStart += rowsPerChunk) {
    checkCancelled();
    const yEnd = Math.min(state.h, yStart + rowsPerChunk);
    const completed = processFullResStrip(state, yStart, yEnd, () => Boolean(signal?.aborted || shouldCancel?.()));
    if (!completed) {
      throw createLensBlurAbortError();
    }
    const reportedRows =
      yEnd >= state.h
        ? state.h
        : Math.max(1, Math.min(state.h - 1, Math.round(fullResBaseProgress + (yEnd / state.h) * fullResSpan)));
    onProgress?.(reportedRows, state.h);
    if (yEnd < state.h) {
      await yieldToEventLoop();
    }
  }

  checkCancelled();
  return state.out;
}

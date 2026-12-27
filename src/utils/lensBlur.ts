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

// Precomputed concentric-ring disc tap coordinates in unit circle [-1, 1]^2
interface DiscTap {
  dx: number;
  dy: number;
}

function buildDiscTaps(rings: readonly { radius: number; count: number; angleOffset: number }[]): DiscTap[] {
  const taps: DiscTap[] = [];
  for (const ring of rings) {
    for (let i = 0; i < ring.count; i++) {
      const angle = ring.angleOffset + (i / ring.count) * Math.PI * 2;
      taps.push({
        dx: Math.cos(angle) * ring.radius,
        dy: Math.sin(angle) * ring.radius
      });
    }
  }
  return taps;
}

const SMALL_DISC_TAPS: readonly DiscTap[] = buildDiscTaps([
  { radius: 0.65, count: 6, angleOffset: 0.25 }
]);

const MEDIUM_DISC_TAPS: readonly DiscTap[] = buildDiscTaps([
  { radius: 0.45, count: 6, angleOffset: 0.2 },
  { radius: 0.88, count: 12, angleOffset: 0.45 }
]);

const LARGE_DISC_TAPS: readonly DiscTap[] = buildDiscTaps([
  { radius: 0.34, count: 6, angleOffset: 0.15 },
  { radius: 0.68, count: 12, angleOffset: 0.35 },
  { radius: 0.96, count: 18, angleOffset: 0.55 }
]);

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
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const pixelCount = w * h;
  const out = new Uint8ClampedArray(pixelCount * 4);

  if (srcRgba.length < pixelCount * 4) {
    return out;
  }

  const aperture = clamp(Number.isFinite(params.aperturePct) ? params.aperturePct : 0, 0, 100) / 100;
  if (aperture <= 0.001) {
    out.set(srcRgba.subarray(0, pixelCount * 4));
    return out;
  }

  const focusDepth01 = clamp(Number.isFinite(params.focusDepthPct) ? params.focusDepthPct : 28, 0, 100) / 100;
  const focusRange01 = clamp(Number.isFinite(params.focusRangePct) ? params.focusRangePct : 22, 0, 100) / 100;
  const bokehBoost = clamp(Number.isFinite(params.bokehBoostPct) ? params.bokehBoostPct : 0, 0, 100) / 100;

  // Scale max blur radius proportionally to image dimensions so proxy & full-res match visually
  const longestEdge = Math.max(w, h);
  const maxRadiusPx = clamp(longestEdge * 0.028 * aperture, 1, 36);

  const depthMap = resampleDepthMap(depth, depthW, depthH, w, h);
  const hasRefine = Boolean(refineMask && refineMask.length >= depthW * depthH);
  const refineMap = hasRefine
    ? resampleSignedMask(refineMask as Float32Array, depthW, depthH, w, h)
    : null;

  const cocMap = new Float32Array(pixelCount);
  const highlightWeight = bokehBoost > 0.001 ? new Float32Array(pixelCount) : null;
  const bokehGain = bokehBoost * 4.5;

  for (let i = 0; i < pixelCount; i++) {
    const baseCoc = computeCircleOfConfusion(depthMap[i], focusDepth01, focusRange01, maxRadiusPx);
    cocMap[i] = refineMap
      ? applyRefinementToCoc(baseCoc, refineMap[i], maxRadiusPx)
      : baseCoc;
    if (highlightWeight) {
      const idx = i * 4;
      const luma = (0.2126 * srcRgba[idx] + 0.7152 * srcRgba[idx + 1] + 0.0722 * srcRgba[idx + 2]) / 255;
      const hRamp = smoothstep(0.68, 0.98, luma);
      highlightWeight[i] = 1 + bokehGain * hRamp * hRamp;
    }
  }

  const maxX = w - 1;
  const maxY = h - 1;
  const depthTolerance = 0.045;

  for (let y = 0; y < h; y++) {
    if (shouldCancel && (y & 31) === 0 && shouldCancel()) {
      break;
    }
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      const idx = p * 4;
      const centerCoc = cocMap[p];

      if (centerCoc < 0.35) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
        continue;
      }

      const centerDepth = depthMap[p];
      const centerRefine = refineMap ? refineMap[p] : 0;
      const taps =
        centerCoc < 2.2
          ? SMALL_DISC_TAPS
          : centerCoc < 6.5
            ? MEDIUM_DISC_TAPS
            : LARGE_DISC_TAPS;

      const centerBoost = highlightWeight && centerCoc > 0.5 ? highlightWeight[p] : 1;
      let sumR = srcRgba[idx] * centerBoost;
      let sumG = srcRgba[idx + 1] * centerBoost;
      let sumB = srcRgba[idx + 2] * centerBoost;
      let sumW = centerBoost;

      for (let t = 0; t < taps.length; t++) {
        const tap = taps[t];
        const sx = Math.round(x + tap.dx * centerCoc);
        const sy = Math.round(y + tap.dy * centerCoc);
        const cx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
        const cy = sy < 0 ? 0 : sy > maxY ? maxY : sy;
        const q = cy * w + cx;

        const sampleDepth = depthMap[q];
        const sampleCoc = cocMap[q];
        const sampleRefine = refineMap ? refineMap[q] : 0;

        // Suppress sharp foreground color bleeding onto blurred backgrounds:
        // If the neighbor is significantly closer to the camera than the center pixel
        // (or explicitly separated by Focus/Blur refinement) AND is sharper (smaller CoC),
        // gate its weight down toward 0.
        let weight = 1;
        const isSharpEdgeNeighbor =
          sampleDepth < centerDepth - depthTolerance ||
          (refineMap !== null &&
            ((sampleRefine < -0.25 && centerRefine >= -0.05) ||
              (centerRefine > 0.15 && sampleRefine < centerRefine - 0.15)));
        if (isSharpEdgeNeighbor) {
          const cocRatio = sampleCoc / Math.max(0.5, centerCoc);
          weight = smoothstep(0.25, 0.85, cocRatio);
        }

        if (weight <= 0.001) continue;

        if (highlightWeight && sampleCoc > 0.5) {
          weight *= highlightWeight[q];
        }

        const qIdx = q * 4;
        sumR += srcRgba[qIdx] * weight;
        sumG += srcRgba[qIdx + 1] * weight;
        sumB += srcRgba[qIdx + 2] * weight;
        sumW += weight;
      }

      const invW = 1 / Math.max(1e-6, sumW);
      out[idx] = clamp(Math.round(sumR * invW), 0, 255);
      out[idx + 1] = clamp(Math.round(sumG * invW), 0, 255);
      out[idx + 2] = clamp(Math.round(sumB * invW), 0, 255);
      out[idx + 3] = srcRgba[idx + 3];
    }
  }

  return out;
}

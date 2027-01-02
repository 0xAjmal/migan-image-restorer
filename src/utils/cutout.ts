/**
 * Pure, DOM-free image matting, alpha refinement, and alpha-preserving resize helpers.
 * Safe to import in both the Web Worker and the main UI thread.
 */

import { resizeRgbaToNchwFloat32, resizeSingleChannelToUint8 } from "./bilinearResize";

const INV_255 = 1 / 255;

export function hasTransparency(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) return true;
  }
  return false;
}

/**
 * Bilinearly resizes RGBA uint8 pixels to an NCHW float32 RGB tensor ([1, 3, dstH, dstW])
 * normalized to [0, 1] for ONNX salient-object matting models (e.g. ORMBG 1024x1024).
 */
export function resizeRgbaToRgbNchwFloat32(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  return resizeRgbaToNchwFloat32(rgba, srcW, srcH, {
    dstW,
    dstH,
    channelScale: [INV_255, INV_255, INV_255]
  });
}

/**
 * Bilinearly resizes a single-channel float32 alpha matte ([0, 1]) to full-resolution uint8 [0, 255].
 */
export function resizeAlphaFloat32ToUint8(
  alpha: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  return resizeSingleChannelToUint8(alpha, srcW, srcH, dstW, dstH, 255);
}

/**
 * Center-aligned bilinear alpha sampler for upscaling an RGBA image by an integer scale factor (2x / 4x).
 */
export function sampleUpscaledAlpha(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  outX: number,
  outY: number,
  scale: number
): number {
  const sx = Math.max(0, Math.min(srcW - 1, (outX + 0.5) / scale - 0.5));
  const sy = Math.max(0, Math.min(srcH - 1, (outY + 0.5) / scale - 0.5));
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(srcW - 1, x0 + 1);
  const y1 = Math.min(srcH - 1, y0 + 1);
  const fx = sx - x0;
  const fy = sy - y0;

  const a00 = srcRgba[(y0 * srcW + x0) * 4 + 3];
  const a10 = srcRgba[(y0 * srcW + x1) * 4 + 3];
  const a01 = srcRgba[(y1 * srcW + x0) * 4 + 3];
  const a11 = srcRgba[(y1 * srcW + x1) * 4 + 3];

  const val = a00 * (1 - fx) * (1 - fy) + a10 * fx * (1 - fy) + a01 * (1 - fx) * fy + a11 * fx * fy;
  return Math.max(0, Math.min(255, Math.round(val)));
}

/**
 * Fast O(w*h) separable box blur writing into caller-supplied scratch (`tmp`) and destination (`dst`) buffers.
 */
export function boxBlurAlphaInto(
  src: Uint8ClampedArray,
  tmp: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number
): Uint8ClampedArray {
  const total = w * h;
  if (radius <= 0) {
    if (dst !== src) {
      dst.set(src.length === total ? src : src.subarray(0, total));
    }
    return dst;
  }
  const r = Math.max(1, Math.round(radius));
  const windowSize = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += src[row + Math.max(0, Math.min(w - 1, k))];
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = Math.round(sum / windowSize);
      const removeX = Math.max(0, Math.min(w - 1, x - r));
      const addX = Math.max(0, Math.min(w - 1, x + r + 1));
      sum += src[row + addX] - src[row + removeX];
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) {
      sum += tmp[Math.max(0, Math.min(h - 1, k)) * w + x];
    }
    for (let y = 0; y < h; y++) {
      dst[y * w + x] = Math.round(sum / windowSize);
      const removeY = Math.max(0, Math.min(h - 1, y - r));
      const addY = Math.max(0, Math.min(h - 1, y + r + 1));
      sum += tmp[addY * w + x] - tmp[removeY * w + x];
    }
  }

  return dst;
}

export interface RefineAlphaScratch {
  blurTmp?: Uint8ClampedArray;
  blurDst?: Uint8ClampedArray;
  morphDeque?: Int32Array;
}

/**
 * Fast O(w*h) separable 1D sliding-window morphological erode (shiftPx < 0) or dilate (shiftPx > 0)
 * using a monotonic deque with clamped border replication. Writes into caller-supplied `tmp` and `dst`
 * without per-frame allocations when `deque` (length >= Math.max(w, h)) is provided.
 */
export function morphShiftAlphaInto(
  src: Uint8ClampedArray,
  tmp: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  shiftPx: number,
  deque?: Int32Array
): Uint8ClampedArray {
  const total = w * h;
  if (total <= 0) return dst;
  const r = Number.isFinite(shiftPx) ? Math.round(Math.abs(shiftPx)) : 0;
  if (r <= 0) {
    if (dst !== src) {
      dst.set(src.length === total ? src : src.subarray(0, total));
    }
    return dst;
  }

  const isDilate = shiftPx > 0;
  const maxDim = Math.max(w, h);
  const dq = deque && deque.length >= maxDim ? deque : new Int32Array(maxDim);

  // Horizontal pass: src -> tmp
  const initEndX = Math.min(w - 1, r);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let head = 0;
    let tail = 0;
    for (let k = 0; k <= initEndX; k++) {
      const v = src[row + k];
      if (isDilate) {
        while (head < tail && src[row + dq[tail - 1]] <= v) tail--;
      } else {
        while (head < tail && src[row + dq[tail - 1]] >= v) tail--;
      }
      dq[tail++] = k;
    }
    for (let x = 0; x < w; x++) {
      if (x > 0) {
        const addX = x + r;
        if (addX < w) {
          const v = src[row + addX];
          if (isDilate) {
            while (head < tail && src[row + dq[tail - 1]] <= v) tail--;
          } else {
            while (head < tail && src[row + dq[tail - 1]] >= v) tail--;
          }
          dq[tail++] = addX;
        }
        if (dq[head] < x - r) head++;
      }
      tmp[row + x] = src[row + dq[head]];
    }
  }

  // Vertical pass: tmp -> dst
  const initEndY = Math.min(h - 1, r);
  for (let x = 0; x < w; x++) {
    let head = 0;
    let tail = 0;
    for (let k = 0; k <= initEndY; k++) {
      const v = tmp[k * w + x];
      if (isDilate) {
        while (head < tail && tmp[dq[tail - 1] * w + x] <= v) tail--;
      } else {
        while (head < tail && tmp[dq[tail - 1] * w + x] >= v) tail--;
      }
      dq[tail++] = k;
    }
    for (let y = 0; y < h; y++) {
      if (y > 0) {
        const addY = y + r;
        if (addY < h) {
          const v = tmp[addY * w + x];
          if (isDilate) {
            while (head < tail && tmp[dq[tail - 1] * w + x] <= v) tail--;
          } else {
            while (head < tail && tmp[dq[tail - 1] * w + x] >= v) tail--;
          }
          dq[tail++] = addY;
        }
        if (dq[head] < y - r) head++;
      }
      dst[y * w + x] = tmp[dq[head] * w + x];
    }
  }

  return dst;
}

/**
 * Refines a raw [0..255] alpha matte into caller-supplied `outMatte` without per-frame allocations
 * when `scratch.blurTmp`, `scratch.blurDst`, and `scratch.morphDeque` are provided.
 */
export function refineAlphaMatteInto(
  rawAlpha: Uint8ClampedArray,
  outMatte: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdPct: number,
  featherPx: number,
  touchupRgba?: Uint8ClampedArray,
  scratch?: RefineAlphaScratch,
  shiftEdgePx = 0
): Uint8ClampedArray {
  const total = width * height;
  const t = Math.max(0, Math.min(100, thresholdPct)) / 100;

  if (Math.abs(t - 0.5) < 0.001) {
    outMatte.set(rawAlpha.length === total ? rawAlpha : rawAlpha.subarray(0, total));
  } else if (t > 0.5) {
    const low = Math.min(0.95, (t - 0.5) * 1.9);
    const invRange = 1 / Math.max(0.05, 1 - low);
    for (let i = 0; i < total; i++) {
      const a = rawAlpha[i] / 255;
      if (a <= low) outMatte[i] = 0;
      else if (a >= 1) outMatte[i] = 255;
      else outMatte[i] = Math.round(((a - low) * invRange) * 255);
    }
  } else {
    const high = Math.max(0.05, 1 - (0.5 - t) * 1.9);
    const invRange = 1 / high;
    for (let i = 0; i < total; i++) {
      const a = rawAlpha[i] / 255;
      if (a <= 0) outMatte[i] = 0;
      else if (a >= high) outMatte[i] = 255;
      else outMatte[i] = Math.round((a * invRange) * 255);
    }
  }

  if (Number.isFinite(shiftEdgePx) && Math.round(Math.abs(shiftEdgePx)) > 0) {
    const morphTmp =
      scratch?.blurTmp && scratch.blurTmp.length >= total ? scratch.blurTmp : new Uint8ClampedArray(total);
    morphShiftAlphaInto(outMatte, morphTmp, outMatte, width, height, shiftEdgePx, scratch?.morphDeque);
  }

  if (featherPx > 0) {
    const passRadius = Math.max(1, Math.round(featherPx * 0.65));
    const blurTmp =
      scratch?.blurTmp && scratch.blurTmp.length >= total ? scratch.blurTmp : new Uint8ClampedArray(total);
    const blurDst =
      scratch?.blurDst && scratch.blurDst.length >= total ? scratch.blurDst : new Uint8ClampedArray(total);
    boxBlurAlphaInto(outMatte, blurTmp, blurDst, width, height, passRadius);
    boxBlurAlphaInto(blurDst, blurTmp, outMatte, width, height, passRadius);
  }

  if (touchupRgba && touchupRgba.length >= total * 4) {
    for (let i = 0; i < total; i++) {
      const weight = touchupRgba[i * 4 + 3] / 255;
      if (weight > 0) {
        const target = touchupRgba[i * 4];
        outMatte[i] = Math.max(0, Math.min(255, Math.round(outMatte[i] * (1 - weight) + target * weight)));
      }
    }
  }

  return outMatte;
}

/**
 * Refines a raw [0..255] alpha matte using:
 * 1. Endpoint-preserving alpha threshold (50% = identity, <50% expands subject, >50% chokes fringe).
 * 2. Optional morphological shift edge (erode when <0, dilate when >0).
 * 3. Separable 2-pass feather blur when `featherPx > 0`.
 * 4. Optional Keep/Remove touch-up RGBA buffer (R channel = target alpha 0|255, A channel = brush strength 0..255).
 */
export function refineAlphaMatte(
  rawAlpha: Uint8ClampedArray,
  width: number,
  height: number,
  thresholdPct: number,
  featherPx: number,
  touchupRgba?: Uint8ClampedArray,
  shiftEdgePx = 0
): Uint8ClampedArray {
  const matte = new Uint8ClampedArray(width * height);
  return refineAlphaMatteInto(rawAlpha, matte, width, height, thresholdPct, featherPx, touchupRgba, undefined, shiftEdgePx);
}

export const DEFAULT_DECONTAMINATE_RADIUS = 6;

export interface DecontaminateScratch {
  accumTmp?: Int32Array;
}

/**
 * Separable O(w*h) alpha-weighted foreground color decontamination writing into caller-supplied `out`.
 * Estimates unmixed foreground RGB from nearby opaque subject pixels and blends it into semi-transparent
 * boundary pixels (`1 <= matte[p] <= 254`). Fully opaque (`255`) and fully transparent (`0`) pixels
 * and all alpha channels are left untouched.
 */
export function decontaminateForegroundRgbaInto<T extends Uint8ClampedArray>(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  out: T,
  w: number,
  h: number,
  amountPct: number,
  radius: number = DEFAULT_DECONTAMINATE_RADIUS,
  scratch?: DecontaminateScratch
): T {
  const total = w * h;
  const byteLen = total * 4;
  const clampedAmount = Number.isFinite(amountPct) ? Math.max(0, Math.min(100, amountPct)) : 0;
  if (total <= 0 || clampedAmount <= 0 || !Number.isFinite(radius) || radius <= 0) {
    if (out !== srcRgba && total > 0) {
      out.set(srcRgba.length === byteLen ? srcRgba : srcRgba.subarray(0, byteLen));
    }
    return out;
  }

  const r = Math.max(1, Math.min(64, Math.round(radius)));
  const strength = clampedAmount / 100;
  const invStrength = 1 - strength;
  const tmp =
    scratch?.accumTmp && scratch.accumTmp.length >= byteLen ? scratch.accumTmp : new Int32Array(byteLen);

  // Horizontal pass: accumulate alpha-weighted RGB and weight in exact Int32 sums
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumW = 0;

    for (let k = -r; k <= r; k++) {
      const sx = k < 0 ? 0 : k >= w ? w - 1 : k;
      const p = row + sx;
      const idx = p * 4;
      const effA = srcRgba[idx + 3] === 255 ? matte[p] : Math.round((matte[p] * srcRgba[idx + 3]) / 255);
      const wt = effA === 255 ? 255 : Math.floor((effA * effA * effA) / 65025);
      if (wt > 0) {
        sumR += srcRgba[idx] * wt;
        sumG += srcRgba[idx + 1] * wt;
        sumB += srcRgba[idx + 2] * wt;
        sumW += wt;
      }
    }

    for (let x = 0; x < w; x++) {
      const outIdx = (row + x) * 4;
      tmp[outIdx] = sumR;
      tmp[outIdx + 1] = sumG;
      tmp[outIdx + 2] = sumB;
      tmp[outIdx + 3] = sumW;

      const remX = x - r < 0 ? 0 : x - r;
      const addX = x + r + 1 >= w ? w - 1 : x + r + 1;
      if (addX !== remX) {
        const remP = row + remX;
        const remIdx = remP * 4;
        const remA = srcRgba[remIdx + 3] === 255 ? matte[remP] : Math.round((matte[remP] * srcRgba[remIdx + 3]) / 255);
        const remW = remA === 255 ? 255 : Math.floor((remA * remA * remA) / 65025);
        if (remW > 0) {
          sumR -= srcRgba[remIdx] * remW;
          sumG -= srcRgba[remIdx + 1] * remW;
          sumB -= srcRgba[remIdx + 2] * remW;
          sumW -= remW;
        }

        const addP = row + addX;
        const addIdx = addP * 4;
        const addA = srcRgba[addIdx + 3] === 255 ? matte[addP] : Math.round((matte[addP] * srcRgba[addIdx + 3]) / 255);
        const addW = addA === 255 ? 255 : Math.floor((addA * addA * addA) / 65025);
        if (addW > 0) {
          sumR += srcRgba[addIdx] * addW;
          sumG += srcRgba[addIdx + 1] * addW;
          sumB += srcRgba[addIdx + 2] * addW;
          sumW += addW;
        }
      }
    }
  }

  // Vertical pass: finish 2D weighted box sum and blend into semi-transparent boundary pixels only
  for (let x = 0; x < w; x++) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumW = 0;

    for (let k = -r; k <= r; k++) {
      const sy = k < 0 ? 0 : k >= h ? h - 1 : k;
      const tIdx = (sy * w + x) * 4;
      sumR += tmp[tIdx];
      sumG += tmp[tIdx + 1];
      sumB += tmp[tIdx + 2];
      sumW += tmp[tIdx + 3];
    }

    for (let y = 0; y < h; y++) {
      const p = y * w + x;
      const idx = p * 4;
      const m = matte[p];
      if (m > 0 && m < 255 && sumW > 0) {
        const estR = sumR / sumW;
        const estG = sumG / sumW;
        const estB = sumB / sumW;
        out[idx] = Math.round(srcRgba[idx] * invStrength + estR * strength);
        out[idx + 1] = Math.round(srcRgba[idx + 1] * invStrength + estG * strength);
        out[idx + 2] = Math.round(srcRgba[idx + 2] * invStrength + estB * strength);
        out[idx + 3] = srcRgba[idx + 3];
      } else {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
      }

      const remY = y - r < 0 ? 0 : y - r;
      const addY = y + r + 1 >= h ? h - 1 : y + r + 1;
      if (addY !== remY) {
        const remIdx = (remY * w + x) * 4;
        const addIdx = (addY * w + x) * 4;
        sumR += tmp[addIdx] - tmp[remIdx];
        sumG += tmp[addIdx + 1] - tmp[remIdx + 1];
        sumB += tmp[addIdx + 2] - tmp[remIdx + 2];
        sumW += tmp[addIdx + 3] - tmp[remIdx + 3];
      }
    }
  }

  return out;
}

/**
 * Convenience wrapper allocating an exclusively owned ArrayBuffer-backed RGBA buffer with
 * foreground color decontamination applied to semi-transparent matte pixels.
 */
export function decontaminateForegroundRgba(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  amountPct: number,
  radius: number = DEFAULT_DECONTAMINATE_RADIUS
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(w * h * 4);
  return decontaminateForegroundRgbaInto(srcRgba, matte, out, w, h, amountPct, radius);
}

/**
 * Applies a refined [0..255] alpha matte to source RGBA pixels into caller-supplied `out` without mutating RGB channels.
 */
export function applyAlphaMatteToRgbaInto<T extends Uint8ClampedArray>(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  out: T,
  pixels = matte.length
): T {
  for (let p = 0; p < pixels; p++) {
    const idx = p * 4;
    out[idx] = srcRgba[idx];
    out[idx + 1] = srcRgba[idx + 1];
    out[idx + 2] = srcRgba[idx + 2];
    out[idx + 3] = Math.round((srcRgba[idx + 3] * matte[p]) / 255);
  }
  return out;
}

export function applyAlphaMatteToRgba(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(srcRgba.length);
  return applyAlphaMatteToRgbaInto(srcRgba, matte, out);
}

/**
 * Scales full-resolution feather radius to proxy space while keeping a positive blur radius
 * when `featherPx > 0` so subtle feathering remains visible at small proxy scales.
 */
export function scaleFeatherForProxy(featherPx: number, scale: number): number {
  if (!Number.isFinite(featherPx) || featherPx <= 0) return 0;
  const safeScale = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1;
  if (safeScale >= 1) return featherPx;
  return Math.max(1, featherPx * safeScale);
}

/**
 * Scales signed full-resolution Shift edge radius to proxy space while preserving sign and
 * keeping at least a 1px shift when `shiftEdgePx !== 0` so subtle edge shifts remain visible.
 */
export function scaleShiftEdgeForProxy(shiftEdgePx: number, scale: number): number {
  if (!Number.isFinite(shiftEdgePx) || shiftEdgePx === 0) return 0;
  const sign = shiftEdgePx < 0 ? -1 : 1;
  return sign * scaleFeatherForProxy(Math.abs(shiftEdgePx), scale);
}

/**
 * Bilinearly resizes a single-channel uint8 [0..255] alpha matte to target dimensions.
 */
export function resizeAlphaUint8(
  alpha: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) {
    const out = new Uint8ClampedArray(dstW * dstH);
    out.set(alpha.length === dstW * dstH ? alpha : alpha.subarray(0, dstW * dstH));
    return out;
  }

  return resizeSingleChannelToUint8(alpha, srcW, srcH, dstW, dstH, 1);
}

export type CutoutBackdropMode = "transparent" | "solid" | "gradient" | "image" | "blur";
export type CutoutGradientType = "linear" | "radial";
export type MaskHandoffSelection = "subject" | "background";

export type CutoutDropShadowStyle = "soft" | "hard" | "floating" | "drop";

export interface CutoutDropShadowOptions {
  enabled: boolean;
  style?: CutoutDropShadowStyle;
  opacity: number;
  blur: number;
  offsetX: number;
  offsetY: number;
  elevation?: number;
  spread?: number;
  color?: string;
}

export interface CutoutShadowPresetDefaults {
  style: CutoutDropShadowStyle;
  label: string;
  opacity: number;
  blur: number;
  offsetX: number;
  offsetY: number;
  elevation: number;
  spread: number;
}

export const CUTOUT_SHADOW_PRESETS: Record<CutoutDropShadowStyle, CutoutShadowPresetDefaults> = {
  soft: {
    style: "soft",
    label: "Soft",
    opacity: 42,
    blur: 18,
    offsetX: 0,
    offsetY: 0,
    elevation: 0,
    spread: 6
  },
  hard: {
    style: "hard",
    label: "Hard",
    opacity: 52,
    blur: 6,
    offsetX: 0,
    offsetY: 0,
    elevation: 0,
    spread: 2
  },
  floating: {
    style: "floating",
    label: "Floating",
    opacity: 34,
    blur: 24,
    offsetX: 0,
    offsetY: 0,
    elevation: 28,
    spread: -6
  },
  drop: {
    style: "drop",
    label: "Drop",
    opacity: 35,
    blur: 16,
    offsetX: 0,
    offsetY: 12,
    elevation: 0,
    spread: 0
  }
};

export const CUTOUT_SHADOW_COLOR_SWATCHES: ReadonlyArray<{ hex: string; label: string }> = [
  { hex: "#000000", label: "Pure Black" },
  { hex: "#1E293B", label: "Cool Slate" },
  { hex: "#3B2820", label: "Warm Umber" },
  { hex: "#2D2640", label: "Studio Plum" },
  { hex: "#1B3A36", label: "Deep Pine" }
];

export interface CutoutBackdropOptions {
  mode: CutoutBackdropMode;
  solidColor?: string;
  gradientType?: CutoutGradientType;
  gradientStart?: string;
  gradientEnd?: string;
  gradientAngle?: number;
  blurRadius?: number;
  backgroundRgba?: Uint8ClampedArray;
}

export interface CutoutTransformOptions {
  offsetX: number;
  offsetY: number;
  scale: number;
  rotationDeg: number;
  flipH: boolean;
  flipV: boolean;
}

export interface CutoutOutlineOptions {
  enabled: boolean;
  width: number;
  color: string;
  opacity: number;
}

export interface CutoutTrimOptions {
  enabled: boolean;
  padding: number;
}

export interface CutoutPostProcessOptions {
  threshold: number;
  feather: number;
  shiftEdge?: number;
  decontaminate?: number;
  outline?: CutoutOutlineOptions;
  trimToSubject?: CutoutTrimOptions;
}

export interface CutoutBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export const DEFAULT_CUTOUT_TRANSFORM: CutoutTransformOptions = {
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  rotationDeg: 0,
  flipH: false,
  flipV: false
};

export const DEFAULT_CUTOUT_OUTLINE: CutoutOutlineOptions = {
  enabled: false,
  width: 10,
  color: "#ffffff",
  opacity: 100
};

export const DEFAULT_CUTOUT_TRIM: CutoutTrimOptions = {
  enabled: false,
  padding: 24
};

export type CutoutCanvasPresetCategory = "marketplace" | "social" | "standard" | "custom";

export interface CutoutCanvasPresetDefinition {
  id: string;
  label: string;
  shortLabel: string;
  stageLabel: string;
  slug: string;
  category: Exclude<CutoutCanvasPresetCategory, "custom">;
  aspectLabel: string;
  width?: number;
  height?: number;
  ratioW?: number;
  ratioH?: number;
}

export const MIN_CUTOUT_CANVAS_EDGE = 1;
export const MAX_CUTOUT_CANVAS_EDGE = 4096;
export const DEFAULT_MAX_CUTOUT_CANVAS_PIXELS = 64_000_000;

export const MARKETPLACE_CANVAS_PRESETS: ReadonlyArray<CutoutCanvasPresetDefinition> = [
  {
    id: "amazon-square",
    label: "Amazon Square (2000 × 2000)",
    shortLabel: "Amazon",
    stageLabel: "Amazon Square",
    slug: "amazon-square",
    category: "marketplace",
    aspectLabel: "1:1",
    width: 2000,
    height: 2000
  },
  {
    id: "shopify-square",
    label: "Shopify Square (2048 × 2048)",
    shortLabel: "Shopify",
    stageLabel: "Shopify Square",
    slug: "shopify-square",
    category: "marketplace",
    aspectLabel: "1:1",
    width: 2048,
    height: 2048
  },
  {
    id: "ebay-square",
    label: "eBay Square (1600 × 1600)",
    shortLabel: "eBay",
    stageLabel: "eBay Square",
    slug: "ebay-square",
    category: "marketplace",
    aspectLabel: "1:1",
    width: 1600,
    height: 1600
  },
  {
    id: "depop-square",
    label: "Depop Square (1080 × 1080)",
    shortLabel: "Depop",
    stageLabel: "Depop Square",
    slug: "depop-square",
    category: "marketplace",
    aspectLabel: "1:1",
    width: 1080,
    height: 1080
  }
];

export const SOCIAL_CANVAS_PRESETS: ReadonlyArray<CutoutCanvasPresetDefinition> = [
  {
    id: "ig-post",
    label: "Instagram Square (1080 × 1080)",
    shortLabel: "Instagram Square",
    stageLabel: "Instagram Square",
    slug: "instagram-post",
    category: "social",
    aspectLabel: "1:1",
    width: 1080,
    height: 1080
  },
  {
    id: "ig-portrait",
    label: "Instagram Portrait (1080 × 1350)",
    shortLabel: "Instagram Portrait",
    stageLabel: "Instagram Portrait",
    slug: "instagram-portrait",
    category: "social",
    aspectLabel: "4:5",
    width: 1080,
    height: 1350
  },
  {
    id: "ig-story",
    label: "Instagram Story (1080 × 1920)",
    shortLabel: "Instagram Story",
    stageLabel: "Instagram Story",
    slug: "instagram-story",
    category: "social",
    aspectLabel: "9:16",
    width: 1080,
    height: 1920
  }
];

export const STANDARD_CANVAS_PRESETS: ReadonlyArray<CutoutCanvasPresetDefinition> = [
  {
    id: "ratio-1-1",
    label: "Square (1:1)",
    shortLabel: "1:1 Square",
    stageLabel: "1:1 Square",
    slug: "square-1-1",
    category: "standard",
    aspectLabel: "1:1",
    ratioW: 1,
    ratioH: 1
  },
  {
    id: "ratio-4-5",
    label: "Portrait (4:5)",
    shortLabel: "4:5 Portrait",
    stageLabel: "4:5 Portrait",
    slug: "portrait-4-5",
    category: "standard",
    aspectLabel: "4:5",
    ratioW: 4,
    ratioH: 5
  },
  {
    id: "ratio-16-9",
    label: "Landscape (16:9)",
    shortLabel: "16:9 Landscape",
    stageLabel: "16:9 Landscape",
    slug: "landscape-16-9",
    category: "standard",
    aspectLabel: "16:9",
    ratioW: 16,
    ratioH: 9
  }
];

export const CUTOUT_CANVAS_PRESETS: ReadonlyArray<CutoutCanvasPresetDefinition> = [
  ...MARKETPLACE_CANVAS_PRESETS,
  ...SOCIAL_CANVAS_PRESETS,
  ...STANDARD_CANVAS_PRESETS
];

/**
 * Clamps requested output canvas dimensions to safe browser canvas bounds
 * ([MIN_CUTOUT_CANVAS_EDGE..MAX_CUTOUT_CANVAS_EDGE] per side and within `maxPixels`).
 */
export function clampCutoutCanvasDimensions(
  width: number,
  height: number,
  maxPixels = DEFAULT_MAX_CUTOUT_CANVAS_PIXELS
): { width: number; height: number; clamped: boolean } {
  const rawW = Number.isFinite(width) ? Math.round(width) : MIN_CUTOUT_CANVAS_EDGE;
  const rawH = Number.isFinite(height) ? Math.round(height) : MIN_CUTOUT_CANVAS_EDGE;
  let w = Math.max(MIN_CUTOUT_CANVAS_EDGE, Math.min(MAX_CUTOUT_CANVAS_EDGE, rawW));
  let h = Math.max(MIN_CUTOUT_CANVAS_EDGE, Math.min(MAX_CUTOUT_CANVAS_EDGE, rawH));
  let clamped = w !== rawW || h !== rawH;
  const safeMaxPixels = Math.max(1, Math.floor(maxPixels));
  if (w * h > safeMaxPixels) {
    const scale = Math.sqrt(safeMaxPixels / (w * h));
    w = Math.max(MIN_CUTOUT_CANVAS_EDGE, Math.min(MAX_CUTOUT_CANVAS_EDGE, Math.floor(w * scale)));
    h = Math.max(MIN_CUTOUT_CANVAS_EDGE, Math.min(MAX_CUTOUT_CANVAS_EDGE, Math.floor(h * scale)));
    while (w * h > safeMaxPixels && (w > 1 || h > 1)) {
      if (w >= h && w > 1) w -= 1;
      else if (h > 1) h -= 1;
    }
    clamped = true;
  }
  return { width: w, height: h, clamped };
}

/**
 * Resolves concrete pixel dimensions for a Standard aspect ratio preset based on source size.
 */
export function resolveStandardRatioDimensions(
  ratioW: number,
  ratioH: number,
  srcW: number,
  srcH: number,
  maxPixels = DEFAULT_MAX_CUTOUT_CANVAS_PIXELS
): { width: number; height: number } {
  const baseEdge = Math.max(1, Math.round(Math.max(srcW, srcH)));
  const rW = Math.max(1, ratioW);
  const rH = Math.max(1, ratioH);
  let targetW: number;
  let targetH: number;
  if (rW >= rH) {
    targetW = baseEdge;
    targetH = Math.max(1, Math.round((baseEdge * rH) / rW));
  } else {
    targetH = baseEdge;
    targetW = Math.max(1, Math.round((baseEdge * rW) / rH));
  }
  const clamped = clampCutoutCanvasDimensions(targetW, targetH, maxPixels);
  return { width: clamped.width, height: clamped.height };
}

export interface CutoutCompositeOptions {
  backdrop: CutoutBackdropOptions;
  shadow?: CutoutDropShadowOptions;
  transform?: CutoutTransformOptions;
  outline?: CutoutOutlineOptions;
  trim?: CutoutTrimOptions;
  outputWidth?: number;
  outputHeight?: number;
}

export function resolveCutoutOutputDimensions(
  srcW: number,
  srcH: number,
  options?: Pick<CutoutCompositeOptions, "outputWidth" | "outputHeight">
): { outW: number; outH: number; isCustomCanvas: boolean } {
  const hasOutW = typeof options?.outputWidth === "number" && Number.isFinite(options.outputWidth) && options.outputWidth > 0;
  const hasOutH = typeof options?.outputHeight === "number" && Number.isFinite(options.outputHeight) && options.outputHeight > 0;
  const outW = hasOutW ? Math.max(1, Math.round(options!.outputWidth!)) : srcW;
  const outH = hasOutH ? Math.max(1, Math.round(options!.outputHeight!)) : srcH;
  return {
    outW,
    outH,
    isCustomCanvas: outW !== srcW || outH !== srcH
  };
}

function sanitizeTransformScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.max(0.05, Math.min(10, scale));
}

export function isIdentityCutoutTransform(transform?: CutoutTransformOptions): boolean {
  if (!transform) return true;
  const scale = sanitizeTransformScale(transform.scale);
  const rot = Number.isFinite(transform.rotationDeg) ? transform.rotationDeg % 360 : 0;
  const ox = Number.isFinite(transform.offsetX) ? transform.offsetX : 0;
  const oy = Number.isFinite(transform.offsetY) ? transform.offsetY : 0;
  return (
    Math.abs(ox) < 1e-4 &&
    Math.abs(oy) < 1e-4 &&
    Math.abs(scale - 1) < 1e-4 &&
    Math.abs(rot) < 1e-4 &&
    !transform.flipH &&
    !transform.flipV
  );
}

/**
 * Maps a point from source matte coordinates into transformed canvas coordinates.
 */
export function mapPointToCutoutCanvas(
  pt: { x: number; y: number },
  w: number,
  h: number,
  transform?: CutoutTransformOptions,
  outW: number = w,
  outH: number = h
): { x: number; y: number } {
  const isCustomCanvas = outW !== w || outH !== h;
  if (!isCustomCanvas && (isIdentityCutoutTransform(transform) || !transform)) {
    return { x: pt.x, y: pt.y };
  }
  const srcCx = w / 2;
  const srcCy = h / 2;
  const outCx = outW / 2;
  const outCy = outH / 2;
  const t = transform ?? DEFAULT_CUTOUT_TRANSFORM;
  const scale = sanitizeTransformScale(t.scale);
  const rad = ((Number.isFinite(t.rotationDeg) ? t.rotationDeg : 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ox = Number.isFinite(t.offsetX) ? t.offsetX : 0;
  const oy = Number.isFinite(t.offsetY) ? t.offsetY : 0;

  let px = pt.x - srcCx;
  let py = pt.y - srcCy;
  if (t.flipH) px = -px;
  if (t.flipV) py = -py;
  px *= scale;
  py *= scale;

  const rx = px * cos - py * sin;
  const ry = px * sin + py * cos;
  return {
    x: rx + outCx + ox,
    y: ry + outCy + oy
  };
}

/**
 * Maps a point from canvas coordinates through the inverse subject transform into source matte coordinates.
 */
export function mapPointToCutoutSource(
  pt: { x: number; y: number },
  w: number,
  h: number,
  transform?: CutoutTransformOptions,
  outW: number = w,
  outH: number = h
): { x: number; y: number } {
  const isCustomCanvas = outW !== w || outH !== h;
  if (!isCustomCanvas && (isIdentityCutoutTransform(transform) || !transform)) {
    return { x: pt.x, y: pt.y };
  }
  const srcCx = w / 2;
  const srcCy = h / 2;
  const outCx = outW / 2;
  const outCy = outH / 2;
  const t = transform ?? DEFAULT_CUTOUT_TRANSFORM;
  const scale = sanitizeTransformScale(t.scale);
  const rad = ((Number.isFinite(t.rotationDeg) ? t.rotationDeg : 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const ox = Number.isFinite(t.offsetX) ? t.offsetX : 0;
  const oy = Number.isFinite(t.offsetY) ? t.offsetY : 0;

  const tx = pt.x - outCx - ox;
  const ty = pt.y - outCy - oy;
  let ux = (tx * cos + ty * sin) / scale;
  let uy = (-tx * sin + ty * cos) / scale;
  if (t.flipH) ux = -ux;
  if (t.flipV) uy = -uy;
  return {
    x: ux + srcCx,
    y: uy + srcCy
  };
}

/**
 * Computes the tight non-transparent bounding box of an alpha matte (or union of two mattes).
 * Returns null if all pixels are below `alphaThreshold`.
 */
export function computeMatteBounds(
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  alphaThreshold = 1,
  extraMatte?: Uint8ClampedArray | null
): CutoutBounds | null {
  if (w <= 0 || h <= 0) return null;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const p = row + x;
      const a = extraMatte ? Math.max(matte[p], extraMatte[p]) : matte[p];
      if (a >= alphaThreshold) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1
  };
}

/**
 * Returns the 4 transformed bounding-box corners [TL, TR, BR, BL] in canvas pixel coordinates.
 */
export function computeTransformedSubjectCorners(
  bounds: CutoutBounds,
  w: number,
  h: number,
  transform?: CutoutTransformOptions,
  outW: number = w,
  outH: number = h
): Array<{ x: number; y: number }> {
  const x0 = bounds.x;
  const y0 = bounds.y;
  const x1 = bounds.x + bounds.width;
  const y1 = bounds.y + bounds.height;
  return [
    mapPointToCutoutCanvas({ x: x0, y: y0 }, w, h, transform, outW, outH),
    mapPointToCutoutCanvas({ x: x1, y: y0 }, w, h, transform, outW, outH),
    mapPointToCutoutCanvas({ x: x1, y: y1 }, w, h, transform, outW, outH),
    mapPointToCutoutCanvas({ x: x0, y: y1 }, w, h, transform, outW, outH)
  ];
}

/**
 * Computes a transform that centers the given source matte bounds on the canvas while preserving
 * the current scale, rotation, and flip flags.
 */
export function computeCenterTransform(
  bounds: CutoutBounds | null,
  w: number,
  h: number,
  current: CutoutTransformOptions,
  outW: number = w,
  outH: number = h
): CutoutTransformOptions {
  if (!bounds) {
    return { ...current, offsetX: 0, offsetY: 0 };
  }
  const subjectCenter = {
    x: bounds.x + bounds.width / 2,
    y: bounds.y + bounds.height / 2
  };
  const zeroOffset: CutoutTransformOptions = { ...current, offsetX: 0, offsetY: 0 };
  const mapped = mapPointToCutoutCanvas(subjectCenter, w, h, zeroOffset, outW, outH);
  return {
    ...current,
    offsetX: Math.round(outW / 2 - mapped.x),
    offsetY: Math.round(outH / 2 - mapped.y)
  };
}

/**
 * Computes a transform that uniformly scales and centers the subject bounds to fit within the canvas.
 */
export function computeFitTransform(
  bounds: CutoutBounds | null,
  w: number,
  h: number,
  current: CutoutTransformOptions,
  fillRatio = 0.88,
  outW: number = w,
  outH: number = h
): CutoutTransformOptions {
  if (!bounds || bounds.width <= 0 || bounds.height <= 0 || w <= 0 || h <= 0 || outW <= 0 || outH <= 0) {
    return { ...DEFAULT_CUTOUT_TRANSFORM };
  }
  const rad = ((Number.isFinite(current.rotationDeg) ? current.rotationDeg : 0) * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));
  const rotW = bounds.width * absCos + bounds.height * absSin;
  const rotH = bounds.width * absSin + bounds.height * absCos;
  const maxFitScale = outW !== w || outH !== h ? 4 : 2.5;
  const targetScale = Math.max(
    0.1,
    Math.min(maxFitScale, Math.min((outW * fillRatio) / Math.max(1, rotW), (outH * fillRatio) / Math.max(1, rotH)))
  );
  const roundedScale = Math.round(targetScale * 100) / 100;
  return computeCenterTransform(
    bounds,
    w,
    h,
    {
      ...current,
      scale: roundedScale
    },
    outW,
    outH
  );
}

/**
 * Resamples source RGBA and matte into caller-supplied buffers using bilinear interpolation
 * under the inverse of `transform`, with smooth anti-aliased edge falloff outside source bounds.
 */
export function transformSubjectInto(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  outRgba: Uint8ClampedArray,
  outMatte: Uint8ClampedArray,
  w: number,
  h: number,
  transform: CutoutTransformOptions,
  outW: number = w,
  outH: number = h
): void {
  const srcCx = w / 2;
  const srcCy = h / 2;
  const outCx = outW / 2;
  const outCy = outH / 2;
  const scale = sanitizeTransformScale(transform.scale);
  const invScale = 1 / scale;
  const rad = ((Number.isFinite(transform.rotationDeg) ? transform.rotationDeg : 0) * Math.PI) / 180;
  const cos = Math.cos(rad) * invScale;
  const sin = Math.sin(rad) * invScale;
  const flipX = transform.flipH ? -1 : 1;
  const flipY = transform.flipV ? -1 : 1;
  const ox = Number.isFinite(transform.offsetX) ? transform.offsetX : 0;
  const oy = Number.isFinite(transform.offsetY) ? transform.offsetY : 0;

  const dxx = cos * flipX;
  const dxy = sin * flipX;
  const dyx = -sin * flipY;
  const dyy = cos * flipY;

  const maxX = w - 1;
  const maxY = h - 1;

  for (let y = 0; y < outH; y++) {
    const ty = y + 0.5 - outCy - oy;
    const row = y * outW;
    let sx = (0.5 - outCx - ox) * dxx + ty * dxy + srcCx - 0.5;
    let sy = (0.5 - outCx - ox) * dyx + ty * dyy + srcCy - 0.5;

    for (let x = 0; x < outW; x++) {
      const p = row + x;
      const dstIdx = p * 4;

      if (sx < -1 || sx > w || sy < -1 || sy > h) {
        outRgba[dstIdx] = 0;
        outRgba[dstIdx + 1] = 0;
        outRgba[dstIdx + 2] = 0;
        outRgba[dstIdx + 3] = 0;
        outMatte[p] = 0;
      } else {
        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);
        const x1 = x0 + 1;
        const y1 = y0 + 1;
        const fx = sx - x0;
        const fy = sy - y0;
        const wx0 = 1 - fx;
        const wy0 = 1 - fy;

        const w00 = wx0 * wy0;
        const w10 = fx * wy0;
        const w01 = wx0 * fy;
        const w11 = fx * fy;

        const in00 = x0 >= 0 && x0 <= maxX && y0 >= 0 && y0 <= maxY;
        const in10 = x1 >= 0 && x1 <= maxX && y0 >= 0 && y0 <= maxY;
        const in01 = x0 >= 0 && x0 <= maxX && y1 >= 0 && y1 <= maxY;
        const in11 = x1 >= 0 && x1 <= maxX && y1 >= 0 && y1 <= maxY;

        const cx0 = x0 < 0 ? 0 : x0 > maxX ? maxX : x0;
        const cx1 = x1 < 0 ? 0 : x1 > maxX ? maxX : x1;
        const cy0 = y0 < 0 ? 0 : y0 > maxY ? maxY : y0;
        const cy1 = y1 < 0 ? 0 : y1 > maxY ? maxY : y1;

        const p00 = cy0 * w + cx0;
        const p10 = cy0 * w + cx1;
        const p01 = cy1 * w + cx0;
        const p11 = cy1 * w + cx1;

        const m00 = in00 ? matte[p00] : 0;
        const m10 = in10 ? matte[p10] : 0;
        const m01 = in01 ? matte[p01] : 0;
        const m11 = in11 ? matte[p11] : 0;

        const i00 = p00 * 4;
        const i10 = p10 * 4;
        const i01 = p01 * 4;
        const i11 = p11 * 4;

        const a00 = in00 ? srcRgba[i00 + 3] : 0;
        const a10 = in10 ? srcRgba[i10 + 3] : 0;
        const a01 = in01 ? srcRgba[i01 + 3] : 0;
        const a11 = in11 ? srcRgba[i11 + 3] : 0;

        outMatte[p] = Math.round(m00 * w00 + m10 * w10 + m01 * w01 + m11 * w11);
        outRgba[dstIdx] = Math.round(
          srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11
        );
        outRgba[dstIdx + 1] = Math.round(
          srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11
        );
        outRgba[dstIdx + 2] = Math.round(
          srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11
        );
        outRgba[dstIdx + 3] = Math.round(a00 * w00 + a10 * w10 + a01 * w01 + a11 * w11);
      }

      sx += dxx;
      sy += dyx;
    }
  }
}

/**
 * Cover-fits `srcRgba` (srcW × srcH) into a new RGBA buffer of size (outW × outH)
 * using bilinear interpolation so backdrops fill the full target canvas without bars.
 */
function coverResizeRgba(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  outW: number,
  outH: number
): Uint8ClampedArray {
  if (srcW === outW && srcH === outH) {
    return srcRgba;
  }
  const out = new Uint8ClampedArray(outW * outH * 4);
  const coverScale = Math.max(outW / Math.max(1, srcW), outH / Math.max(1, srcH));
  const invScale = 1 / coverScale;
  const srcCx = srcW / 2;
  const srcCy = srcH / 2;
  const outCx = outW / 2;
  const outCy = outH / 2;
  const maxX = Math.max(0, srcW - 1);
  const maxY = Math.max(0, srcH - 1);

  for (let y = 0; y < outH; y++) {
    const syRaw = (y + 0.5 - outCy) * invScale + srcCy - 0.5;
    const sy = syRaw < 0 ? 0 : syRaw > maxY ? maxY : syRaw;
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const sxRaw = (x + 0.5 - outCx) * invScale + srcCx - 0.5;
      const sx = sxRaw < 0 ? 0 : sxRaw > maxX ? maxX : sxRaw;
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;
      const dIdx = (dstRow + x) * 4;

      out[dIdx] = Math.round(srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11);
      out[dIdx + 1] = Math.round(
        srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11
      );
      out[dIdx + 2] = Math.round(
        srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11
      );
      out[dIdx + 3] = Math.round(
        srcRgba[i00 + 3] * w00 + srcRgba[i10 + 3] * w10 + srcRgba[i01 + 3] * w01 + srcRgba[i11 + 3] * w11
      );
    }
  }

  return out;
}

export interface OutlineScratch {
  edtGrid?: Float32Array;
  edtTmp?: Float32Array;
  edtV?: Int32Array;
  edtZ?: Float32Array;
}

const EDT_INF = 1e20;

/**
 * 1D squared Euclidean distance transform (Felzenszwalb & Huttenlocher, 2012) in O(n) time.
 */
function edt1d(
  f: Float32Array,
  fOffset: number,
  fStride: number,
  d: Float32Array,
  dOffset: number,
  dStride: number,
  n: number,
  v: Int32Array,
  z: Float32Array
): void {
  let k = 0;
  v[0] = 0;
  z[0] = -EDT_INF;
  z[1] = EDT_INF;

  for (let q = 1; q < n; q++) {
    const fq = f[fOffset + q * fStride];
    if (fq >= EDT_INF * 0.5) continue;
    let s: number;
    while (true) {
      const r = v[k];
      const fr = f[fOffset + r * fStride];
      s = ((fq + q * q) - (fr + r * r)) / (2 * q - 2 * r);
      if (s <= z[k]) {
        k -= 1;
        if (k < 0) {
          k = 0;
          break;
        }
      } else {
        break;
      }
    }
    if (k === 0 && f[fOffset + v[0] * fStride] >= EDT_INF * 0.5) {
      v[0] = q;
      z[0] = -EDT_INF;
      z[1] = EDT_INF;
    } else {
      k += 1;
      v[k] = q;
      z[k] = s;
      z[k + 1] = EDT_INF;
    }
  }

  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) {
      k += 1;
    }
    const r = v[k];
    const fr = f[fOffset + r * fStride];
    if (fr >= EDT_INF * 0.5) {
      d[dOffset + q * dStride] = EDT_INF;
    } else {
      const diff = q - r;
      d[dOffset + q * dStride] = diff * diff + fr;
    }
  }
}

/**
 * Computes the exact O(w*h) 2D squared Euclidean distance field from foreground pixels in `matte`
 * into `outDistSq` (0 on foreground pixels, squared pixel distance elsewhere, or `EDT_INF` everywhere
 * if `matte` is completely empty). Returns `true` when at least one foreground pixel exists.
 * Zero per-frame allocations when `scratch` buffers (`edtTmp`, `edtV`, `edtZ`) are supplied.
 */
export function computeMatteDistanceFieldInto(
  matte: Uint8ClampedArray,
  outDistSq: Float32Array,
  w: number,
  h: number,
  scratch?: OutlineScratch
): boolean {
  const total = w * h;
  if (total <= 0) {
    return false;
  }

  let anyForeground = false;
  for (let i = 0; i < total; i++) {
    if (matte[i] >= 128) {
      outDistSq[i] = 0;
      anyForeground = true;
    } else {
      outDistSq[i] = EDT_INF;
    }
  }

  if (!anyForeground) {
    // Fallback for soft mattes whose maximum alpha is < 128
    for (let i = 0; i < total; i++) {
      if (matte[i] > 0) {
        outDistSq[i] = 0;
        anyForeground = true;
      }
    }
    if (!anyForeground) {
      return false;
    }
  }

  const maxDim = Math.max(w, h);
  const tmp =
    scratch?.edtTmp && scratch.edtTmp.length >= total ? scratch.edtTmp : new Float32Array(total);
  const v = scratch?.edtV && scratch.edtV.length >= maxDim ? scratch.edtV : new Int32Array(maxDim);
  const z =
    scratch?.edtZ && scratch.edtZ.length >= maxDim + 1 ? scratch.edtZ : new Float32Array(maxDim + 1);

  // Pass 1: columns
  for (let x = 0; x < w; x++) {
    edt1d(outDistSq, x, w, tmp, x, w, h, v, z);
  }

  // Pass 2: rows
  for (let y = 0; y < h; y++) {
    const rowOffset = y * w;
    edt1d(tmp, rowOffset, 1, outDistSq, rowOffset, 1, w, v, z);
  }

  return true;
}

/**
 * Thresholds a precomputed 2D squared-distance field (`distSqGrid`) into an anti-aliased
 * circular dilation alpha mask [0..255] of radius `widthPx`, overwriting every pixel in `outAlpha`.
 */
export function thresholdOutlineDistanceFieldInto(
  distSqGrid: Float32Array,
  matte: Uint8ClampedArray,
  outAlpha: Uint8ClampedArray,
  w: number,
  h: number,
  widthPx: number
): Uint8ClampedArray {
  const total = w * h;
  if (total <= 0) {
    return outAlpha;
  }
  if (widthPx <= 0) {
    outAlpha.fill(0, 0, total);
    return outAlpha;
  }

  const outerLimit = widthPx + 0.5;
  const outerLimitSq = outerLimit * outerLimit;
  const innerSolid = Math.max(0, widthPx - 0.5);
  const innerSolidSq = innerSolid * innerSolid;

  for (let i = 0; i < total; i++) {
    const distSq = distSqGrid[i];
    if (distSq <= innerSolidSq) {
      outAlpha[i] = 255;
    } else if (distSq < outerLimitSq) {
      const dist = Math.sqrt(distSq);
      const cov = Math.max(0, Math.min(1, outerLimit - dist));
      const dilated = Math.round(cov * 255);
      outAlpha[i] = Math.max(dilated, matte[i]);
    } else {
      outAlpha[i] = matte[i];
    }
  }

  return outAlpha;
}

/**
 * Generates a smooth, anti-aliased circular dilation alpha mask [0..255] around `matte`
 * using an exact O(w*h) 2D Euclidean Distance Transform. Zero per-frame allocations when
 * `scratch` buffers are supplied.
 */
export function createOutlineAlphaInto(
  matte: Uint8ClampedArray,
  outAlpha: Uint8ClampedArray,
  w: number,
  h: number,
  widthPx: number,
  scratch?: OutlineScratch
): Uint8ClampedArray {
  const total = w * h;
  if (widthPx <= 0 || total <= 0) {
    if (total > 0) outAlpha.fill(0, 0, total);
    return outAlpha;
  }

  const grid =
    scratch?.edtGrid && scratch.edtGrid.length >= total ? scratch.edtGrid : new Float32Array(total);
  if (!computeMatteDistanceFieldInto(matte, grid, w, h, scratch)) {
    outAlpha.fill(0, 0, total);
    return outAlpha;
  }

  return thresholdOutlineDistanceFieldInto(grid, matte, outAlpha, w, h, widthPx);
}

/**
 * Computes the trimmed crop/pad rectangle for a cutout matte (and optional outline alpha).
 * - If the matte is completely empty, returns the full canvas bounds safely.
 * - If `clampToCanvas` is true (non-transparent backdrop), clamps cleanly to [0..w, 0..h].
 * - If `clampToCanvas` is false (transparent backdrop), allows uniform padding beyond canvas edges.
 */
export function computeTrimRect(
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  paddingPx: number,
  clampToCanvas: boolean,
  outlineAlpha?: Uint8ClampedArray | null
): CutoutBounds {
  const safeW = Math.max(1, Math.round(w));
  const safeH = Math.max(1, Math.round(h));
  const bounds = computeMatteBounds(matte, safeW, safeH, 1, outlineAlpha);
  if (!bounds) {
    return { x: 0, y: 0, width: safeW, height: safeH };
  }
  const pad = Math.max(0, Math.round(Number.isFinite(paddingPx) ? paddingPx : 0));
  const x0 = bounds.x - pad;
  const y0 = bounds.y - pad;
  const x1 = bounds.x + bounds.width + pad;
  const y1 = bounds.y + bounds.height + pad;

  if (clampToCanvas) {
    const cx0 = Math.max(0, Math.min(safeW - 1, x0));
    const cy0 = Math.max(0, Math.min(safeH - 1, y0));
    const cx1 = Math.max(cx0 + 1, Math.min(safeW, x1));
    const cy1 = Math.max(cy0 + 1, Math.min(safeH, y1));
    return {
      x: cx0,
      y: cy0,
      width: cx1 - cx0,
      height: cy1 - cy0
    };
  }

  return {
    x: x0,
    y: y0,
    width: Math.max(1, x1 - x0),
    height: Math.max(1, y1 - y0)
  };
}

/**
 * Crops or transparently pads an RGBA buffer to the given rectangle (which may have negative x/y
 * or extend beyond srcW/srcH for transparent padding).
 */
export function cropOrPadRgba(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  rect: CutoutBounds
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const dstW = Math.max(1, Math.round(rect.width));
  const dstH = Math.max(1, Math.round(rect.height));
  const offX = Math.round(rect.x);
  const offY = Math.round(rect.y);

  if (offX === 0 && offY === 0 && dstW === srcW && dstH === srcH) {
    return { rgba: new Uint8ClampedArray(srcRgba), width: srcW, height: srcH };
  }

  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const startY = Math.max(0, -offY);
  const endY = Math.min(dstH, srcH - offY);
  const startX = Math.max(0, -offX);
  const endX = Math.min(dstW, srcW - offX);

  if (endX > startX && endY > startY) {
    const copyBytes = (endX - startX) * 4;
    for (let dy = startY; dy < endY; dy++) {
      const sy = dy + offY;
      const srcStart = (sy * srcW + (startX + offX)) * 4;
      const dstStart = (dy * dstW + startX) * 4;
      out.set(srcRgba.subarray(srcStart, srcStart + copyBytes), dstStart);
    }
  }

  return { rgba: out, width: dstW, height: dstH };
}

/**
 * Parses a 3-digit or 6-digit hex color string into [R, G, B] in [0..255].
 */
export function parseHexColor(hex: string, fallback: [number, number, number] = [0, 0, 0]): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16)
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16)
    ];
  }
  return fallback;
}

/**
 * Fast O(w*h) single-pass separable box blur on RGBA pixels, writing into caller-supplied
 * scratch (`tmp`) and destination (`dst`) buffers. Safe when `src === dst` as long as `tmp`
 * is distinct from both `src` and `dst`.
 */
export function boxBlurRgbaPassInto(
  src: Uint8ClampedArray,
  tmp: Uint8ClampedArray,
  dst: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  colSums?: Int32Array
): Uint8ClampedArray {
  if (w <= 0 || h <= 0) return dst;
  const byteLen = w * h * 4;
  if (!Number.isFinite(radius) || radius <= 0) {
    if (dst !== src) {
      dst.set(src.length === byteLen ? src : src.subarray(0, byteLen));
    }
    return dst;
  }

  const r = Math.max(1, Math.round(radius));
  const windowSize = r * 2 + 1;
  const inv = 1 / windowSize;
  const rowStride = w * 4;
  const maxX = w - 1;
  const maxY = h - 1;
  const hasHorizontalInterior = w > windowSize;
  const hasVerticalInterior = h > windowSize;

  // Use zero-copy Uint8Array views since (sum * inv + 0.5) | 0 is guaranteed in [0, 255]
  const sBuf = new Uint8Array(src.buffer, src.byteOffset, src.byteLength);
  const tBuf = new Uint8Array(tmp.buffer, tmp.byteOffset, tmp.byteLength);
  const dBuf = new Uint8Array(dst.buffer, dst.byteOffset, dst.byteLength);

  // Horizontal pass: src -> tmp
  const hInteriorEnd = w - 1 - r;
  for (let y = 0; y < h; y++) {
    const rowByte = y * rowStride;
    const leftR = sBuf[rowByte];
    const leftG = sBuf[rowByte + 1];
    const leftB = sBuf[rowByte + 2];
    const leftA = sBuf[rowByte + 3];

    let sumR = leftR * (r + 1);
    let sumG = leftG * (r + 1);
    let sumB = leftB * (r + 1);
    let sumA = leftA * (r + 1);

    for (let k = 1; k <= r; k++) {
      const idx = rowByte + (k < maxX ? k : maxX) * 4;
      sumR += sBuf[idx];
      sumG += sBuf[idx + 1];
      sumB += sBuf[idx + 2];
      sumA += sBuf[idx + 3];
    }

    if (hasHorizontalInterior) {
      let outIdx = rowByte;
      let addIdx = rowByte + (r + 1) * 4;
      // Left border: x in [0, r - 1], remX clamped to 0, addX = x + r + 1
      for (let x = 0; x < r; x++) {
        tBuf[outIdx] = (sumR * inv + 0.5) | 0;
        tBuf[outIdx + 1] = (sumG * inv + 0.5) | 0;
        tBuf[outIdx + 2] = (sumB * inv + 0.5) | 0;
        tBuf[outIdx + 3] = (sumA * inv + 0.5) | 0;
        sumR += sBuf[addIdx] - leftR;
        sumG += sBuf[addIdx + 1] - leftG;
        sumB += sBuf[addIdx + 2] - leftB;
        sumA += sBuf[addIdx + 3] - leftA;
        outIdx += 4;
        addIdx += 4;
      }

      // Interior: x in [r, w - r - 2], unclamped remX = x - r, addX = x + r + 1
      let remIdx = rowByte;
      for (let x = r; x < hInteriorEnd; x++) {
        tBuf[outIdx] = (sumR * inv + 0.5) | 0;
        tBuf[outIdx + 1] = (sumG * inv + 0.5) | 0;
        tBuf[outIdx + 2] = (sumB * inv + 0.5) | 0;
        tBuf[outIdx + 3] = (sumA * inv + 0.5) | 0;
        sumR += sBuf[addIdx] - sBuf[remIdx];
        sumG += sBuf[addIdx + 1] - sBuf[remIdx + 1];
        sumB += sBuf[addIdx + 2] - sBuf[remIdx + 2];
        sumA += sBuf[addIdx + 3] - sBuf[remIdx + 3];
        outIdx += 4;
        remIdx += 4;
        addIdx += 4;
      }

      // Right border: x in [w - r - 1, w - 1], remX = x - r, addX clamped to w - 1
      const lastIdx = rowByte + maxX * 4;
      const rightR = sBuf[lastIdx];
      const rightG = sBuf[lastIdx + 1];
      const rightB = sBuf[lastIdx + 2];
      const rightA = sBuf[lastIdx + 3];
      for (let x = hInteriorEnd; x < w; x++) {
        tBuf[outIdx] = (sumR * inv + 0.5) | 0;
        tBuf[outIdx + 1] = (sumG * inv + 0.5) | 0;
        tBuf[outIdx + 2] = (sumB * inv + 0.5) | 0;
        tBuf[outIdx + 3] = (sumA * inv + 0.5) | 0;
        sumR += rightR - sBuf[remIdx];
        sumG += rightG - sBuf[remIdx + 1];
        sumB += rightB - sBuf[remIdx + 2];
        sumA += rightA - sBuf[remIdx + 3];
        outIdx += 4;
        remIdx += 4;
      }
    } else {
      for (let x = 0; x < w; x++) {
        const outIdx = rowByte + x * 4;
        tBuf[outIdx] = (sumR * inv + 0.5) | 0;
        tBuf[outIdx + 1] = (sumG * inv + 0.5) | 0;
        tBuf[outIdx + 2] = (sumB * inv + 0.5) | 0;
        tBuf[outIdx + 3] = (sumA * inv + 0.5) | 0;

        const remIdx = rowByte + (x > r ? x - r : 0) * 4;
        const addIdx = rowByte + (x + r + 1 < maxX ? x + r + 1 : maxX) * 4;
        sumR += sBuf[addIdx] - sBuf[remIdx];
        sumG += sBuf[addIdx + 1] - sBuf[remIdx + 1];
        sumB += sBuf[addIdx + 2] - sBuf[remIdx + 2];
        sumA += sBuf[addIdx + 3] - sBuf[remIdx + 3];
      }
    }
  }

  // Vertical pass: tmp -> dst (row-major for sequential cache locality)
  const sums = colSums && colSums.length >= rowStride ? colSums : new Int32Array(rowStride);
  for (let i = 0; i < rowStride; i++) {
    sums[i] = tBuf[i] * (r + 1);
  }
  for (let k = 1; k <= r; k++) {
    const off = (k < maxY ? k : maxY) * rowStride;
    for (let i = 0; i < rowStride; i++) {
      sums[i] += tBuf[off + i];
    }
  }

  if (hasVerticalInterior) {
    const vInteriorEnd = h - 1 - r;
    const lastRowOff = maxY * rowStride;

    // Top border: y in [0, r - 1], remY clamped to 0, addY = y + r + 1
    for (let y = 0; y < r; y++) {
      const outOff = y * rowStride;
      const addOff = (y + r + 1) * rowStride;
      for (let i = 0; i < rowStride; i++) {
        const s = sums[i];
        dBuf[outOff + i] = (s * inv + 0.5) | 0;
        sums[i] = s + tBuf[addOff + i] - tBuf[i];
      }
    }

    // Interior: y in [r, h - r - 2], unclamped remY = y - r, addY = y + r + 1
    for (let y = r; y < vInteriorEnd; y++) {
      const outOff = y * rowStride;
      const remOff = (y - r) * rowStride;
      const addOff = (y + r + 1) * rowStride;
      for (let i = 0; i < rowStride; i++) {
        const s = sums[i];
        dBuf[outOff + i] = (s * inv + 0.5) | 0;
        sums[i] = s + tBuf[addOff + i] - tBuf[remOff + i];
      }
    }

    // Bottom border: y in [h - r - 1, h - 1], remY = y - r, addY clamped to h - 1
    for (let y = vInteriorEnd; y < h; y++) {
      const outOff = y * rowStride;
      const remOff = (y - r) * rowStride;
      for (let i = 0; i < rowStride; i++) {
        const s = sums[i];
        dBuf[outOff + i] = (s * inv + 0.5) | 0;
        sums[i] = s + tBuf[lastRowOff + i] - tBuf[remOff + i];
      }
    }
  } else {
    for (let y = 0; y < h; y++) {
      const outOff = y * rowStride;
      const remOff = (y > r ? y - r : 0) * rowStride;
      const addOff = (y + r + 1 < maxY ? y + r + 1 : maxY) * rowStride;
      for (let i = 0; i < rowStride; i++) {
        const s = sums[i];
        dBuf[outOff + i] = (s * inv + 0.5) | 0;
        sums[i] = s + tBuf[addOff + i] - tBuf[remOff + i];
      }
    }
  }

  return dst;
}

/**
 * Pure 2-pass separable box blur approximating a smooth bokeh blur on RGBA pixels,
 * writing into caller-supplied `out` and optionally reusing a scratch `tmp` buffer.
 */
export function blurRgbaInto(
  srcRgba: Uint8ClampedArray,
  out: Uint8ClampedArray,
  w: number,
  h: number,
  radius: number,
  tmp?: Uint8ClampedArray
): Uint8ClampedArray {
  if (w <= 0 || h <= 0) return out;
  const byteLen = w * h * 4;
  if (!Number.isFinite(radius) || radius <= 0) {
    if (out !== srcRgba) {
      out.set(srcRgba.length === byteLen ? srcRgba : srcRgba.subarray(0, byteLen));
    }
    return out;
  }
  const passRadius = Math.max(1, Math.round(radius * 0.65));
  const scratch =
    tmp && tmp !== out && tmp !== srcRgba && tmp.length >= byteLen
      ? tmp
      : new Uint8ClampedArray(byteLen);
  const colSums = new Int32Array(w * 4);
  boxBlurRgbaPassInto(srcRgba, scratch, out, w, h, passRadius, colSums);
  boxBlurRgbaPassInto(out, scratch, out, w, h, passRadius, colSums);
  return out;
}

/**
 * Pure 2-pass separable box blur approximating a smooth bokeh blur on RGBA pixels.
 */
export function blurRgba(srcRgba: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  if (!Number.isFinite(radius) || radius <= 0 || w <= 0 || h <= 0) return new Uint8ClampedArray(srcRgba);
  const byteLen = w * h * 4;
  const out = new Uint8ClampedArray(byteLen);
  const tmp = new Uint8ClampedArray(byteLen);
  return blurRgbaInto(srcRgba, out, w, h, radius, tmp);
}

/**
 * Generates an opaque linear or radial gradient backdrop RGBA buffer.
 * Linear angles follow the CSS linear-gradient convention (0deg = bottom-to-top, 90deg = left-to-right, 135deg = top-left to bottom-right).
 */
export function generateGradientBackdrop(
  w: number,
  h: number,
  startColor: string,
  endColor: string,
  type: CutoutGradientType = "linear",
  angleDeg: number = 135
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  const [sr, sg, sb] = parseHexColor(startColor, [253, 243, 231]);
  const [er, eg, eb] = parseHexColor(endColor, [224, 145, 109]);
  const dr = er - sr;
  const dg = eg - sg;
  const db = eb - sb;

  if (type === "radial") {
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;
    const maxDist = Math.max(1e-6, Math.hypot(cx, cy));
    for (let y = 0; y < h; y++) {
      const dy = y - cy;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const t = Math.min(1, Math.hypot(x - cx, dy) / maxDist);
        const idx = (row + x) * 4;
        out[idx] = Math.round(sr + dr * t);
        out[idx + 1] = Math.round(sg + dg * t);
        out[idx + 2] = Math.round(sb + db * t);
        out[idx + 3] = 255;
      }
    }
    return out;
  }

  const rad = (angleDeg * Math.PI) / 180;
  const dirX = Math.sin(rad);
  const dirY = -Math.cos(rad);
  const halfExtent = Math.max(1e-6, 0.5 * (Math.abs(dirX) + Math.abs(dirY)));
  const invW = w > 1 ? 1 / (w - 1) : 0;
  const invH = h > 1 ? 1 / (h - 1) : 0;

  for (let y = 0; y < h; y++) {
    const ny = h > 1 ? y * invH - 0.5 : 0;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const nx = w > 1 ? x * invW - 0.5 : 0;
      const proj = nx * dirX + ny * dirY;
      const t = Math.max(0, Math.min(1, (proj + halfExtent) / (2 * halfExtent)));
      const idx = (row + x) * 4;
      out[idx] = Math.round(sr + dr * t);
      out[idx + 1] = Math.round(sg + dg * t);
      out[idx + 2] = Math.round(sb + db * t);
      out[idx + 3] = 255;
    }
  }

  return out;
}

export interface CutoutPreviewContextOptions {
  createCanvas?: () => HTMLCanvasElement;
}

export interface CutoutPreviewContext {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly outputCanvas: HTMLCanvasElement | null;
  readonly outputBuffer: Uint8ClampedArray | null;
  readonly proxyRawAlpha: Uint8ClampedArray | null;
  getSourceMatteBounds(): CutoutBounds | null;
  syncSource(
    srcCanvas: HTMLCanvasElement,
    rawAlpha: Uint8ClampedArray,
    targetWidth: number,
    targetHeight: number
  ): void;
  invalidateTouchup(): void;
  render(
    featherPx: number,
    thresholdPct: number,
    touchupCanvas?: HTMLCanvasElement | null,
    compositeOptions?: CutoutCompositeOptions,
    backgroundCanvas?: HTMLCanvasElement | null,
    shiftEdgePx?: number,
    decontaminatePct?: number
  ): HTMLCanvasElement | null;
  dispose(): void;
}

export function createCutoutPreviewContext(
  options: CutoutPreviewContextOptions = {}
): CutoutPreviewContext {
  const makeCanvas = options.createCanvas ?? (() => document.createElement("canvas"));

  let width = 0;
  let height = 0;
  let scale = 1;
  let outWidth = 0;
  let outHeight = 0;
  let lastSourceCanvas: HTMLCanvasElement | null = null;
  let lastRawAlpha: Uint8ClampedArray | null = null;

  let proxyCanvas: HTMLCanvasElement | null = null;
  let proxyCtx: CanvasRenderingContext2D | null = null;
  let outputCanvas: HTMLCanvasElement | null = null;
  let outputCtx: CanvasRenderingContext2D | null = null;
  let touchupProxyCanvas: HTMLCanvasElement | null = null;
  let touchupProxyCtx: CanvasRenderingContext2D | null = null;
  let bgProxyCanvas: HTMLCanvasElement | null = null;
  let bgProxyCtx: CanvasRenderingContext2D | null = null;
  let blurSrcCanvas: HTMLCanvasElement | null = null;
  let blurSrcCtx: CanvasRenderingContext2D | null = null;

  let baseSrcData: ImageData | null = null;
  let proxyRawAlpha: Uint8ClampedArray | null = null;
  let matte: Uint8ClampedArray | null = null;
  let blurTmp: Uint8ClampedArray | null = null;
  let blurDst: Uint8ClampedArray | null = null;
  let morphDeque: Int32Array | null = null;
  let decontamRgba: Uint8ClampedArray | null = null;
  let decontamTmp: Int32Array | null = null;
  let shadowAlpha: Uint8ClampedArray | null = null;
  let outBlurTmp: Uint8ClampedArray | null = null;
  let outBlurDst: Uint8ClampedArray | null = null;
  let transformedRgba: Uint8ClampedArray | null = null;
  let transformedMatte: Uint8ClampedArray | null = null;
  let outlineAlpha: Uint8ClampedArray | null = null;
  let silhouetteMatte: Uint8ClampedArray | null = null;
  let edtGrid: Float32Array | null = null;
  let edtTmp: Float32Array | null = null;
  let edtV: Int32Array | null = null;
  let edtZ: Float32Array | null = null;
  let outputImageData: ImageData | null = null;
  let cachedSourceMatteBounds: CutoutBounds | null = null;
  let sourceMatteBoundsValid = false;

  let touchupRgba: Uint8ClampedArray | null = null;
  let touchupValid = false;
  let lastTouchupCanvas: HTMLCanvasElement | null = null;
  let touchupVersion = 0;

  let matteValid = false;
  let lastFeatherPx = Number.NaN;
  let lastThresholdPct = Number.NaN;
  let lastShiftEdgePx = Number.NaN;
  let lastMatteTouchupCanvas: HTMLCanvasElement | null = null;
  let lastMatteTouchupVersion = -1;

  let decontamValid = false;
  let lastDecontaminatePct = Number.NaN;

  let blurredSourceRgba: Uint8ClampedArray | null = null;
  let blurRgbaTmp: Uint8ClampedArray | null = null;
  let lastBlurPassRadius = -1;
  let lastBlurOutW = 0;
  let lastBlurOutH = 0;

  let bgRgba: Uint8ClampedArray | null = null;
  let lastBgCanvas: HTMLCanvasElement | null = null;
  let lastBgCanvasW = 0;
  let lastBgCanvasH = 0;
  let lastBgOutW = 0;
  let lastBgOutH = 0;

  let edtGridValid = false;
  let outlineAlphaValid = false;
  let lastOutlineWidth = Number.NaN;
  let lastTransformActive = false;
  let lastTransformOffsetX = 0;
  let lastTransformOffsetY = 0;
  let lastTransformScale = 1;
  let lastTransformRotationDeg = 0;
  let lastTransformFlipH = false;
  let lastTransformFlipV = false;

  function ensureOutputBuffers(nextOutW: number, nextOutH: number) {
    if (
      outWidth === nextOutW &&
      outHeight === nextOutH &&
      outputCanvas &&
      outputCtx &&
      outputImageData &&
      shadowAlpha &&
      outBlurTmp &&
      outBlurDst &&
      transformedRgba &&
      transformedMatte &&
      outlineAlpha &&
      silhouetteMatte &&
      edtGrid &&
      edtTmp &&
      edtV &&
      edtZ
    ) {
      return;
    }

    outWidth = nextOutW;
    outHeight = nextOutH;
    const total = nextOutW * nextOutH;
    const maxDim = Math.max(nextOutW, nextOutH);

    if (!outputCanvas) outputCanvas = makeCanvas();
    outputCanvas.width = nextOutW;
    outputCanvas.height = nextOutH;
    outputCtx = outputCanvas.getContext("2d")!;
    outputImageData = outputCtx.createImageData(nextOutW, nextOutH);

    shadowAlpha = new Uint8ClampedArray(total);
    outBlurTmp = new Uint8ClampedArray(total);
    outBlurDst = new Uint8ClampedArray(total);
    transformedRgba = new Uint8ClampedArray(total * 4);
    transformedMatte = new Uint8ClampedArray(total);
    outlineAlpha = new Uint8ClampedArray(total);
    silhouetteMatte = new Uint8ClampedArray(total);
    edtGrid = new Float32Array(total);
    edtTmp = new Float32Array(total);
    edtV = new Int32Array(maxDim);
    edtZ = new Float32Array(maxDim + 1);

    if (bgProxyCanvas) {
      bgProxyCanvas.width = nextOutW;
      bgProxyCanvas.height = nextOutH;
      bgProxyCtx = bgProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }
    if (blurSrcCanvas) {
      blurSrcCanvas.width = nextOutW;
      blurSrcCanvas.height = nextOutH;
      blurSrcCtx = blurSrcCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    blurredSourceRgba = null;
    blurRgbaTmp = null;
    lastBlurPassRadius = -1;
    lastBlurOutW = 0;
    lastBlurOutH = 0;

    bgRgba = null;
    lastBgCanvas = null;
    lastBgCanvasW = 0;
    lastBgCanvasH = 0;
    lastBgOutW = 0;
    lastBgOutH = 0;
  }

  function ensureBuffers(nextW: number, nextH: number) {
    if (
      width === nextW &&
      height === nextH &&
      proxyCanvas &&
      proxyCtx &&
      matte &&
      blurTmp &&
      blurDst &&
      morphDeque &&
      decontamRgba &&
      decontamTmp
    ) {
      ensureOutputBuffers(nextW, nextH);
      return;
    }

    width = nextW;
    height = nextH;
    const total = nextW * nextH;

    if (!proxyCanvas) proxyCanvas = makeCanvas();
    proxyCanvas.width = nextW;
    proxyCanvas.height = nextH;
    proxyCtx = proxyCanvas.getContext("2d", { willReadFrequently: true })!;

    matte = new Uint8ClampedArray(total);
    blurTmp = new Uint8ClampedArray(total);
    blurDst = new Uint8ClampedArray(total);
    morphDeque = new Int32Array(Math.max(nextW, nextH));
    decontamRgba = new Uint8ClampedArray(total * 4);
    decontamTmp = new Int32Array(total * 4);
    cachedSourceMatteBounds = null;
    sourceMatteBoundsValid = false;

    if (touchupProxyCanvas) {
      touchupProxyCanvas.width = nextW;
      touchupProxyCanvas.height = nextH;
      touchupProxyCtx = touchupProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    touchupRgba = null;
    touchupValid = false;
    lastTouchupCanvas = null;

    matteValid = false;
    decontamValid = false;
    edtGridValid = false;
    outlineAlphaValid = false;
    lastOutlineWidth = Number.NaN;
    blurredSourceRgba = null;
    blurRgbaTmp = null;
    lastBlurPassRadius = -1;

    ensureOutputBuffers(nextW, nextH);
  }

  function syncSource(
    srcCanvas: HTMLCanvasElement,
    rawAlpha: Uint8ClampedArray,
    targetWidth: number,
    targetHeight: number
  ) {
    const nextW = Math.max(1, Math.round(targetWidth));
    const nextH = Math.max(1, Math.round(targetHeight));
    const nextScale = srcCanvas.width > 0 ? nextW / srcCanvas.width : 1;

    if (
      lastSourceCanvas === srcCanvas &&
      lastRawAlpha === rawAlpha &&
      width === nextW &&
      height === nextH &&
      baseSrcData &&
      proxyRawAlpha
    ) {
      scale = nextScale;
      return;
    }

    ensureBuffers(nextW, nextH);
    scale = nextScale;
    lastSourceCanvas = srcCanvas;
    lastRawAlpha = rawAlpha;

    proxyCtx!.clearRect(0, 0, nextW, nextH);
    proxyCtx!.imageSmoothingEnabled = true;
    proxyCtx!.imageSmoothingQuality = "high";
    proxyCtx!.drawImage(srcCanvas, 0, 0, srcCanvas.width, srcCanvas.height, 0, 0, nextW, nextH);

    baseSrcData = proxyCtx!.getImageData(0, 0, nextW, nextH);
    proxyRawAlpha =
      nextW === srcCanvas.width && nextH === srcCanvas.height
        ? rawAlpha
        : resizeAlphaUint8(rawAlpha, srcCanvas.width, srcCanvas.height, nextW, nextH);

    matteValid = false;
    decontamValid = false;
    edtGridValid = false;
    outlineAlphaValid = false;
    lastOutlineWidth = Number.NaN;
    lastBlurPassRadius = -1;
  }

  function ensureTouchup(touchupCanvas: HTMLCanvasElement): Uint8ClampedArray {
    if (touchupValid && lastTouchupCanvas === touchupCanvas && touchupRgba) {
      return touchupRgba;
    }

    if (!touchupProxyCanvas) {
      touchupProxyCanvas = makeCanvas();
    }
    if (touchupProxyCanvas.width !== width || touchupProxyCanvas.height !== height) {
      touchupProxyCanvas.width = width;
      touchupProxyCanvas.height = height;
    }
    if (!touchupProxyCtx) {
      touchupProxyCtx = touchupProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    touchupProxyCtx.clearRect(0, 0, width, height);
    touchupProxyCtx.imageSmoothingEnabled = true;
    touchupProxyCtx.imageSmoothingQuality = "high";
    touchupProxyCtx.drawImage(
      touchupCanvas,
      0,
      0,
      touchupCanvas.width,
      touchupCanvas.height,
      0,
      0,
      width,
      height
    );

    touchupRgba = touchupProxyCtx.getImageData(0, 0, width, height).data;
    touchupValid = true;
    lastTouchupCanvas = touchupCanvas;
    return touchupRgba;
  }

  function ensureBlurredSource(scaledRadius: number, targetW: number, targetH: number): Uint8ClampedArray {
    const isSameAsSource = targetW === width && targetH === height;
    if (!Number.isFinite(scaledRadius) || scaledRadius <= 0) {
      if (isSameAsSource) return baseSrcData!.data;
      return coverResizeRgba(baseSrcData!.data, width, height, targetW, targetH);
    }
    const passRadius = Math.max(1, Math.round(scaledRadius * 0.65));
    if (
      blurredSourceRgba &&
      lastBlurPassRadius === passRadius &&
      lastBlurOutW === targetW &&
      lastBlurOutH === targetH
    ) {
      return blurredSourceRgba;
    }
    const byteLen = targetW * targetH * 4;
    if (!blurredSourceRgba || blurredSourceRgba.length !== byteLen) {
      blurredSourceRgba = new Uint8ClampedArray(byteLen);
    }
    if (!blurRgbaTmp || blurRgbaTmp.length !== byteLen) {
      blurRgbaTmp = new Uint8ClampedArray(byteLen);
    }
    let srcPixels: Uint8ClampedArray = baseSrcData!.data;
    if (!isSameAsSource) {
      if (lastSourceCanvas) {
        if (!blurSrcCanvas) blurSrcCanvas = makeCanvas();
        if (blurSrcCanvas.width !== targetW || blurSrcCanvas.height !== targetH) {
          blurSrcCanvas.width = targetW;
          blurSrcCanvas.height = targetH;
        }
        if (!blurSrcCtx) {
          blurSrcCtx = blurSrcCanvas.getContext("2d", { willReadFrequently: true })!;
        }
        const coverScale = Math.max(
          targetW / Math.max(1, lastSourceCanvas.width),
          targetH / Math.max(1, lastSourceCanvas.height)
        );
        const drawW = lastSourceCanvas.width * coverScale;
        const drawH = lastSourceCanvas.height * coverScale;
        const dx = (targetW - drawW) / 2;
        const dy = (targetH - drawH) / 2;
        blurSrcCtx.clearRect(0, 0, targetW, targetH);
        blurSrcCtx.imageSmoothingEnabled = true;
        blurSrcCtx.imageSmoothingQuality = "high";
        blurSrcCtx.drawImage(lastSourceCanvas, dx, dy, drawW, drawH);
        srcPixels = blurSrcCtx.getImageData(0, 0, targetW, targetH).data;
      } else {
        srcPixels = coverResizeRgba(baseSrcData!.data, width, height, targetW, targetH);
      }
    }
    blurRgbaInto(srcPixels, blurredSourceRgba, targetW, targetH, scaledRadius, blurRgbaTmp);
    lastBlurPassRadius = passRadius;
    lastBlurOutW = targetW;
    lastBlurOutH = targetH;
    return blurredSourceRgba;
  }

  function ensureBackgroundImage(
    bgCanvas: HTMLCanvasElement,
    targetW: number,
    targetH: number
  ): Uint8ClampedArray {
    if (
      bgRgba &&
      lastBgCanvas === bgCanvas &&
      lastBgCanvasW === bgCanvas.width &&
      lastBgCanvasH === bgCanvas.height &&
      lastBgOutW === targetW &&
      lastBgOutH === targetH
    ) {
      return bgRgba;
    }

    if (!bgProxyCanvas) {
      bgProxyCanvas = makeCanvas();
    }
    if (bgProxyCanvas.width !== targetW || bgProxyCanvas.height !== targetH) {
      bgProxyCanvas.width = targetW;
      bgProxyCanvas.height = targetH;
    }
    if (!bgProxyCtx) {
      bgProxyCtx = bgProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    const bgScale = Math.max(targetW / Math.max(1, bgCanvas.width), targetH / Math.max(1, bgCanvas.height));
    const drawW = bgCanvas.width * bgScale;
    const drawH = bgCanvas.height * bgScale;
    const dx = (targetW - drawW) / 2;
    const dy = (targetH - drawH) / 2;

    bgProxyCtx.clearRect(0, 0, targetW, targetH);
    bgProxyCtx.imageSmoothingEnabled = true;
    bgProxyCtx.imageSmoothingQuality = "high";
    bgProxyCtx.drawImage(bgCanvas, dx, dy, drawW, drawH);

    bgRgba = bgProxyCtx.getImageData(0, 0, targetW, targetH).data;
    lastBgCanvas = bgCanvas;
    lastBgCanvasW = bgCanvas.width;
    lastBgCanvasH = bgCanvas.height;
    lastBgOutW = targetW;
    lastBgOutH = targetH;
    return bgRgba;
  }

  function invalidateTouchup() {
    touchupValid = false;
    touchupVersion += 1;
    matteValid = false;
    decontamValid = false;
    edtGridValid = false;
    outlineAlphaValid = false;
    lastOutlineWidth = Number.NaN;
  }

  function render(
    featherPx: number,
    thresholdPct: number,
    touchupCanvas?: HTMLCanvasElement | null,
    compositeOptions?: CutoutCompositeOptions,
    backgroundCanvas?: HTMLCanvasElement | null,
    shiftEdgePx = 0,
    decontaminatePct = 0
  ): HTMLCanvasElement | null {
    if (
      !baseSrcData ||
      !proxyRawAlpha ||
      !outputCanvas ||
      !outputCtx ||
      !outputImageData ||
      !matte ||
      !blurTmp ||
      !blurDst ||
      !morphDeque ||
      !decontamRgba ||
      !decontamTmp ||
      !shadowAlpha
    ) {
      return null;
    }

    const nextTouchupCanvas = touchupCanvas ?? null;
    const needsMatteRefine =
      !matteValid ||
      lastFeatherPx !== featherPx ||
      lastThresholdPct !== thresholdPct ||
      lastShiftEdgePx !== shiftEdgePx ||
      lastMatteTouchupCanvas !== nextTouchupCanvas ||
      lastMatteTouchupVersion !== touchupVersion;

    if (needsMatteRefine) {
      const scaledFeather = scaleFeatherForProxy(featherPx, scale);
      const scaledShiftEdge = scaleShiftEdgeForProxy(shiftEdgePx, scale);
      const activeTouchup = nextTouchupCanvas ? ensureTouchup(nextTouchupCanvas) : undefined;
      refineAlphaMatteInto(
        proxyRawAlpha,
        matte,
        width,
        height,
        thresholdPct,
        scaledFeather,
        activeTouchup,
        {
          blurTmp,
          blurDst,
          morphDeque
        },
        scaledShiftEdge
      );
      matteValid = true;
      sourceMatteBoundsValid = false;
      decontamValid = false;
      edtGridValid = false;
      outlineAlphaValid = false;
      lastOutlineWidth = Number.NaN;
      lastFeatherPx = featherPx;
      lastThresholdPct = thresholdPct;
      lastShiftEdgePx = shiftEdgePx;
      lastMatteTouchupCanvas = nextTouchupCanvas;
      lastMatteTouchupVersion = touchupVersion;
    }

    let fgRgba: Uint8ClampedArray = baseSrcData.data;
    if (decontaminatePct > 0) {
      if (!decontamValid || lastDecontaminatePct !== decontaminatePct) {
        const scaledDecontamRadius = scaleFeatherForProxy(DEFAULT_DECONTAMINATE_RADIUS, scale);
        decontaminateForegroundRgbaInto(
          baseSrcData.data,
          matte,
          decontamRgba,
          width,
          height,
          decontaminatePct,
          scaledDecontamRadius,
          { accumTmp: decontamTmp }
        );
        decontamValid = true;
        lastDecontaminatePct = decontaminatePct;
      }
      fgRgba = decontamRgba;
    } else {
      decontamValid = false;
      lastDecontaminatePct = 0;
    }

    const srcFullW = lastSourceCanvas?.width ?? width;
    const srcFullH = lastSourceCanvas?.height ?? height;
    const { outW: fullOutW, outH: fullOutH, isCustomCanvas } = resolveCutoutOutputDimensions(
      srcFullW,
      srcFullH,
      compositeOptions
    );

    const srcScale = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1;
    let targetOutW = width;
    let targetOutH = height;
    let outScale = srcScale;

    if (isCustomCanvas) {
      const maxProxyEdge = Math.max(width, height, 1024);
      const maxFullEdge = Math.max(fullOutW, fullOutH, 1);
      outScale = Math.min(1, maxProxyEdge / maxFullEdge);
      targetOutW = Math.max(1, Math.round(fullOutW * outScale));
      targetOutH = Math.max(1, Math.round(fullOutH * outScale));
    }

    ensureOutputBuffers(targetOutW, targetOutH);

    if (!compositeOptions) {
      applyAlphaMatteToRgbaInto(fgRgba, matte, outputImageData!.data, width * height);
    } else {
      const backdrop = compositeOptions.backdrop;
      let resolvedBgRgba: Uint8ClampedArray | undefined = backdrop.backgroundRgba;
      let scaledBlurRadius = backdrop.blurRadius;

      if (backdrop.mode === "blur") {
        const rawBlur = backdrop.blurRadius ?? 14;
        scaledBlurRadius = scaleFeatherForProxy(rawBlur, outScale);
        resolvedBgRgba = ensureBlurredSource(scaledBlurRadius, targetOutW, targetOutH);
      } else if (backdrop.mode === "image") {
        if (backgroundCanvas) {
          resolvedBgRgba = ensureBackgroundImage(backgroundCanvas, targetOutW, targetOutH);
        }
      }

      const rawShadow = compositeOptions.shadow;
      const scaledShadow: CutoutDropShadowOptions | undefined = rawShadow
        ? {
            enabled: rawShadow.enabled,
            style: rawShadow.style,
            opacity: rawShadow.opacity,
            blur: scaleFeatherForProxy(rawShadow.blur, outScale),
            offsetX: rawShadow.offsetX * outScale,
            offsetY: rawShadow.offsetY * outScale,
            elevation: rawShadow.elevation !== undefined ? rawShadow.elevation * outScale : undefined,
            spread: rawShadow.spread !== undefined ? rawShadow.spread * outScale : undefined,
            color: rawShadow.color
          }
        : undefined;

      const rawTransform = compositeOptions.transform;
      const scaleRatio = srcScale > 0 ? outScale / srcScale : 1;
      const scaledTransform: CutoutTransformOptions | undefined =
        rawTransform || isCustomCanvas
          ? {
              offsetX: (rawTransform?.offsetX ?? 0) * outScale,
              offsetY: (rawTransform?.offsetY ?? 0) * outScale,
              scale: (rawTransform?.scale ?? 1) * scaleRatio,
              rotationDeg: rawTransform?.rotationDeg ?? 0,
              flipH: rawTransform?.flipH ?? false,
              flipV: rawTransform?.flipV ?? false
            }
          : undefined;

      const rawOutline = compositeOptions.outline;
      const scaledOutline: CutoutOutlineOptions | undefined = rawOutline
        ? {
            enabled: rawOutline.enabled,
            width: rawOutline.enabled && rawOutline.width > 0 ? Math.max(0.5, rawOutline.width * outScale) : 0,
            color: rawOutline.color,
            opacity: rawOutline.opacity
          }
        : undefined;

      const transformActive = !isIdentityCutoutTransform(scaledTransform);
      const tOffsetX = transformActive && scaledTransform ? scaledTransform.offsetX : 0;
      const tOffsetY = transformActive && scaledTransform ? scaledTransform.offsetY : 0;
      const tScale = transformActive && scaledTransform ? scaledTransform.scale : 1;
      const tRotationDeg = transformActive && scaledTransform ? scaledTransform.rotationDeg : 0;
      const tFlipH = transformActive && scaledTransform ? Boolean(scaledTransform.flipH) : false;
      const tFlipV = transformActive && scaledTransform ? Boolean(scaledTransform.flipV) : false;

      if (
        lastTransformActive !== transformActive ||
        lastTransformOffsetX !== tOffsetX ||
        lastTransformOffsetY !== tOffsetY ||
        lastTransformScale !== tScale ||
        lastTransformRotationDeg !== tRotationDeg ||
        lastTransformFlipH !== tFlipH ||
        lastTransformFlipV !== tFlipV
      ) {
        edtGridValid = false;
        outlineAlphaValid = false;
        lastOutlineWidth = Number.NaN;
        lastTransformActive = transformActive;
        lastTransformOffsetX = tOffsetX;
        lastTransformOffsetY = tOffsetY;
        lastTransformScale = tScale;
        lastTransformRotationDeg = tRotationDeg;
        lastTransformFlipH = tFlipH;
        lastTransformFlipV = tFlipV;
      }

      const outlineActive = Boolean(
        scaledOutline && scaledOutline.enabled && scaledOutline.width > 0 && scaledOutline.opacity > 0
      );
      if (outlineActive && scaledOutline && lastOutlineWidth !== scaledOutline.width) {
        outlineAlphaValid = false;
      }

      compositeCutoutRgbaInto(
        fgRgba,
        matte,
        outputImageData!.data,
        width,
        height,
        {
          backdrop: {
            ...backdrop,
            blurRadius: scaledBlurRadius,
            backgroundRgba: resolvedBgRgba
          },
          shadow: scaledShadow,
          transform: scaledTransform,
          outline: scaledOutline,
          outputWidth: targetOutW,
          outputHeight: targetOutH
        },
        {
          shadowAlpha: shadowAlpha!,
          blurTmp: outBlurTmp!,
          blurDst: outBlurDst!,
          transformedRgba: transformedRgba!,
          transformedMatte: transformedMatte!,
          outlineAlpha: outlineAlpha!,
          silhouetteMatte: silhouetteMatte!,
          edtGrid: edtGrid!,
          edtTmp: edtTmp!,
          edtV: edtV!,
          edtZ: edtZ!,
          edtGridValid,
          outlineAlphaValid
        }
      );

      if (outlineActive && scaledOutline) {
        edtGridValid = true;
        outlineAlphaValid = true;
        lastOutlineWidth = scaledOutline.width;
      }
    }

    outputCtx!.putImageData(outputImageData!, 0, 0);
    return outputCanvas;
  }

  function releaseCanvas(canvas: HTMLCanvasElement | null) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function getSourceMatteBounds(): CutoutBounds | null {
    if (!matte || width <= 0 || height <= 0) return null;
    if (!sourceMatteBoundsValid) {
      const proxyBounds = computeMatteBounds(matte, width, height, 1);
      if (!proxyBounds) {
        cachedSourceMatteBounds = null;
      } else {
        const invScale = Number.isFinite(scale) && scale > 0 ? 1 / scale : 1;
        cachedSourceMatteBounds = {
          x: Math.round(proxyBounds.x * invScale),
          y: Math.round(proxyBounds.y * invScale),
          width: Math.max(1, Math.round(proxyBounds.width * invScale)),
          height: Math.max(1, Math.round(proxyBounds.height * invScale))
        };
      }
      sourceMatteBoundsValid = true;
    }
    return cachedSourceMatteBounds;
  }

  function dispose() {
    releaseCanvas(proxyCanvas);
    releaseCanvas(outputCanvas);
    releaseCanvas(touchupProxyCanvas);
    releaseCanvas(bgProxyCanvas);
    releaseCanvas(blurSrcCanvas);
    proxyCanvas = null;
    proxyCtx = null;
    outputCanvas = null;
    outputCtx = null;
    touchupProxyCanvas = null;
    touchupProxyCtx = null;
    bgProxyCanvas = null;
    bgProxyCtx = null;
    blurSrcCanvas = null;
    blurSrcCtx = null;
    baseSrcData = null;
    proxyRawAlpha = null;
    matte = null;
    blurTmp = null;
    blurDst = null;
    outBlurTmp = null;
    outBlurDst = null;
    morphDeque = null;
    decontamRgba = null;
    decontamTmp = null;
    shadowAlpha = null;
    transformedRgba = null;
    transformedMatte = null;
    outlineAlpha = null;
    silhouetteMatte = null;
    edtGrid = null;
    edtTmp = null;
    edtV = null;
    edtZ = null;
    outputImageData = null;
    cachedSourceMatteBounds = null;
    sourceMatteBoundsValid = false;
    touchupRgba = null;
    touchupValid = false;
    lastTouchupCanvas = null;
    touchupVersion = 0;
    matteValid = false;
    lastFeatherPx = Number.NaN;
    lastThresholdPct = Number.NaN;
    lastShiftEdgePx = Number.NaN;
    lastMatteTouchupCanvas = null;
    lastMatteTouchupVersion = -1;
    decontamValid = false;
    lastDecontaminatePct = Number.NaN;
    edtGridValid = false;
    outlineAlphaValid = false;
    lastOutlineWidth = Number.NaN;
    lastTransformActive = false;
    lastTransformOffsetX = 0;
    lastTransformOffsetY = 0;
    lastTransformScale = 1;
    lastTransformRotationDeg = 0;
    lastTransformFlipH = false;
    lastTransformFlipV = false;
    blurredSourceRgba = null;
    blurRgbaTmp = null;
    lastBlurPassRadius = -1;
    lastBlurOutW = 0;
    lastBlurOutH = 0;
    bgRgba = null;
    lastBgCanvas = null;
    lastBgCanvasW = 0;
    lastBgCanvasH = 0;
    lastBgOutW = 0;
    lastBgOutH = 0;
    outWidth = 0;
    outHeight = 0;
    lastSourceCanvas = null;
    lastRawAlpha = null;
    width = 0;
    height = 0;
    scale = 1;
  }

  return {
    get width() {
      return width;
    },
    get height() {
      return height;
    },
    get scale() {
      return scale;
    },
    get outputCanvas() {
      return outputCanvas;
    },
    get outputBuffer() {
      return outputImageData ? outputImageData.data : null;
    },
    get proxyRawAlpha() {
      return proxyRawAlpha;
    },
    getSourceMatteBounds,
    syncSource,
    invalidateTouchup,
    render,
    dispose
  };
}

/**
 * Bilinearly samples a single-channel [0..255] alpha matte at floating-point coordinates.
 */
function sampleMatteBilinear(matte: Uint8ClampedArray, w: number, h: number, fx: number, fy: number): number {
  if (fx < -0.5 || fx > w - 0.5 || fy < -0.5 || fy > h - 0.5) return 0;
  const cx = Math.max(0, Math.min(w - 1, fx));
  const cy = Math.max(0, Math.min(h - 1, fy));
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const tx = cx - x0;
  const ty = cy - y0;
  const row0 = y0 * w;
  const row1 = y1 * w;
  const a00 = matte[row0 + x0];
  const a10 = matte[row0 + x1];
  const a01 = matte[row1 + x0];
  const a11 = matte[row1 + x1];
  return (a00 * (1 - tx) + a10 * tx) * (1 - ty) + (a01 * (1 - tx) + a11 * tx) * ty;
}

/**
 * Generates an offset, blurred single-channel [0..255] drop shadow or grounded floor shadow alpha buffer
 * into caller-supplied `outAlpha` without per-frame allocations when `scratch.blurTmp` and `scratch.blurDst`
 * are provided.
 */
export function createDropShadowAlphaInto(
  matte: Uint8ClampedArray,
  outAlpha: Uint8ClampedArray,
  w: number,
  h: number,
  shadow: CutoutDropShadowOptions,
  scratch?: RefineAlphaScratch
): Uint8ClampedArray {
  const total = w * h;
  outAlpha.fill(0, 0, total);
  const opacityScale = Math.max(0, Math.min(100, shadow.opacity)) / 100;
  if (!shadow.enabled || opacityScale <= 0 || total <= 0) {
    return outAlpha;
  }

  const style: CutoutDropShadowStyle = shadow.style ?? "drop";

  if (style === "drop") {
    const ox = Math.round(shadow.offsetX);
    const oy = Math.round(shadow.offsetY);

    for (let y = 0; y < h; y++) {
      const sy = y - oy;
      if (sy < 0 || sy >= h) continue;
      const dstRow = y * w;
      const srcRow = sy * w;
      for (let x = 0; x < w; x++) {
        const sx = x - ox;
        if (sx < 0 || sx >= w) continue;
        outAlpha[dstRow + x] = matte[srcRow + sx];
      }
    }

    const blurPx = Math.max(0, shadow.blur);
    if (blurPx > 0) {
      const passRadius = Math.max(1, Math.round(blurPx * 0.65));
      const tmp =
        scratch?.blurTmp && scratch.blurTmp.length >= total ? scratch.blurTmp : new Uint8ClampedArray(total);
      const pass1 =
        scratch?.blurDst && scratch.blurDst.length >= total ? scratch.blurDst : new Uint8ClampedArray(total);
      boxBlurAlphaInto(outAlpha, tmp, pass1, w, h, passRadius);
      boxBlurAlphaInto(pass1, tmp, outAlpha, w, h, passRadius);
    }

    if (opacityScale < 1) {
      for (let i = 0; i < total; i++) {
        outAlpha[i] = Math.round(outAlpha[i] * opacityScale);
      }
    }

    return outAlpha;
  }

  // Grounded floor shadow presets: "soft" | "hard" | "floating"
  const bounds = computeMatteBounds(matte, w, h, 1);
  if (!bounds) {
    return outAlpha;
  }

  const minX = bounds.x;
  const minY = bounds.y;
  const maxX = bounds.x + bounds.width - 1;
  const maxY = bounds.y + bounds.height - 1;
  const subjW = bounds.width;
  const subjH = bounds.height;
  const cx = minX + (subjW - 1) * 0.5;
  const halfW = Math.max(0.5, subjW * 0.5);

  const blurPx = Math.max(0, Number.isFinite(shadow.blur) ? shadow.blur : 0);
  const spreadPx = Number.isFinite(shadow.spread) ? shadow.spread! : 0;
  const rawElevation = Number.isFinite(shadow.elevation)
    ? Math.max(0, shadow.elevation!)
    : style === "floating"
      ? Math.max(2, subjH * 0.14)
      : 0;
  const ox = Number.isFinite(shadow.offsetX) ? shadow.offsetX : 0;
  const oy = Number.isFinite(shadow.offsetY) ? shadow.offsetY : 0;

  let floorScaleY: number;
  let floorWeight: number;
  let contactWeight: number;
  let floorBlurScale: number;
  let contactBlurScale: number;
  let effectiveSpread = spreadPx;
  let effectiveBlur = blurPx;

  if (style === "hard") {
    floorScaleY = 0.16;
    floorWeight = 0.82;
    contactWeight = 0.9;
    floorBlurScale = 0.42;
    contactBlurScale = 0.14;
  } else if (style === "floating") {
    floorScaleY = 0.22;
    floorWeight = 0.98;
    const contactFadeDist = Math.max(4, subjH * 0.06);
    contactWeight = rawElevation < contactFadeDist ? 0.45 * (1 - rawElevation / contactFadeDist) : 0;
    floorBlurScale = 0.68;
    contactBlurScale = 0.22;
    effectiveSpread = spreadPx - rawElevation * 0.14;
    effectiveBlur = blurPx > 0 ? blurPx + rawElevation * 0.12 : 0;
  } else {
    // "soft"
    floorScaleY = 0.26;
    floorWeight = 0.68;
    contactWeight = 0.78;
    floorBlurScale = 0.65;
    contactBlurScale = 0.2;
  }

  const floorCenterY = maxY + rawElevation + oy;
  const projHalfH = Math.max(1, subjH * floorScaleY * 0.5 + Math.max(0, effectiveSpread * 0.22));
  const targetHalfW = Math.max(Math.max(1, halfW * 0.3), halfW + effectiveSpread);
  const invTargetHalfW = halfW / targetHalfW;
  const floorTopY = floorCenterY - projHalfH;
  const invProjH = 1 / (2 * projHalfH);

  const yStart = Math.max(0, Math.floor(floorTopY));
  const yEnd = Math.min(h - 1, Math.ceil(floorCenterY + projHalfH));
  const xStart = Math.max(0, Math.floor(cx + ox - targetHalfW - 1));
  const xEnd = Math.min(w - 1, Math.ceil(cx + ox + targetHalfW + 1));

  // Stage A: Vertically foreshortened matte-base floor projection -> outAlpha
  for (let y = yStart; y <= yEnd; y++) {
    const v = (y - floorTopY) * invProjH;
    if (v < 0 || v > 1) continue;
    // Smooth elliptical falloff along the ground-plane depth axis (peaks at center)
    const dv = 2 * v - 1;
    const depthSq = 1 - dv * dv;
    if (depthSq <= 0) continue;
    const depthFalloff = Math.sqrt(depthSq);
    const sy = minY + v * Math.max(0, subjH - 1);
    const dstRow = y * w;
    for (let x = xStart; x <= xEnd; x++) {
      const sx = cx + (x - ox - cx) * invTargetHalfW;
      if (sx < minX - 1 || sx > maxX + 1) continue;
      const sample = sampleMatteBilinear(matte, w, h, sx, sy);
      if (sample > 0) {
        outAlpha[dstRow + x] = Math.round(sample * depthFalloff * floorWeight);
      }
    }
  }

  const floorBlurRadius = effectiveBlur > 0 ? Math.max(1, Math.round(effectiveBlur * floorBlurScale)) : 0;
  const contactBlurRadius =
    contactWeight > 0 && blurPx > 0 ? Math.max(1, Math.round(blurPx * contactBlurScale)) : 0;

  let tmp: Uint8ClampedArray | null = null;
  let pass1: Uint8ClampedArray | null = null;

  if (floorBlurRadius > 0 || contactBlurRadius > 0) {
    tmp = scratch?.blurTmp && scratch.blurTmp.length >= total ? scratch.blurTmp : new Uint8ClampedArray(total);
  }
  if (floorBlurRadius > 0 || contactWeight > 0) {
    pass1 = scratch?.blurDst && scratch.blurDst.length >= total ? scratch.blurDst : new Uint8ClampedArray(total);
  }

  if (floorBlurRadius > 0 && tmp && pass1) {
    boxBlurAlphaInto(outAlpha, tmp, pass1, w, h, floorBlurRadius);
    boxBlurAlphaInto(pass1, tmp, outAlpha, w, h, floorBlurRadius);
  }

  // Stage B: Tight contact-occlusion band along the subject base -> pass1 (zero extra buffers)
  if (contactWeight > 0 && pass1) {
    pass1.fill(0, 0, total);
    const contactSliceRows = Math.max(1, Math.min(subjH, Math.round(subjH * 0.14)));
    const sliceStartY = Math.max(minY, maxY - contactSliceRows + 1);
    const contactHalfH = Math.max(1, subjH * (style === "hard" ? 0.022 : 0.032));
    const contactCenterY = maxY + oy;
    const cYStart = Math.max(0, Math.floor(contactCenterY - contactHalfH));
    const cYEnd = Math.min(h - 1, Math.ceil(contactCenterY + contactHalfH));
    const cXStart = Math.max(0, Math.floor(minX + ox));
    const cXEnd = Math.min(w - 1, Math.ceil(maxX + ox));

    for (let x = cXStart; x <= cXEnd; x++) {
      const sx = Math.round(x - ox);
      if (sx < minX || sx > maxX) continue;
      let baseAlpha = 0;
      for (let sy = sliceStartY; sy <= maxY; sy++) {
        const a = matte[sy * w + sx];
        if (a > 0) {
          const proximity = 0.45 + 0.55 * (1 - (maxY - sy) / contactSliceRows);
          const weighted = a * proximity;
          if (weighted > baseAlpha) baseAlpha = weighted;
        }
      }
      if (baseAlpha <= 0) continue;
      for (let y = cYStart; y <= cYEnd; y++) {
        const dyNorm = (y - contactCenterY) / (contactHalfH + 0.5);
        const vFalloff = Math.max(0, 1 - dyNorm * dyNorm);
        if (vFalloff <= 0) continue;
        const val = Math.round(baseAlpha * vFalloff * contactWeight);
        if (val > pass1[y * w + x]) {
          pass1[y * w + x] = val;
        }
      }
    }

    if (contactBlurRadius > 0 && tmp) {
      // boxBlurAlphaInto reads pass1 -> tmp -> pass1 safely in-place without touching outAlpha
      boxBlurAlphaInto(pass1, tmp, pass1, w, h, contactBlurRadius);
      boxBlurAlphaInto(pass1, tmp, pass1, w, h, contactBlurRadius);
    }

    // Combine floor projection (outAlpha) and contact occlusion (pass1) with screen/Porter-Duff alpha union
    for (let i = 0; i < total; i++) {
      const fa = outAlpha[i];
      const ca = pass1[i];
      if (fa === 0 && ca === 0) continue;
      const combined = fa + ca - (fa * ca) * INV_255;
      outAlpha[i] = Math.round(combined * opacityScale);
    }
    return outAlpha;
  }

  if (opacityScale < 1) {
    for (let i = 0; i < total; i++) {
      outAlpha[i] = Math.round(outAlpha[i] * opacityScale);
    }
  }

  return outAlpha;
}

/**
 * Generates an offset, blurred single-channel [0..255] drop shadow alpha buffer from a refined subject matte.
 */
export function createDropShadowAlpha(
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  shadow: CutoutDropShadowOptions
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h);
  return createDropShadowAlphaInto(matte, out, w, h, shadow);
}

export interface CompositeCutoutScratch extends OutlineScratch {
  shadowAlpha?: Uint8ClampedArray;
  blurTmp?: Uint8ClampedArray;
  blurDst?: Uint8ClampedArray;
  transformedRgba?: Uint8ClampedArray;
  transformedMatte?: Uint8ClampedArray;
  outlineAlpha?: Uint8ClampedArray;
  silhouetteMatte?: Uint8ClampedArray;
  edtGridValid?: boolean;
  outlineAlphaValid?: boolean;
}

/**
 * Buffer-reusing compositor that writes subject RGBA + refined matte (with optional affine transform,
 * anti-aliased sticker outline, and drop shadow) over the configured backdrop directly into `out`
 * using exact Porter-Duff Source-Over math.
 */
export function compositeCutoutRgbaInto<T extends Uint8ClampedArray>(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  out: T,
  w: number,
  h: number,
  options: CutoutCompositeOptions,
  scratch?: CompositeCutoutScratch
): T {
  const { backdrop, shadow, transform, outline } = options;
  const { outW, outH, isCustomCanvas } = resolveCutoutOutputDimensions(w, h, options);
  const shadowActive = Boolean(shadow && shadow.enabled && shadow.opacity > 0);
  const transformActive = !isIdentityCutoutTransform(transform);
  const outlineActive = Boolean(
    outline && outline.enabled && outline.width > 0 && outline.opacity > 0
  );
  const outTotal = outW * outH;

  if (!isCustomCanvas && backdrop.mode === "transparent" && !shadowActive && !transformActive && !outlineActive) {
    return applyAlphaMatteToRgbaInto(srcRgba, matte, out, outTotal);
  }

  let activeRgba = srcRgba;
  let activeMatte = matte;

  if (isCustomCanvas || (transformActive && transform)) {
    const tRgba =
      scratch?.transformedRgba && scratch.transformedRgba.length >= outTotal * 4
        ? scratch.transformedRgba
        : new Uint8ClampedArray(outTotal * 4);
    const tMatte =
      scratch?.transformedMatte && scratch.transformedMatte.length >= outTotal
        ? scratch.transformedMatte
        : new Uint8ClampedArray(outTotal);
    transformSubjectInto(srcRgba, matte, tRgba, tMatte, w, h, transform ?? DEFAULT_CUTOUT_TRANSFORM, outW, outH);
    activeRgba = tRgba;
    activeMatte = tMatte;
  }

  let outlineAlphaBuf: Uint8ClampedArray | null = null;
  let outlineOpacityScale = 0;
  let outR = 255;
  let outG = 255;
  let outB = 255;

  if (outlineActive && outline) {
    const hasScratchOutline = Boolean(scratch?.outlineAlpha && scratch.outlineAlpha.length >= outTotal);
    const oBuf = hasScratchOutline ? scratch!.outlineAlpha! : new Uint8ClampedArray(outTotal);
    if (!isCustomCanvas && scratch?.outlineAlphaValid && hasScratchOutline) {
      outlineAlphaBuf = oBuf;
    } else {
      const hasScratchGrid = Boolean(scratch?.edtGrid && scratch.edtGrid.length >= outTotal);
      const grid = hasScratchGrid ? scratch!.edtGrid! : new Float32Array(outTotal);
      let hasForeground = true;
      if (isCustomCanvas || !scratch?.edtGridValid || !hasScratchGrid) {
        hasForeground = computeMatteDistanceFieldInto(activeMatte, grid, outW, outH, scratch);
      }
      if (!hasForeground) {
        oBuf.fill(0, 0, outTotal);
        outlineAlphaBuf = oBuf;
      } else {
        outlineAlphaBuf = thresholdOutlineDistanceFieldInto(grid, activeMatte, oBuf, outW, outH, outline.width);
      }
    }
    outlineOpacityScale = Math.max(0, Math.min(100, outline.opacity)) / 100;
    [outR, outG, outB] = parseHexColor(outline.color ?? "#ffffff", [255, 255, 255]);
  }

  let solidRgb: [number, number, number] | null = null;
  let backdropRgba: Uint8ClampedArray | null = null;
  const isGradient = backdrop.mode === "gradient";

  let gradIsRadial = false;
  let gradSr = 253;
  let gradSg = 243;
  let gradSb = 231;
  let gradDr = -29;
  let gradDg = -98;
  let gradDb = -122;
  let gradCx = 0;
  let gradCy = 0;
  let gradMaxDist = 1;
  let gradDirX = 0;
  let gradDirY = 0;
  let gradHalfExtent = 1;
  let gradInvW = 0;
  let gradInvH = 0;

  if (backdrop.mode === "solid") {
    solidRgb = parseHexColor(backdrop.solidColor ?? "#ffffff", [255, 255, 255]);
  } else if (isGradient) {
    const [sr, sg, sb] = parseHexColor(backdrop.gradientStart ?? "#fdf3e7", [253, 243, 231]);
    const [er, eg, eb] = parseHexColor(backdrop.gradientEnd ?? "#e0916d", [224, 145, 109]);
    gradSr = sr;
    gradSg = sg;
    gradSb = sb;
    gradDr = er - sr;
    gradDg = eg - sg;
    gradDb = eb - sb;
    gradIsRadial = (backdrop.gradientType ?? "linear") === "radial";
    if (gradIsRadial) {
      gradCx = (outW - 1) / 2;
      gradCy = (outH - 1) / 2;
      gradMaxDist = Math.max(1e-6, Math.hypot(gradCx, gradCy));
    } else {
      const rad = ((backdrop.gradientAngle ?? 135) * Math.PI) / 180;
      gradDirX = Math.sin(rad);
      gradDirY = -Math.cos(rad);
      gradHalfExtent = Math.max(1e-6, 0.5 * (Math.abs(gradDirX) + Math.abs(gradDirY)));
      gradInvW = outW > 1 ? 1 / (outW - 1) : 0;
      gradInvH = outH > 1 ? 1 / (outH - 1) : 0;
    }
  } else if (backdrop.mode === "blur") {
    if (backdrop.backgroundRgba && backdrop.backgroundRgba.length >= outTotal * 4) {
      backdropRgba = backdrop.backgroundRgba;
    } else {
      const fittedSrc = isCustomCanvas ? coverResizeRgba(srcRgba, w, h, outW, outH) : srcRgba;
      backdropRgba = blurRgba(fittedSrc, outW, outH, backdrop.blurRadius ?? 14);
    }
  } else if (backdrop.mode === "image") {
    if (backdrop.backgroundRgba && backdrop.backgroundRgba.length >= outTotal * 4) {
      backdropRgba = backdrop.backgroundRgba;
    }
  }

  let shadowAlpha: Uint8ClampedArray | null = null;
  if (shadowActive && shadow) {
    const shadowBuf =
      scratch?.shadowAlpha && scratch.shadowAlpha.length >= outTotal
        ? scratch.shadowAlpha
        : new Uint8ClampedArray(outTotal);
    let shadowSource = activeMatte;
    if (outlineAlphaBuf) {
      const silBuf =
        scratch?.silhouetteMatte && scratch.silhouetteMatte.length >= outTotal
          ? scratch.silhouetteMatte
          : new Uint8ClampedArray(outTotal);
      for (let i = 0; i < outTotal; i++) {
        const oa = Math.round(outlineAlphaBuf[i] * outlineOpacityScale);
        silBuf[i] = activeMatte[i] >= oa ? activeMatte[i] : oa;
      }
      shadowSource = silBuf;
    }
    shadowAlpha = createDropShadowAlphaInto(shadowSource, shadowBuf, outW, outH, shadow, scratch);
  }
  const [shR, shG, shB] = shadowActive && shadow ? parseHexColor(shadow.color ?? "#000000", [0, 0, 0]) : [0, 0, 0];

  for (let y = 0; y < outH; y++) {
    const row = y * outW;
    const gradDy = y - gradCy;
    const gradNy = outH > 1 ? y * gradInvH - 0.5 : 0;

    for (let x = 0; x < outW; x++) {
      const p = row + x;
      const idx = p * 4;

      // 1. Resolve backdrop pixel (straight alpha)
      let dr = 0;
      let dg = 0;
      let db = 0;
      let da = 0;

      if (solidRgb) {
        dr = solidRgb[0];
        dg = solidRgb[1];
        db = solidRgb[2];
        da = 1;
      } else if (isGradient) {
        let t: number;
        if (gradIsRadial) {
          t = Math.min(1, Math.hypot(x - gradCx, gradDy) / gradMaxDist);
        } else {
          const nx = outW > 1 ? x * gradInvW - 0.5 : 0;
          const proj = nx * gradDirX + gradNy * gradDirY;
          t = Math.max(0, Math.min(1, (proj + gradHalfExtent) / (2 * gradHalfExtent)));
        }
        dr = Math.round(gradSr + gradDr * t);
        dg = Math.round(gradSg + gradDg * t);
        db = Math.round(gradSb + gradDb * t);
        da = 1;
      } else if (backdropRgba) {
        dr = backdropRgba[idx];
        dg = backdropRgba[idx + 1];
        db = backdropRgba[idx + 2];
        da = backdropRgba[idx + 3] / 255;
      }

      // 2. Composite drop shadow over backdrop (Porter-Duff Source-Over)
      if (shadowAlpha) {
        const sa = shadowAlpha[p] / 255;
        if (sa > 0) {
          const invSa = 1 - sa;
          const nextA = sa + da * invSa;
          if (nextA > 0) {
            dr = (shR * sa + dr * da * invSa) / nextA;
            dg = (shG * sa + dg * da * invSa) / nextA;
            db = (shB * sa + db * da * invSa) / nextA;
            da = nextA;
          }
        }
      }

      // 3. Composite sticker outline over backdrop+shadow (behind subject)
      if (outlineAlphaBuf) {
        const oa = (outlineAlphaBuf[p] / 255) * outlineOpacityScale;
        if (oa > 0) {
          if (oa >= 1 || da <= 0) {
            dr = outR;
            dg = outG;
            db = outB;
            da = oa;
          } else {
            const invOa = 1 - oa;
            const nextA = oa + da * invOa;
            dr = (outR * oa + dr * da * invOa) / nextA;
            dg = (outG * oa + dg * da * invOa) / nextA;
            db = (outB * oa + db * da * invOa) / nextA;
            da = nextA;
          }
        }
      }

      // 4. Composite foreground subject over backdrop+shadow+outline (Porter-Duff Source-Over)
      const fa = Math.round((activeRgba[idx + 3] * activeMatte[p]) / 255) / 255;
      if (fa <= 0) {
        out[idx] = Math.round(dr);
        out[idx + 1] = Math.round(dg);
        out[idx + 2] = Math.round(db);
        out[idx + 3] = Math.round(da * 255);
      } else if (fa >= 1 || da <= 0) {
        out[idx] = activeRgba[idx];
        out[idx + 1] = activeRgba[idx + 1];
        out[idx + 2] = activeRgba[idx + 2];
        out[idx + 3] = Math.round(fa * 255);
      } else {
        const invFa = 1 - fa;
        const finalA = fa + da * invFa;
        out[idx] = Math.round((activeRgba[idx] * fa + dr * da * invFa) / finalA);
        out[idx + 1] = Math.round((activeRgba[idx + 1] * fa + dg * da * invFa) / finalA);
        out[idx + 2] = Math.round((activeRgba[idx + 2] * fa + db * da * invFa) / finalA);
        out[idx + 3] = Math.round(finalA * 255);
      }
    }
  }

  return out;
}

/**
 * Composites source RGBA and refined alpha matte over the configured backdrop, optional transform,
 * optional sticker outline, and optional drop shadow.
 * When backdrop mode is "transparent", shadow/outline are inactive, transform is identity,
 * and output dimensions match source dimensions, returns the exact output of applyAlphaMatteToRgba.
 */
export function compositeCutoutRgba(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  options: CutoutCompositeOptions,
  scratch?: CompositeCutoutScratch
): Uint8ClampedArray {
  const { backdrop, shadow, transform, outline } = options;
  const { outW, outH, isCustomCanvas } = resolveCutoutOutputDimensions(w, h, options);
  const shadowActive = Boolean(shadow && shadow.enabled && shadow.opacity > 0);
  const transformActive = !isIdentityCutoutTransform(transform);
  const outlineActive = Boolean(
    outline && outline.enabled && outline.width > 0 && outline.opacity > 0
  );

  if (!isCustomCanvas && backdrop.mode === "transparent" && !shadowActive && !transformActive && !outlineActive) {
    return applyAlphaMatteToRgba(srcRgba, matte);
  }

  const out = new Uint8ClampedArray(outW * outH * 4);
  return compositeCutoutRgbaInto(srcRgba, matte, out, w, h, options, scratch);
}

/**
 * Full-resolution cutout compositor that also applies optional Trim to Subject cropping/padding,
 * returning the final RGBA buffer, dimensions, and trim rectangle.
 */
export function compositeCutoutResult(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  options: CutoutCompositeOptions,
  scratch?: CompositeCutoutScratch
): { rgba: Uint8ClampedArray; width: number; height: number; trimRect: CutoutBounds } {
  const { outW, outH, isCustomCanvas } = resolveCutoutOutputDimensions(w, h, options);
  const outTotal = outW * outH;
  const transformActive = !isIdentityCutoutTransform(options.transform);
  const outlineActive = Boolean(
    options.outline && options.outline.enabled && options.outline.width > 0 && options.outline.opacity > 0
  );
  const trimActive = Boolean(options.trim && options.trim.enabled);

  if (!trimActive) {
    const rgba = compositeCutoutRgba(srcRgba, matte, w, h, options, scratch);
    return { rgba, width: outW, height: outH, trimRect: { x: 0, y: 0, width: outW, height: outH } };
  }

  const needsResampledSubject = isCustomCanvas || transformActive;
  const transformedMatte = needsResampledSubject
    ? scratch?.transformedMatte && scratch.transformedMatte.length >= outTotal
      ? scratch.transformedMatte
      : new Uint8ClampedArray(outTotal)
    : undefined;
  const transformedRgba = needsResampledSubject
    ? scratch?.transformedRgba && scratch.transformedRgba.length >= outTotal * 4
      ? scratch.transformedRgba
      : new Uint8ClampedArray(outTotal * 4)
    : undefined;
  const outlineAlpha = outlineActive
    ? scratch?.outlineAlpha && scratch.outlineAlpha.length >= outTotal
      ? scratch.outlineAlpha
      : new Uint8ClampedArray(outTotal)
    : undefined;
  const fullOut = new Uint8ClampedArray(outTotal * 4);

  compositeCutoutRgbaInto(srcRgba, matte, fullOut, w, h, options, {
    ...scratch,
    transformedRgba,
    transformedMatte,
    outlineAlpha
  });

  const activeMatte = transformedMatte ?? matte;
  const clampToCanvas = options.backdrop.mode !== "transparent";
  const trimRect = computeTrimRect(
    activeMatte,
    outW,
    outH,
    options.trim?.padding ?? 0,
    clampToCanvas,
    outlineAlpha
  );
  const cropped = cropOrPadRgba(fullOut, outW, outH, trimRect);
  return {
    rgba: cropped.rgba,
    width: cropped.width,
    height: cropped.height,
    trimRect
  };
}

/**
 * Converts a refined [0..255] Cutout alpha matte (255 = subject, 0 = background) into the
 * maskCanvas RGBA convention (0 = black/selected, 255 = white/unselected, alpha = 255).
 */
export function matteToMaskCanvasRgba(
  matte: Uint8ClampedArray,
  selection: MaskHandoffSelection
): Uint8ClampedArray {
  const pixels = matte.length;
  const out = new Uint8ClampedArray(pixels * 4);
  for (let p = 0; p < pixels; p++) {
    const val = selection === "subject" ? 255 - matte[p] : matte[p];
    const idx = p * 4;
    out[idx] = val;
    out[idx + 1] = val;
    out[idx + 2] = val;
    out[idx + 3] = 255;
  }
  return out;
}

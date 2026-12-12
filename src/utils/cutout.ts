/**
 * Pure, DOM-free image matting, alpha refinement, and alpha-preserving resize helpers.
 * Safe to import in both the Web Worker and the main UI thread.
 */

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
  const dstPixels = dstW * dstH;
  const out = new Float32Array(3 * dstPixels);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.max(0, Math.min(maxSrcY, (dy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.max(0, Math.min(maxSrcX, (dx + 0.5) * scaleX - 0.5));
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

      const dstIdx = dstRow + dx;
      out[dstIdx] = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) / 255;
      out[dstPixels + dstIdx] =
        (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) / 255;
      out[2 * dstPixels + dstIdx] =
        (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) / 255;
    }
  }

  return out;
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
  const out = new Uint8ClampedArray(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.max(0, Math.min(maxSrcY, (dy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.max(0, Math.min(maxSrcX, (dx + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const v =
        alpha[row0 + x0] * wx0 * wy0 +
        alpha[row0 + x1] * fx * wy0 +
        alpha[row1 + x0] * wx0 * fy +
        alpha[row1 + x1] * fx * fy;

      out[dstRow + dx] = Math.max(0, Math.min(255, Math.round(v * 255)));
    }
  }

  return out;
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
  const out = new Uint8ClampedArray(dstW * dstH);
  if (srcW === dstW && srcH === dstH) {
    out.set(alpha.length === dstW * dstH ? alpha : alpha.subarray(0, dstW * dstH));
    return out;
  }

  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  const maxSrcX = srcW - 1;
  const maxSrcY = srcH - 1;

  for (let dy = 0; dy < dstH; dy++) {
    const sy = Math.max(0, Math.min(maxSrcY, (dy + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;

    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const sx = Math.max(0, Math.min(maxSrcX, (dx + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = sx - x0;
      const wx0 = 1 - fx;

      const v =
        alpha[row0 + x0] * wx0 * wy0 +
        alpha[row0 + x1] * fx * wy0 +
        alpha[row1 + x0] * wx0 * fy +
        alpha[row1 + x1] * fx * fy;

      out[dstRow + dx] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  return out;
}

export type CutoutBackdropMode = "transparent" | "solid" | "gradient" | "image" | "blur";
export type CutoutGradientType = "linear" | "radial";
export type MaskHandoffSelection = "subject" | "background";

export interface CutoutDropShadowOptions {
  enabled: boolean;
  opacity: number;
  blur: number;
  offsetX: number;
  offsetY: number;
  color?: string;
}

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

export interface CutoutCompositeOptions {
  backdrop: CutoutBackdropOptions;
  shadow?: CutoutDropShadowOptions;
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
 * Fast O(w*h) single-pass separable box blur on RGBA pixels.
 */
function boxBlurRgbaPass(src: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  if (radius <= 0 || w <= 0 || h <= 0) return new Uint8ClampedArray(src);
  const r = Math.max(1, Math.round(radius));
  const tmp = new Uint8ClampedArray(w * h * 4);
  const dst = new Uint8ClampedArray(w * h * 4);
  const windowSize = r * 2 + 1;

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k++) {
      const idx = (row + Math.max(0, Math.min(w - 1, k))) * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
      sumA += src[idx + 3];
    }
    for (let x = 0; x < w; x++) {
      const outIdx = (row + x) * 4;
      tmp[outIdx] = Math.round(sumR / windowSize);
      tmp[outIdx + 1] = Math.round(sumG / windowSize);
      tmp[outIdx + 2] = Math.round(sumB / windowSize);
      tmp[outIdx + 3] = Math.round(sumA / windowSize);

      const remIdx = (row + Math.max(0, Math.min(w - 1, x - r))) * 4;
      const addIdx = (row + Math.max(0, Math.min(w - 1, x + r + 1))) * 4;
      sumR += src[addIdx] - src[remIdx];
      sumG += src[addIdx + 1] - src[remIdx + 1];
      sumB += src[addIdx + 2] - src[remIdx + 2];
      sumA += src[addIdx + 3] - src[remIdx + 3];
    }
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumA = 0;
    for (let k = -r; k <= r; k++) {
      const idx = (Math.max(0, Math.min(h - 1, k)) * w + x) * 4;
      sumR += tmp[idx];
      sumG += tmp[idx + 1];
      sumB += tmp[idx + 2];
      sumA += tmp[idx + 3];
    }
    for (let y = 0; y < h; y++) {
      const outIdx = (y * w + x) * 4;
      dst[outIdx] = Math.round(sumR / windowSize);
      dst[outIdx + 1] = Math.round(sumG / windowSize);
      dst[outIdx + 2] = Math.round(sumB / windowSize);
      dst[outIdx + 3] = Math.round(sumA / windowSize);

      const remIdx = (Math.max(0, Math.min(h - 1, y - r)) * w + x) * 4;
      const addIdx = (Math.max(0, Math.min(h - 1, y + r + 1)) * w + x) * 4;
      sumR += tmp[addIdx] - tmp[remIdx];
      sumG += tmp[addIdx + 1] - tmp[remIdx + 1];
      sumB += tmp[addIdx + 2] - tmp[remIdx + 2];
      sumA += tmp[addIdx + 3] - tmp[remIdx + 3];
    }
  }

  return dst;
}

/**
 * Pure 2-pass separable box blur approximating a smooth bokeh blur on RGBA pixels.
 */
export function blurRgba(srcRgba: Uint8ClampedArray, w: number, h: number, radius: number): Uint8ClampedArray {
  if (radius <= 0 || w <= 0 || h <= 0) return new Uint8ClampedArray(srcRgba);
  const passRadius = Math.max(1, Math.round(radius * 0.65));
  return boxBlurRgbaPass(boxBlurRgbaPass(srcRgba, w, h, passRadius), w, h, passRadius);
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

  let baseSrcData: ImageData | null = null;
  let proxyRawAlpha: Uint8ClampedArray | null = null;
  let matte: Uint8ClampedArray | null = null;
  let blurTmp: Uint8ClampedArray | null = null;
  let blurDst: Uint8ClampedArray | null = null;
  let morphDeque: Int32Array | null = null;
  let decontamRgba: Uint8ClampedArray | null = null;
  let decontamTmp: Int32Array | null = null;
  let shadowAlpha: Uint8ClampedArray | null = null;
  let outputImageData: ImageData | null = null;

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
  let lastBlurRadius = -1;

  let bgRgba: Uint8ClampedArray | null = null;
  let lastBgCanvas: HTMLCanvasElement | null = null;
  let lastBgCanvasW = 0;
  let lastBgCanvasH = 0;

  function ensureBuffers(nextW: number, nextH: number) {
    if (
      width === nextW &&
      height === nextH &&
      proxyCanvas &&
      proxyCtx &&
      outputCanvas &&
      outputCtx &&
      outputImageData &&
      matte &&
      blurTmp &&
      blurDst &&
      morphDeque &&
      decontamRgba &&
      decontamTmp &&
      shadowAlpha
    ) {
      return;
    }

    width = nextW;
    height = nextH;
    const total = nextW * nextH;

    if (!proxyCanvas) proxyCanvas = makeCanvas();
    proxyCanvas.width = nextW;
    proxyCanvas.height = nextH;
    proxyCtx = proxyCanvas.getContext("2d", { willReadFrequently: true })!;

    if (!outputCanvas) outputCanvas = makeCanvas();
    outputCanvas.width = nextW;
    outputCanvas.height = nextH;
    outputCtx = outputCanvas.getContext("2d")!;
    outputImageData = outputCtx.createImageData(nextW, nextH);

    matte = new Uint8ClampedArray(total);
    blurTmp = new Uint8ClampedArray(total);
    blurDst = new Uint8ClampedArray(total);
    morphDeque = new Int32Array(Math.max(nextW, nextH));
    decontamRgba = new Uint8ClampedArray(total * 4);
    decontamTmp = new Int32Array(total * 4);
    shadowAlpha = new Uint8ClampedArray(total);

    if (touchupProxyCanvas) {
      touchupProxyCanvas.width = nextW;
      touchupProxyCanvas.height = nextH;
      touchupProxyCtx = touchupProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    if (bgProxyCanvas) {
      bgProxyCanvas.width = nextW;
      bgProxyCanvas.height = nextH;
      bgProxyCtx = bgProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    touchupRgba = null;
    touchupValid = false;
    lastTouchupCanvas = null;

    matteValid = false;
    decontamValid = false;
    blurredSourceRgba = null;
    lastBlurRadius = -1;

    bgRgba = null;
    lastBgCanvas = null;
    lastBgCanvasW = 0;
    lastBgCanvasH = 0;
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
    blurredSourceRgba = null;
    lastBlurRadius = -1;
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

  function ensureBlurredSource(scaledRadius: number): Uint8ClampedArray {
    if (scaledRadius <= 0) {
      return baseSrcData!.data;
    }
    if (blurredSourceRgba && lastBlurRadius === scaledRadius) {
      return blurredSourceRgba;
    }
    blurredSourceRgba = blurRgba(baseSrcData!.data, width, height, scaledRadius);
    lastBlurRadius = scaledRadius;
    return blurredSourceRgba;
  }

  function ensureBackgroundImage(bgCanvas: HTMLCanvasElement): Uint8ClampedArray {
    if (
      bgRgba &&
      lastBgCanvas === bgCanvas &&
      lastBgCanvasW === bgCanvas.width &&
      lastBgCanvasH === bgCanvas.height
    ) {
      return bgRgba;
    }

    if (!bgProxyCanvas) {
      bgProxyCanvas = makeCanvas();
    }
    if (bgProxyCanvas.width !== width || bgProxyCanvas.height !== height) {
      bgProxyCanvas.width = width;
      bgProxyCanvas.height = height;
    }
    if (!bgProxyCtx) {
      bgProxyCtx = bgProxyCanvas.getContext("2d", { willReadFrequently: true })!;
    }

    const bgScale = Math.max(width / Math.max(1, bgCanvas.width), height / Math.max(1, bgCanvas.height));
    const drawW = bgCanvas.width * bgScale;
    const drawH = bgCanvas.height * bgScale;
    const dx = (width - drawW) / 2;
    const dy = (height - drawH) / 2;

    bgProxyCtx.clearRect(0, 0, width, height);
    bgProxyCtx.imageSmoothingEnabled = true;
    bgProxyCtx.imageSmoothingQuality = "high";
    bgProxyCtx.drawImage(bgCanvas, dx, dy, drawW, drawH);

    bgRgba = bgProxyCtx.getImageData(0, 0, width, height).data;
    lastBgCanvas = bgCanvas;
    lastBgCanvasW = bgCanvas.width;
    lastBgCanvasH = bgCanvas.height;
    return bgRgba;
  }

  function invalidateTouchup() {
    touchupValid = false;
    touchupVersion += 1;
    matteValid = false;
    decontamValid = false;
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
      decontamValid = false;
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

    if (!compositeOptions) {
      applyAlphaMatteToRgbaInto(fgRgba, matte, outputImageData.data, width * height);
    } else {
      const safeScale = Number.isFinite(scale) && scale > 0 ? Math.min(1, scale) : 1;
      const backdrop = compositeOptions.backdrop;
      let resolvedBgRgba: Uint8ClampedArray | undefined = backdrop.backgroundRgba;
      let scaledBlurRadius = backdrop.blurRadius;

      if (backdrop.mode === "blur") {
        const rawBlur = backdrop.blurRadius ?? 14;
        scaledBlurRadius = scaleFeatherForProxy(rawBlur, safeScale);
        resolvedBgRgba = ensureBlurredSource(scaledBlurRadius);
      } else if (backdrop.mode === "image") {
        if (backgroundCanvas) {
          resolvedBgRgba = ensureBackgroundImage(backgroundCanvas);
        }
      }

      const rawShadow = compositeOptions.shadow;
      const scaledShadow: CutoutDropShadowOptions | undefined = rawShadow
        ? {
            enabled: rawShadow.enabled,
            opacity: rawShadow.opacity,
            blur: scaleFeatherForProxy(rawShadow.blur, safeScale),
            offsetX: rawShadow.offsetX * safeScale,
            offsetY: rawShadow.offsetY * safeScale,
            color: rawShadow.color
          }
        : undefined;

      compositeCutoutRgbaInto(
        fgRgba,
        matte,
        outputImageData.data,
        width,
        height,
        {
          backdrop: {
            ...backdrop,
            blurRadius: scaledBlurRadius,
            backgroundRgba: resolvedBgRgba
          },
          shadow: scaledShadow
        },
        {
          shadowAlpha,
          blurTmp,
          blurDst
        }
      );
    }

    outputCtx.putImageData(outputImageData, 0, 0);
    return outputCanvas;
  }

  function releaseCanvas(canvas: HTMLCanvasElement | null) {
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
  }

  function dispose() {
    releaseCanvas(proxyCanvas);
    releaseCanvas(outputCanvas);
    releaseCanvas(touchupProxyCanvas);
    releaseCanvas(bgProxyCanvas);
    proxyCanvas = null;
    proxyCtx = null;
    outputCanvas = null;
    outputCtx = null;
    touchupProxyCanvas = null;
    touchupProxyCtx = null;
    bgProxyCanvas = null;
    bgProxyCtx = null;
    baseSrcData = null;
    proxyRawAlpha = null;
    matte = null;
    blurTmp = null;
    blurDst = null;
    morphDeque = null;
    decontamRgba = null;
    decontamTmp = null;
    shadowAlpha = null;
    outputImageData = null;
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
    blurredSourceRgba = null;
    lastBlurRadius = -1;
    bgRgba = null;
    lastBgCanvas = null;
    lastBgCanvasW = 0;
    lastBgCanvasH = 0;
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
    syncSource,
    invalidateTouchup,
    render,
    dispose
  };
}

/**
 * Generates an offset, blurred single-channel [0..255] drop shadow alpha buffer into caller-supplied `outAlpha`
 * without per-frame allocations when `scratch.blurTmp` and `scratch.blurDst` are provided.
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

export interface CompositeCutoutScratch {
  shadowAlpha?: Uint8ClampedArray;
  blurTmp?: Uint8ClampedArray;
  blurDst?: Uint8ClampedArray;
}

/**
 * Buffer-reusing compositor that writes subject RGBA + refined matte over the configured backdrop and
 * optional drop shadow directly into `out` using exact Porter-Duff Source-Over math.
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
  const { backdrop, shadow } = options;
  const shadowActive = Boolean(shadow && shadow.enabled && shadow.opacity > 0);
  const total = w * h;

  if (backdrop.mode === "transparent" && !shadowActive) {
    return applyAlphaMatteToRgbaInto(srcRgba, matte, out, total);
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
      gradCx = (w - 1) / 2;
      gradCy = (h - 1) / 2;
      gradMaxDist = Math.max(1e-6, Math.hypot(gradCx, gradCy));
    } else {
      const rad = ((backdrop.gradientAngle ?? 135) * Math.PI) / 180;
      gradDirX = Math.sin(rad);
      gradDirY = -Math.cos(rad);
      gradHalfExtent = Math.max(1e-6, 0.5 * (Math.abs(gradDirX) + Math.abs(gradDirY)));
      gradInvW = w > 1 ? 1 / (w - 1) : 0;
      gradInvH = h > 1 ? 1 / (h - 1) : 0;
    }
  } else if (backdrop.mode === "blur") {
    backdropRgba =
      backdrop.backgroundRgba && backdrop.backgroundRgba.length >= total * 4
        ? backdrop.backgroundRgba
        : blurRgba(srcRgba, w, h, backdrop.blurRadius ?? 14);
  } else if (backdrop.mode === "image") {
    if (backdrop.backgroundRgba && backdrop.backgroundRgba.length >= total * 4) {
      backdropRgba = backdrop.backgroundRgba;
    }
  }

  let shadowAlpha: Uint8ClampedArray | null = null;
  if (shadowActive && shadow) {
    const shadowBuf =
      scratch?.shadowAlpha && scratch.shadowAlpha.length >= total
        ? scratch.shadowAlpha
        : new Uint8ClampedArray(total);
    shadowAlpha = createDropShadowAlphaInto(matte, shadowBuf, w, h, shadow, scratch);
  }
  const [shR, shG, shB] = shadowActive && shadow ? parseHexColor(shadow.color ?? "#000000", [0, 0, 0]) : [0, 0, 0];

  for (let y = 0; y < h; y++) {
    const row = y * w;
    const gradDy = y - gradCy;
    const gradNy = h > 1 ? y * gradInvH - 0.5 : 0;

    for (let x = 0; x < w; x++) {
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
          const nx = w > 1 ? x * gradInvW - 0.5 : 0;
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

      // 3. Composite foreground subject over backdrop+shadow (Porter-Duff Source-Over)
      const fa = Math.round((srcRgba[idx + 3] * matte[p]) / 255) / 255;
      if (fa <= 0) {
        out[idx] = Math.round(dr);
        out[idx + 1] = Math.round(dg);
        out[idx + 2] = Math.round(db);
        out[idx + 3] = Math.round(da * 255);
      } else if (fa >= 1 || da <= 0) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = Math.round(fa * 255);
      } else {
        const invFa = 1 - fa;
        const finalA = fa + da * invFa;
        out[idx] = Math.round((srcRgba[idx] * fa + dr * da * invFa) / finalA);
        out[idx + 1] = Math.round((srcRgba[idx + 1] * fa + dg * da * invFa) / finalA);
        out[idx + 2] = Math.round((srcRgba[idx + 2] * fa + db * da * invFa) / finalA);
        out[idx + 3] = Math.round(finalA * 255);
      }
    }
  }

  return out;
}

/**
 * Composites source RGBA and refined alpha matte over the configured backdrop and optional drop shadow.
 * When backdrop mode is "transparent" and drop shadow is inactive, returns the exact output of applyAlphaMatteToRgba.
 */
export function compositeCutoutRgba(
  srcRgba: Uint8ClampedArray,
  matte: Uint8ClampedArray,
  w: number,
  h: number,
  options: CutoutCompositeOptions
): Uint8ClampedArray {
  const { backdrop, shadow } = options;
  const shadowActive = Boolean(shadow && shadow.enabled && shadow.opacity > 0);

  if (backdrop.mode === "transparent" && !shadowActive) {
    return applyAlphaMatteToRgba(srcRgba, matte);
  }

  const out = new Uint8ClampedArray(w * h * 4);
  return compositeCutoutRgbaInto(srcRgba, matte, out, w, h, options);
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

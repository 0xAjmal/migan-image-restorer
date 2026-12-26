/**
 * Pure, DOM-free center-aligned bilinear resampling helpers and precomputed axis tables.
 * Safe to import in both Web Workers and the main UI thread.
 */

export interface BilinearAxisTable {
  i0: Int32Array;
  i1: Int32Array;
  w0: Float64Array;
  w1: Float64Array;
}

export interface ResizeRgbaToNchwOptions {
  /** Destination width to populate inside each plane. */
  dstW: number;
  /** Destination height to populate inside each plane. */
  dstH: number;
  /** Row stride of each destination plane (defaults to `dstW`; set > `dstW` for letterboxing). */
  dstStride?: number;
  /** Total height of each destination plane (defaults to `dstH`; set > `dstH` for letterboxing). */
  planeHeight?: number;
  /** Output channel plane order: `"rgb"` (default) or `"bgr"`. */
  channelOrder?: "rgb" | "bgr";
  /** Per-channel (R, G, B) multiplicative scale applied to sampled [0, 255] values (defaults to [1, 1, 1]). */
  channelScale?: readonly [number, number, number];
  /** Per-channel (R, G, B) additive offset applied after scaling (defaults to [0, 0, 0]). */
  channelOffset?: readonly [number, number, number];
}

/**
 * Precomputes center-aligned bilinear source indices (`i0`, `i1`) and float64 weights (`w0`, `w1`)
 * for `count` consecutive destination coordinates starting at `startOffset`:
 * `s = clamp((startOffset + k + 0.5) * scale - 0.5, 0, max(0, srcSize - 1))`.
 */
export function createBilinearAxisTable(
  srcSize: number,
  count: number,
  scale: number,
  startOffset: number = 0
): BilinearAxisTable {
  const len = Math.max(0, count);
  const i0 = new Int32Array(len);
  const i1 = new Int32Array(len);
  const w0 = new Float64Array(len);
  const w1 = new Float64Array(len);
  const maxSrc = Math.max(0, srcSize - 1);

  for (let k = 0; k < len; k++) {
    const s = Math.max(0, Math.min(maxSrc, (startOffset + k + 0.5) * scale - 0.5));
    const p0 = Math.floor(s);
    const p1 = Math.min(maxSrc, p0 + 1);
    const f = s - p0;
    i0[k] = p0;
    i1[k] = p1;
    w0[k] = 1 - f;
    w1[k] = f;
  }

  return { i0, i1, w0, w1 };
}

/**
 * Center-aligned bilinearly resizes a single-channel numeric plane to uint8 `[0, 255]`,
 * optionally multiplying each interpolated sample by `valueScale` before rounding.
 */
export function resizeSingleChannelToUint8(
  src: Float32Array | Uint8ClampedArray | Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  valueScale: number = 1
): Uint8ClampedArray<ArrayBuffer> {
  const safeDstW = Math.max(0, dstW);
  const safeDstH = Math.max(0, dstH);
  const out = new Uint8ClampedArray(safeDstW * safeDstH);
  if (srcW <= 0 || srcH <= 0 || safeDstW === 0 || safeDstH === 0) {
    return out;
  }

  const xTable = createBilinearAxisTable(srcW, safeDstW, srcW / safeDstW);
  const yTable = createBilinearAxisTable(srcH, safeDstH, srcH / safeDstH);
  const x0Arr = xTable.i0;
  const x1Arr = xTable.i1;
  const wx0Arr = xTable.w0;
  const wx1Arr = xTable.w1;
  const y0Arr = yTable.i0;
  const y1Arr = yTable.i1;
  const wy0Arr = yTable.w0;
  const wy1Arr = yTable.w1;

  for (let dy = 0; dy < safeDstH; dy++) {
    const row0 = y0Arr[dy] * srcW;
    const row1 = y1Arr[dy] * srcW;
    const wy0 = wy0Arr[dy];
    const wy1 = wy1Arr[dy];
    const dstRow = dy * safeDstW;

    for (let dx = 0; dx < safeDstW; dx++) {
      const x0 = x0Arr[dx];
      const x1 = x1Arr[dx];
      const wx0 = wx0Arr[dx];
      const wx1 = wx1Arr[dx];

      const v =
        src[row0 + x0] * wx0 * wy0 +
        src[row0 + x1] * wx1 * wy0 +
        src[row1 + x0] * wx0 * wy1 +
        src[row1 + x1] * wx1 * wy1;

      out[dstRow + dx] = Math.max(0, Math.min(255, Math.round(v * valueScale)));
    }
  }

  return out;
}

/**
 * Center-aligned bilinearly resizes RGBA uint8 pixels into a 3-channel NCHW Float32Array
 * `[1, 3, planeHeight, dstStride]` with configurable letterboxing stride, RGB/BGR channel
 * ordering, and per-channel affine normalization (`sampled * channelScale[c] + channelOffset[c]`).
 */
export function resizeRgbaToNchwFloat32(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  options: ResizeRgbaToNchwOptions
): Float32Array<ArrayBuffer> {
  const {
    dstW,
    dstH,
    dstStride = dstW,
    planeHeight = dstH,
    channelOrder = "rgb",
    channelScale = [1, 1, 1],
    channelOffset = [0, 0, 0]
  } = options;

  const safeStride = Math.max(0, dstStride);
  const safePlaneH = Math.max(0, planeHeight);
  const planeSize = safeStride * safePlaneH;
  const out = new Float32Array(3 * planeSize);
  if (srcW <= 0 || srcH <= 0 || dstW <= 0 || dstH <= 0 || planeSize === 0) {
    return out;
  }

  const xTable = createBilinearAxisTable(srcW, dstW, srcW / dstW);
  const yTable = createBilinearAxisTable(srcH, dstH, srcH / dstH);
  const x0Arr = xTable.i0;
  const x1Arr = xTable.i1;
  const wx0Arr = xTable.w0;
  const wx1Arr = xTable.w1;
  const y0Arr = yTable.i0;
  const y1Arr = yTable.i1;
  const wy0Arr = yTable.w0;
  const wy1Arr = yTable.w1;

  const rPlaneOffset = channelOrder === "bgr" ? 2 * planeSize : 0;
  const gPlaneOffset = planeSize;
  const bPlaneOffset = channelOrder === "bgr" ? 0 : 2 * planeSize;

  const scaleR = channelScale[0];
  const scaleG = channelScale[1];
  const scaleB = channelScale[2];
  const offsetR = channelOffset[0];
  const offsetG = channelOffset[1];
  const offsetB = channelOffset[2];

  for (let dy = 0; dy < dstH; dy++) {
    const row0 = y0Arr[dy] * srcW;
    const row1 = y1Arr[dy] * srcW;
    const wy0 = wy0Arr[dy];
    const wy1 = wy1Arr[dy];
    const dstRow = dy * safeStride;

    for (let dx = 0; dx < dstW; dx++) {
      const x0 = x0Arr[dx];
      const x1 = x1Arr[dx];
      const wx0 = wx0Arr[dx];
      const wx1 = wx1Arr[dx];

      const w00 = wx0 * wy0;
      const w10 = wx1 * wy0;
      const w01 = wx0 * wy1;
      const w11 = wx1 * wy1;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const dstIdx = dstRow + dx;
      out[rPlaneOffset + dstIdx] = r * scaleR + offsetR;
      out[gPlaneOffset + dstIdx] = g * scaleG + offsetG;
      out[bPlaneOffset + dstIdx] = b * scaleB + offsetB;
    }
  }

  return out;
}

import type { MaskPatch } from "./maskSelection";

export const SAM_IMAGE_SIZE = 1024;
export const SAM_MASK_SIZE = 256;

export const SAM_IMAGE_MEAN = [0.485, 0.456, 0.406] as const;
export const SAM_IMAGE_STD = [0.229, 0.224, 0.225] as const;

export interface SegmentPromptPoint {
  x: number;
  y: number;
  /** 1 = positive (include), 0 = negative (exclude) */
  label: 0 | 1;
}

export interface SamResizeGeometry {
  scale: number;
  resizedW: number;
  resizedH: number;
}

/**
 * Computes aspect-preserving resize dimensions matching Hugging Face SamImageProcessor
 * (`longest_edge: 1024`).
 */
export function computeSamResizeGeometry(
  width: number,
  height: number,
  targetSize: number = SAM_IMAGE_SIZE
): SamResizeGeometry {
  if (width <= 0 || height <= 0 || targetSize <= 0) {
    return { scale: 1, resizedW: 1, resizedH: 1 };
  }
  const scale = targetSize / Math.max(width, height);
  const resizedW = Math.max(1, Math.min(targetSize, Math.round(width * scale)));
  const resizedH = Math.max(1, Math.min(targetSize, Math.round(height * scale)));
  return { scale, resizedW, resizedH };
}

/**
 * Preprocesses an RGBA image buffer into a SlimSAM/SAM NCHW float32 tensor `[1, 3, 1024, 1024]`:
 * 1. Bilinearly resizes the image so its longest edge is 1024.
 * 2. Rescales RGB to [0, 1] and normalizes using ImageNet mean/std.
 * 3. Zero-pads bottom/right to 1024×1024 (matching SamImageProcessor).
 */
export function preprocessRgbaForSam(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  targetSize: number = SAM_IMAGE_SIZE
): { pixelValues: Float32Array; resizedW: number; resizedH: number; scale: number } {
  const { scale, resizedW, resizedH } = computeSamResizeGeometry(width, height, targetSize);
  const planeSize = targetSize * targetSize;
  const pixelValues = new Float32Array(3 * planeSize);
  if (width <= 0 || height <= 0 || targetSize <= 0) {
    return { pixelValues, resizedW, resizedH, scale };
  }

  const xScale = width / resizedW;
  const yScale = height / resizedH;
  const [meanR, meanG, meanB] = SAM_IMAGE_MEAN;
  const [stdR, stdG, stdB] = SAM_IMAGE_STD;
  const inv255 = 1 / 255;

  const rPlaneOffset = 0;
  const gPlaneOffset = planeSize;
  const bPlaneOffset = planeSize * 2;

  for (let y = 0; y < resizedH; y++) {
    const srcY = Math.max(0, Math.min(height - 1, (y + 0.5) * yScale - 0.5));
    const y0 = Math.floor(srcY);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = srcY - y0;
    const wy0 = 1 - fy;
    const row0 = y0 * width;
    const row1 = y1 * width;
    const dstRow = y * targetSize;

    for (let x = 0; x < resizedW; x++) {
      const srcX = Math.max(0, Math.min(width - 1, (x + 0.5) * xScale - 0.5));
      const x0 = Math.floor(srcX);
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = srcX - x0;
      const wx0 = 1 - fx;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const r = (rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11) * inv255;
      const g = (rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11) * inv255;
      const b = (rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11) * inv255;

      const dstIdx = dstRow + x;
      pixelValues[rPlaneOffset + dstIdx] = (r - meanR) / stdR;
      pixelValues[gPlaneOffset + dstIdx] = (g - meanG) / stdG;
      pixelValues[bPlaneOffset + dstIdx] = (b - meanB) / stdB;
    }
  }

  return { pixelValues, resizedW, resizedH, scale };
}

/**
 * Scales user click coordinates from original image pixel space into SAM's resized
 * 1024-longest-edge coordinate space and builds `input_points` / `input_labels` buffers.
 */
export function scalePromptPointsForSam(
  points: readonly SegmentPromptPoint[],
  width: number,
  height: number,
  resizedW: number,
  resizedH: number
): { coords: Float32Array; labels: BigInt64Array } {
  const n = points.length;
  const coords = new Float32Array(n * 2);
  const labels = new BigInt64Array(n);
  const scaleX = width > 0 ? resizedW / width : 1;
  const scaleY = height > 0 ? resizedH / height : 1;

  for (let i = 0; i < n; i++) {
    const pt = points[i];
    const cx = Math.max(0, Math.min(width, pt.x)) * scaleX;
    const cy = Math.max(0, Math.min(height, pt.y)) * scaleY;
    coords[i * 2] = cx;
    coords[i * 2 + 1] = cy;
    labels[i] = pt.label === 1 ? 1n : 0n;
  }

  return { coords, labels };
}

/**
 * Selects the mask index with the highest predicted IoU score.
 */
export function selectBestMaskIndex(iouScores: ArrayLike<number>): number {
  if (iouScores.length === 0) return 0;
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < iouScores.length; i++) {
    const score = Number(iouScores[i]);
    if (Number.isFinite(score) && score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Decodes a single SAM mask logit plane `[maskH, maskW]` (usually 256×256 covering the
 * padded 1024×1024 space) back into a tightly bounded binary `MaskPatch` in original
 * `(targetW, targetH)` image coordinates.
 */
export function decodeSamLogitsToMaskPatch(
  predMasks: Float32Array,
  maskIndex: number,
  maskW: number,
  maskH: number,
  resizedW: number,
  resizedH: number,
  targetW: number,
  targetH: number,
  threshold: number = 0,
  encoderSize: number = SAM_IMAGE_SIZE
): MaskPatch | null {
  if (targetW <= 0 || targetH <= 0 || maskW <= 0 || maskH <= 0 || encoderSize <= 0) {
    return null;
  }
  const planeLen = maskW * maskH;
  const planeOffset = maskIndex * planeLen;
  if (planeOffset < 0 || planeOffset + planeLen > predMasks.length) {
    return null;
  }

  // Valid unpadded region inside the 256x256 logit grid.
  const validMaskW = (resizedW / encoderSize) * maskW;
  const validMaskH = (resizedH / encoderSize) * maskH;
  const xScale = validMaskW / targetW;
  const yScale = validMaskH / targetH;
  const maxSrcX = Math.max(0, maskW - 1);
  const maxSrcY = Math.max(0, maskH - 1);

  const matched = new Uint8Array(targetW * targetH);
  let minX = targetW;
  let maxX = -1;
  let minY = targetH;
  let maxY = -1;

  for (let y = 0; y < targetH; y++) {
    const srcY = Math.max(0, Math.min(maxSrcY, (y + 0.5) * yScale - 0.5));
    const y0 = Math.floor(srcY);
    const y1 = Math.min(maxSrcY, y0 + 1);
    const fy = srcY - y0;
    const wy0 = 1 - fy;
    const row0 = planeOffset + y0 * maskW;
    const row1 = planeOffset + y1 * maskW;
    const dstRow = y * targetW;

    for (let x = 0; x < targetW; x++) {
      const srcX = Math.max(0, Math.min(maxSrcX, (x + 0.5) * xScale - 0.5));
      const x0 = Math.floor(srcX);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const fx = srcX - x0;
      const wx0 = 1 - fx;

      const logit =
        predMasks[row0 + x0] * wx0 * wy0 +
        predMasks[row0 + x1] * fx * wy0 +
        predMasks[row1 + x0] * wx0 * fy +
        predMasks[row1 + x1] * fx * fy;

      if (logit > threshold) {
        matched[dstRow + x] = 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const rw = maxX - minX + 1;
  const rh = maxY - minY + 1;
  const data = new Uint8Array(rw * rh);
  for (let row = 0; row < rh; row++) {
    const srcStart = (minY + row) * targetW + minX;
    data.set(matched.subarray(srcStart, srcStart + rw), row * rw);
  }
  return { rect: { x: minX, y: minY, w: rw, h: rh }, data };
}

/**
 * Returns true when switching Restore tools should clear any active Object Select
 * draft points, preview patch, and canvas overlay pixels.
 */
export function shouldClearSegmentDraftOnToolChange(
  currentTool: string,
  nextTool: string,
  hasDraft: boolean
): boolean {
  if (nextTool === "object") return false;
  return currentTool === "object" || hasDraft;
}

/**
 * Plain, device-agnostic helper text for the Object Options inspector card.
 */
export function getObjectOptionsHintText(isReady: boolean): string {
  return isReady
    ? "Ready for quick points. Refine with Include or Exclude, then apply."
    : "Select an object on the canvas. Refine with Include or Exclude, then apply.";
}

/**
 * Plain-language status message when resetting an Object Select draft.
 */
export function getObjectResetStatusMessage(isReady: boolean): string {
  return isReady
    ? "Object selection reset · Ready for your next selection."
    : "Object selection reset.";
}

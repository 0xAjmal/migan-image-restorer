import { createBilinearAxisTable, resizeRgbaToNchwFloat32 } from "./bilinearResize";
import type { Rect } from "./maskRoi";
import type { MaskPatch } from "./maskSelection";

export const SAM_IMAGE_SIZE = 1024;
export const SAM_MASK_SIZE = 256;

export const SAM_IMAGE_MEAN = [0.485, 0.456, 0.406] as const;
export const SAM_IMAGE_STD = [0.229, 0.224, 0.225] as const;

const SAM_CHANNEL_SCALE: readonly [number, number, number] = [
  1 / (255 * SAM_IMAGE_STD[0]),
  1 / (255 * SAM_IMAGE_STD[1]),
  1 / (255 * SAM_IMAGE_STD[2])
];
const SAM_CHANNEL_OFFSET: readonly [number, number, number] = [
  -SAM_IMAGE_MEAN[0] / SAM_IMAGE_STD[0],
  -SAM_IMAGE_MEAN[1] / SAM_IMAGE_STD[1],
  -SAM_IMAGE_MEAN[2] / SAM_IMAGE_STD[2]
];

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
  if (width <= 0 || height <= 0 || targetSize <= 0) {
    return {
      pixelValues: new Float32Array(3 * Math.max(0, targetSize) * Math.max(0, targetSize)),
      resizedW,
      resizedH,
      scale
    };
  }

  const pixelValues = resizeRgbaToNchwFloat32(rgba, width, height, {
    dstW: resizedW,
    dstH: resizedH,
    dstStride: targetSize,
    planeHeight: targetSize,
    channelScale: SAM_CHANNEL_SCALE,
    channelOffset: SAM_CHANNEL_OFFSET
  });

  return { pixelValues, resizedW, resizedH, scale };
}

/**
 * Preprocesses an RGBA image buffer into a SAM 2.1 NCHW float32 tensor `[1, 3, 1024, 1024]`:
 * bilinearly resizes directly to `targetSize × targetSize` (no aspect-ratio padding)
 * and normalizes RGB using ImageNet mean/std.
 */
export function preprocessRgbaForSam2(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  targetSize: number = SAM_IMAGE_SIZE
): { pixelValues: Float32Array; resizedW: number; resizedH: number } {
  if (width <= 0 || height <= 0 || targetSize <= 0) {
    return {
      pixelValues: new Float32Array(3 * Math.max(0, targetSize) * Math.max(0, targetSize)),
      resizedW: targetSize,
      resizedH: targetSize
    };
  }

  const pixelValues = resizeRgbaToNchwFloat32(rgba, width, height, {
    dstW: targetSize,
    dstH: targetSize,
    channelScale: SAM_CHANNEL_SCALE,
    channelOffset: SAM_CHANNEL_OFFSET
  });

  return { pixelValues, resizedW: targetSize, resizedH: targetSize };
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
 * Selects the best SAM candidate mask by checking both predicted IoU and
 * degenerate full-frame coverage / positive-point containment.
 *
 * SlimSAM's mask 0 often represents the coarse whole-frame background/scene
 * with a slightly higher IoU than the actual object mask (masks 1/2).
 */
export function selectBestSamMaskIndex(
  predMasks: Float32Array,
  iouScores: ArrayLike<number>,
  maskW: number,
  maskH: number,
  resizedW: number,
  resizedH: number,
  points: ReadonlyArray<{ x: number; y: number; label: 0 | 1 }>,
  encoderSize = SAM_IMAGE_SIZE
): number {
  const numMasks = iouScores.length;
  if (numMasks <= 1 || maskW <= 0 || maskH <= 0) {
    return selectBestMaskIndex(iouScores);
  }

  const maskStride = maskW * maskH;
  const maxMasks = Math.min(numMasks, Math.floor(predMasks.length / maskStride));
  if (maxMasks <= 1) {
    return selectBestMaskIndex(iouScores);
  }

  const validMaskW = Math.max(1, Math.min(maskW, Math.round((resizedW / encoderSize) * maskW)));
  const validMaskH = Math.max(1, Math.min(maskH, Math.round((resizedH / encoderSize) * maskH)));
  const validPixels = validMaskW * validMaskH;
  const posPoints = points.filter((p) => p.label === 1);
  const negPoints = points.filter((p) => p.label === 0);

  interface MaskCandidate {
    idx: number;
    iou: number;
    coverage: number;
    ambiguousRatio: number;
    posHits: number;
    negHits: number;
  }

  const candidates: MaskCandidate[] = [];
  let maxIou = -Infinity;

  for (let idx = 0; idx < maxMasks; idx++) {
    const iou = Number(iouScores[idx]);
    const safeIou = Number.isFinite(iou) ? iou : -Infinity;
    if (safeIou > maxIou) maxIou = safeIou;

    const offset = idx * maskStride;
    let posCount = 0;
    let ambiguousCount = 0;
    for (let y = 0; y < validMaskH; y++) {
      const rowOffset = offset + y * maskW;
      for (let x = 0; x < validMaskW; x++) {
        const v = predMasks[rowOffset + x];
        if (v > 0) posCount++;
        if (v > -2 && v < 2) ambiguousCount++;
      }
    }

    let posHits = 0;
    for (const pt of posPoints) {
      const mx = Math.max(0, Math.min(validMaskW - 1, Math.round((pt.x / encoderSize) * maskW)));
      const my = Math.max(0, Math.min(validMaskH - 1, Math.round((pt.y / encoderSize) * maskH)));
      if (predMasks[offset + my * maskW + mx] > 0) posHits++;
    }

    let negHits = 0;
    for (const pt of negPoints) {
      const mx = Math.max(0, Math.min(validMaskW - 1, Math.round((pt.x / encoderSize) * maskW)));
      const my = Math.max(0, Math.min(validMaskH - 1, Math.round((pt.y / encoderSize) * maskH)));
      if (predMasks[offset + my * maskW + mx] > 0) negHits++;
    }

    candidates.push({
      idx,
      iou: safeIou,
      coverage: posCount / validPixels,
      ambiguousRatio: ambiguousCount / validPixels,
      posHits,
      negHits,
    });
  }

  const iouWinner = selectBestMaskIndex(iouScores);
  const winner = candidates[iouWinner];
  if (!winner) return iouWinner;

  const winnerDegenerate =
    winner.coverage > 0.75 ||
    winner.ambiguousRatio > 0.25 ||
    (posPoints.length > 0 && winner.posHits === 0) ||
    (negPoints.length > 0 && winner.negHits > 0);

  if (!winnerDegenerate) {
    return iouWinner;
  }

  const minAcceptableIou = Math.max(0.65, maxIou - 0.15);
  const nonDegenerate = candidates.filter(
    (c) =>
      c.coverage > 0 &&
      c.coverage <= 0.75 &&
      (posPoints.length === 0 || c.posHits > 0) &&
      c.iou >= minAcceptableIou &&
      (c.ambiguousRatio <= 0.25 || c.ambiguousRatio < winner.ambiguousRatio * 0.75)
  );

  if (nonDegenerate.length > 0) {
    nonDegenerate.sort(
      (a, b) =>
        a.negHits - b.negHits ||
        b.posHits - a.posHits ||
        (a.ambiguousRatio <= 0.25 ? 0 : 1) - (b.ambiguousRatio <= 0.25 ? 0 : 1) ||
        b.iou - a.iou
    );
    return nonDegenerate[0].idx;
  }

  // Fallback: if no candidate meets the strict IoU/sharpness floor, still prefer any
  // non-empty mask that hits positive points, respects exclude points, and avoids >75% flood.
  const anyTightHit = candidates.filter(
    (c) => c.coverage > 0 && c.coverage <= 0.75 && (posPoints.length === 0 || c.posHits > 0)
  );
  if (anyTightHit.length > 0) {
    anyTightHit.sort(
      (a, b) =>
        a.negHits - b.negHits ||
        b.posHits - a.posHits ||
        a.ambiguousRatio - b.ambiguousRatio ||
        b.iou - a.iou
    );
    return anyTightHit[0].idx;
  }

  return iouWinner;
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

  // Determine reachable logit cells sampled by target pixels 0..targetW-1 and 0..targetH-1.
  const minSrcX = Math.max(0, Math.min(maxSrcX, 0.5 * xScale - 0.5));
  const maxReachSrcX = Math.max(0, Math.min(maxSrcX, (targetW - 1 + 0.5) * xScale - 0.5));
  const scanMinX = Math.floor(minSrcX);
  const scanMaxX = Math.min(maxSrcX, Math.ceil(maxReachSrcX));

  const minSrcY = Math.max(0, Math.min(maxSrcY, 0.5 * yScale - 0.5));
  const maxReachSrcY = Math.max(0, Math.min(maxSrcY, (targetH - 1 + 0.5) * yScale - 0.5));
  const scanMinY = Math.floor(minSrcY);
  const scanMaxY = Math.min(maxSrcY, Math.ceil(maxReachSrcY));

  let logitMinX = maskW;
  let logitMaxX = -1;
  let logitMinY = maskH;
  let logitMaxY = -1;

  for (let ly = scanMinY; ly <= scanMaxY; ly++) {
    const rowOffset = planeOffset + ly * maskW;
    for (let lx = scanMinX; lx <= scanMaxX; lx++) {
      if (predMasks[rowOffset + lx] > threshold) {
        if (lx < logitMinX) logitMinX = lx;
        if (lx > logitMaxX) logitMaxX = lx;
        if (ly < logitMinY) logitMinY = ly;
        if (ly > logitMaxY) logitMaxY = ly;
      }
    }
  }

  // Bilinear interpolation of values at or below threshold cannot exceed threshold.
  if (logitMaxX < logitMinX || logitMaxY < logitMinY) {
    return null;
  }

  // Project active logit bounds into target pixel coordinates, expanding to cover
  // every target pixel whose 4-tap bilinear support touches an active cell.
  const candMinX =
    logitMinX === 0 || xScale <= 0
      ? 0
      : Math.max(0, Math.min(targetW - 1, Math.floor((logitMinX - 0.5) / xScale - 0.5)));
  const candMaxX =
    logitMaxX >= maxSrcX || xScale <= 0
      ? targetW - 1
      : Math.max(candMinX, Math.min(targetW - 1, Math.ceil((logitMaxX + 1.5) / xScale - 0.5)));

  const candMinY =
    logitMinY === 0 || yScale <= 0
      ? 0
      : Math.max(0, Math.min(targetH - 1, Math.floor((logitMinY - 0.5) / yScale - 0.5)));
  const candMaxY =
    logitMaxY >= maxSrcY || yScale <= 0
      ? targetH - 1
      : Math.max(candMinY, Math.min(targetH - 1, Math.ceil((logitMaxY + 1.5) / yScale - 0.5)));

  const candW = candMaxX - candMinX + 1;
  const candH = candMaxY - candMinY + 1;
  const matched = new Uint8Array(candW * candH);
  let minX = targetW;
  let maxX = -1;
  let minY = targetH;
  let maxY = -1;

  const xTable = createBilinearAxisTable(maskW, candW, xScale, candMinX);
  const yTable = createBilinearAxisTable(maskH, candH, yScale, candMinY);
  const x0Arr = xTable.i0;
  const x1Arr = xTable.i1;
  const wx0Arr = xTable.w0;
  const wx1Arr = xTable.w1;
  const y0Arr = yTable.i0;
  const y1Arr = yTable.i1;
  const wy0Arr = yTable.w0;
  const wy1Arr = yTable.w1;

  for (let dy = 0; dy < candH; dy++) {
    const y = candMinY + dy;
    const row0 = planeOffset + y0Arr[dy] * maskW;
    const row1 = planeOffset + y1Arr[dy] * maskW;
    const wy0 = wy0Arr[dy];
    const wy1 = wy1Arr[dy];
    const dstRow = dy * candW;

    for (let dx = 0; dx < candW; dx++) {
      const x0 = x0Arr[dx];
      const x1 = x1Arr[dx];
      const wx0 = wx0Arr[dx];
      const wx1 = wx1Arr[dx];

      const logit =
        predMasks[row0 + x0] * wx0 * wy0 +
        predMasks[row0 + x1] * wx1 * wy0 +
        predMasks[row1 + x0] * wx0 * wy1 +
        predMasks[row1 + x1] * wx1 * wy1;

      if (logit > threshold) {
        const x = candMinX + dx;
        matched[dstRow + dx] = 1;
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
  if (rw === candW && rh === candH) {
    return { rect: { x: minX, y: minY, w: rw, h: rh }, data: matched };
  }

  const data = new Uint8Array(rw * rh);
  const offsetX = minX - candMinX;
  const offsetY = minY - candMinY;
  for (let row = 0; row < rh; row++) {
    const srcStart = (offsetY + row) * candW + offsetX;
    data.set(matched.subarray(srcStart, srcStart + rw), row * rw);
  }
  return { rect: { x: minX, y: minY, w: rw, h: rh }, data };
}

export interface SegmentPreviewOverlay {
  patch: MaskPatch;
  /** Destination rectangle in full image coordinates for canvas blitting. */
  destRect: Rect;
  /** True when `patch` is decoded at reduced preview resolution rather than full image resolution. */
  isPreview: boolean;
  /** Monotonic worker decode identifier used to materialize full-res mask from cached logits. */
  decodeId?: number;
  imageVersion?: number;
}

export interface SegmentPreviewDecodeResult {
  patch: MaskPatch;
  destRect: Rect;
  previewWidth: number;
  previewHeight: number;
  isPreview: boolean;
}

/**
 * Computes aspect-preserving preview decode dimensions capped at `maxDim` (defaults to
 * native SAM mask resolution `SAM_MASK_SIZE = 256`). Never upscales past `(targetW, targetH)`.
 */
export function computeSegmentPreviewDimensions(
  targetW: number,
  targetH: number,
  maxDim: number = SAM_MASK_SIZE
): { width: number; height: number; isDownscaled: boolean } {
  if (targetW <= 0 || targetH <= 0) {
    return { width: 0, height: 0, isDownscaled: false };
  }
  const longest = Math.max(targetW, targetH);
  if (maxDim <= 0 || longest <= maxDim) {
    return { width: targetW, height: targetH, isDownscaled: false };
  }
  const scale = maxDim / longest;
  const width = Math.max(1, Math.min(targetW, Math.round(targetW * scale)));
  const height = Math.max(1, Math.min(targetH, Math.round(targetH * scale)));
  return {
    width,
    height,
    isDownscaled: width < targetW || height < targetH
  };
}

/**
 * Decodes a SAM logit plane at preview resolution (up to `maxDim`, default 256×256) and
 * projects the resulting compact `MaskPatch` bounds into full `(targetW, targetH)` image
 * coordinates for fast scaled canvas blitting.
 */
export function decodeSamLogitsToPreviewPatch(
  predMasks: Float32Array,
  maskIndex: number,
  maskW: number,
  maskH: number,
  resizedW: number,
  resizedH: number,
  targetW: number,
  targetH: number,
  maxDim: number = SAM_MASK_SIZE,
  threshold: number = 0,
  encoderSize: number = SAM_IMAGE_SIZE
): SegmentPreviewDecodeResult | null {
  const { width: previewWidth, height: previewHeight, isDownscaled } =
    computeSegmentPreviewDimensions(targetW, targetH, maxDim);
  if (previewWidth <= 0 || previewHeight <= 0) {
    return null;
  }

  const patch = decodeSamLogitsToMaskPatch(
    predMasks,
    maskIndex,
    maskW,
    maskH,
    resizedW,
    resizedH,
    previewWidth,
    previewHeight,
    threshold,
    encoderSize
  );
  if (!patch) {
    return null;
  }

  if (!isDownscaled) {
    return {
      patch,
      destRect: patch.rect,
      previewWidth,
      previewHeight,
      isPreview: false
    };
  }

  const scaleX = targetW / previewWidth;
  const scaleY = targetH / previewHeight;
  const destRect: Rect = {
    x: patch.rect.x * scaleX,
    y: patch.rect.y * scaleY,
    w: patch.rect.w * scaleX,
    h: patch.rect.h * scaleY
  };

  return {
    patch,
    destRect,
    previewWidth,
    previewHeight,
    isPreview: true
  };
}

/**
 * Maximum pointer movement deadband (in image pixels) for Object Select hover previews.
 * Strictly capped below the 6 px click-to-lock radius so stopping and clicking always
 * promotes the cached hover preview without re-running the SAM decoder.
 */
export const SEGMENT_HOVER_MAX_DEADBAND_PX = 5;
export const SEGMENT_HOVER_MIN_DEADBAND_PX = 2;

export function computeSegmentHoverDeadbandPx(imageW: number, imageH: number): number {
  const longest = Math.max(0, imageW, imageH);
  if (longest <= 0) return SEGMENT_HOVER_MIN_DEADBAND_PX;
  const halfCellPx = (longest / SAM_MASK_SIZE) * 0.5;
  return Math.max(
    SEGMENT_HOVER_MIN_DEADBAND_PX,
    Math.min(SEGMENT_HOVER_MAX_DEADBAND_PX, halfCellPx)
  );
}

/**
 * Returns true when pointer movement exceeds the spatial deadband from `lastPt` and
 * should queue a new Object Select hover decode.
 */
export function shouldTriggerSegmentHoverDecode(
  nextPt: { x: number; y: number },
  lastPt: { x: number; y: number } | null,
  imageW: number,
  imageH: number
): boolean {
  if (!lastPt) return true;
  const deadband = computeSegmentHoverDeadbandPx(imageW, imageH);
  return Math.hypot(nextPt.x - lastPt.x, nextPt.y - lastPt.y) >= deadband;
}

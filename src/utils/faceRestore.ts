/**
 * Pure, DOM-free helpers for 1x AI restoration blending, YuNet ONNX face detection,
 * 5-point similarity face alignment, and feathered inverse-warp paste-back.
 * Safe to import in both Web Workers and unit tests.
 */

import { resizeRgbaToNchwFloat32 } from "./bilinearResize";

export const YUNET_INPUT_SIZE = 640;
export const FACE_RESTORE_INPUT_SIZE = 512;

export interface Point2D {
  x: number;
  y: number;
}

export interface DetectedFace {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
  landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D];
}

export interface FaceRestoreTarget {
  face: DetectedFace;
  fidelityPct: number;
  blendPct: number;
}

/** 2x3 affine matrix: x' = a*x + b*y + tx, y' = c*x + d*y + ty */
export interface Affine2x3 {
  a: number;
  b: number;
  tx: number;
  c: number;
  d: number;
  ty: number;
}

/**
 * Standard 5-point FFHQ alignment template for 512x512 face restoration models
 * (CodeFormer / GFPGAN): [leftEye, rightEye, noseTip, leftMouth, rightMouth] in viewer space.
 */
export const FFHQ_TEMPLATE_512: ReadonlyArray<Point2D> = [
  { x: 192.98138, y: 239.94708 },
  { x: 318.90277, y: 240.1936 },
  { x: 256.63416, y: 314.01935 },
  { x: 201.26117, y: 371.41043 },
  { x: 313.08905, y: 371.15118 }
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Blends a 1x restored RGBA buffer over the original RGBA buffer according to `blendPct` (0..100)
 * and an optional restoration mask (`maskRgba`, where R=0 applies full effect and R=255 preserves original).
 * Always preserves the original alpha channel.
 */
export function blendRestoredRgba(
  originalRgba: Uint8ClampedArray,
  restoredRgba: Uint8ClampedArray,
  blendPct: number,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  const blend = clamp(blendPct / 100, 0, 1);
  const out = new Uint8ClampedArray(originalRgba.length);

  if (blend <= 0) {
    out.set(originalRgba);
    return out;
  }

  if (blend >= 1 && !maskRgba) {
    for (let i = 0; i < originalRgba.length; i += 4) {
      out[i] = restoredRgba[i];
      out[i + 1] = restoredRgba[i + 1];
      out[i + 2] = restoredRgba[i + 2];
      out[i + 3] = originalRgba[i + 3];
    }
    return out;
  }

  for (let i = 0; i < originalRgba.length; i += 4) {
    const maskAlpha = maskRgba ? 1 - maskRgba[i] / 255 : 1;
    const w = blend * maskAlpha;
    if (w <= 0) {
      out[i] = originalRgba[i];
      out[i + 1] = originalRgba[i + 1];
      out[i + 2] = originalRgba[i + 2];
      out[i + 3] = originalRgba[i + 3];
    } else if (w >= 1) {
      out[i] = restoredRgba[i];
      out[i + 1] = restoredRgba[i + 1];
      out[i + 2] = restoredRgba[i + 2];
      out[i + 3] = originalRgba[i + 3];
    } else {
      const inv = 1 - w;
      out[i] = Math.round(originalRgba[i] * inv + restoredRgba[i] * w);
      out[i + 1] = Math.round(originalRgba[i + 1] * inv + restoredRgba[i + 1] * w);
      out[i + 2] = Math.round(originalRgba[i + 2] * inv + restoredRgba[i + 2] * w);
      out[i + 3] = originalRgba[i + 3];
    }
  }

  return out;
}

/**
 * Letterbox-resizes RGBA uint8 image into YuNet's [1, 3, 640, 640] BGR float32 tensor in [0, 255].
 * Pads bottom/right with 0 to preserve aspect ratio without distorting facial proportions.
 */
export function prepareYuNetInput(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  inputSize = YUNET_INPUT_SIZE
): { data: Float32Array; scale: number; resizedW: number; resizedH: number } {
  const scale = Math.min(inputSize / Math.max(1, srcW), inputSize / Math.max(1, srcH));
  const resizedW = Math.max(1, Math.min(inputSize, Math.round(srcW * scale)));
  const resizedH = Math.max(1, Math.min(inputSize, Math.round(srcH * scale)));
  // OpenCV YuNet expects BGR channel order in [0, 255]
  const data = resizeRgbaToNchwFloat32(rgba, srcW, srcH, {
    dstW: resizedW,
    dstH: resizedH,
    dstStride: inputSize,
    planeHeight: inputSize,
    channelOrder: "bgr"
  });

  return { data, scale, resizedW, resizedH };
}

export interface YuNetRawOutputs {
  cls_8: Float32Array;
  cls_16: Float32Array;
  cls_32: Float32Array;
  obj_8: Float32Array;
  obj_16: Float32Array;
  obj_32: Float32Array;
  bbox_8: Float32Array;
  bbox_16: Float32Array;
  bbox_32: Float32Array;
  kps_8: Float32Array;
  kps_16: Float32Array;
  kps_32: Float32Array;
}

function computeIoU(a: DetectedFace, b: DetectedFace): number {
  const ix1 = Math.max(a.x1, b.x1);
  const iy1 = Math.max(a.y1, b.y1);
  const ix2 = Math.min(a.x2, b.x2);
  const iy2 = Math.min(a.y2, b.y2);
  const iw = Math.max(0, ix2 - ix1);
  const ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  if (inter <= 0) return 0;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const union = areaA + areaB - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Decodes YuNet multi-stride outputs into original-image face bounding boxes and 5 landmarks,
 * applying score thresholding and IoU Non-Maximum Suppression.
 */
export function decodeYuNetDetections(
  outputs: YuNetRawOutputs,
  srcW: number,
  srcH: number,
  scale: number,
  options?: {
    inputSize?: number;
    scoreThreshold?: number;
    nmsThreshold?: number;
    maxFaces?: number;
    minFacePx?: number;
  }
): DetectedFace[] {
  const inputSize = options?.inputSize ?? YUNET_INPUT_SIZE;
  const scoreThreshold = options?.scoreThreshold ?? 0.6;
  const nmsThreshold = options?.nmsThreshold ?? 0.3;
  const maxFaces = options?.maxFaces ?? 16;
  const minFacePx = options?.minFacePx ?? 16;
  const invScale = scale > 0 ? 1 / scale : 1;

  const strides = [
    { stride: 8, cls: outputs.cls_8, obj: outputs.obj_8, bbox: outputs.bbox_8, kps: outputs.kps_8 },
    { stride: 16, cls: outputs.cls_16, obj: outputs.obj_16, bbox: outputs.bbox_16, kps: outputs.kps_16 },
    { stride: 32, cls: outputs.cls_32, obj: outputs.obj_32, bbox: outputs.bbox_32, kps: outputs.kps_32 }
  ] as const;

  const candidates: DetectedFace[] = [];

  for (const { stride, cls, obj, bbox, kps } of strides) {
    const cols = Math.floor(inputSize / stride);
    const rows = Math.floor(inputSize / stride);
    const total = cols * rows;

    for (let idx = 0; idx < total; idx++) {
      const clsScore = clamp(cls[idx], 0, 1);
      const objScore = clamp(obj[idx], 0, 1);
      const score = Math.sqrt(clsScore * objScore);
      if (score < scoreThreshold) continue;

      const gx = idx % cols;
      const gy = Math.floor(idx / cols);

      const bOff = idx * 4;
      const cx = (gx + bbox[bOff]) * stride;
      const cy = (gy + bbox[bOff + 1]) * stride;
      const bw = Math.exp(clamp(bbox[bOff + 2], -10, 10)) * stride;
      const bh = Math.exp(clamp(bbox[bOff + 3], -10, 10)) * stride;

      const x1 = clamp((cx - bw * 0.5) * invScale, 0, srcW);
      const y1 = clamp((cy - bh * 0.5) * invScale, 0, srcH);
      const x2 = clamp((cx + bw * 0.5) * invScale, 0, srcW);
      const y2 = clamp((cy + bh * 0.5) * invScale, 0, srcH);

      if (x2 - x1 < minFacePx || y2 - y1 < minFacePx) continue;

      const kOff = idx * 10;
      const landmarks: [Point2D, Point2D, Point2D, Point2D, Point2D] = [
        { x: (gx + kps[kOff]) * stride * invScale, y: (gy + kps[kOff + 1]) * stride * invScale },
        { x: (gx + kps[kOff + 2]) * stride * invScale, y: (gy + kps[kOff + 3]) * stride * invScale },
        { x: (gx + kps[kOff + 4]) * stride * invScale, y: (gy + kps[kOff + 5]) * stride * invScale },
        { x: (gx + kps[kOff + 6]) * stride * invScale, y: (gy + kps[kOff + 7]) * stride * invScale },
        { x: (gx + kps[kOff + 8]) * stride * invScale, y: (gy + kps[kOff + 9]) * stride * invScale }
      ];

      candidates.push({ x1, y1, x2, y2, score, landmarks });
    }
  }

  candidates.sort((a, b) => b.score - a.score);

  const kept: DetectedFace[] = [];
  for (const cand of candidates) {
    let suppressed = false;
    for (const prev of kept) {
      if (computeIoU(cand, prev) > nmsThreshold) {
        suppressed = true;
        break;
      }
    }
    if (!suppressed) {
      kept.push(cand);
      if (kept.length >= maxFaces) break;
    }
  }

  return kept;
}

/**
 * Estimates a 2D similarity transform (scale + rotation + translation, no shear/reflection)
 * mapping `srcPoints` to `dstPoints` via closed-form least-squares (2D Umeyama).
 * Falls back to a centered square bounding-box mapping if landmarks are degenerate.
 */
export function estimateSimilarityTransform(
  srcPoints: ReadonlyArray<Point2D>,
  dstPoints: ReadonlyArray<Point2D> = FFHQ_TEMPLATE_512,
  fallbackBox?: { x1: number; y1: number; x2: number; y2: number },
  dstSize = FACE_RESTORE_INPUT_SIZE
): Affine2x3 {
  const n = Math.min(srcPoints.length, dstPoints.length);
  if (n >= 2) {
    let meanSx = 0;
    let meanSy = 0;
    let meanDx = 0;
    let meanDy = 0;
    for (let i = 0; i < n; i++) {
      meanSx += srcPoints[i].x;
      meanSy += srcPoints[i].y;
      meanDx += dstPoints[i].x;
      meanDy += dstPoints[i].y;
    }
    meanSx /= n;
    meanSy /= n;
    meanDx /= n;
    meanDy /= n;

    let srcVar = 0;
    let sumA = 0;
    let sumB = 0;
    for (let i = 0; i < n; i++) {
      const sx = srcPoints[i].x - meanSx;
      const sy = srcPoints[i].y - meanSy;
      const dx = dstPoints[i].x - meanDx;
      const dy = dstPoints[i].y - meanDy;
      srcVar += sx * sx + sy * sy;
      sumA += sx * dx + sy * dy;
      sumB += sx * dy - sy * dx;
    }

    if (srcVar > 1e-4) {
      const a = sumA / srcVar;
      const c = sumB / srcVar;
      const scaleSq = a * a + c * c;
      if (scaleSq > 1e-6 && Number.isFinite(scaleSq)) {
        const b = -c;
        const d = a;
        const tx = meanDx - (a * meanSx + b * meanSy);
        const ty = meanDy - (c * meanSx + d * meanSy);
        return { a, b, tx, c, d, ty };
      }
    }
  }

  // Fallback: map expanded square around bounding box to [0, dstSize]
  const bx1 = fallbackBox?.x1 ?? 0;
  const by1 = fallbackBox?.y1 ?? 0;
  const bx2 = fallbackBox?.x2 ?? dstSize;
  const by2 = fallbackBox?.y2 ?? dstSize;
  const cx = (bx1 + bx2) * 0.5;
  const cy = (by1 + by2) * 0.5;
  const side = Math.max(1, Math.max(bx2 - bx1, by2 - by1) * 1.6);
  const s = dstSize / side;
  return {
    a: s,
    b: 0,
    tx: dstSize * 0.5 - cx * s,
    c: 0,
    d: s,
    ty: dstSize * 0.5 - cy * s
  };
}

export function invertAffine2x3(m: Affine2x3): Affine2x3 {
  const det = m.a * m.d - m.b * m.c;
  if (Math.abs(det) < 1e-12) {
    throw new Error("Singular affine transform cannot be inverted.");
  }
  const invDet = 1 / det;
  const a = m.d * invDet;
  const b = -m.b * invDet;
  const c = -m.c * invDet;
  const d = m.a * invDet;
  return {
    a,
    b,
    tx: -(a * m.tx + b * m.ty),
    c,
    d,
    ty: -(c * m.tx + d * m.ty)
  };
}

/**
 * Warps a face crop from `srcRgba` into an aligned [1, 3, dstSize, dstSize] RGB float32 NCHW tensor
 * normalized to [-1, 1] (as expected by CodeFormer / GFPGAN).
 */
export function extractAlignedFaceTensor(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  srcToAligned: Affine2x3,
  dstSize = FACE_RESTORE_INPUT_SIZE
): Float32Array {
  const alignedToSrc = invertAffine2x3(srcToAligned);
  const planeSize = dstSize * dstSize;
  const out = new Float32Array(3 * planeSize);
  const maxSrcX = Math.max(0, srcW - 1);
  const maxSrcY = Math.max(0, srcH - 1);

  for (let dy = 0; dy < dstSize; dy++) {
    const dstRow = dy * dstSize;
    for (let dx = 0; dx < dstSize; dx++) {
      const sx = clamp(alignedToSrc.a * dx + alignedToSrc.b * dy + alignedToSrc.tx, 0, maxSrcX);
      const sy = clamp(alignedToSrc.c * dx + alignedToSrc.d * dy + alignedToSrc.ty, 0, maxSrcY);

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const x1 = Math.min(maxSrcX, x0 + 1);
      const y1 = Math.min(maxSrcY, y0 + 1);
      const fx = sx - x0;
      const fy = sy - y0;
      const wx0 = 1 - fx;
      const wy0 = 1 - fy;

      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = fx * wy0;
      const w01 = wx0 * fy;
      const w11 = fx * fy;

      const r = srcRgba[i00] * w00 + srcRgba[i10] * w10 + srcRgba[i01] * w01 + srcRgba[i11] * w11;
      const g = srcRgba[i00 + 1] * w00 + srcRgba[i10 + 1] * w10 + srcRgba[i01 + 1] * w01 + srcRgba[i11 + 1] * w11;
      const b = srcRgba[i00 + 2] * w00 + srcRgba[i10 + 2] * w10 + srcRgba[i01 + 2] * w01 + srcRgba[i11 + 2] * w11;

      const dstIdx = dstRow + dx;
      // Normalize [0, 255] -> [-1, 1]
      out[dstIdx] = (r / 255 - 0.5) * 2;
      out[planeSize + dstIdx] = (g / 255 - 0.5) * 2;
      out[2 * planeSize + dstIdx] = (b / 255 - 0.5) * 2;
    }
  }

  return out;
}

const FEATHER_INNER_RADIUS_SQ = 0.85 * 0.85; // 0.7225
const FEATHER_OUTER_RADIUS_SQ = 1.05 * 1.05; // 1.1025
const INV_255 = 1 / 255;

const faceFeatherLutCache = new Map<number, Float32Array>();
let packedFaceScratch: Float32Array | null = null;

function getFaceFeatherLut(cropSize: number): Float32Array {
  let lut = faceFeatherLutCache.get(cropSize);
  if (lut) return lut;
  lut = new Float32Array(cropSize * cropSize);
  for (let y = 0; y < cropSize; y++) {
    const rowOffset = y * cropSize;
    for (let x = 0; x < cropSize; x++) {
      lut[rowOffset + x] = computeFaceFeatherWeight(x, y, cropSize);
    }
  }
  if (faceFeatherLutCache.size >= 8) {
    faceFeatherLutCache.clear();
  }
  faceFeatherLutCache.set(cropSize, lut);
  return lut;
}

/**
 * Smooth feathered border weight in aligned [0, size-1] coordinates.
 * Returns 0 at the outer boundary and smoothly ramps to 1 inside the border margin,
 * combining edge distance and a soft super-ellipse falloff to eliminate visible seams.
 */
export function computeFaceFeatherWeight(ux: number, uy: number, size = FACE_RESTORE_INPUT_SIZE): number {
  const maxC = size - 1;
  const distEdge = Math.min(ux, uy, maxC - ux, maxC - uy);
  if (distEdge <= 0) return 0;

  const half = maxC * 0.5;
  const invHalf = 1 / half;
  const nx = (ux - half) * invHalf;
  const ny = (uy - half) * invHalf;
  const rSq = nx * nx + ny * ny;
  if (rSq >= FEATHER_OUTER_RADIUS_SQ) return 0;

  const margin = size * 0.14;
  const tEdge = distEdge >= margin ? 1 : distEdge / margin;
  const edgeSmooth = tEdge * tEdge * (3 - 2 * tEdge);

  if (rSq <= FEATHER_INNER_RADIUS_SQ) return edgeSmooth;

  // Softly fade corners beyond radius 0.85 -> 1.05
  const r = Math.sqrt(rSq);
  const tRad = clamp((1.05 - r) * 5, 0, 1);
  const radSmooth = tRad * tRad * (3 - 2 * tRad);

  return edgeSmooth * radSmooth;
}

export interface AlignedFaceBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * Computes the clamped integer bounding box in destination image coordinates
 * covered by inverse-warping an aligned `[0, cropSize - 1]` face crop.
 * Returns `null` if the inverse-warped quad lies completely outside `[0, dstW) x [0, dstH)`.
 */
export function computeAlignedFaceBounds(
  srcToAligned: Affine2x3,
  dstW: number,
  dstH: number,
  cropSize = FACE_RESTORE_INPUT_SIZE
): AlignedFaceBounds | null {
  if (dstW <= 0 || dstH <= 0 || cropSize <= 0) return null;
  const alignedToSrc = invertAffine2x3(srcToAligned);
  const maxC = cropSize - 1;
  const corners = [
    { x: 0, y: 0 },
    { x: maxC, y: 0 },
    { x: 0, y: maxC },
    { x: maxC, y: maxC }
  ];

  let minX = dstW;
  let minY = dstH;
  let maxX = -1;
  let maxY = -1;
  for (const pt of corners) {
    const sx = alignedToSrc.a * pt.x + alignedToSrc.b * pt.y + alignedToSrc.tx;
    const sy = alignedToSrc.c * pt.x + alignedToSrc.d * pt.y + alignedToSrc.ty;
    if (sx < minX) minX = sx;
    if (sy < minY) minY = sy;
    if (sx > maxX) maxX = sx;
    if (sy > maxY) maxY = sy;
  }

  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(dstW - 1, Math.ceil(maxX));
  const y1 = Math.min(dstH - 1, Math.ceil(maxY));
  if (x0 > x1 || y0 > y1) return null;
  return { x0, y0, x1, y1 };
}

/**
 * Returns `true` if any pixel inside the face's feathered inverse-warp footprint
 * intersects a masked pixel (`maskRgba[i] < 255`, where R=0 is masked and R=255 is unmasked).
 * Used to skip 512x512 CodeFormer inference for masked-out faces.
 *
 * When `maskRgba` is a cropped sub-rectangle of the full image, pass its top-left
 * image coordinates via `maskOffsetX` and `maskOffsetY` (with `width` and `height`
 * set to the sub-rectangle's dimensions).
 */
export function doesAlignedFaceOverlapMask(
  srcToAligned: Affine2x3,
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
  cropSize = FACE_RESTORE_INPUT_SIZE,
  maskOffsetX = 0,
  maskOffsetY = 0
): boolean {
  if (width <= 0 || height <= 0 || cropSize <= 1) return false;
  const bounds = computeAlignedFaceBounds(
    srcToAligned,
    maskOffsetX + width,
    maskOffsetY + height,
    cropSize
  );
  if (!bounds) return false;

  const x0 = Math.max(maskOffsetX, bounds.x0);
  const y0 = Math.max(maskOffsetY, bounds.y0);
  const x1 = bounds.x1;
  const y1 = bounds.y1;
  if (x0 > x1 || y0 > y1) return false;

  const maxC = cropSize - 1;
  const half = maxC * 0.5;
  const invHalf = 1 / half;
  const { a, b, tx, c, d, ty } = srcToAligned;

  for (let y = y0; y <= y1; y++) {
    const ux0 = b * y + tx;
    const uy0 = d * y + ty;

    let rowX0 = x0;
    let rowX1 = x1;

    if (a > 0) {
      const lo = Math.floor(-ux0 / a) + 1;
      const hi = Math.ceil((maxC - ux0) / a) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (a < 0) {
      const lo = Math.floor((maxC - ux0) / a) + 1;
      const hi = Math.ceil(-ux0 / a) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (ux0 <= 0 || ux0 >= maxC) {
      continue;
    }
    if (rowX0 > rowX1) continue;

    if (c > 0) {
      const lo = Math.floor(-uy0 / c) + 1;
      const hi = Math.ceil((maxC - uy0) / c) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (c < 0) {
      const lo = Math.floor((maxC - uy0) / c) + 1;
      const hi = Math.ceil(-uy0 / c) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (uy0 <= 0 || uy0 >= maxC) {
      continue;
    }
    if (rowX0 > rowX1) continue;

    let dstIdx = ((y - maskOffsetY) * width + (rowX0 - maskOffsetX)) * 4;
    for (let x = rowX0; x <= rowX1; x++, dstIdx += 4) {
      if (maskRgba[dstIdx] >= 255) continue;
      const ux = a * x + ux0;
      const uy = c * x + uy0;
      if (ux <= 0 || uy <= 0 || ux >= maxC || uy >= maxC) continue;

      const nx = (ux - half) * invHalf;
      const ny = (uy - half) * invHalf;
      if (nx * nx + ny * ny < FEATHER_OUTER_RADIUS_SQ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Convenience wrapper that computes the 5-point similarity alignment for a `DetectedFace`
 * and checks whether its inverse-warp footprint overlaps any masked pixel (`maskRgba[i] < 255`).
 */
export function faceOverlapsMask(
  face: DetectedFace,
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
  cropSize = FACE_RESTORE_INPUT_SIZE,
  maskOffsetX = 0,
  maskOffsetY = 0
): boolean {
  const srcToAligned = estimateSimilarityTransform(face.landmarks, FFHQ_TEMPLATE_512, face, cropSize);
  return doesAlignedFaceOverlapMask(srcToAligned, maskRgba, width, height, cropSize, maskOffsetX, maskOffsetY);
}

/**
 * Hit-tests a point in image pixel coordinates against detected face bounding boxes
 * (including their top-left numbered badge area). When multiple boxes overlap, prefers
 * the smallest bounding box area so smaller/foreground faces remain selectable.
 * Returns the 0-based index into `faces`, or `-1` if no face is hit.
 */
export function hitTestDetectedFace(
  point: Point2D,
  faces: ReadonlyArray<Pick<DetectedFace, "x1" | "y1" | "x2" | "y2">>,
  renderedScale = 1
): number {
  const invScale = 1 / Math.max(0.01, renderedScale);
  const pad = 4 * invScale;
  const badgeW = 22 * invScale;
  const badgeH = 20 * invScale;

  let bestIdx = -1;
  let bestArea = Number.POSITIVE_INFINITY;

  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const inBox =
      point.x >= f.x1 - pad &&
      point.x <= f.x2 + pad &&
      point.y >= f.y1 - pad &&
      point.y <= f.y2 + pad;
    const badgeTop = Math.max(0, f.y1 - badgeH);
    const inBadge =
      point.x >= f.x1 - pad &&
      point.x <= f.x1 + badgeW + pad &&
      point.y >= badgeTop - pad &&
      point.y <= f.y1 + pad;

    if (inBox || inBadge) {
      const area = Math.max(1, (f.x2 - f.x1) * (f.y2 - f.y1));
      if (area < bestArea) {
        bestArea = area;
        bestIdx = i;
      }
    }
  }

  return bestIdx;
}

/**
 * Inverse-warps a restored [-1, 1] float32 [1, 3, cropSize, cropSize] face tensor back onto
 * `dstRgba` using a feathered mask, respecting `blendPct` (0..100) and optional `maskRgba`.
 * Preserves destination alpha channel.
 */
export function blendRestoredFaceOntoImage(
  dstRgba: Uint8ClampedArray,
  dstW: number,
  dstH: number,
  restoredNchw: Float32Array,
  srcToAligned: Affine2x3,
  blendPct: number,
  maskRgba?: Uint8ClampedArray,
  cropSize = FACE_RESTORE_INPUT_SIZE
): void {
  const blend = clamp(blendPct / 100, 0, 1);
  if (blend <= 0 || cropSize <= 1) return;

  const bounds = computeAlignedFaceBounds(srcToAligned, dstW, dstH, cropSize);
  if (!bounds) return;

  const maxC = cropSize - 1;
  const { x0, y0, x1, y1 } = bounds;
  const planeSize = cropSize * cropSize;
  const plane2 = planeSize * 2;
  const packedLen = planeSize * 4;
  if (!packedFaceScratch || packedFaceScratch.length !== packedLen) {
    packedFaceScratch = new Float32Array(packedLen);
  }
  const packed = packedFaceScratch;
  const useFeatherLut = cropSize >= 256;
  const featherLut = useFeatherLut ? getFaceFeatherLut(cropSize) : null;

  // Pre-pack de-normalized, clamped RGB + precomputed feather into an interleaved buffer
  for (let i = 0, j = 0; i < planeSize; i++, j += 4) {
    const rv = (restoredNchw[i] + 1) * 127.5;
    const gv = (restoredNchw[planeSize + i] + 1) * 127.5;
    const bv = (restoredNchw[plane2 + i] + 1) * 127.5;
    packed[j] = rv < 0 ? 0 : rv > 255 ? 255 : rv;
    packed[j + 1] = gv < 0 ? 0 : gv > 255 ? 255 : gv;
    packed[j + 2] = bv < 0 ? 0 : bv > 255 ? 255 : bv;
    packed[j + 3] = featherLut ? featherLut[i] : 0;
  }

  const rowStride = cropSize * 4;
  const { a, b, tx, c, d, ty } = srcToAligned;

  for (let y = y0; y <= y1; y++) {
    const ux0 = b * y + tx;
    const uy0 = d * y + ty;

    let rowX0 = x0;
    let rowX1 = x1;

    if (a > 0) {
      const lo = Math.floor(-ux0 / a) + 1;
      const hi = Math.ceil((maxC - ux0) / a) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (a < 0) {
      const lo = Math.floor((maxC - ux0) / a) + 1;
      const hi = Math.ceil(-ux0 / a) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (ux0 <= 0 || ux0 >= maxC) {
      continue;
    }
    if (rowX0 > rowX1) continue;

    if (c > 0) {
      const lo = Math.floor(-uy0 / c) + 1;
      const hi = Math.ceil((maxC - uy0) / c) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (c < 0) {
      const lo = Math.floor((maxC - uy0) / c) + 1;
      const hi = Math.ceil(-uy0 / c) - 1;
      if (lo > rowX0) rowX0 = lo;
      if (hi < rowX1) rowX1 = hi;
    } else if (uy0 <= 0 || uy0 >= maxC) {
      continue;
    }
    if (rowX0 > rowX1) continue;

    // Trim any floating-point boundary endpoints so 0 < ux < maxC and 0 < uy < maxC hold across [rowX0, rowX1]
    while (rowX0 <= rowX1) {
      const tx0 = a * rowX0 + ux0;
      const ty0 = c * rowX0 + uy0;
      if (tx0 > 0 && tx0 < maxC && ty0 > 0 && ty0 < maxC) break;
      rowX0++;
    }
    while (rowX1 >= rowX0) {
      const tx1 = a * rowX1 + ux0;
      const ty1 = c * rowX1 + uy0;
      if (tx1 > 0 && tx1 < maxC && ty1 > 0 && ty1 < maxC) break;
      rowX1--;
    }
    if (rowX0 > rowX1) continue;

    let ux = a * rowX0 + ux0;
    let uy = c * rowX0 + uy0;
    let dstIdx = (y * dstW + rowX0) * 4;

    if (maskRgba === undefined && useFeatherLut) {
      for (let x = rowX0; x <= rowX1; x++, ux += a, uy += c, dstIdx += 4) {
        const cx0 = ux | 0;
        const cy0 = uy | 0;
        const fx = ux - cx0;
        const fy = uy - cy0;
        const wx0 = 1 - fx;
        const wy0 = 1 - fy;

        const p00 = (cy0 * cropSize + cx0) * 4;
        const p10 = p00 + 4;
        const p01 = p00 + rowStride;
        const p11 = p01 + 4;

        const w00 = wx0 * wy0;
        const w10 = fx * wy0;
        const w01 = wx0 * fy;
        const w11 = fx * fy;

        const feather =
          packed[p00 + 3] * w00 +
          packed[p10 + 3] * w10 +
          packed[p01 + 3] * w01 +
          packed[p11 + 3] * w11;
        if (feather <= 0) continue;

        const rr = packed[p00] * w00 + packed[p10] * w10 + packed[p01] * w01 + packed[p11] * w11;
        const rg = packed[p00 + 1] * w00 + packed[p10 + 1] * w10 + packed[p01 + 1] * w01 + packed[p11 + 1] * w11;
        const rb = packed[p00 + 2] * w00 + packed[p10 + 2] * w10 + packed[p01 + 2] * w01 + packed[p11 + 2] * w11;

        const weight = feather * blend;
        if (weight >= 1) {
          dstRgba[dstIdx] = (rr + 0.5) | 0;
          dstRgba[dstIdx + 1] = (rg + 0.5) | 0;
          dstRgba[dstIdx + 2] = (rb + 0.5) | 0;
        } else {
          const inv = 1 - weight;
          dstRgba[dstIdx] = (dstRgba[dstIdx] * inv + rr * weight + 0.5) | 0;
          dstRgba[dstIdx + 1] = (dstRgba[dstIdx + 1] * inv + rg * weight + 0.5) | 0;
          dstRgba[dstIdx + 2] = (dstRgba[dstIdx + 2] * inv + rb * weight + 0.5) | 0;
        }
      }
    } else {
      for (let x = rowX0; x <= rowX1; x++, ux += a, uy += c, dstIdx += 4) {
        let maskBlend = blend;
        if (maskRgba !== undefined) {
          const maskVal = maskRgba[dstIdx];
          if (maskVal >= 255) continue;
          maskBlend = blend * (1 - maskVal * INV_255);
        }

        const cx0 = ux | 0;
        const cy0 = uy | 0;
        const fx = ux - cx0;
        const fy = uy - cy0;
        const wx0 = 1 - fx;
        const wy0 = 1 - fy;

        const p00 = (cy0 * cropSize + cx0) * 4;
        const p10 = p00 + 4;
        const p01 = p00 + rowStride;
        const p11 = p01 + 4;

        const w00 = wx0 * wy0;
        const w10 = fx * wy0;
        const w01 = wx0 * fy;
        const w11 = fx * fy;

        const feather = useFeatherLut
          ? packed[p00 + 3] * w00 +
            packed[p10 + 3] * w10 +
            packed[p01 + 3] * w01 +
            packed[p11 + 3] * w11
          : computeFaceFeatherWeight(ux, uy, cropSize);
        if (feather <= 0) continue;

        const weight = feather * maskBlend;
        if (weight <= 0) continue;

        const rr = packed[p00] * w00 + packed[p10] * w10 + packed[p01] * w01 + packed[p11] * w11;
        const rg = packed[p00 + 1] * w00 + packed[p10 + 1] * w10 + packed[p01 + 1] * w01 + packed[p11 + 1] * w11;
        const rb = packed[p00 + 2] * w00 + packed[p10 + 2] * w10 + packed[p01 + 2] * w01 + packed[p11 + 2] * w11;

        const inv = 1 - weight;
        dstRgba[dstIdx] = (dstRgba[dstIdx] * inv + rr * weight + 0.5) | 0;
        dstRgba[dstIdx + 1] = (dstRgba[dstIdx + 1] * inv + rg * weight + 0.5) | 0;
        dstRgba[dstIdx + 2] = (dstRgba[dstIdx + 2] * inv + rb * weight + 0.5) | 0;
      }
    }
  }
}

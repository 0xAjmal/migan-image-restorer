import type { Rect } from "./maskRoi";
import type { RetouchTileCache } from "./retouchTileCache";

export type HealBlendMode = "normal" | "luminance";

export const HEAL_BOUNDARY_RING_PX = 16;
const DEFAULT_MAX_ITERATIONS = 320;
const DEFAULT_OMEGA = 1.78;
const CONVERGENCE_EPSILON = 0.05;
const PROGRESS_STEP_ITERS = 24;
const CHUNK_TIME_BUDGET_MS = 16;

// Precomputed reciprocals for neighbor degrees 0..4 (d === 0 is skipped).
const INV_DEG = new Float64Array([0, 1, 0.5, 1 / 3, 0.25]);
const MASK_LEFT = 1;
const MASK_RIGHT = 2;
const MASK_UP = 4;
const MASK_DOWN = 8;
const MASK_ALL = MASK_LEFT | MASK_RIGHT | MASK_UP | MASK_DOWN;

function nowMs(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

export interface PoissonHealInput {
  targetRgba: Uint8ClampedArray;
  sourceRgba: Uint8ClampedArray;
  maskAlpha: Uint8Array;
  width: number;
  height: number;
  blendMode: HealBlendMode;
  maxIterations?: number;
  shouldCancel?: () => boolean;
  onProgress?: (completed: number, total: number) => void;
}

export class HealCancelledError extends Error {
  constructor() {
    super("Healing cancelled");
    this.name = "HealCancelledError";
  }
}

/**
 * Clamps the healing ROI to the stroke bounding box expanded by `ringPx` (default 16 px)
 * within `[0, imageWidth) x [0, imageHeight)`.
 */
export function computeHealRoi(
  strokeBounds: Rect,
  imageWidth: number,
  imageHeight: number,
  ringPx: number = HEAL_BOUNDARY_RING_PX
): Rect | null {
  if (imageWidth <= 0 || imageHeight <= 0 || strokeBounds.w <= 0 || strokeBounds.h <= 0) {
    return null;
  }
  const pad = Math.max(0, Math.floor(ringPx));
  const x0 = Math.max(0, Math.floor(strokeBounds.x) - pad);
  const y0 = Math.max(0, Math.floor(strokeBounds.y) - pad);
  const x1 = Math.min(imageWidth, Math.ceil(strokeBounds.x + strokeBounds.w) + pad);
  const y1 = Math.min(imageHeight, Math.ceil(strokeBounds.y + strokeBounds.h) + pad);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Extracts tightly-scoped target RGBA, offset-shifted source RGBA, and stroke alpha mask
 * buffers for a healing ROI. Out-of-bounds source pixels have alpha zeroed in `sourceRgba`
 * and `maskAlpha` so transparent/invalid regions are never synthesized.
 */
export function extractHealRoiBuffers(
  imageRgba: Uint8ClampedArray,
  imageWidth: number,
  imageHeight: number,
  fullMaskAlpha: Uint8Array,
  roi: Rect,
  offsetX: number,
  offsetY: number
): {
  targetRgba: Uint8ClampedArray<ArrayBuffer>;
  sourceRgba: Uint8ClampedArray<ArrayBuffer>;
  maskAlpha: Uint8Array<ArrayBuffer>;
} {
  const { x: rx, y: ry, w: rw, h: rh } = roi;
  const pixels = rw * rh;
  const targetRgba = new Uint8ClampedArray(pixels * 4);
  const sourceRgba = new Uint8ClampedArray(pixels * 4);
  const maskAlpha = new Uint8Array(pixels);
  const offX = Math.round(offsetX);
  const offY = Math.round(offsetY);

  for (let y = 0; y < rh; y++) {
    const imgY = ry + y;
    const srcY = imgY + offY;
    const dstRow = y * rw;
    const imgRow = imgY * imageWidth;
    const srcRow = srcY * imageWidth;
    const srcYValid = srcY >= 0 && srcY < imageHeight;

    for (let x = 0; x < rw; x++) {
      const imgX = rx + x;
      const dstIdx = dstRow + x;
      const dstOff = dstIdx * 4;
      const imgOff = (imgRow + imgX) * 4;

      const tA = imageRgba[imgOff + 3];
      targetRgba[dstOff] = imageRgba[imgOff];
      targetRgba[dstOff + 1] = imageRgba[imgOff + 1];
      targetRgba[dstOff + 2] = imageRgba[imgOff + 2];
      targetRgba[dstOff + 3] = tA;

      const srcX = imgX + offX;
      if (srcYValid && srcX >= 0 && srcX < imageWidth) {
        const srcOff = (srcRow + srcX) * 4;
        const sA = imageRgba[srcOff + 3];
        sourceRgba[dstOff] = imageRgba[srcOff];
        sourceRgba[dstOff + 1] = imageRgba[srcOff + 1];
        sourceRgba[dstOff + 2] = imageRgba[srcOff + 2];
        sourceRgba[dstOff + 3] = sA;
        if (tA > 0 && sA > 0) {
          maskAlpha[dstIdx] = fullMaskAlpha[imgRow + imgX];
        }
      }
    }
  }

  return { targetRgba, sourceRgba, maskAlpha };
}

/**
 * Extracts tightly-scoped target RGBA, offset-shifted source RGBA, and stroke alpha mask
 * buffers for a healing ROI directly from a sparse `RetouchTileCache`.
 * Lazily fetches any untouched boundary-ring tiles without allocating full-canvas buffers.
 */
export function extractHealRoiBuffersFromTileCache(
  cache: RetouchTileCache,
  roi: Rect,
  offsetX: number,
  offsetY: number
): {
  targetRgba: Uint8ClampedArray<ArrayBuffer>;
  sourceRgba: Uint8ClampedArray<ArrayBuffer>;
  maskAlpha: Uint8Array<ArrayBuffer>;
} {
  const { x: rx, y: ry, w: rw, h: rh } = roi;
  const pixels = rw * rh;
  const targetRgba = new Uint8ClampedArray(pixels * 4);
  const sourceRgba = new Uint8ClampedArray(pixels * 4);
  const maskAlpha = new Uint8Array(pixels);
  const offX = Math.round(offsetX);
  const offY = Math.round(offsetY);
  const imageWidth = cache.width;
  const imageHeight = cache.height;
  const tileSize = cache.tileSize;

  for (let y = 0; y < rh; y++) {
    const imgY = ry + y;
    const dstRow = y * rw;
    const dstTy = Math.floor(imgY / tileSize);
    const dstLocalY = imgY - dstTy * tileSize;

    const srcY = imgY + offY;
    const srcYValid = srcY >= 0 && srcY < imageHeight;
    const srcTy = srcYValid ? Math.floor(srcY / tileSize) : -1;
    const srcLocalY = srcYValid ? srcY - srcTy * tileSize : 0;

    let lastDstTx = -1;
    let dstPreTile: Uint8ClampedArray | null = null;
    let dstMaskTile: Uint8Array | undefined;
    let dstTileX0 = 0;
    let dstLocalRow = 0;

    let lastSrcTx = -1;
    let srcPreTile: Uint8ClampedArray | null = null;
    let srcTileX0 = 0;
    let srcLocalRow = 0;

    for (let x = 0; x < rw; x++) {
      const imgX = rx + x;
      const dstIdx = dstRow + x;
      const dstOff = dstIdx * 4;

      const dstTx = Math.floor(imgX / tileSize);
      if (dstTx !== lastDstTx) {
        lastDstTx = dstTx;
        dstPreTile = cache.getPreStrokeTile(dstTx, dstTy);
        dstMaskTile = cache.getMaskTile(dstTx, dstTy);
        dstTileX0 = dstTx * tileSize;
        dstLocalRow = dstLocalY * cache.tileWidth(dstTx);
      }

      const dstPix = dstLocalRow + (imgX - dstTileX0);
      const imgOff = dstPix * 4;
      const tA = dstPreTile![imgOff + 3];
      targetRgba[dstOff] = dstPreTile![imgOff];
      targetRgba[dstOff + 1] = dstPreTile![imgOff + 1];
      targetRgba[dstOff + 2] = dstPreTile![imgOff + 2];
      targetRgba[dstOff + 3] = tA;

      const srcX = imgX + offX;
      if (srcYValid && srcX >= 0 && srcX < imageWidth) {
        const srcTx = Math.floor(srcX / tileSize);
        if (srcTx !== lastSrcTx) {
          lastSrcTx = srcTx;
          srcPreTile = cache.getPreStrokeTile(srcTx, srcTy);
          srcTileX0 = srcTx * tileSize;
          srcLocalRow = srcLocalY * cache.tileWidth(srcTx);
        }
        const srcOff = (srcLocalRow + (srcX - srcTileX0)) * 4;
        const sA = srcPreTile![srcOff + 3];
        sourceRgba[dstOff] = srcPreTile![srcOff];
        sourceRgba[dstOff + 1] = srcPreTile![srcOff + 1];
        sourceRgba[dstOff + 2] = srcPreTile![srcOff + 2];
        sourceRgba[dstOff + 3] = sA;
        if (tA > 0 && sA > 0 && dstMaskTile) {
          maskAlpha[dstIdx] = dstMaskTile[dstPix];
        }
      }
    }
  }

  return { targetRgba, sourceRgba, maskAlpha };
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

interface InteriorPixels {
  inside: Uint8Array;
  interiorIndices: Int32Array;
  interiorCount: number;
}

function collectInteriorPixels(
  targetRgba: Uint8ClampedArray,
  sourceRgba: Uint8ClampedArray,
  maskAlpha: Uint8Array,
  pixels: number
): InteriorPixels | null {
  // Build interior membership mask: 1 = solve pixel, 0 = Dirichlet boundary / transparent
  const inside = new Uint8Array(pixels);
  let interiorCount = 0;
  for (let i = 0; i < pixels; i++) {
    const off = i * 4;
    if (maskAlpha[i] > 0 && targetRgba[off + 3] > 0 && sourceRgba[off + 3] > 0) {
      inside[i] = 1;
      interiorCount++;
    }
  }

  if (interiorCount === 0) {
    return null;
  }

  // Compact list of interior pixel indices for fast SOR sweeps
  const interiorIndices = new Int32Array(interiorCount);
  let ptr = 0;
  for (let i = 0; i < pixels; i++) {
    if (inside[i] === 1) {
      interiorIndices[ptr++] = i;
    }
  }

  return { inside, interiorIndices, interiorCount };
}

interface LuminanceSolveState {
  solY: Float32Array;
  rhsY: Float32Array;
  deg: Uint8Array;
  neighborMask: Uint8Array;
}

function prepareLuminanceSolve(
  targetRgba: Uint8ClampedArray,
  sourceRgba: Uint8ClampedArray,
  w: number,
  h: number,
  pixels: number,
  inside: Uint8Array,
  interiorIndices: Int32Array,
  interiorCount: number
): LuminanceSolveState {
  // Solve Poisson on luminance channel Y (BT.601), preserving target Cb/Cr chrominance
  const tgtY = new Float32Array(pixels);
  const srcY = new Float32Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const off = i * 4;
    tgtY[i] = 0.299 * targetRgba[off] + 0.587 * targetRgba[off + 1] + 0.114 * targetRgba[off + 2];
    srcY[i] = 0.299 * sourceRgba[off] + 0.587 * sourceRgba[off + 1] + 0.114 * sourceRgba[off + 2];
  }

  const solY = new Float32Array(tgtY);
  const rhsY = new Float32Array(interiorCount);
  const deg = new Uint8Array(interiorCount);
  const neighborMask = new Uint8Array(interiorCount);

  for (let k = 0; k < interiorCount; k++) {
    const idx = interiorIndices[k];
    const x = idx % w;
    const y = (idx - x) / w;
    const gP = srcY[idx];
    let d = 0;
    let b = 0;
    let mask = 0;

    if (x > 0) {
      const n = idx - 1;
      if (targetRgba[n * 4 + 3] > 0) {
        d++;
        if (sourceRgba[n * 4 + 3] > 0) b += gP - srcY[n];
        if (inside[n] === 0) b += tgtY[n];
        else mask |= MASK_LEFT;
      }
    }
    if (x < w - 1) {
      const n = idx + 1;
      if (targetRgba[n * 4 + 3] > 0) {
        d++;
        if (sourceRgba[n * 4 + 3] > 0) b += gP - srcY[n];
        if (inside[n] === 0) b += tgtY[n];
        else mask |= MASK_RIGHT;
      }
    }
    if (y > 0) {
      const n = idx - w;
      if (targetRgba[n * 4 + 3] > 0) {
        d++;
        if (sourceRgba[n * 4 + 3] > 0) b += gP - srcY[n];
        if (inside[n] === 0) b += tgtY[n];
        else mask |= MASK_UP;
      }
    }
    if (y < h - 1) {
      const n = idx + w;
      if (targetRgba[n * 4 + 3] > 0) {
        d++;
        if (sourceRgba[n * 4 + 3] > 0) b += gP - srcY[n];
        if (inside[n] === 0) b += tgtY[n];
        else mask |= MASK_DOWN;
      }
    }

    deg[k] = d;
    rhsY[k] = b;
    neighborMask[k] = mask;
  }

  return { solY, rhsY, deg, neighborMask };
}

function sweepLuminanceSor(
  solY: Float32Array,
  rhsY: Float32Array,
  deg: Uint8Array,
  neighborMask: Uint8Array,
  interiorIndices: Int32Array,
  interiorCount: number,
  w: number,
  omega: number
): number {
  let maxDelta = 0;
  for (let k = 0; k < interiorCount; k++) {
    const mask = neighborMask[k];
    const idx = interiorIndices[k];

    if (mask === MASK_ALL) {
      const sum = rhsY[k] + solY[idx - 1] + solY[idx + 1] + solY[idx - w] + solY[idx + w];
      const prev = solY[idx];
      const next = prev + omega * (sum * 0.25 - prev);
      const delta = Math.abs(next - prev);
      if (delta > maxDelta) maxDelta = delta;
      solY[idx] = next;
    } else {
      const d = deg[k];
      if (d === 0) continue;
      let sum = rhsY[k];
      if (mask & MASK_LEFT) sum += solY[idx - 1];
      if (mask & MASK_RIGHT) sum += solY[idx + 1];
      if (mask & MASK_UP) sum += solY[idx - w];
      if (mask & MASK_DOWN) sum += solY[idx + w];

      const prev = solY[idx];
      const next = prev + omega * (sum * INV_DEG[d] - prev);
      const delta = Math.abs(next - prev);
      if (delta > maxDelta) maxDelta = delta;
      solY[idx] = next;
    }
  }
  return maxDelta;
}

function compositeLuminanceResult(
  out: Uint8ClampedArray<ArrayBuffer>,
  targetRgba: Uint8ClampedArray,
  maskAlpha: Uint8Array,
  solY: Float32Array,
  interiorIndices: Int32Array,
  interiorCount: number
): void {
  for (let k = 0; k < interiorCount; k++) {
    const idx = interiorIndices[k];
    const off = idx * 4;
    const weight = maskAlpha[idx] / 255;
    const rT = targetRgba[off];
    const gT = targetRgba[off + 1];
    const bT = targetRgba[off + 2];

    // Preserve target Cb/Cr and replace Y with solved luminance
    const cb = -0.168736 * rT - 0.331264 * gT + 0.5 * bT;
    const cr = 0.5 * rT - 0.418688 * gT - 0.081312 * bT;
    const ySolved = Math.max(0, Math.min(255, solY[idx]));

    const rH = Math.max(0, Math.min(255, ySolved + 1.402 * cr));
    const gH = Math.max(0, Math.min(255, ySolved - 0.344136 * cb - 0.714136 * cr));
    const bH = Math.max(0, Math.min(255, ySolved + 1.772 * cb));

    out[off] = clampByte(rT * (1 - weight) + rH * weight);
    out[off + 1] = clampByte(gT * (1 - weight) + gH * weight);
    out[off + 2] = clampByte(bT * (1 - weight) + bH * weight);
    out[off + 3] = targetRgba[off + 3];
  }
}

interface NormalSolveState {
  solR: Float32Array;
  solG: Float32Array;
  solB: Float32Array;
  rhsR: Float32Array;
  rhsG: Float32Array;
  rhsB: Float32Array;
  deg: Uint8Array;
  neighborMask: Uint8Array;
}

function prepareNormalSolve(
  targetRgba: Uint8ClampedArray,
  sourceRgba: Uint8ClampedArray,
  w: number,
  h: number,
  pixels: number,
  inside: Uint8Array,
  interiorIndices: Int32Array,
  interiorCount: number
): NormalSolveState {
  // Normal mode: solve RGB channels in gradient domain
  const solR = new Float32Array(pixels);
  const solG = new Float32Array(pixels);
  const solB = new Float32Array(pixels);
  for (let i = 0; i < pixels; i++) {
    const off = i * 4;
    solR[i] = targetRgba[off];
    solG[i] = targetRgba[off + 1];
    solB[i] = targetRgba[off + 2];
  }

  const rhsR = new Float32Array(interiorCount);
  const rhsG = new Float32Array(interiorCount);
  const rhsB = new Float32Array(interiorCount);
  const deg = new Uint8Array(interiorCount);
  const neighborMask = new Uint8Array(interiorCount);

  for (let k = 0; k < interiorCount; k++) {
    const idx = interiorIndices[k];
    const x = idx % w;
    const y = (idx - x) / w;
    const pOff = idx * 4;
    const gR = sourceRgba[pOff];
    const gG = sourceRgba[pOff + 1];
    const gB = sourceRgba[pOff + 2];

    let d = 0;
    let bR = 0;
    let bG = 0;
    let bB = 0;
    let mask = 0;

    if (x > 0) {
      const n = idx - 1;
      const nOff = n * 4;
      if (targetRgba[nOff + 3] > 0) {
        d++;
        if (sourceRgba[nOff + 3] > 0) {
          bR += gR - sourceRgba[nOff];
          bG += gG - sourceRgba[nOff + 1];
          bB += gB - sourceRgba[nOff + 2];
        }
        if (inside[n] === 0) {
          bR += targetRgba[nOff];
          bG += targetRgba[nOff + 1];
          bB += targetRgba[nOff + 2];
        } else {
          mask |= MASK_LEFT;
        }
      }
    }
    if (x < w - 1) {
      const n = idx + 1;
      const nOff = n * 4;
      if (targetRgba[nOff + 3] > 0) {
        d++;
        if (sourceRgba[nOff + 3] > 0) {
          bR += gR - sourceRgba[nOff];
          bG += gG - sourceRgba[nOff + 1];
          bB += gB - sourceRgba[nOff + 2];
        }
        if (inside[n] === 0) {
          bR += targetRgba[nOff];
          bG += targetRgba[nOff + 1];
          bB += targetRgba[nOff + 2];
        } else {
          mask |= MASK_RIGHT;
        }
      }
    }
    if (y > 0) {
      const n = idx - w;
      const nOff = n * 4;
      if (targetRgba[nOff + 3] > 0) {
        d++;
        if (sourceRgba[nOff + 3] > 0) {
          bR += gR - sourceRgba[nOff];
          bG += gG - sourceRgba[nOff + 1];
          bB += gB - sourceRgba[nOff + 2];
        }
        if (inside[n] === 0) {
          bR += targetRgba[nOff];
          bG += targetRgba[nOff + 1];
          bB += targetRgba[nOff + 2];
        } else {
          mask |= MASK_UP;
        }
      }
    }
    if (y < h - 1) {
      const n = idx + w;
      const nOff = n * 4;
      if (targetRgba[nOff + 3] > 0) {
        d++;
        if (sourceRgba[nOff + 3] > 0) {
          bR += gR - sourceRgba[nOff];
          bG += gG - sourceRgba[nOff + 1];
          bB += gB - sourceRgba[nOff + 2];
        }
        if (inside[n] === 0) {
          bR += targetRgba[nOff];
          bG += targetRgba[nOff + 1];
          bB += targetRgba[nOff + 2];
        } else {
          mask |= MASK_DOWN;
        }
      }
    }

    deg[k] = d;
    rhsR[k] = bR;
    rhsG[k] = bG;
    rhsB[k] = bB;
    neighborMask[k] = mask;
  }

  return { solR, solG, solB, rhsR, rhsG, rhsB, deg, neighborMask };
}

function sweepNormalSor(
  solR: Float32Array,
  solG: Float32Array,
  solB: Float32Array,
  rhsR: Float32Array,
  rhsG: Float32Array,
  rhsB: Float32Array,
  deg: Uint8Array,
  neighborMask: Uint8Array,
  interiorIndices: Int32Array,
  interiorCount: number,
  w: number,
  omega: number
): number {
  let maxDelta = 0;
  for (let k = 0; k < interiorCount; k++) {
    const mask = neighborMask[k];
    const idx = interiorIndices[k];

    if (mask === MASK_ALL) {
      const sumR = rhsR[k] + solR[idx - 1] + solR[idx + 1] + solR[idx - w] + solR[idx + w];
      const sumG = rhsG[k] + solG[idx - 1] + solG[idx + 1] + solG[idx - w] + solG[idx + w];
      const sumB = rhsB[k] + solB[idx - 1] + solB[idx + 1] + solB[idx - w] + solB[idx + w];

      const prevR = solR[idx];
      const prevG = solG[idx];
      const prevB = solB[idx];

      const nextR = prevR + omega * (sumR * 0.25 - prevR);
      const nextG = prevG + omega * (sumG * 0.25 - prevG);
      const nextB = prevB + omega * (sumB * 0.25 - prevB);

      const dR = Math.abs(nextR - prevR);
      const dG = Math.abs(nextG - prevG);
      const dB = Math.abs(nextB - prevB);
      if (dR > maxDelta) maxDelta = dR;
      if (dG > maxDelta) maxDelta = dG;
      if (dB > maxDelta) maxDelta = dB;

      solR[idx] = nextR;
      solG[idx] = nextG;
      solB[idx] = nextB;
    } else {
      const d = deg[k];
      if (d === 0) continue;
      let sumR = rhsR[k];
      let sumG = rhsG[k];
      let sumB = rhsB[k];

      if (mask & MASK_LEFT) {
        sumR += solR[idx - 1];
        sumG += solG[idx - 1];
        sumB += solB[idx - 1];
      }
      if (mask & MASK_RIGHT) {
        sumR += solR[idx + 1];
        sumG += solG[idx + 1];
        sumB += solB[idx + 1];
      }
      if (mask & MASK_UP) {
        sumR += solR[idx - w];
        sumG += solG[idx - w];
        sumB += solB[idx - w];
      }
      if (mask & MASK_DOWN) {
        sumR += solR[idx + w];
        sumG += solG[idx + w];
        sumB += solB[idx + w];
      }

      const invD = INV_DEG[d];
      const prevR = solR[idx];
      const prevG = solG[idx];
      const prevB = solB[idx];

      const nextR = prevR + omega * (sumR * invD - prevR);
      const nextG = prevG + omega * (sumG * invD - prevG);
      const nextB = prevB + omega * (sumB * invD - prevB);

      const dR = Math.abs(nextR - prevR);
      const dG = Math.abs(nextG - prevG);
      const dB = Math.abs(nextB - prevB);
      if (dR > maxDelta) maxDelta = dR;
      if (dG > maxDelta) maxDelta = dG;
      if (dB > maxDelta) maxDelta = dB;

      solR[idx] = nextR;
      solG[idx] = nextG;
      solB[idx] = nextB;
    }
  }
  return maxDelta;
}

function compositeNormalResult(
  out: Uint8ClampedArray<ArrayBuffer>,
  targetRgba: Uint8ClampedArray,
  maskAlpha: Uint8Array,
  solR: Float32Array,
  solG: Float32Array,
  solB: Float32Array,
  interiorIndices: Int32Array,
  interiorCount: number
): void {
  for (let k = 0; k < interiorCount; k++) {
    const idx = interiorIndices[k];
    const off = idx * 4;
    const weight = maskAlpha[idx] / 255;
    const invWeight = 1 - weight;

    const rH = Math.max(0, Math.min(255, solR[idx]));
    const gH = Math.max(0, Math.min(255, solG[idx]));
    const bH = Math.max(0, Math.min(255, solB[idx]));

    out[off] = clampByte(targetRgba[off] * invWeight + rH * weight);
    out[off + 1] = clampByte(targetRgba[off + 1] * invWeight + gH * weight);
    out[off + 2] = clampByte(targetRgba[off + 2] * invWeight + bH * weight);
    out[off + 3] = targetRgba[off + 3];
  }
}

type PreparedPoissonSolve =
  | {
      out: Uint8ClampedArray<ArrayBuffer>;
      hasInterior: false;
    }
  | {
      out: Uint8ClampedArray<ArrayBuffer>;
      hasInterior: true;
      iters: number;
      runSweep: () => number;
      composite: () => void;
    };

function preparePoissonSolve(input: PoissonHealInput): PreparedPoissonSolve {
  const {
    targetRgba,
    sourceRgba,
    maskAlpha,
    width: w,
    height: h,
    blendMode,
    maxIterations = DEFAULT_MAX_ITERATIONS
  } = input;

  const pixels = w * h;
  const out = new Uint8ClampedArray(targetRgba);
  if (pixels <= 0 || w <= 0 || h <= 0) {
    return { out, hasInterior: false };
  }

  const interior = collectInteriorPixels(targetRgba, sourceRgba, maskAlpha, pixels);
  if (!interior) {
    return { out, hasInterior: false };
  }

  const { inside, interiorIndices, interiorCount } = interior;
  const iters = Math.max(1, Math.floor(maxIterations));
  const omega = DEFAULT_OMEGA;

  if (blendMode === "luminance") {
    const { solY, rhsY, deg, neighborMask } = prepareLuminanceSolve(
      targetRgba,
      sourceRgba,
      w,
      h,
      pixels,
      inside,
      interiorIndices,
      interiorCount
    );

    return {
      out,
      hasInterior: true,
      iters,
      runSweep: () =>
        sweepLuminanceSor(solY, rhsY, deg, neighborMask, interiorIndices, interiorCount, w, omega),
      composite: () =>
        compositeLuminanceResult(out, targetRgba, maskAlpha, solY, interiorIndices, interiorCount)
    };
  }

  const { solR, solG, solB, rhsR, rhsG, rhsB, deg, neighborMask } = prepareNormalSolve(
    targetRgba,
    sourceRgba,
    w,
    h,
    pixels,
    inside,
    interiorIndices,
    interiorCount
  );

  return {
    out,
    hasInterior: true,
    iters,
    runSweep: () =>
      sweepNormalSor(
        solR,
        solG,
        solB,
        rhsR,
        rhsG,
        rhsB,
        deg,
        neighborMask,
        interiorIndices,
        interiorCount,
        w,
        omega
      ),
    composite: () =>
      compositeNormalResult(out, targetRgba, maskAlpha, solR, solG, solB, interiorIndices, interiorCount)
  };
}

/**
 * Deterministic gradient-domain Poisson seamless healing solver over an ROI.
 * Solves discrete Poisson equation with Gauss-Seidel SOR on the interior pixels where
 * `maskAlpha > 0`, `targetRgba.a > 0`, and `sourceRgba.a > 0`, preserving transparency
 * and blending seamlessly across lighting/color gradients.
 */
export function poissonHealRoi(input: PoissonHealInput): Uint8ClampedArray<ArrayBuffer> {
  const prepared = preparePoissonSolve(input);
  if (!prepared.hasInterior) {
    return prepared.out;
  }

  const { shouldCancel, onProgress } = input;
  const { out, iters, runSweep, composite } = prepared;

  for (let iter = 0; iter < iters; iter++) {
    if (iter % PROGRESS_STEP_ITERS === 0) {
      if (shouldCancel?.()) throw new HealCancelledError();
      if (iter > 0) onProgress?.(iter, iters);
    }

    const maxDelta = runSweep();
    if (maxDelta < CONVERGENCE_EPSILON) break;
  }

  if (shouldCancel?.()) throw new HealCancelledError();
  onProgress?.(iters, iters);

  composite();
  return out;
}

/**
 * Async chunked version of `poissonHealRoi` that yields to the macrotask queue between
 * SOR sweep chunks so worker event loops can process cooperative cancel messages mid-solve.
 * Produces bit-for-bit identical RGBA output to `poissonHealRoi`.
 */
export async function poissonHealRoiChunked(
  input: PoissonHealInput
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { shouldCancel, onProgress } = input;
  if (shouldCancel?.()) throw new HealCancelledError();

  const prepared = preparePoissonSolve(input);
  if (!prepared.hasInterior) {
    return prepared.out;
  }

  const { out, iters, runSweep, composite } = prepared;

  let lastYieldAt = nowMs();
  for (let iter = 0; iter < iters; iter++) {
    const isProgressStep = iter % PROGRESS_STEP_ITERS === 0;
    if (iter > 0 && (isProgressStep || nowMs() - lastYieldAt >= CHUNK_TIME_BUDGET_MS)) {
      await yieldToEventLoop();
      lastYieldAt = nowMs();
      if (shouldCancel?.()) throw new HealCancelledError();
      if (isProgressStep) {
        onProgress?.(iter, iters);
        if (shouldCancel?.()) throw new HealCancelledError();
      }
    } else if (isProgressStep) {
      if (shouldCancel?.()) throw new HealCancelledError();
    }

    const maxDelta = runSweep();
    if (maxDelta < CONVERGENCE_EPSILON) break;
  }

  if (shouldCancel?.()) throw new HealCancelledError();
  onProgress?.(iters, iters);

  composite();
  return out;
}

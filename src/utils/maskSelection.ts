import type { MorphOp, Point, SelectionMode } from "../types/document";
import type { Rect } from "./maskRoi";

export interface MaskPatch {
  rect: Rect;
  /** Compact binary buffer (rect.w * rect.h): 1 = matched pixel, 0 = untouched */
  data: Uint8Array;
}

/**
 * Computes the union bounding box of an optional existing bounds rect and a new rect.
 */
export function mergeBounds(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

/**
 * Fast perceptual color distance check (redmean-weighted RGB + alpha gate).
 * `tolerance` is in [0, 100]; 0 matches exact RGBA, 100 matches all colors.
 */
function colorThresholdSq9(tolerance: number): { threshold: number; thresholdSq9: number } {
  const clamped = Math.max(0, Math.min(100, tolerance));
  const threshold = (clamped / 100) * 255;
  return { threshold, thresholdSq9: threshold * threshold * 9 };
}

function isColorWithinThreshold(
  rgba: Uint8ClampedArray,
  idx4: number,
  sr: number,
  sg: number,
  sb: number,
  sa: number,
  threshold: number,
  thresholdSq9: number
): boolean {
  const da = rgba[idx4 + 3] - sa;
  if (da > threshold || da < -threshold) return false;
  const r = rgba[idx4];
  const g = rgba[idx4 + 1];
  const b = rgba[idx4 + 2];
  const dr = r - sr;
  const dg = g - sg;
  const db = b - sb;
  const rMean = (r + sr) >> 1;
  const distSq9 =
    (((512 + rMean) * dr * dr) >> 8) +
    4 * dg * dg +
    (((767 - rMean) * db * db) >> 8);
  return distSq9 <= thresholdSq9;
}

export interface FloodFillScratch {
  matched: Uint8Array;
  stack: Int32Array;
}

const DEFAULT_FLOOD_FILL_STACK_CAPACITY = 1024;
const MIN_FLOOD_FILL_STACK_CAPACITY = 64;

/**
 * Allocates reusable scratch buffers for repeated `computeFloodFillMask` calls.
 */
export function createFloodFillScratch(
  pixelCount = 0,
  initialStackCapacity = DEFAULT_FLOOD_FILL_STACK_CAPACITY
): FloodFillScratch {
  const safePixels = Math.max(0, Math.floor(pixelCount));
  const safeStack = Math.max(MIN_FLOOD_FILL_STACK_CAPACITY, Math.floor(initialStackCapacity));
  return {
    matched: new Uint8Array(safePixels),
    stack: new Int32Array(safeStack)
  };
}

/**
 * 4-connected contiguous flood-fill from (seedX, seedY) using perceptual color distance.
 * Uses horizontal scanline span filling and optional reusable scratch buffers.
 * Returns a tightly bounded MaskPatch or null if seed is out of bounds.
 */
export function computeFloodFillMask(
  imageRgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  tolerance: number,
  scratch?: FloodFillScratch
): MaskPatch | null {
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (width <= 0 || height <= 0 || sx < 0 || sy < 0 || sx >= width || sy >= height) {
    return null;
  }

  const total = width * height;
  const seedOff = (sy * width + sx) * 4;
  const sr = imageRgba[seedOff];
  const sg = imageRgba[seedOff + 1];
  const sb = imageRgba[seedOff + 2];
  const sa = imageRgba[seedOff + 3];
  const { threshold, thresholdSq9 } = colorThresholdSq9(tolerance);

  let matched: Uint8Array;
  let stack: Int32Array;
  if (scratch) {
    if (scratch.matched.length < total) {
      scratch.matched = new Uint8Array(total);
    }
    if (scratch.stack.length < MIN_FLOOD_FILL_STACK_CAPACITY) {
      scratch.stack = new Int32Array(DEFAULT_FLOOD_FILL_STACK_CAPACITY);
    }
    matched = scratch.matched;
    stack = scratch.stack;
  } else {
    matched = new Uint8Array(total);
    stack = new Int32Array(DEFAULT_FLOOD_FILL_STACK_CAPACITY);
  }

  let sp = 0;
  matched[sy * width + sx] = 1;
  stack[sp++] = sx;
  stack[sp++] = sx;
  stack[sp++] = sy;

  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;

  while (sp > 0) {
    const y = stack[--sp];
    const spanRight = stack[--sp];
    const spanLeft = stack[--sp];
    const rowBase = y * width;

    // Expand span left beyond already-marked [spanLeft..spanRight]
    let left = spanLeft;
    while (
      left > 0 &&
      !matched[rowBase + left - 1] &&
      isColorWithinThreshold(imageRgba, (rowBase + left - 1) * 4, sr, sg, sb, sa, threshold, thresholdSq9)
    ) {
      left--;
    }
    if (left < spanLeft) {
      matched.fill(1, rowBase + left, rowBase + spanLeft);
    }

    // Expand span right beyond already-marked [spanLeft..spanRight]
    let right = spanRight;
    while (
      right + 1 < width &&
      !matched[rowBase + right + 1] &&
      isColorWithinThreshold(imageRgba, (rowBase + right + 1) * 4, sr, sg, sb, sa, threshold, thresholdSq9)
    ) {
      right++;
    }
    if (right > spanRight) {
      matched.fill(1, rowBase + spanRight + 1, rowBase + right + 1);
    }

    // Update bounds once per span
    if (left < minX) minX = left;
    if (right > maxX) maxX = right;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    // Scan row above for unmatched matching runs
    if (y > 0) {
      const ny = y - 1;
      const nRowBase = rowBase - width;
      let nx = left;
      while (nx <= right) {
        const nIdx = nRowBase + nx;
        if (!matched[nIdx] && isColorWithinThreshold(imageRgba, nIdx * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
          const runStart = nx++;
          while (
            nx <= right &&
            !matched[nRowBase + nx] &&
            isColorWithinThreshold(imageRgba, (nRowBase + nx) * 4, sr, sg, sb, sa, threshold, thresholdSq9)
          ) {
            nx++;
          }
          const runEnd = nx - 1;
          matched.fill(1, nRowBase + runStart, nRowBase + runEnd + 1);
          if (sp + 3 > stack.length) {
            const next = new Int32Array(stack.length * 2);
            next.set(stack);
            stack = next;
            if (scratch) scratch.stack = next;
          }
          stack[sp++] = runStart;
          stack[sp++] = runEnd;
          stack[sp++] = ny;
        } else {
          nx++;
        }
      }
    }

    // Scan row below for unmatched matching runs
    if (y + 1 < height) {
      const ny = y + 1;
      const nRowBase = rowBase + width;
      let nx = left;
      while (nx <= right) {
        const nIdx = nRowBase + nx;
        if (!matched[nIdx] && isColorWithinThreshold(imageRgba, nIdx * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
          const runStart = nx++;
          while (
            nx <= right &&
            !matched[nRowBase + nx] &&
            isColorWithinThreshold(imageRgba, (nRowBase + nx) * 4, sr, sg, sb, sa, threshold, thresholdSq9)
          ) {
            nx++;
          }
          const runEnd = nx - 1;
          matched.fill(1, nRowBase + runStart, nRowBase + runEnd + 1);
          if (sp + 3 > stack.length) {
            const next = new Int32Array(stack.length * 2);
            next.set(stack);
            stack = next;
            if (scratch) scratch.stack = next;
          }
          stack[sp++] = runStart;
          stack[sp++] = runEnd;
          stack[sp++] = ny;
        } else {
          nx++;
        }
      }
    }
  }

  const rw = maxX - minX + 1;
  const rh = maxY - minY + 1;
  const data = new Uint8Array(rw * rh);
  if (scratch) {
    for (let row = 0; row < rh; row++) {
      const srcStart = (minY + row) * width + minX;
      const srcEnd = srcStart + rw;
      data.set(matched.subarray(srcStart, srcEnd), row * rw);
      matched.fill(0, srcStart, srcEnd);
    }
  } else {
    for (let row = 0; row < rh; row++) {
      const srcStart = (minY + row) * width + minX;
      data.set(matched.subarray(srcStart, srcStart + rw), row * rw);
    }
  }
  return { rect: { x: minX, y: minY, w: rw, h: rh }, data };
}

/**
 * Global non-contiguous color-range selection matching the seed pixel color across the entire image.
 * Returns a tightly bounded MaskPatch or null if seed is out of bounds.
 */
export function computeColorRangeMask(
  imageRgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  tolerance: number
): MaskPatch | null {
  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (width <= 0 || height <= 0 || sx < 0 || sy < 0 || sx >= width || sy >= height) {
    return null;
  }

  const total = width * height;
  const seedOff = (sy * width + sx) * 4;
  const sr = imageRgba[seedOff];
  const sg = imageRgba[seedOff + 1];
  const sb = imageRgba[seedOff + 2];
  const sa = imageRgba[seedOff + 3];
  const { threshold, thresholdSq9 } = colorThresholdSq9(tolerance);

  const matched = new Uint8Array(total);
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      const idx = rowBase + x;
      if (isColorWithinThreshold(imageRgba, idx * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
        matched[idx] = 1;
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
    const srcStart = (minY + row) * width + minX;
    data.set(matched.subarray(srcStart, srcStart + rw), row * rw);
  }
  return { rect: { x: minX, y: minY, w: rw, h: rh }, data };
}

/**
 * Applies a bounded MaskPatch onto a full-image grayscale mask RGBA buffer in place.
 * Preserves existing mask convention: 0 = fully selected, 255 = unmasked.
 */
export function applyMaskPatchToRgba(
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
  patch: MaskPatch,
  mode: SelectionMode
): void {
  const { rect, data } = patch;
  const fillVal = mode === "add" ? 0 : 255;
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(width, rect.x + rect.w);
  const y1 = Math.min(height, rect.y + rect.h);

  for (let y = y0; y < y1; y++) {
    const patchRow = (y - rect.y) * rect.w;
    const dstRow = y * width;
    for (let x = x0; x < x1; x++) {
      if (data[patchRow + (x - rect.x)] > 0) {
        const off = (dstRow + x) * 4;
        maskRgba[off] = fillVal;
        maskRgba[off + 1] = fillVal;
        maskRgba[off + 2] = fillVal;
        maskRgba[off + 3] = 255;
      }
    }
  }
}

/**
 * Applies a bounded MaskPatch directly onto a mask CanvasRenderingContext2D.
 */
export function applyMaskPatchToCanvas(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  patch: MaskPatch,
  mode: SelectionMode
): Rect | null {
  const { rect, data } = patch;
  const x0 = Math.max(0, rect.x);
  const y0 = Math.max(0, rect.y);
  const x1 = Math.min(canvasW, rect.x + rect.w);
  const y1 = Math.min(canvasH, rect.y + rect.h);
  const rw = x1 - x0;
  const rh = y1 - y0;
  if (rw <= 0 || rh <= 0) return null;

  const img = ctx.getImageData(x0, y0, rw, rh);
  const fillVal = mode === "add" ? 0 : 255;

  for (let y = 0; y < rh; y++) {
    const patchRow = (y + y0 - rect.y) * rect.w + (x0 - rect.x);
    const imgRow = y * rw;
    for (let x = 0; x < rw; x++) {
      if (data[patchRow + x] > 0) {
        const off = (imgRow + x) * 4;
        img.data[off] = fillVal;
        img.data[off + 1] = fillVal;
        img.data[off + 2] = fillVal;
        img.data[off + 3] = 255;
      }
    }
  }

  ctx.putImageData(img, x0, y0);
  return { x: x0, y: y0, w: rw, h: rh };
}

/**
 * Computes tight bounding box of selected pixels (R < 250) in a grayscale mask RGBA buffer.
 */
export function computeMaskBoundsFromRgba(
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number
): Rect | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (maskRgba[(row + x) * 4] < 250) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  return maxX >= minX && maxY >= minY
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;
}

/**
 * Two-pass circular disk morphological dilation on a binary array (1 = foreground, 0 = background).
 * Runs in O(w * h) time via vertical distance transform + bounded horizontal disk check.
 */
function dilateBinaryDisk(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const r = Math.max(1, Math.min(24, Math.round(radius)));
  const rSq = r * r;
  const inf = r + 1;
  const vertDist = new Uint8Array(w * h);

  // Pass 1: column-wise vertical distance to nearest 1
  for (let x = 0; x < w; x++) {
    let d = inf;
    for (let y = 0; y < h; y++) {
      const idx = y * w + x;
      if (src[idx]) {
        d = 0;
      } else if (d < inf) {
        d++;
      }
      vertDist[idx] = d;
    }
    d = inf;
    for (let y = h - 1; y >= 0; y--) {
      const idx = y * w + x;
      if (src[idx]) {
        d = 0;
      } else if (d < inf) {
        d++;
      }
      if (d < vertDist[idx]) vertDist[idx] = d;
    }
  }

  // Pass 2: row-wise circular disk check
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      if (vertDist[rowOff + x] === 0) {
        out[rowOff + x] = 1;
        continue;
      }
      const xStart = x - r > 0 ? x - r : 0;
      const xEnd = x + r < w ? x + r : w - 1;
      for (let nx = xStart; nx <= xEnd; nx++) {
        const vd = vertDist[rowOff + nx];
        if (vd <= r) {
          const dx = nx - x;
          if (dx * dx + vd * vd <= rSq) {
            out[rowOff + x] = 1;
            break;
          }
        }
      }
    }
  }
  return out;
}

/**
 * Separable sliding-window box blur on a 0..255 grayscale array, O(w * h) independent of radius.
 */
function boxBlurGray(src: Uint8Array, w: number, h: number, radius: number, maxRadius = 24): Uint8Array {
  const r = Math.max(1, Math.min(maxRadius, Math.round(radius)));
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let sum = 0;
    let count = 0;
    const initEnd = r < w ? r : w - 1;
    for (let x = 0; x <= initEnd; x++) {
      sum += src[rowOff + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[rowOff + x] = ((sum + (count >> 1)) / count) | 0;
      const addX = x + r + 1;
      if (addX < w) {
        sum += src[rowOff + addX];
        count++;
      }
      const remX = x - r;
      if (remX >= 0) {
        sum -= src[rowOff + remX];
        count--;
      }
    }
  }

  // Vertical pass (row-major traversal over column accumulators for L1 cache locality)
  const colSums = new Int32Array(w);
  const initRows = r < h ? r : h - 1;
  let count = initRows + 1;
  for (let y = 0; y <= initRows; y++) {
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      colSums[x] += tmp[rowOff + x];
    }
  }

  for (let y = 0; y < h; y++) {
    const outOff = y * w;
    const half = count >> 1;
    const invCount = 1 / count;
    // Fast exact integer rounding using precomputed half
    for (let x = 0; x < w; x++) {
      out[outOff + x] = ((colSums[x] + half) * invCount) | 0;
    }
    const addY = y + r + 1;
    if (addY < h) {
      const addOff = addY * w;
      for (let x = 0; x < w; x++) {
        colSums[x] += tmp[addOff + x];
      }
      count++;
    }
    const remY = y - r;
    if (remY >= 0) {
      const remOff = remY * w;
      for (let x = 0; x < w; x++) {
        colSums[x] -= tmp[remOff + x];
      }
      count--;
    }
  }

  return out;
}

/**
 * Interior hole filling via 4-connected exterior BFS from perimeter unselected pixels.
 * Input/output binary array: 1 = selected, 0 = unselected.
 */
function fillInteriorHolesBinary(src: Uint8Array, w: number, h: number): Uint8Array {
  const total = w * h;
  const exterior = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueueIfBg = (idx: number) => {
    if (!src[idx] && !exterior[idx]) {
      exterior[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < w; x++) {
    enqueueIfBg(x);
    enqueueIfBg((h - 1) * w + x);
  }
  for (let y = 1; y < h - 1; y++) {
    enqueueIfBg(y * w);
    enqueueIfBg(y * w + (w - 1));
  }

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % w;
    const y = (cur - x) / w;
    if (x > 0) enqueueIfBg(cur - 1);
    if (x + 1 < w) enqueueIfBg(cur + 1);
    if (y > 0) enqueueIfBg(cur - w);
    if (y + 1 < h) enqueueIfBg(cur + w);
  }

  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    out[i] = src[i] || !exterior[i] ? 1 : 0;
  }
  return out;
}

/**
 * Computes the padded dirty rectangle (clamped to canvas dimensions) affected by a morphological operation.
 */
export function computeMorphDirtyRect(
  bounds: Rect | null | undefined,
  width: number,
  height: number,
  op: MorphOp,
  radius: number
): Rect | null {
  if (!bounds || width <= 0 || height <= 0 || bounds.w <= 0 || bounds.h <= 0) {
    return null;
  }

  const r = Math.max(1, Math.min(12, Math.round(radius)));
  const pad = op === "grow" ? r + 1 : op === "smooth" ? r * 2 + 1 : 1;

  const rx = Math.max(0, Math.floor(bounds.x) - pad);
  const ry = Math.max(0, Math.floor(bounds.y) - pad);
  const rx2 = Math.min(width, Math.ceil(bounds.x + bounds.w) + pad);
  const ry2 = Math.min(height, Math.ceil(bounds.y + bounds.h) + pad);
  const rw = rx2 - rx;
  const rh = ry2 - ry;
  if (rw <= 0 || rh <= 0) {
    return null;
  }
  return { x: rx, y: ry, w: rw, h: rh };
}

/**
 * Applies a morphological operation (grow, shrink, smooth, fillHoles) directly to a cropped
 * rw x rh grayscale mask RGBA buffer (0 = selected, 255 = unmasked).
 * Returns the morphed rw x rh RGBA buffer and tight localBounds of selected pixels in a single pass.
 */
export function applyMorphToRoiRgba(
  roiRgba: Uint8ClampedArray,
  rw: number,
  rh: number,
  op: MorphOp,
  radius: number
): { rgba: Uint8ClampedArray; localBounds: Rect | null } {
  if (rw <= 0 || rh <= 0) {
    return { rgba: new Uint8ClampedArray(0), localBounds: null };
  }

  const r = Math.max(1, Math.min(12, Math.round(radius)));
  const total = rw * rh;
  const out = new Uint8ClampedArray(total * 4);

  let minX = rw;
  let minY = rh;
  let maxX = -1;
  let maxY = -1;

  if (op === "grow") {
    const bin = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (roiRgba[i * 4] < 128) bin[i] = 1;
    }
    const dilated = dilateBinaryDisk(bin, rw, rh, r);
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      for (let x = 0; x < rw; x++) {
        const selected = dilated[row + x] !== 0;
        const val = selected ? 0 : 255;
        const off = (row + x) * 4;
        out[off] = val;
        out[off + 1] = val;
        out[off + 2] = val;
        out[off + 3] = 255;
        if (selected) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  } else if (op === "shrink") {
    // Erode selected region by dilating the background (unselected pixels >= 128)
    const bgBin = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (roiRgba[i * 4] >= 128) bgBin[i] = 1;
    }
    const dilatedBg = dilateBinaryDisk(bgBin, rw, rh, r);
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      for (let x = 0; x < rw; x++) {
        const selected = !dilatedBg[row + x];
        const val = selected ? 0 : 255;
        const off = (row + x) * 4;
        out[off] = val;
        out[off + 1] = val;
        out[off + 2] = val;
        out[off + 3] = 255;
        if (selected) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  } else if (op === "smooth") {
    const gray = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      gray[i] = roiRgba[i * 4];
    }
    // Two-pass separable box blur approximates Gaussian smoothing in O(N), then threshold at 128
    const blurred = boxBlurGray(boxBlurGray(gray, rw, rh, r), rw, rh, r);
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      for (let x = 0; x < rw; x++) {
        const selected = blurred[row + x] < 128;
        const val = selected ? 0 : 255;
        const off = (row + x) * 4;
        out[off] = val;
        out[off + 1] = val;
        out[off + 2] = val;
        out[off + 3] = 255;
        if (selected) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  } else if (op === "fillHoles") {
    const bin = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      if (roiRgba[i * 4] < 128) bin[i] = 1;
    }
    const filled = fillInteriorHolesBinary(bin, rw, rh);
    for (let y = 0; y < rh; y++) {
      const row = y * rw;
      for (let x = 0; x < rw; x++) {
        const selected = filled[row + x] !== 0;
        const val = selected ? 0 : 255;
        const off = (row + x) * 4;
        out[off] = val;
        out[off + 1] = val;
        out[off + 2] = val;
        out[off + 3] = 255;
        if (selected) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  const localBounds =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : null;

  return { rgba: out, localBounds };
}

/**
 * Applies a morphological operation (grow, shrink, smooth, fillHoles) to a grayscale mask RGBA buffer.
 * Preserves grayscale mask convention (0 = selected, 255 = unmasked).
 * Restricts computation to the affected bounding box for fast performance on large images.
 */
export function applyMorphToMaskRgba(
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
  op: MorphOp,
  radius: number,
  knownBounds?: Rect | null
): { rgba: Uint8ClampedArray; dirtyRect: Rect | null } {
  const out = new Uint8ClampedArray(maskRgba);
  const bounds = knownBounds ?? computeMaskBoundsFromRgba(maskRgba, width, height);
  const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius);
  if (!dirtyRect) {
    return { rgba: out, dirtyRect: null };
  }

  const { x: rx, y: ry, w: rw, h: rh } = dirtyRect;
  const roi = new Uint8ClampedArray(rw * rh * 4);
  const rowBytes = rw * 4;
  for (let y = 0; y < rh; y++) {
    const srcStart = ((ry + y) * width + rx) * 4;
    roi.set(maskRgba.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }

  const { rgba: morphedRoi } = applyMorphToRoiRgba(roi, rw, rh, op, radius);
  for (let y = 0; y < rh; y++) {
    const dstStart = ((ry + y) * width + rx) * 4;
    out.set(morphedRoi.subarray(y * rowBytes, (y + 1) * rowBytes), dstStart);
  }

  return { rgba: out, dirtyRect };
}

/**
 * Convenience helper to apply a morphological operation directly onto a mask CanvasRenderingContext2D.
 * When `knownBounds` is provided, only reads and writes the cropped dirtyRect.
 */
export function applyMorphToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  op: MorphOp,
  radius: number,
  knownBounds?: Rect | null
): { dirtyRect: Rect | null; nextBounds: Rect | null } {
  if (knownBounds) {
    const dirtyRect = computeMorphDirtyRect(knownBounds, width, height, op, radius);
    if (!dirtyRect) {
      return { dirtyRect: null, nextBounds: null };
    }
    const roiImg = ctx.getImageData(dirtyRect.x, dirtyRect.y, dirtyRect.w, dirtyRect.h);
    const { rgba, localBounds } = applyMorphToRoiRgba(roiImg.data, dirtyRect.w, dirtyRect.h, op, radius);
    roiImg.data.set(rgba);
    ctx.putImageData(roiImg, dirtyRect.x, dirtyRect.y);
    const nextBounds = localBounds
      ? { x: dirtyRect.x + localBounds.x, y: dirtyRect.y + localBounds.y, w: localBounds.w, h: localBounds.h }
      : null;
    return { dirtyRect, nextBounds };
  }

  const fullImg = ctx.getImageData(0, 0, width, height);
  const bounds = computeMaskBoundsFromRgba(fullImg.data, width, height);
  const dirtyRect = computeMorphDirtyRect(bounds, width, height, op, radius);
  if (!dirtyRect) {
    return { dirtyRect: null, nextBounds: null };
  }

  const { x: rx, y: ry, w: rw, h: rh } = dirtyRect;
  const roi = new Uint8ClampedArray(rw * rh * 4);
  const rowBytes = rw * 4;
  for (let y = 0; y < rh; y++) {
    const srcStart = ((ry + y) * width + rx) * 4;
    roi.set(fullImg.data.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }

  const { rgba, localBounds } = applyMorphToRoiRgba(roi, rw, rh, op, radius);
  for (let y = 0; y < rh; y++) {
    const dstStart = ((ry + y) * width + rx) * 4;
    fullImg.data.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dstStart);
  }
  ctx.putImageData(fullImg, 0, 0, rx, ry, rw, rh);
  const nextBounds = localBounds
    ? { x: rx + localBounds.x, y: ry + localBounds.y, w: localBounds.w, h: localBounds.h }
    : null;
  return { dirtyRect, nextBounds };
}

export const MAX_CONTINUOUS_FEATHER_RADIUS = 100;

/**
 * Computes the bounded dirty rect for continuous feathering so blur computation
 * only touches the neighborhood around existing selected pixels.
 */
export function computeFeatherDirtyRect(
  bounds: Rect | null,
  width: number,
  height: number,
  radius: number
): Rect | null {
  if (!bounds || width <= 0 || height <= 0) return null;
  const r = Math.max(0, Math.min(MAX_CONTINUOUS_FEATHER_RADIUS, Math.round(radius)));
  if (r <= 0) return null;
  // 3 passes of separable box blur expand support by up to 3 * passRadius
  const passR = Math.max(1, Math.round(r * 0.5));
  const pad = passR * 3 + 2;
  const rx = Math.max(0, Math.floor(bounds.x) - pad);
  const ry = Math.max(0, Math.floor(bounds.y) - pad);
  const rx2 = Math.min(width, Math.ceil(bounds.x + bounds.w) + pad);
  const ry2 = Math.min(height, Math.ceil(bounds.y + bounds.h) + pad);
  const rw = rx2 - rx;
  const rh = ry2 - ry;
  if (rw <= 0 || rh <= 0) return null;
  return { x: rx, y: ry, w: rw, h: rh };
}

/**
 * Applies continuous 0..255 Gaussian-approximated feathering (3-pass separable box blur)
 * to a cropped grayscale mask RGBA ROI WITHOUT binary 128 thresholding.
 * Convention: 0 = fully selected, 255 = unmasked.
 */
export function applyFeatherToRoiRgba(
  roiRgba: Uint8ClampedArray,
  rw: number,
  rh: number,
  radius: number
): { rgba: Uint8ClampedArray; localBounds: Rect | null } {
  if (rw <= 0 || rh <= 0) {
    return { rgba: new Uint8ClampedArray(0), localBounds: null };
  }

  const r = Math.max(0, Math.min(MAX_CONTINUOUS_FEATHER_RADIUS, Math.round(radius)));
  const total = rw * rh;
  const out = new Uint8ClampedArray(total * 4);

  if (r <= 0) {
    out.set(roiRgba);
    return { rgba: out, localBounds: computeMaskBoundsFromRgba(out, rw, rh) };
  }

  const gray = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    gray[i] = roiRgba[i * 4];
  }

  // Three passes of O(N) sliding-window box blur closely approximate a continuous Gaussian blur
  const passR = Math.max(1, Math.round(r * 0.5));
  const pass1 = boxBlurGray(gray, rw, rh, passR, MAX_CONTINUOUS_FEATHER_RADIUS);
  const pass2 = boxBlurGray(pass1, rw, rh, passR, MAX_CONTINUOUS_FEATHER_RADIUS);
  const blurred = boxBlurGray(pass2, rw, rh, passR, MAX_CONTINUOUS_FEATHER_RADIUS);

  let minX = rw;
  let minY = rh;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < rh; y++) {
    const row = y * rw;
    for (let x = 0; x < rw; x++) {
      const val = blurred[row + x];
      const off = (row + x) * 4;
      out[off] = val;
      out[off + 1] = val;
      out[off + 2] = val;
      out[off + 3] = 255;
      if (val < 250) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const localBounds =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : null;

  return { rgba: out, localBounds };
}

/**
 * Applies continuous 0..255 feathering to a full grayscale mask RGBA buffer.
 * Preserves smooth grayscale transitions (no binary 128 threshold).
 */
export function applyFeatherToMaskRgba(
  maskRgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
  knownBounds?: Rect | null
): { rgba: Uint8ClampedArray; dirtyRect: Rect | null; nextBounds: Rect | null } {
  const out = new Uint8ClampedArray(maskRgba);
  const bounds = knownBounds !== undefined ? knownBounds : computeMaskBoundsFromRgba(maskRgba, width, height);
  const r = Math.max(0, Math.min(MAX_CONTINUOUS_FEATHER_RADIUS, Math.round(radius)));
  if (!bounds || r <= 0) {
    return { rgba: out, dirtyRect: null, nextBounds: bounds };
  }

  const dirtyRect = computeFeatherDirtyRect(bounds, width, height, r);
  if (!dirtyRect) {
    return { rgba: out, dirtyRect: null, nextBounds: bounds };
  }

  const { x: rx, y: ry, w: rw, h: rh } = dirtyRect;
  const roi = new Uint8ClampedArray(rw * rh * 4);
  const rowBytes = rw * 4;
  for (let y = 0; y < rh; y++) {
    const srcStart = ((ry + y) * width + rx) * 4;
    roi.set(maskRgba.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }

  const { rgba: featheredRoi, localBounds } = applyFeatherToRoiRgba(roi, rw, rh, r);
  for (let y = 0; y < rh; y++) {
    const dstStart = ((ry + y) * width + rx) * 4;
    out.set(featheredRoi.subarray(y * rowBytes, (y + 1) * rowBytes), dstStart);
  }

  const nextBounds = localBounds
    ? { x: rx + localBounds.x, y: ry + localBounds.y, w: localBounds.w, h: localBounds.h }
    : null;
  return { rgba: out, dirtyRect, nextBounds };
}

/**
 * Applies continuous 0..255 feathering directly onto a mask CanvasRenderingContext2D.
 */
export function applyFeatherToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  radius: number,
  knownBounds?: Rect | null
): { dirtyRect: Rect | null; nextBounds: Rect | null } {
  const r = Math.max(0, Math.min(MAX_CONTINUOUS_FEATHER_RADIUS, Math.round(radius)));
  if (width <= 0 || height <= 0 || r <= 0) {
    return { dirtyRect: null, nextBounds: knownBounds ?? null };
  }

  if (knownBounds) {
    const dirtyRect = computeFeatherDirtyRect(knownBounds, width, height, r);
    if (!dirtyRect) return { dirtyRect: null, nextBounds: null };
    const roiImg = ctx.getImageData(dirtyRect.x, dirtyRect.y, dirtyRect.w, dirtyRect.h);
    const { rgba, localBounds } = applyFeatherToRoiRgba(roiImg.data, dirtyRect.w, dirtyRect.h, r);
    roiImg.data.set(rgba);
    ctx.putImageData(roiImg, dirtyRect.x, dirtyRect.y);
    const nextBounds = localBounds
      ? { x: dirtyRect.x + localBounds.x, y: dirtyRect.y + localBounds.y, w: localBounds.w, h: localBounds.h }
      : null;
    return { dirtyRect, nextBounds };
  }

  const fullImg = ctx.getImageData(0, 0, width, height);
  const bounds = computeMaskBoundsFromRgba(fullImg.data, width, height);
  const dirtyRect = computeFeatherDirtyRect(bounds, width, height, r);
  if (!dirtyRect) return { dirtyRect: null, nextBounds: bounds };

  const { x: rx, y: ry, w: rw, h: rh } = dirtyRect;
  const roi = new Uint8ClampedArray(rw * rh * 4);
  const rowBytes = rw * 4;
  for (let y = 0; y < rh; y++) {
    const srcStart = ((ry + y) * width + rx) * 4;
    roi.set(fullImg.data.subarray(srcStart, srcStart + rowBytes), y * rowBytes);
  }
  const { rgba, localBounds } = applyFeatherToRoiRgba(roi, rw, rh, r);
  for (let y = 0; y < rh; y++) {
    const dstStart = ((ry + y) * width + rx) * 4;
    fullImg.data.set(rgba.subarray(y * rowBytes, (y + 1) * rowBytes), dstStart);
  }
  ctx.putImageData(fullImg, 0, 0, rx, ry, rw, rh);
  const nextBounds = localBounds
    ? { x: rx + localBounds.x, y: ry + localBounds.y, w: localBounds.w, h: localBounds.h }
    : null;
  return { dirtyRect, nextBounds };
}

function generateLinearGradientMaskWithBounds(
  width: number,
  height: number,
  start: Point,
  end: Point,
  feather = 0,
  inverted = false
): { rgba: Uint8ClampedArray; nextBounds: Rect | null } {
  if (width <= 0 || height <= 0) {
    return { rgba: new Uint8ClampedArray(0), nextBounds: null };
  }
  const out = new Uint8ClampedArray(width * height * 4);

  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const len = Math.hypot(dx, dy);
  const safeFeather = Math.max(0, Number.isFinite(feather) ? feather : 0);

  if (len < 1e-4) {
    const v = inverted ? 255 : 0;
    for (let i = 0; i < out.length; i += 4) {
      out[i] = v;
      out[i + 1] = v;
      out[i + 2] = v;
      out[i + 3] = 255;
    }
    return {
      rgba: out,
      nextBounds: v < 250 ? { x: 0, y: 0, w: width, h: height } : null
    };
  }

  const ux = dx / len;
  const uy = dy / len;
  // Feather expands the transition band symmetrically around [0, len]
  const tStart = -safeFeather;
  const tSpan = Math.max(1e-4, len + safeFeather * 2);
  const invSpan = 1 / tSpan;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const relY = y - start.y;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const proj = (x - start.x) * ux + relY * uy;
      let t = (proj - tStart) * invSpan;
      if (t <= 0) t = 0;
      else if (t >= 1) t = 1;
      // Smoothstep falloff for continuous transition
      const s = t * t * (3 - 2 * t);
      const val = inverted ? Math.round((1 - s) * 255) : Math.round(s * 255);
      const off = (rowOff + x) * 4;
      out[off] = val;
      out[off + 1] = val;
      out[off + 2] = val;
      out[off + 3] = 255;
      if (val < 250) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const nextBounds =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : null;

  return { rgba: out, nextBounds };
}

/**
 * Generates a continuous 0..255 grayscale linear gradient mask RGBA buffer.
 * Convention: 0 = fully selected (at `start`), 255 = unmasked (at `end`).
 * Smoothstep interpolation creates natural feathered transitions with no binary 128 edges.
 */
export function generateLinearGradientMaskRgba(
  width: number,
  height: number,
  start: Point,
  end: Point,
  feather = 0,
  inverted = false
): Uint8ClampedArray {
  return generateLinearGradientMaskWithBounds(width, height, start, end, feather, inverted).rgba;
}

/**
 * Renders a continuous 0..255 grayscale linear gradient mask onto a CanvasRenderingContext2D.
 */
export function applyLinearGradientToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  start: Point,
  end: Point,
  feather = 0,
  inverted = false
): { dirtyRect: Rect | null; nextBounds: Rect | null } {
  if (width <= 0 || height <= 0) {
    return { dirtyRect: null, nextBounds: null };
  }
  const { rgba, nextBounds } = generateLinearGradientMaskWithBounds(
    width,
    height,
    start,
    end,
    feather,
    inverted
  );
  const img = ctx.createImageData(width, height);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  const full: Rect = { x: 0, y: 0, w: width, h: height };
  return { dirtyRect: full, nextBounds };
}

export interface RadialGradientEllipseOptions {
  radiusX?: number;
  radiusY?: number;
  rotationDeg?: number;
}

function generateRadialGradientMaskWithBounds(
  width: number,
  height: number,
  center: Point,
  radius: number,
  feather: number,
  inverted = false,
  ellipse?: RadialGradientEllipseOptions
): { rgba: Uint8ClampedArray; nextBounds: Rect | null } {
  if (width <= 0 || height <= 0) {
    return { rgba: new Uint8ClampedArray(0), nextBounds: null };
  }
  const out = new Uint8ClampedArray(width * height * 4);

  const baseR = Math.max(0, Number.isFinite(radius) ? radius : 0);
  const rx = Math.max(0, Number.isFinite(ellipse?.radiusX) ? ellipse!.radiusX! : baseR);
  const ry = Math.max(0, Number.isFinite(ellipse?.radiusY) ? ellipse!.radiusY! : baseR);
  const featherSpan = Math.max(0, Number.isFinite(feather) ? feather : 0);
  const outerRx = rx + featherSpan;
  const outerRy = ry + featherSpan;
  const rotDeg = Number.isFinite(ellipse?.rotationDeg) ? ellipse!.rotationDeg! : 0;
  const rotRad = (rotDeg * Math.PI) / 180;
  const cosA = Math.cos(rotRad);
  const sinA = Math.sin(rotRad);

  const hasInner = rx > 1e-4 && ry > 1e-4;
  const invRx = hasInner ? 1 / rx : 0;
  const invRy = hasInner ? 1 / ry : 0;
  const hasOuter = outerRx > 1e-4 && outerRy > 1e-4;
  const invOuterRx = hasOuter ? 1 / outerRx : 0;
  const invOuterRy = hasOuter ? 1 / outerRy : 0;

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const dy = y - center.y;
    const dySinA = dy * sinA;
    const dyCosA = dy * cosA;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const dx = x - center.x;
      // Rotate pixel offset by -rotationDeg into the ellipse's local frame
      const lx = dx * cosA + dySinA;
      const ly = -dx * sinA + dyCosA;

      let s: number;
      if (hasInner) {
        const ix = lx * invRx;
        const iy = ly * invRy;
        const innerNormSq = ix * ix + iy * iy;
        if (innerNormSq <= 1) {
          s = 0;
        } else if (featherSpan <= 1e-4 || !hasOuter) {
          s = 1;
        } else {
          const ox = lx * invOuterRx;
          const oy = ly * invOuterRy;
          const outerNormSq = ox * ox + oy * oy;
          if (outerNormSq >= 1) {
            s = 1;
          } else {
            const uIn = 1 / Math.sqrt(innerNormSq);
            const uOut = 1 / Math.sqrt(outerNormSq);
            const span = uOut - uIn;
            const t = span > 1e-9 ? Math.max(0, Math.min(1, (1 - uIn) / span)) : 1;
            s = t * t * (3 - 2 * t);
          }
        }
      } else if (featherSpan <= 1e-4 || !hasOuter) {
        s = lx === 0 && ly === 0 ? 0 : 1;
      } else {
        const ox = lx * invOuterRx;
        const oy = ly * invOuterRy;
        const outerNormSq = ox * ox + oy * oy;
        if (outerNormSq >= 1) {
          s = 1;
        } else {
          const t = Math.sqrt(outerNormSq);
          s = t * t * (3 - 2 * t);
        }
      }

      const val = inverted ? Math.round((1 - s) * 255) : Math.round(s * 255);
      const off = (rowOff + x) * 4;
      out[off] = val;
      out[off + 1] = val;
      out[off + 2] = val;
      out[off + 3] = 255;
      if (val < 250) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const nextBounds =
    maxX >= minX && maxY >= minY
      ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
      : null;

  return { rgba: out, nextBounds };
}

/**
 * Generates a continuous 0..255 grayscale radial gradient mask RGBA buffer.
 * Supports elliptical radii (`radiusX`, `radiusY`) and clockwise rotation (`rotationDeg`),
 * falling back to circular `radius` with `0°` rotation when `ellipse` options are omitted.
 * Convention: 0 = fully selected inside the rotated inner ellipse, smoothstep falloff across
 * the feather band to the outer ellipse `(rx + feather, ry + feather)`, 255 = unmasked outside.
 */
export function generateRadialGradientMaskRgba(
  width: number,
  height: number,
  center: Point,
  radius: number,
  feather: number,
  inverted = false,
  ellipse?: RadialGradientEllipseOptions
): Uint8ClampedArray {
  return generateRadialGradientMaskWithBounds(
    width,
    height,
    center,
    radius,
    feather,
    inverted,
    ellipse
  ).rgba;
}

/**
 * Renders a continuous 0..255 grayscale radial gradient mask onto a CanvasRenderingContext2D.
 */
export function applyRadialGradientToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  center: Point,
  radius: number,
  feather: number,
  inverted = false,
  ellipse?: RadialGradientEllipseOptions
): { dirtyRect: Rect | null; nextBounds: Rect | null } {
  if (width <= 0 || height <= 0) {
    return { dirtyRect: null, nextBounds: null };
  }
  const { rgba, nextBounds } = generateRadialGradientMaskWithBounds(
    width,
    height,
    center,
    radius,
    feather,
    inverted,
    ellipse
  );
  const img = ctx.createImageData(width, height);
  img.data.set(rgba);
  ctx.putImageData(img, 0, 0);
  const full: Rect = { x: 0, y: 0, w: width, h: height };
  return { dirtyRect: full, nextBounds };
}

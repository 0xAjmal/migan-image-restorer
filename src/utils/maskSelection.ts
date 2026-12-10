import type { MorphOp, SelectionMode } from "../types/document";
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

/**
 * 4-connected contiguous flood-fill from (seedX, seedY) using perceptual color distance.
 * Returns a tightly bounded MaskPatch or null if seed is out of bounds.
 */
export function computeFloodFillMask(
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
  const seedIdx = sy * width + sx;
  const seedOff = seedIdx * 4;
  const sr = imageRgba[seedOff];
  const sg = imageRgba[seedOff + 1];
  const sb = imageRgba[seedOff + 2];
  const sa = imageRgba[seedOff + 3];
  const { threshold, thresholdSq9 } = colorThresholdSq9(tolerance);

  const visited = new Uint8Array(total);
  const matched = new Uint8Array(total);
  const queue = new Int32Array(total);

  let head = 0;
  let tail = 0;
  visited[seedIdx] = 1;
  matched[seedIdx] = 1;
  queue[tail++] = seedIdx;

  let minX = sx;
  let maxX = sx;
  let minY = sy;
  let maxY = sy;

  while (head < tail) {
    const cur = queue[head++];
    const x = cur % width;
    const y = (cur - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;

    // Left
    if (x > 0) {
      const n = cur - 1;
      if (!visited[n]) {
        visited[n] = 1;
        if (isColorWithinThreshold(imageRgba, n * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
          matched[n] = 1;
          queue[tail++] = n;
        }
      }
    }
    // Right
    if (x + 1 < width) {
      const n = cur + 1;
      if (!visited[n]) {
        visited[n] = 1;
        if (isColorWithinThreshold(imageRgba, n * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
          matched[n] = 1;
          queue[tail++] = n;
        }
      }
    }
    // Up
    if (y > 0) {
      const n = cur - width;
      if (!visited[n]) {
        visited[n] = 1;
        if (isColorWithinThreshold(imageRgba, n * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
          matched[n] = 1;
          queue[tail++] = n;
        }
      }
    }
    // Down
    if (y + 1 < height) {
      const n = cur + width;
      if (!visited[n]) {
        visited[n] = 1;
        if (isColorWithinThreshold(imageRgba, n * 4, sr, sg, sb, sa, threshold, thresholdSq9)) {
          matched[n] = 1;
          queue[tail++] = n;
        }
      }
    }
  }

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
function boxBlurGray(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const r = Math.max(1, Math.min(24, Math.round(radius)));
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    let sum = 0;
    let count = 0;
    for (let x = 0; x <= Math.min(r, w - 1); x++) {
      sum += src[rowOff + x];
      count++;
    }
    for (let x = 0; x < w; x++) {
      tmp[rowOff + x] = Math.round(sum / count);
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

  // Vertical pass
  for (let x = 0; x < w; x++) {
    let sum = 0;
    let count = 0;
    for (let y = 0; y <= Math.min(r, h - 1); y++) {
      sum += tmp[y * w + x];
      count++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = Math.round(sum / count);
      const addY = y + r + 1;
      if (addY < h) {
        sum += tmp[addY * w + x];
        count++;
      }
      const remY = y - r;
      if (remY >= 0) {
        sum -= tmp[remY * w + x];
        count--;
      }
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

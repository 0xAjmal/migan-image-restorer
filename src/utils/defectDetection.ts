import type { Rect } from "./maskRoi";
import type { MaskPatch } from "./maskSelection";

export type DefectPolarity = "both" | "bright" | "dark";

export interface DefectDetectionOptions {
  polarity: DefectPolarity;
  /** 0..100: higher values detect fainter defects; 0 detects nothing. */
  sensitivity: number;
  /** 1..16 px: maximum defect width/diameter in pixels. */
  maxSize: number;
  /** Boost thin elongated hairline scratches via directional line-opening filters. */
  scratchBoost: boolean;
  /** Optional bounding rectangle to restrict detection. */
  scopeRect?: Rect | null;
}

export type DefectResponseMapOptions = Omit<DefectDetectionOptions, "sensitivity">;

export interface DefectResponseMap {
  response: Uint8Array;
  opaque: Uint8Array;
  ww: number;
  wh: number;
  sx0: number;
  sy0: number;
  sw: number;
  sh: number;
  localX0: number;
  localY0: number;
}

export interface DefectDetectionResult {
  patch: MaskPatch | null;
  regionCount: number;
}

export function normalizeDefectMaxSize(maxSize: number): number {
  return Math.max(1, Math.min(16, Math.round(maxSize)));
}

export function normalizeDefectScopeRect(
  scopeRect: Rect | null | undefined,
  width: number,
  height: number
): Rect | null {
  if (!scopeRect) return null;
  const clampedW = Math.max(0, width);
  const clampedH = Math.max(0, height);
  const sx0 = Math.max(0, Math.min(clampedW, Math.floor(scopeRect.x)));
  const sy0 = Math.max(0, Math.min(clampedH, Math.floor(scopeRect.y)));
  const sx1 = Math.max(sx0, Math.min(clampedW, Math.ceil(scopeRect.x + scopeRect.w)));
  const sy1 = Math.max(sy0, Math.min(clampedH, Math.ceil(scopeRect.y + scopeRect.h)));
  return { x: sx0, y: sy0, w: sx1 - sx0, h: sy1 - sy0 };
}

/**
 * 1D van Herk / Gil-Werman O(N) sliding min or max filter over window `2 * radius + 1`
 * with clamped boundary replication.
 */
function filter1DLine(
  src: Uint8Array,
  dst: Uint8Array,
  len: number,
  radius: number,
  isMax: boolean,
  prefix: Uint8Array,
  suffix: Uint8Array
): void {
  if (len <= 0) return;
  const r = Math.max(1, radius);
  const k = 2 * r + 1;

  // Build prefix and suffix blocks of size k
  for (let blockStart = 0; blockStart < len; blockStart += k) {
    const blockEnd = Math.min(len, blockStart + k);
    prefix[blockStart] = src[blockStart];
    if (isMax) {
      for (let i = blockStart + 1; i < blockEnd; i++) {
        const a = prefix[i - 1];
        const b = src[i];
        prefix[i] = a > b ? a : b;
      }
      suffix[blockEnd - 1] = src[blockEnd - 1];
      for (let i = blockEnd - 2; i >= blockStart; i--) {
        const a = suffix[i + 1];
        const b = src[i];
        suffix[i] = a > b ? a : b;
      }
    } else {
      for (let i = blockStart + 1; i < blockEnd; i++) {
        const a = prefix[i - 1];
        const b = src[i];
        prefix[i] = a < b ? a : b;
      }
      suffix[blockEnd - 1] = src[blockEnd - 1];
      for (let i = blockEnd - 2; i >= blockStart; i--) {
        const a = suffix[i + 1];
        const b = src[i];
        suffix[i] = a < b ? a : b;
      }
    }
  }

  for (let i = 0; i < len; i++) {
    const left = i - r < 0 ? 0 : i - r;
    const right = i + r >= len ? len - 1 : i + r;
    const leftBlock = Math.floor(left / k);
    const rightBlock = Math.floor(right / k);
    if (leftBlock === rightBlock) {
      // Only happens when len < k or boundary clamping keeps [left, right] in one block
      let best = src[left];
      if (isMax) {
        for (let j = left + 1; j <= right; j++) {
          if (src[j] > best) best = src[j];
        }
      } else {
        for (let j = left + 1; j <= right; j++) {
          if (src[j] < best) best = src[j];
        }
      }
      dst[i] = best;
    } else {
      const a = suffix[left];
      const b = prefix[right];
      dst[i] = isMax ? (a > b ? a : b) : a < b ? a : b;
    }
  }
}

/**
 * Separable 2D box morphological erosion (isMax=false) or dilation (isMax=true) in O(w * h).
 */
function morph2DBox(
  src: Uint8Array,
  w: number,
  h: number,
  radius: number,
  isMax: boolean,
  scratch: Uint8Array,
  out: Uint8Array
): void {
  const maxDim = Math.max(w, h);
  const lineIn = new Uint8Array(maxDim);
  const lineOut = new Uint8Array(maxDim);
  const prefix = new Uint8Array(maxDim);
  const suffix = new Uint8Array(maxDim);

  // Horizontal pass
  for (let y = 0; y < h; y++) {
    const rowOff = y * w;
    lineIn.set(src.subarray(rowOff, rowOff + w), 0);
    filter1DLine(lineIn, lineOut, w, radius, isMax, prefix, suffix);
    scratch.set(lineOut.subarray(0, w), rowOff);
  }

  // Vertical pass
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) {
      lineIn[y] = scratch[y * w + x];
    }
    filter1DLine(lineIn, lineOut, h, radius, isMax, prefix, suffix);
    for (let y = 0; y < h; y++) {
      out[y * w + x] = lineOut[y];
    }
  }
}

/**
 * Applies a 1D morphological opening (erode then dilate) along a line direction (dx, dy)
 * and accumulates pixel-wise max into `dest`.
 */
function accumulateDirectionalLineOpen(
  src: Uint8Array,
  w: number,
  h: number,
  dx: number,
  dy: number,
  halfLen: number,
  dest: Uint8Array,
  lineIn: Uint8Array,
  lineTmp: Uint8Array,
  lineOut: Uint8Array,
  prefix: Uint8Array,
  suffix: Uint8Array
): void {
  const processRay = (startX: number, startY: number) => {
    let len = 0;
    let x = startX;
    let y = startY;
    while (x >= 0 && x < w && y >= 0 && y < h) {
      lineIn[len++] = src[y * w + x];
      x += dx;
      y += dy;
    }
    if (len < 3) return;
    const effR = Math.min(halfLen, (len - 1) >> 1);
    if (effR < 1) return;

    // 1D opening: erode then dilate
    filter1DLine(lineIn, lineTmp, len, effR, false, prefix, suffix);
    filter1DLine(lineTmp, lineOut, len, effR, true, prefix, suffix);

    x = startX;
    y = startY;
    for (let i = 0; i < len; i++) {
      const idx = y * w + x;
      const v = lineOut[i];
      if (v > dest[idx]) dest[idx] = v;
      x += dx;
      y += dy;
    }
  };

  if (dx === 1 && dy === 0) {
    for (let y = 0; y < h; y++) processRay(0, y);
  } else if (dx === 0 && dy === 1) {
    for (let x = 0; x < w; x++) processRay(x, 0);
  } else if (dx === 1 && dy === 1) {
    for (let x = 0; x < w; x++) processRay(x, 0);
    for (let y = 1; y < h; y++) processRay(0, y);
  } else if (dx === -1 && dy === 1) {
    for (let x = 0; x < w; x++) processRay(x, 0);
    for (let y = 1; y < h; y++) processRay(w - 1, y);
  }
}

function createEmptyDefectResponseMap(): DefectResponseMap {
  return {
    response: new Uint8Array(0),
    opaque: new Uint8Array(0),
    ww: 0,
    wh: 0,
    sx0: 0,
    sy0: 0,
    sw: 0,
    sh: 0,
    localX0: 0,
    localY0: 0
  };
}

/**
 * Computes the sensitivity-independent morphological response map (luma, opaque mask,
 * 2D box top-hat/bottom-hat passes, and optional 4-orientation directional line-opening passes).
 */
export function computeDefectResponseMap(
  imageRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: DefectResponseMapOptions
): DefectResponseMap {
  if (width <= 0 || height <= 0) {
    return createEmptyDefectResponseMap();
  }

  const maxSize = normalizeDefectMaxSize(options.maxSize);
  const radius = Math.max(1, Math.min(8, Math.ceil(maxSize / 2)));
  const scratchHalfLen = Math.max(3, Math.min(12, maxSize + 2));

  // Determine active scope region in full-image coordinates
  let sx0 = 0;
  let sy0 = 0;
  let sx1 = width;
  let sy1 = height;
  const normalizedScope = normalizeDefectScopeRect(options.scopeRect, width, height);
  if (normalizedScope) {
    sx0 = normalizedScope.x;
    sy0 = normalizedScope.y;
    sx1 = normalizedScope.x + normalizedScope.w;
    sy1 = normalizedScope.y + normalizedScope.h;
    if (sx1 <= sx0 || sy1 <= sy0) {
      return createEmptyDefectResponseMap();
    }
  }

  // Pad working window so morphological boundaries are accurate near scope edges
  const pad = options.scratchBoost ? Math.max(radius, scratchHalfLen) + 1 : radius + 1;
  const wx0 = Math.max(0, sx0 - pad);
  const wy0 = Math.max(0, sy0 - pad);
  const wx1 = Math.min(width, sx1 + pad);
  const wy1 = Math.min(height, sy1 + pad);
  const ww = wx1 - wx0;
  const wh = wy1 - wy0;
  const total = ww * wh;

  const luma = new Uint8Array(total);
  const opaque = new Uint8Array(total);
  for (let y = 0; y < wh; y++) {
    const srcRow = (wy0 + y) * width + wx0;
    const dstRow = y * ww;
    for (let x = 0; x < ww; x++) {
      const off = (srcRow + x) * 4;
      const a = imageRgba[off + 3];
      opaque[dstRow + x] = a >= 16 ? 1 : 0;
      luma[dstRow + x] = (77 * imageRgba[off] + 150 * imageRgba[off + 1] + 29 * imageRgba[off + 2]) >> 8;
    }
  }

  const scratch = new Uint8Array(total);
  const bufA = new Uint8Array(total);
  const bufB = new Uint8Array(total);
  const response = new Uint8Array(total);

  const wantBright = options.polarity === "both" || options.polarity === "bright";
  const wantDark = options.polarity === "both" || options.polarity === "dark";

  let brightTopHat: Uint8Array | null = null;
  let darkBottomHat: Uint8Array | null = null;

  if (wantBright) {
    // Opening = dilate(erode(luma, r), r); white top-hat = luma - opening
    morph2DBox(luma, ww, wh, radius, false, scratch, bufA);
    morph2DBox(bufA, ww, wh, radius, true, scratch, bufB);
    brightTopHat = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      const diff = luma[i] - bufB[i];
      const val = diff > 0 ? diff : 0;
      brightTopHat[i] = val;
      if (val > response[i]) response[i] = val;
    }
  }

  if (wantDark) {
    // Closing = erode(dilate(luma, r), r); black bottom-hat = closing - luma
    morph2DBox(luma, ww, wh, radius, true, scratch, bufA);
    morph2DBox(bufA, ww, wh, radius, false, scratch, bufB);
    darkBottomHat = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      const diff = bufB[i] - luma[i];
      const val = diff > 0 ? diff : 0;
      darkBottomHat[i] = val;
      if (val > response[i]) response[i] = val;
    }
  }

  if (options.scratchBoost) {
    const maxRay = Math.max(ww, wh);
    const lineIn = new Uint8Array(maxRay);
    const lineTmp = new Uint8Array(maxRay);
    const lineOut = new Uint8Array(maxRay);
    const prefix = new Uint8Array(maxRay);
    const suffix = new Uint8Array(maxRay);
    const lineResp = new Uint8Array(total);

    const accumulateFor = (hat: Uint8Array) => {
      accumulateDirectionalLineOpen(hat, ww, wh, 1, 0, scratchHalfLen, lineResp, lineIn, lineTmp, lineOut, prefix, suffix);
      accumulateDirectionalLineOpen(hat, ww, wh, 0, 1, scratchHalfLen, lineResp, lineIn, lineTmp, lineOut, prefix, suffix);
      accumulateDirectionalLineOpen(hat, ww, wh, 1, 1, scratchHalfLen, lineResp, lineIn, lineTmp, lineOut, prefix, suffix);
      accumulateDirectionalLineOpen(hat, ww, wh, -1, 1, scratchHalfLen, lineResp, lineIn, lineTmp, lineOut, prefix, suffix);
    };

    if (brightTopHat) accumulateFor(brightTopHat);
    if (darkBottomHat) accumulateFor(darkBottomHat);

    for (let i = 0; i < total; i++) {
      const boosted = Math.min(255, Math.round(lineResp[i] * 1.85));
      if (boosted > response[i]) response[i] = boosted;
    }
  }

  return {
    response,
    opaque,
    ww,
    wh,
    sx0,
    sy0,
    sw: sx1 - sx0,
    sh: sy1 - sy0,
    localX0: sx0 - wx0,
    localY0: sy0 - wy0
  };
}

/**
 * Applies the sensitivity threshold curve to a precomputed DefectResponseMap,
 * trims the tight bounding box, and counts 8-connected defect regions.
 */
export function thresholdDefectResponseMap(
  responseMap: DefectResponseMap,
  sensitivity: number
): DefectDetectionResult {
  const clampedSensitivity = Math.max(0, Math.min(100, sensitivity));
  const { response, opaque, ww, sx0, sy0, sw, sh, localX0, localY0 } = responseMap;
  if (!(clampedSensitivity > 0) || sw <= 0 || sh <= 0) {
    return { patch: null, regionCount: 0 };
  }

  // Sensitivity curve: 100 -> threshold 8, 62 -> threshold 38, 1 -> threshold 118
  const threshold = Math.round(8 + Math.pow((100 - clampedSensitivity) / 100, 1.35) * 112);

  // Threshold inside the unpadded scope region and compute tight bounding box
  const mask = new Uint8Array(sw * sh);
  let minX = sw;
  let minY = sh;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < sh; y++) {
    const wRow = (localY0 + y) * ww + localX0;
    const mRow = y * sw;
    for (let x = 0; x < sw; x++) {
      const wIdx = wRow + x;
      if (opaque[wIdx] && response[wIdx] >= threshold) {
        mask[mRow + x] = 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { patch: null, regionCount: 0 };
  }

  // Tightly trim patch to non-zero bounding box
  const rectW = maxX - minX + 1;
  const rectH = maxY - minY + 1;
  const data = new Uint8Array(rectW * rectH);
  for (let y = 0; y < rectH; y++) {
    const srcOff = (minY + y) * sw + minX;
    data.set(mask.subarray(srcOff, srcOff + rectW), y * rectW);
  }

  // Count 8-connected defect regions inside the tight bounding box
  const visited = new Uint8Array(rectW * rectH);
  const queue = new Int32Array(rectW * rectH);
  let regionCount = 0;

  for (let idx = 0; idx < data.length; idx++) {
    if (!data[idx] || visited[idx]) continue;
    regionCount++;
    let head = 0;
    let tail = 0;
    queue[tail++] = idx;
    visited[idx] = 1;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % rectW;
      const cy = (cur - cx) / rectW;
      const ny0 = cy > 0 ? cy - 1 : 0;
      const ny1 = cy + 1 < rectH ? cy + 1 : rectH - 1;
      const nx0 = cx > 0 ? cx - 1 : 0;
      const nx1 = cx + 1 < rectW ? cx + 1 : rectW - 1;

      for (let ny = ny0; ny <= ny1; ny++) {
        const row = ny * rectW;
        for (let nx = nx0; nx <= nx1; nx++) {
          const nIdx = row + nx;
          if (data[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[tail++] = nIdx;
          }
        }
      }
    }
  }

  return {
    patch: {
      rect: { x: sx0 + minX, y: sy0 + minY, w: rectW, h: rectH },
      data
    },
    regionCount
  };
}

/**
 * Deterministic CPU dust & scratch detector using morphological top-hat (bright specks),
 * bottom-hat (dark specks), and 4-orientation directional line-opening filters for hairline scratches.
 * Returns a tightly bounded MaskPatch and connected defect region count.
 */
export function detectDustAndScratches(
  imageRgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: DefectDetectionOptions
): DefectDetectionResult {
  const sensitivity = Math.max(0, Math.min(100, options.sensitivity));
  if (width <= 0 || height <= 0 || !(sensitivity > 0)) {
    return { patch: null, regionCount: 0 };
  }

  const responseMap = computeDefectResponseMap(imageRgba, width, height, options);
  return thresholdDefectResponseMap(responseMap, sensitivity);
}

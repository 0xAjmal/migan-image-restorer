import { createAbortError } from "./abortError";
import type { RetouchTileCache } from "./retouchTileCache";

/**
 * Pure RGBA compositing helper: blends `repaired` over `original` using `mask`
 * (mask R channel: 0 = full repair, 255 = preserve original) while preserving original alpha.
 */
export function compositeMaskedRegion(
  originalRgba: Uint8ClampedArray,
  repairedRgba: Uint8ClampedArray,
  maskRgba: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(originalRgba.length);
  for (let p = 0; p < originalRgba.length; p += 4) {
    const alpha = 1 - maskRgba[p] / 255;
    if (alpha <= 0) {
      out[p] = originalRgba[p];
      out[p + 1] = originalRgba[p + 1];
      out[p + 2] = originalRgba[p + 2];
      out[p + 3] = originalRgba[p + 3];
    } else if (alpha >= 1) {
      out[p] = repairedRgba[p];
      out[p + 1] = repairedRgba[p + 1];
      out[p + 2] = repairedRgba[p + 2];
      out[p + 3] = 255;
    } else {
      out[p] = Math.round(originalRgba[p] * (1 - alpha) + repairedRgba[p] * alpha);
      out[p + 1] = Math.round(originalRgba[p + 1] * (1 - alpha) + repairedRgba[p + 1] * alpha);
      out[p + 2] = Math.round(originalRgba[p + 2] * (1 - alpha) + repairedRgba[p + 2] * alpha);
      out[p + 3] = Math.round(originalRgba[p + 3] * (1 - alpha) + 255 * alpha);
    }
  }
  return out;
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const INV_2P32 = 1 / 4294967296;
const LUM_R_WEIGHT = 0.299 / 255;
const LUM_G_WEIGHT = 0.587 / 255;
const LUM_B_WEIGHT = 0.114 / 255;
const CLAMP_OFFSET = 512;
const CLAMP_LUT = (() => {
  const lut = new Uint8Array(2048);
  for (let i = 0; i < 2048; i++) {
    const v = i - CLAMP_OFFSET;
    lut[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return lut;
})();

interface SharpenAndGrainState {
  srcRgba: Uint8ClampedArray;
  out: Uint8ClampedArray<ArrayBuffer>;
  srcU32: Uint32Array | null;
  outU32: Uint32Array | null;
  maskU32: Uint32Array | null;
  w: number;
  h: number;
  amount: number;
  amount16: number;
  grainAmp: number;
  hasDetail: boolean;
  hasGrain: boolean;
  maskRgba?: Uint8ClampedArray;
  ringRB: [Uint32Array, Uint32Array, Uint32Array] | null;
  ringG: [Uint16Array, Uint16Array, Uint16Array] | null;
  ringFallback: [Uint16Array, Uint16Array, Uint16Array] | null;
  seed: number;
}

/**
 * Computes horizontal [1, 2, 1] weighted RGB sums for row `y` with clamped border indices
 * (`x = 0` and `x = w - 1`) using SWAR packing: R and B in 16-bit lanes of `dstRB` (`r | (b << 16)`),
 * and G in `dstG`. Each source pixel is read once via `Uint32Array`.
 */
function computeHorizontalRowSwar(
  srcU32: Uint32Array,
  w: number,
  y: number,
  dstRB: Uint32Array,
  dstG: Uint16Array
): void {
  let p = y * w;
  if (w === 1) {
    const px = srcU32[p];
    dstRB[0] = (px & 0x00ff00ff) << 2;
    dstG[0] = ((px >>> 8) & 255) << 2;
    return;
  }

  const endP = p + w - 1;
  let px = srcU32[p];
  let pRB = px & 0x00ff00ff;
  let pG = (px >>> 8) & 255;
  let cRB = pRB;
  let cG = pG;
  p++;
  px = srcU32[p];
  let nRB = px & 0x00ff00ff;
  let nG = (px >>> 8) & 255;

  // x = 0 (xm = 0 -> p === c)
  dstRB[0] = pRB + (cRB << 1) + nRB;
  dstG[0] = pG + (cG << 1) + nG;

  let x = 1;
  while (p < endP) {
    pRB = cRB;
    pG = cG;
    cRB = nRB;
    cG = nG;
    p++;
    px = srcU32[p];
    nRB = px & 0x00ff00ff;
    nG = (px >>> 8) & 255;

    dstRB[x] = pRB + (cRB << 1) + nRB;
    dstG[x] = pG + (cG << 1) + nG;
    x++;
  }

  // x = w - 1 (xp = w - 1 -> right === center === n, left === c)
  dstRB[x] = cRB + (nRB << 1) + nRB;
  dstG[x] = cG + (nG << 1) + nG;
}

/**
 * Byte-wise fallback horizontal [1, 2, 1] pass for unaligned views, big-endian platforms,
 * or extreme parameter ranges outside the CLAMP_LUT window.
 */
function computeHorizontalRowFallback(
  srcRgba: Uint8ClampedArray,
  w: number,
  y: number,
  dst: Uint16Array
): void {
  let idx = y * w * 4;
  if (w === 1) {
    dst[0] = srcRgba[idx] << 2;
    dst[1] = srcRgba[idx + 1] << 2;
    dst[2] = srcRgba[idx + 2] << 2;
    return;
  }

  let p0 = srcRgba[idx];
  let p1 = srcRgba[idx + 1];
  let p2 = srcRgba[idx + 2];
  let c0 = p0;
  let c1 = p1;
  let c2 = p2;
  idx += 4;
  let n0 = srcRgba[idx];
  let n1 = srcRgba[idx + 1];
  let n2 = srcRgba[idx + 2];

  dst[0] = p0 + (c0 << 1) + n0;
  dst[1] = p1 + (c1 << 1) + n1;
  dst[2] = p2 + (c2 << 1) + n2;

  let o = 3;
  const endIdx = (y * w + (w - 1)) * 4;
  while (idx < endIdx) {
    p0 = c0;
    p1 = c1;
    p2 = c2;
    c0 = n0;
    c1 = n1;
    c2 = n2;
    idx += 4;
    n0 = srcRgba[idx];
    n1 = srcRgba[idx + 1];
    n2 = srcRgba[idx + 2];

    dst[o] = p0 + (c0 << 1) + n0;
    dst[o + 1] = p1 + (c1 << 1) + n1;
    dst[o + 2] = p2 + (c2 << 1) + n2;
    o += 3;
  }

  dst[o] = c0 + (n0 << 1) + n0;
  dst[o + 1] = c1 + (n1 << 1) + n1;
  dst[o + 2] = c2 + (n2 << 1) + n2;
}

function createSharpenAndGrainState(
  srcRgba: Uint8ClampedArray,
  out: Uint8ClampedArray<ArrayBuffer>,
  w: number,
  h: number,
  detailPct: number,
  grainPct: number,
  maskRgba?: Uint8ClampedArray
): SharpenAndGrainState {
  const amount = (detailPct / 100) * 1.6;
  const amount16 = amount * 0.0625;
  const grainAmp = (grainPct / 100) * 28;
  const hasDetail = detailPct !== 0;
  const hasGrain = grainAmp > 0;

  const pixelCount = w * h;
  const expectedBytes = pixelCount * 4;
  const canUseFastU32 =
    IS_LITTLE_ENDIAN &&
    w > 0 &&
    h > 0 &&
    Math.abs(amount) * 255 + grainAmp < CLAMP_OFFSET - 8 &&
    srcRgba.byteOffset % 4 === 0 &&
    srcRgba.byteLength >= expectedBytes &&
    out.byteLength >= expectedBytes &&
    (!maskRgba || (maskRgba.byteOffset % 4 === 0 && maskRgba.byteLength >= expectedBytes));

  let srcU32: Uint32Array | null = null;
  let outU32: Uint32Array | null = null;
  let maskU32: Uint32Array | null = null;
  let ringRB: [Uint32Array, Uint32Array, Uint32Array] | null = null;
  let ringG: [Uint16Array, Uint16Array, Uint16Array] | null = null;
  let ringFallback: [Uint16Array, Uint16Array, Uint16Array] | null = null;

  if (canUseFastU32) {
    srcU32 = new Uint32Array(srcRgba.buffer, srcRgba.byteOffset, pixelCount);
    outU32 = new Uint32Array(out.buffer, out.byteOffset, pixelCount);
    if (maskRgba) {
      maskU32 = new Uint32Array(maskRgba.buffer, maskRgba.byteOffset, pixelCount);
    }
    if (hasDetail) {
      ringRB = [new Uint32Array(w), new Uint32Array(w), new Uint32Array(w)];
      ringG = [new Uint16Array(w), new Uint16Array(w), new Uint16Array(w)];
      computeHorizontalRowSwar(srcU32, w, 0, ringRB[0], ringG[0]);
    }
  } else if (hasDetail && w > 0 && h > 0) {
    const rowLen = w * 3;
    ringFallback = [new Uint16Array(rowLen), new Uint16Array(rowLen), new Uint16Array(rowLen)];
    computeHorizontalRowFallback(srcRgba, w, 0, ringFallback[0]);
  }

  return {
    srcRgba,
    out,
    srcU32,
    outU32,
    maskU32,
    w,
    h,
    amount,
    amount16,
    grainAmp,
    hasDetail,
    hasGrain,
    maskRgba,
    ringRB,
    ringG,
    ringFallback,
    seed: 1337
  };
}

function processStripGrainOnlyUnmaskedFast(
  srcU32: Uint32Array,
  outU32: Uint32Array,
  w: number,
  startY: number,
  endY: number,
  grainAmp: number,
  seed: number
): number {
  const clamp = CLAMP_LUT;
  const gBase = grainAmp * 0.35;
  const gMid = grainAmp * 2.6;
  const startP = startY * w;
  const endP = endY * w;
  for (let p = startP; p < endP; p++) {
    const px = srcU32[p];
    const c0 = px & 255;
    const c1 = (px >>> 8) & 255;
    const c2 = (px >>> 16) & 255;

    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const lum = LUM_R_WEIGHT * c0 + LUM_G_WEIGHT * c1 + LUM_B_WEIGHT * c2;
    const g = (Math.floor((seed * INV_2P32 - 0.5) * (gBase + gMid * lum * (1 - lum)) + 0.5) | 0) + CLAMP_OFFSET;

    outU32[p] = clamp[c0 + g] | (clamp[c1 + g] << 8) | (clamp[c2 + g] << 16) | (px & 0xff000000);
  }
  return seed;
}

function processStripSharpenOnlyUnmaskedFast(
  srcU32: Uint32Array,
  outU32: Uint32Array,
  w: number,
  h: number,
  startY: number,
  endY: number,
  amount16: number,
  ringRB: [Uint32Array, Uint32Array, Uint32Array],
  ringG: [Uint16Array, Uint16Array, Uint16Array]
): void {
  const clamp = CLAMP_LUT;
  const hLast = h - 1;
  for (let y = startY; y < endY; y++) {
    if (y < hLast) {
      const nextSlot = (y + 1) % 3;
      computeHorizontalRowSwar(srcU32, w, y + 1, ringRB[nextSlot], ringG[nextSlot]);
    }
    const sT = (y > 0 ? y - 1 : 0) % 3;
    const sM = y % 3;
    const sB = (y < hLast ? y + 1 : hLast) % 3;
    const rbT = ringRB[sT];
    const rbM = ringRB[sM];
    const rbB = ringRB[sB];
    const gT = ringG[sT];
    const gM = ringG[sM];
    const gB = ringG[sB];

    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const px = srcU32[rowOff + x];
      const c0 = px & 255;
      const c1 = (px >>> 8) & 255;
      const c2 = (px >>> 16) & 255;

      const rbSum = rbT[x] + (rbM[x] << 1) + rbB[x];
      const r0 = clamp[(Math.floor(c0 + ((c0 << 4) - (rbSum & 65535)) * amount16 + 0.5) | 0) + CLAMP_OFFSET];
      const r1 = clamp[(Math.floor(c1 + ((c1 << 4) - (gT[x] + (gM[x] << 1) + gB[x])) * amount16 + 0.5) | 0) + CLAMP_OFFSET];
      const r2 = clamp[(Math.floor(c2 + ((c2 << 4) - (rbSum >>> 16)) * amount16 + 0.5) | 0) + CLAMP_OFFSET];

      outU32[rowOff + x] = r0 | (r1 << 8) | (r2 << 16) | (px & 0xff000000);
    }
  }
}

function processStripSharpenAndGrainUnmaskedFast(
  srcU32: Uint32Array,
  outU32: Uint32Array,
  w: number,
  h: number,
  startY: number,
  endY: number,
  amount16: number,
  grainAmp: number,
  ringRB: [Uint32Array, Uint32Array, Uint32Array],
  ringG: [Uint16Array, Uint16Array, Uint16Array],
  seed: number
): number {
  const clamp = CLAMP_LUT;
  const gBase = grainAmp * 0.35;
  const gMid = grainAmp * 2.6;
  const hLast = h - 1;
  for (let y = startY; y < endY; y++) {
    if (y < hLast) {
      const nextSlot = (y + 1) % 3;
      computeHorizontalRowSwar(srcU32, w, y + 1, ringRB[nextSlot], ringG[nextSlot]);
    }
    const sT = (y > 0 ? y - 1 : 0) % 3;
    const sM = y % 3;
    const sB = (y < hLast ? y + 1 : hLast) % 3;
    const rbT = ringRB[sT];
    const rbM = ringRB[sM];
    const rbB = ringRB[sB];
    const gT = ringG[sT];
    const gM = ringG[sM];
    const gB = ringG[sB];

    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const px = srcU32[rowOff + x];
      const c0 = px & 255;
      const c1 = (px >>> 8) & 255;
      const c2 = (px >>> 16) & 255;

      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const lum = LUM_R_WEIGHT * c0 + LUM_G_WEIGHT * c1 + LUM_B_WEIGHT * c2;
      const grain = (seed * INV_2P32 - 0.5) * (gBase + gMid * lum * (1 - lum));

      const rbSum = rbT[x] + (rbM[x] << 1) + rbB[x];
      const r0 = clamp[(Math.floor(c0 + ((c0 << 4) - (rbSum & 65535)) * amount16 + grain + 0.5) | 0) + CLAMP_OFFSET];
      const r1 = clamp[(Math.floor(c1 + ((c1 << 4) - (gT[x] + (gM[x] << 1) + gB[x])) * amount16 + grain + 0.5) | 0) + CLAMP_OFFSET];
      const r2 = clamp[(Math.floor(c2 + ((c2 << 4) - (rbSum >>> 16)) * amount16 + grain + 0.5) | 0) + CLAMP_OFFSET];

      outU32[rowOff + x] = r0 | (r1 << 8) | (r2 << 16) | (px & 0xff000000);
    }
  }
  return seed;
}

function processStripGrainOnlyMaskedFast(
  srcU32: Uint32Array,
  outU32: Uint32Array,
  maskU32: Uint32Array,
  w: number,
  startY: number,
  endY: number,
  grainAmp: number,
  seed: number
): number {
  const clamp = CLAMP_LUT;
  const gBase = grainAmp * 0.35;
  const gMid = grainAmp * 2.6;
  const startP = startY * w;
  const endP = endY * w;
  for (let p = startP; p < endP; p++) {
    const maskVal = maskU32[p] & 255;
    const px = srcU32[p];
    if (maskVal === 255) {
      outU32[p] = px;
      continue;
    }

    const c0 = px & 255;
    const c1 = (px >>> 8) & 255;
    const c2 = (px >>> 16) & 255;

    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const lum = LUM_R_WEIGHT * c0 + LUM_G_WEIGHT * c1 + LUM_B_WEIGHT * c2;
    const g = (Math.floor((seed * INV_2P32 - 0.5) * (gBase + gMid * lum * (1 - lum)) + 0.5) | 0) + CLAMP_OFFSET;

    const e0 = clamp[c0 + g];
    const e1 = clamp[c1 + g];
    const e2 = clamp[c2 + g];

    if (maskVal === 0) {
      outU32[p] = e0 | (e1 << 8) | (e2 << 16) | (px & 0xff000000);
    } else {
      const maskAlpha = 1 - maskVal / 255;
      const invAlpha = 1 - maskAlpha;
      const b0 = (c0 * invAlpha + e0 * maskAlpha + 0.5) | 0;
      const b1 = (c1 * invAlpha + e1 * maskAlpha + 0.5) | 0;
      const b2 = (c2 * invAlpha + e2 * maskAlpha + 0.5) | 0;
      outU32[p] = b0 | (b1 << 8) | (b2 << 16) | (px & 0xff000000);
    }
  }
  return seed;
}

function processStripSharpenOnlyMaskedFast(
  srcU32: Uint32Array,
  outU32: Uint32Array,
  maskU32: Uint32Array,
  w: number,
  h: number,
  startY: number,
  endY: number,
  amount16: number,
  ringRB: [Uint32Array, Uint32Array, Uint32Array],
  ringG: [Uint16Array, Uint16Array, Uint16Array]
): void {
  const clamp = CLAMP_LUT;
  const hLast = h - 1;
  for (let y = startY; y < endY; y++) {
    if (y < hLast) {
      const nextSlot = (y + 1) % 3;
      computeHorizontalRowSwar(srcU32, w, y + 1, ringRB[nextSlot], ringG[nextSlot]);
    }
    const sT = (y > 0 ? y - 1 : 0) % 3;
    const sM = y % 3;
    const sB = (y < hLast ? y + 1 : hLast) % 3;
    const rbT = ringRB[sT];
    const rbM = ringRB[sM];
    const rbB = ringRB[sB];
    const gT = ringG[sT];
    const gM = ringG[sM];
    const gB = ringG[sB];

    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const maskVal = maskU32[rowOff + x] & 255;
      const px = srcU32[rowOff + x];
      if (maskVal === 255) {
        outU32[rowOff + x] = px;
        continue;
      }

      const c0 = px & 255;
      const c1 = (px >>> 8) & 255;
      const c2 = (px >>> 16) & 255;

      const rbSum = rbT[x] + (rbM[x] << 1) + rbB[x];
      const e0 = clamp[(Math.floor(c0 + ((c0 << 4) - (rbSum & 65535)) * amount16 + 0.5) | 0) + CLAMP_OFFSET];
      const e1 = clamp[(Math.floor(c1 + ((c1 << 4) - (gT[x] + (gM[x] << 1) + gB[x])) * amount16 + 0.5) | 0) + CLAMP_OFFSET];
      const e2 = clamp[(Math.floor(c2 + ((c2 << 4) - (rbSum >>> 16)) * amount16 + 0.5) | 0) + CLAMP_OFFSET];

      if (maskVal === 0) {
        outU32[rowOff + x] = e0 | (e1 << 8) | (e2 << 16) | (px & 0xff000000);
      } else {
        const maskAlpha = 1 - maskVal / 255;
        const invAlpha = 1 - maskAlpha;
        const b0 = (c0 * invAlpha + e0 * maskAlpha + 0.5) | 0;
        const b1 = (c1 * invAlpha + e1 * maskAlpha + 0.5) | 0;
        const b2 = (c2 * invAlpha + e2 * maskAlpha + 0.5) | 0;
        outU32[rowOff + x] = b0 | (b1 << 8) | (b2 << 16) | (px & 0xff000000);
      }
    }
  }
}

function processStripSharpenAndGrainMaskedFast(
  srcU32: Uint32Array,
  outU32: Uint32Array,
  maskU32: Uint32Array,
  w: number,
  h: number,
  startY: number,
  endY: number,
  amount16: number,
  grainAmp: number,
  ringRB: [Uint32Array, Uint32Array, Uint32Array],
  ringG: [Uint16Array, Uint16Array, Uint16Array],
  seed: number
): number {
  const clamp = CLAMP_LUT;
  const gBase = grainAmp * 0.35;
  const gMid = grainAmp * 2.6;
  const hLast = h - 1;
  for (let y = startY; y < endY; y++) {
    if (y < hLast) {
      const nextSlot = (y + 1) % 3;
      computeHorizontalRowSwar(srcU32, w, y + 1, ringRB[nextSlot], ringG[nextSlot]);
    }
    const sT = (y > 0 ? y - 1 : 0) % 3;
    const sM = y % 3;
    const sB = (y < hLast ? y + 1 : hLast) % 3;
    const rbT = ringRB[sT];
    const rbM = ringRB[sM];
    const rbB = ringRB[sB];
    const gT = ringG[sT];
    const gM = ringG[sM];
    const gB = ringG[sB];

    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const maskVal = maskU32[rowOff + x] & 255;
      const px = srcU32[rowOff + x];
      if (maskVal === 255) {
        outU32[rowOff + x] = px;
        continue;
      }

      const c0 = px & 255;
      const c1 = (px >>> 8) & 255;
      const c2 = (px >>> 16) & 255;

      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const lum = LUM_R_WEIGHT * c0 + LUM_G_WEIGHT * c1 + LUM_B_WEIGHT * c2;
      const grain = (seed * INV_2P32 - 0.5) * (gBase + gMid * lum * (1 - lum));

      const rbSum = rbT[x] + (rbM[x] << 1) + rbB[x];
      const e0 = clamp[(Math.floor(c0 + ((c0 << 4) - (rbSum & 65535)) * amount16 + grain + 0.5) | 0) + CLAMP_OFFSET];
      const e1 = clamp[(Math.floor(c1 + ((c1 << 4) - (gT[x] + (gM[x] << 1) + gB[x])) * amount16 + grain + 0.5) | 0) + CLAMP_OFFSET];
      const e2 = clamp[(Math.floor(c2 + ((c2 << 4) - (rbSum >>> 16)) * amount16 + grain + 0.5) | 0) + CLAMP_OFFSET];

      if (maskVal === 0) {
        outU32[rowOff + x] = e0 | (e1 << 8) | (e2 << 16) | (px & 0xff000000);
      } else {
        const maskAlpha = 1 - maskVal / 255;
        const invAlpha = 1 - maskAlpha;
        const b0 = (c0 * invAlpha + e0 * maskAlpha + 0.5) | 0;
        const b1 = (c1 * invAlpha + e1 * maskAlpha + 0.5) | 0;
        const b2 = (c2 * invAlpha + e2 * maskAlpha + 0.5) | 0;
        outU32[rowOff + x] = b0 | (b1 << 8) | (b2 << 16) | (px & 0xff000000);
      }
    }
  }
  return seed;
}

function processStripFallback(
  state: SharpenAndGrainState,
  startY: number,
  endY: number
): void {
  const { srcRgba, out, w, h, amount, grainAmp, hasDetail, hasGrain, maskRgba, ringFallback } = state;
  let { seed } = state;
  const rowStride = w * 4;
  const hLast = h - 1;

  for (let y = startY; y < endY; y++) {
    let rTop: Uint16Array | null = null;
    let rMid: Uint16Array | null = null;
    let rBot: Uint16Array | null = null;
    if (hasDetail && ringFallback) {
      if (y < hLast) {
        computeHorizontalRowFallback(srcRgba, w, y + 1, ringFallback[(y + 1) % 3]);
      }
      rTop = ringFallback[(y > 0 ? y - 1 : 0) % 3];
      rMid = ringFallback[y % 3];
      rBot = ringFallback[(y < hLast ? y + 1 : hLast) % 3];
    }

    let idx = y * rowStride;
    const endIdx = idx + rowStride;
    let o = 0;
    for (; idx < endIdx; idx += 4, o += 3) {
      const maskVal = maskRgba ? maskRgba[idx] : 0;
      if (maskVal === 255) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
        continue;
      }

      const c0 = srcRgba[idx];
      const c1 = srcRgba[idx + 1];
      const c2 = srcRgba[idx + 2];

      let grain = 0;
      if (hasGrain) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
        const midWeight = 4 * lum * (1 - lum);
        grain = (seed * INV_2P32 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
      }

      let v0 = c0 + grain;
      let v1 = c1 + grain;
      let v2 = c2 + grain;
      if (hasDetail && rTop && rMid && rBot) {
        const blur0 = (rTop[o] + (rMid[o] << 1) + rBot[o]) * 0.0625;
        const blur1 = (rTop[o + 1] + (rMid[o + 1] << 1) + rBot[o + 1]) * 0.0625;
        const blur2 = (rTop[o + 2] + (rMid[o + 2] << 1) + rBot[o + 2]) * 0.0625;
        v0 = c0 + (c0 - blur0) * amount + grain;
        v1 = c1 + (c1 - blur1) * amount + grain;
        v2 = c2 + (c2 - blur2) * amount + grain;
      }

      if (maskVal === 0) {
        out[idx] = Math.round(v0);
        out[idx + 1] = Math.round(v1);
        out[idx + 2] = Math.round(v2);
      } else {
        const maskAlpha = 1 - maskVal / 255;
        const invAlpha = 1 - maskAlpha;
        const r0 = Math.round(v0);
        const e0 = r0 < 0 ? 0 : r0 > 255 ? 255 : r0;
        const r1 = Math.round(v1);
        const e1 = r1 < 0 ? 0 : r1 > 255 ? 255 : r1;
        const r2 = Math.round(v2);
        const e2 = r2 < 0 ? 0 : r2 > 255 ? 255 : r2;
        out[idx] = Math.round(c0 * invAlpha + e0 * maskAlpha);
        out[idx + 1] = Math.round(c1 * invAlpha + e1 * maskAlpha);
        out[idx + 2] = Math.round(c2 * invAlpha + e2 * maskAlpha);
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
  }
  state.seed = seed;
}

function processSharpenAndGrainStrip(
  state: SharpenAndGrainState,
  startY: number,
  endY: number
): void {
  const { srcU32, outU32, maskU32, w, h, amount16, grainAmp, hasDetail, hasGrain, ringRB, ringG } = state;
  if (!srcU32 || !outU32) {
    processStripFallback(state, startY, endY);
    return;
  }

  if (!maskU32) {
    if (!hasDetail) {
      state.seed = processStripGrainOnlyUnmaskedFast(srcU32, outU32, w, startY, endY, grainAmp, state.seed);
    } else if (!hasGrain) {
      processStripSharpenOnlyUnmaskedFast(srcU32, outU32, w, h, startY, endY, amount16, ringRB!, ringG!);
    } else {
      state.seed = processStripSharpenAndGrainUnmaskedFast(
        srcU32,
        outU32,
        w,
        h,
        startY,
        endY,
        amount16,
        grainAmp,
        ringRB!,
        ringG!,
        state.seed
      );
    }
  } else {
    if (!hasDetail) {
      state.seed = processStripGrainOnlyMaskedFast(srcU32, outU32, maskU32, w, startY, endY, grainAmp, state.seed);
    } else if (!hasGrain) {
      processStripSharpenOnlyMaskedFast(srcU32, outU32, maskU32, w, h, startY, endY, amount16, ringRB!, ringG!);
    } else {
      state.seed = processStripSharpenAndGrainMaskedFast(
        srcU32,
        outU32,
        maskU32,
        w,
        h,
        startY,
        endY,
        amount16,
        grainAmp,
        ringRB!,
        ringG!,
        state.seed
      );
    }
  }
}

/**
 * Pure CPU 3x3 unsharp mask + luminance-weighted film grain filter, preserving alpha.
 * If `maskRgba` is provided, only pixels with mask < 255 are modified.
 */
export function applySharpenAndGrain(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  detailPct: number,
  grainPct: number,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  if (detailPct === 0 && grainPct <= 0) {
    return new Uint8ClampedArray(srcRgba);
  }

  const out = new Uint8ClampedArray(srcRgba.length);
  if (w <= 0 || h <= 0) {
    return out;
  }

  const state = createSharpenAndGrainState(srcRgba, out, w, h, detailPct, grainPct, maskRgba);
  processSharpenAndGrainStrip(state, 0, h);
  return out;
}

export interface SharpenAndGrainChunkedOptions {
  maskRgba?: Uint8ClampedArray;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (completedRows: number, totalRows: number) => void;
  rowsPerChunk?: number;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

/**
 * Chunked, abort-aware CPU 3x3 unsharp mask + luminance-weighted film grain filter.
 * Produces bit-for-bit identical RGBA output to `applySharpenAndGrain` while yielding
 * between row strips so the UI or worker event loop stays responsive and cancellable.
 */
export async function applySharpenAndGrainChunked(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  detailPct: number,
  grainPct: number,
  options?: SharpenAndGrainChunkedOptions
): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const { maskRgba, signal, shouldCancel, onProgress } = options ?? {};
  const checkCancelled = () => {
    if (signal?.aborted || shouldCancel?.()) {
      throw createAbortError();
    }
  };

  checkCancelled();

  if (detailPct === 0 && grainPct <= 0) {
    const copy = new Uint8ClampedArray(srcRgba);
    onProgress?.(h, h);
    return copy;
  }

  const out = new Uint8ClampedArray(srcRgba.length);
  if (w <= 0 || h <= 0) {
    onProgress?.(h, h);
    return out;
  }

  const defaultRowsPerChunk = Math.max(64, Math.min(512, Math.floor(1_572_864 / Math.max(1, w))));
  const rowsPerChunk = Math.max(1, Math.floor(options?.rowsPerChunk ?? defaultRowsPerChunk));
  const state = createSharpenAndGrainState(srcRgba, out, w, h, detailPct, grainPct, maskRgba);

  for (let chunkStart = 0; chunkStart < h; chunkStart += rowsPerChunk) {
    checkCancelled();
    const chunkEnd = Math.min(h, chunkStart + rowsPerChunk);

    processSharpenAndGrainStrip(state, chunkStart, chunkEnd);

    onProgress?.(chunkEnd, h);
    if (chunkEnd < h) {
      await yieldToEventLoop();
    }
  }

  checkCancelled();
  return out;
}

export interface CloneDabOptions {
  width: number;
  height: number;
  dstX: number;
  dstY: number;
  srcX: number;
  srcY: number;
  radius: number;
  hardness: number;
  opacity: number;
  /** Optional per-pixel mask alpha buffer (length width*height) to accumulate dab weight for Poisson healing or capped-opacity strokes. */
  maskAlpha?: Uint8Array;
  /** Optional pre-stroke target RGBA snapshot; when provided with `maskAlpha`, overlapping dabs in one stroke cap cleanly at `opacity` instead of compounding. */
  baseRgba?: Uint8ClampedArray;
}

export interface DirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Pure RGBA clone stamp dab helper.
 * Copies pixels from `sourceRgba` around `(srcX, srcY)` onto `targetRgba` around `(dstX, dstY)`
 * with radial hardness falloff and opacity blending, preserving transparent pixels and working dimensions.
 * Returns the clamped modified bounding rectangle, or null if no pixels were modified.
 */
export function applyCloneDab(
  sourceRgba: Uint8ClampedArray,
  targetRgba: Uint8ClampedArray,
  options: CloneDabOptions
): DirtyRect | null {
  const { width: w, height: h, dstX, dstY, srcX, srcY, radius, hardness, opacity, maskAlpha, baseRgba } = options;
  if (w <= 0 || h <= 0 || radius <= 0 || opacity <= 0) {
    return null;
  }

  const clampedHardness = Math.max(0, Math.min(100, hardness)) / 100;
  const clampedOpacity = Math.max(0, Math.min(100, opacity)) / 100;
  const r = Math.max(0.5, radius);
  const rSq = r * r;
  const offsetX = Math.round(srcX - dstX);
  const offsetY = Math.round(srcY - dstY);

  const minX = Math.max(0, Math.floor(dstX - r));
  const maxX = Math.min(w - 1, Math.ceil(dstX + r));
  const minY = Math.max(0, Math.floor(dstY - r));
  const maxY = Math.min(h - 1, Math.ceil(dstY + r));
  if (minX > maxX || minY > maxY) {
    return null;
  }

  let dirtyMinX = w;
  let dirtyMinY = h;
  let dirtyMaxX = -1;
  let dirtyMaxY = -1;

  for (let y = minY; y <= maxY; y++) {
    const sy = y + offsetY;
    if (sy < 0 || sy >= h) continue;
    const dy = y - dstY;
    const dySq = dy * dy;
    const dstRow = y * w;
    const srcRow = sy * w;

    for (let x = minX; x <= maxX; x++) {
      const sx = x + offsetX;
      if (sx < 0 || sx >= w) continue;
      const dx = x - dstX;
      const distSq = dx * dx + dySq;
      if (distSq > rSq) continue;

      const dstPix = dstRow + x;
      const dstOff = dstPix * 4;
      const dstA = targetRgba[dstOff + 3];
      if (dstA === 0) continue;

      const srcOff = (srcRow + sx) * 4;
      const srcA = sourceRgba[srcOff + 3];
      if (srcA === 0) continue;

      const normDist = Math.sqrt(distSq) / r;
      let falloff = 1;
      if (normDist > clampedHardness) {
        const denom = Math.max(1e-5, 1 - clampedHardness);
        const t = Math.min(1, (normDist - clampedHardness) / denom);
        falloff = 1 - t * t * (3 - 2 * t);
      }

      const srcAlphaScale = srcA < 255 ? srcA / 255 : 1;
      const weight = falloff * clampedOpacity * srcAlphaScale;
      if (weight <= 0) continue;

      if (maskAlpha && baseRgba) {
        const nextMask = Math.round(weight * 255);
        if (nextMask <= maskAlpha[dstPix]) continue;
        maskAlpha[dstPix] = nextMask;
        const effectiveW = nextMask / 255;
        const invW = 1 - effectiveW;
        targetRgba[dstOff] = Math.round(baseRgba[dstOff] * invW + sourceRgba[srcOff] * effectiveW);
        targetRgba[dstOff + 1] = Math.round(baseRgba[dstOff + 1] * invW + sourceRgba[srcOff + 1] * effectiveW);
        targetRgba[dstOff + 2] = Math.round(baseRgba[dstOff + 2] * invW + sourceRgba[srcOff + 2] * effectiveW);
        targetRgba[dstOff + 3] = baseRgba[dstOff + 3];
      } else {
        if (maskAlpha) {
          const nextMask = Math.round(weight * 255);
          if (nextMask > maskAlpha[dstPix]) {
            maskAlpha[dstPix] = nextMask;
          }
        }
        const invWeight = 1 - weight;
        targetRgba[dstOff] = Math.round(targetRgba[dstOff] * invWeight + sourceRgba[srcOff] * weight);
        targetRgba[dstOff + 1] = Math.round(targetRgba[dstOff + 1] * invWeight + sourceRgba[srcOff + 1] * weight);
        targetRgba[dstOff + 2] = Math.round(targetRgba[dstOff + 2] * invWeight + sourceRgba[srcOff + 2] * weight);
        // Preserve target alpha strictly
        targetRgba[dstOff + 3] = dstA;
      }

      if (x < dirtyMinX) dirtyMinX = x;
      if (x > dirtyMaxX) dirtyMaxX = x;
      if (y < dirtyMinY) dirtyMinY = y;
      if (y > dirtyMaxY) dirtyMaxY = y;
    }
  }

  if (dirtyMaxX < dirtyMinX || dirtyMaxY < dirtyMinY) {
    return null;
  }
  return {
    x: dirtyMinX,
    y: dirtyMinY,
    w: dirtyMaxX - dirtyMinX + 1,
    h: dirtyMaxY - dirtyMinY + 1
  };
}

/**
 * Applies interpolated clone dabs along a stroke segment from `(x0, y0)` to `(x1, y1)`
 * using a fixed `(offsetX, offsetY)` source displacement, returning the union dirty rect.
 */
export function applyCloneStrokeSegment(
  sourceRgba: Uint8ClampedArray,
  targetRgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  offsetX: number,
  offsetY: number,
  brushDiameter: number,
  hardness: number,
  opacity: number,
  maskAlpha?: Uint8Array,
  baseRgba?: Uint8ClampedArray
): DirtyRect | null {
  const radius = Math.max(0.5, brushDiameter / 2);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1, radius * 0.28);
  const steps = Math.max(1, Math.ceil(dist / step));

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 1 : i / steps;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;
    const dirty = applyCloneDab(sourceRgba, targetRgba, {
      width,
      height,
      dstX: cx,
      dstY: cy,
      srcX: cx + offsetX,
      srcY: cy + offsetY,
      radius,
      hardness,
      opacity,
      maskAlpha,
      baseRgba
    });
    if (dirty) {
      if (dirty.x < minX) minX = dirty.x;
      if (dirty.y < minY) minY = dirty.y;
      if (dirty.x + dirty.w - 1 > maxX) maxX = dirty.x + dirty.w - 1;
      if (dirty.y + dirty.h - 1 > maxY) maxY = dirty.y + dirty.h - 1;
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

export interface TileCloneDabOptions {
  dstX: number;
  dstY: number;
  srcX: number;
  srcY: number;
  radius: number;
  hardness: number;
  opacity: number;
}

/**
 * Sparse tile-backed clone stamp dab helper.
 * Samples strictly from immutable pre-stroke tiles, caps opacity across overlapping dabs
 * via monotonic `maskAlpha` updates, preserves transparent pixels identically to `applyCloneDab`,
 * and allocates only tiles intersecting the dab and its source offset.
 */
export function applyCloneDabToTileCache(
  cache: RetouchTileCache,
  options: TileCloneDabOptions
): DirtyRect | null {
  const w = cache.width;
  const h = cache.height;
  const { dstX, dstY, srcX, srcY, radius, hardness, opacity } = options;
  if (w <= 0 || h <= 0 || radius <= 0 || opacity <= 0) {
    return null;
  }

  const clampedHardness = Math.max(0, Math.min(100, hardness)) / 100;
  const clampedOpacity = Math.max(0, Math.min(100, opacity)) / 100;
  const r = Math.max(0.5, radius);
  const rSq = r * r;
  const offsetX = Math.round(srcX - dstX);
  const offsetY = Math.round(srcY - dstY);

  const minX = Math.max(0, Math.floor(dstX - r), -offsetX);
  const maxX = Math.min(w - 1, Math.ceil(dstX + r), w - 1 - offsetX);
  const minY = Math.max(0, Math.floor(dstY - r), -offsetY);
  const maxY = Math.min(h - 1, Math.ceil(dstY + r), h - 1 - offsetY);
  if (minX > maxX || minY > maxY) {
    return null;
  }

  const tileSize = cache.tileSize;
  const minDstTx = Math.floor(minX / tileSize);
  const maxDstTx = Math.floor(maxX / tileSize);
  const minDstTy = Math.floor(minY / tileSize);
  const maxDstTy = Math.floor(maxY / tileSize);

  let dirtyMinX = w;
  let dirtyMinY = h;
  let dirtyMaxX = -1;
  let dirtyMaxY = -1;

  for (let dstTy = minDstTy; dstTy <= maxDstTy; dstTy++) {
    const dstTileY0 = dstTy * tileSize;
    const dstTileH = cache.tileHeight(dstTy);
    const tileMinY = Math.max(minY, dstTileY0);
    const tileMaxY = Math.min(maxY, dstTileY0 + dstTileH - 1);

    for (let dstTx = minDstTx; dstTx <= maxDstTx; dstTx++) {
      const dstTileX0 = dstTx * tileSize;
      const dstTileW = cache.tileWidth(dstTx);
      const tileMinX = Math.max(minX, dstTileX0);
      const tileMaxX = Math.min(maxX, dstTileX0 + dstTileW - 1);

      // Skip tiles that do not intersect the dab circle
      const nearX = Math.max(tileMinX, Math.min(dstX, tileMaxX));
      const nearY = Math.max(tileMinY, Math.min(dstY, tileMaxY));
      const nearDx = nearX - dstX;
      const nearDy = nearY - dstY;
      if (nearDx * nearDx + nearDy * nearDy > rSq) {
        continue;
      }

      const baseTile = cache.getPreStrokeTile(dstTx, dstTy);
      let workingTile = cache.getWorkingTile(dstTx, dstTy);
      let maskTile = cache.getMaskTile(dstTx, dstTy);

      for (let y = tileMinY; y <= tileMaxY; y++) {
        const sy = y + offsetY;
        const dy = y - dstY;
        const dySq = dy * dy;
        const dstLocalRow = (y - dstTileY0) * dstTileW;

        const srcTy = Math.floor(sy / tileSize);
        const srcLocalY = sy - srcTy * tileSize;
        let lastSrcTx = -1;
        let srcTile: Uint8ClampedArray | null = null;
        let srcTileX0 = 0;
        let srcLocalRow = 0;

        for (let x = tileMinX; x <= tileMaxX; x++) {
          const dx = x - dstX;
          const distSq = dx * dx + dySq;
          if (distSq > rSq) continue;

          const dstPix = dstLocalRow + (x - dstTileX0);
          const dstOff = dstPix * 4;
          const dstA = baseTile[dstOff + 3];
          if (dstA === 0) continue;

          const sx = x + offsetX;
          const srcTx = Math.floor(sx / tileSize);
          if (srcTx !== lastSrcTx) {
            lastSrcTx = srcTx;
            srcTile = cache.getPreStrokeTile(srcTx, srcTy);
            srcTileX0 = srcTx * tileSize;
            srcLocalRow = srcLocalY * cache.tileWidth(srcTx);
          }
          const srcOff = (srcLocalRow + (sx - srcTileX0)) * 4;
          const srcA = srcTile![srcOff + 3];
          if (srcA === 0) continue;

          const normDist = Math.sqrt(distSq) / r;
          let falloff = 1;
          if (normDist > clampedHardness) {
            const denom = Math.max(1e-5, 1 - clampedHardness);
            const t = Math.min(1, (normDist - clampedHardness) / denom);
            falloff = 1 - t * t * (3 - 2 * t);
          }

          const srcAlphaScale = srcA < 255 ? srcA / 255 : 1;
          const weight = falloff * clampedOpacity * srcAlphaScale;
          if (weight <= 0) continue;

          const nextMask = Math.round(weight * 255);
          const prevMask = maskTile ? maskTile[dstPix] : 0;
          if (nextMask <= prevMask) continue;

          if (!maskTile) {
            maskTile = cache.getOrCreateMaskTile(dstTx, dstTy);
          }
          if (!workingTile) {
            workingTile = cache.getOrCreateWorkingTile(dstTx, dstTy);
          }

          maskTile[dstPix] = nextMask;
          const effectiveW = nextMask / 255;
          const invW = 1 - effectiveW;
          workingTile[dstOff] = Math.round(baseTile[dstOff] * invW + srcTile![srcOff] * effectiveW);
          workingTile[dstOff + 1] = Math.round(baseTile[dstOff + 1] * invW + srcTile![srcOff + 1] * effectiveW);
          workingTile[dstOff + 2] = Math.round(baseTile[dstOff + 2] * invW + srcTile![srcOff + 2] * effectiveW);
          workingTile[dstOff + 3] = dstA;

          if (x < dirtyMinX) dirtyMinX = x;
          if (x > dirtyMaxX) dirtyMaxX = x;
          if (y < dirtyMinY) dirtyMinY = y;
          if (y > dirtyMaxY) dirtyMaxY = y;
        }
      }
    }
  }

  if (dirtyMaxX < dirtyMinX || dirtyMaxY < dirtyMinY) {
    return null;
  }
  return {
    x: dirtyMinX,
    y: dirtyMinY,
    w: dirtyMaxX - dirtyMinX + 1,
    h: dirtyMaxY - dirtyMinY + 1
  };
}

/**
 * Applies interpolated clone dabs along a stroke segment from `(x0, y0)` to `(x1, y1)`
 * into a sparse `RetouchTileCache`, returning the union dirty rect.
 */
export function applyCloneStrokeSegmentToTileCache(
  cache: RetouchTileCache,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  offsetX: number,
  offsetY: number,
  brushDiameter: number,
  hardness: number,
  opacity: number
): DirtyRect | null {
  const radius = Math.max(0.5, brushDiameter / 2);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1, radius * 0.28);
  const steps = Math.max(1, Math.ceil(dist / step));

  let minX = cache.width;
  let minY = cache.height;
  let maxX = -1;
  let maxY = -1;

  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 1 : i / steps;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;
    const dirty = applyCloneDabToTileCache(cache, {
      dstX: cx,
      dstY: cy,
      srcX: cx + offsetX,
      srcY: cy + offsetY,
      radius,
      hardness,
      opacity
    });
    if (dirty) {
      if (dirty.x < minX) minX = dirty.x;
      if (dirty.y < minY) minY = dirty.y;
      if (dirty.x + dirty.w - 1 > maxX) maxX = dirty.x + dirty.w - 1;
      if (dirty.y + dirty.h - 1 > maxY) maxY = dirty.y + dirty.h - 1;
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}


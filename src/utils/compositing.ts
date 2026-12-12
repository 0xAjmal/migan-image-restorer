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
  if (detailPct === 0 && grainPct === 0) {
    return new Uint8ClampedArray(srcRgba);
  }

  const out = new Uint8ClampedArray(srcRgba.length);
  const amount = (detailPct / 100) * 1.6;
  const grainAmp = (grainPct / 100) * 28;
  const hasGrain = grainAmp > 0;
  const rowStride = w * 4;

  let seed = 1337;

  const processBorderPixelUnmasked = (x: number, y: number, currentSeed: number): number => {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    const xm = x > 0 ? x - 1 : 0;
    const xp = x < w - 1 ? x + 1 : w - 1;

    const rTop = ym * rowStride;
    const rMid = y * rowStride;
    const rBot = yp * rowStride;
    const cL = xm * 4;
    const cM = x * 4;
    const cR = xp * 4;

    const tl = rTop + cL;
    const t = rTop + cM;
    const tr = rTop + cR;
    const l = rMid + cL;
    const idx = rMid + cM;
    const r = rMid + cR;
    const bl = rBot + cL;
    const b = rBot + cM;
    const br = rBot + cR;

    const c0 = srcRgba[idx];
    const c1 = srcRgba[idx + 1];
    const c2 = srcRgba[idx + 2];

    let grain = 0;
    if (hasGrain) {
      currentSeed = (currentSeed * 1664525 + 1013904223) >>> 0;
      const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
      const midWeight = 4 * lum * (1 - lum);
      grain = (currentSeed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
    }

    const blur0 =
      (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
       ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
       (c0 << 2)) * 0.0625;
    const blur1 =
      (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
       ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
       (c1 << 2)) * 0.0625;
    const blur2 =
      (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
       ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
       (c2 << 2)) * 0.0625;

    out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
    out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
    out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
    out[idx + 3] = srcRgba[idx + 3];
    return currentSeed;
  };

  const processBorderPixelMasked = (x: number, y: number, mask: Uint8ClampedArray, currentSeed: number): number => {
    const rMid = y * rowStride;
    const cM = x * 4;
    const idx = rMid + cM;
    const maskAlpha = 1 - mask[idx] / 255;

    if (maskAlpha <= 0) {
      out[idx] = srcRgba[idx];
      out[idx + 1] = srcRgba[idx + 1];
      out[idx + 2] = srcRgba[idx + 2];
      out[idx + 3] = srcRgba[idx + 3];
      return currentSeed;
    }

    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    const xm = x > 0 ? x - 1 : 0;
    const xp = x < w - 1 ? x + 1 : w - 1;

    const rTop = ym * rowStride;
    const rBot = yp * rowStride;
    const cL = xm * 4;
    const cR = xp * 4;

    const tl = rTop + cL;
    const t = rTop + cM;
    const tr = rTop + cR;
    const l = rMid + cL;
    const r = rMid + cR;
    const bl = rBot + cL;
    const b = rBot + cM;
    const br = rBot + cR;

    const c0 = srcRgba[idx];
    const c1 = srcRgba[idx + 1];
    const c2 = srcRgba[idx + 2];

    let grain = 0;
    if (hasGrain) {
      currentSeed = (currentSeed * 1664525 + 1013904223) >>> 0;
      const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
      const midWeight = 4 * lum * (1 - lum);
      grain = (currentSeed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
    }

    const blur0 =
      (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
       ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
       (c0 << 2)) * 0.0625;
    const blur1 =
      (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
       ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
       (c1 << 2)) * 0.0625;
    const blur2 =
      (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
       ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
       (c2 << 2)) * 0.0625;

    if (maskAlpha >= 1) {
      out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
      out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
      out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
    } else {
      const invAlpha = 1 - maskAlpha;
      const r0 = Math.round(c0 + (c0 - blur0) * amount + grain);
      const e0 = r0 < 0 ? 0 : r0 > 255 ? 255 : r0;
      const r1 = Math.round(c1 + (c1 - blur1) * amount + grain);
      const e1 = r1 < 0 ? 0 : r1 > 255 ? 255 : r1;
      const r2 = Math.round(c2 + (c2 - blur2) * amount + grain);
      const e2 = r2 < 0 ? 0 : r2 > 255 ? 255 : r2;
      out[idx] = Math.round(c0 * invAlpha + e0 * maskAlpha);
      out[idx + 1] = Math.round(c1 * invAlpha + e1 * maskAlpha);
      out[idx + 2] = Math.round(c2 * invAlpha + e2 * maskAlpha);
    }
    out[idx + 3] = srcRgba[idx + 3];
    return currentSeed;
  };

  if (!maskRgba) {
    if (w <= 2 || h <= 2) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          seed = processBorderPixelUnmasked(x, y, seed);
        }
      }
      return out;
    }

    // Top border row
    for (let x = 0; x < w; x++) {
      seed = processBorderPixelUnmasked(x, 0, seed);
    }

    // Middle rows: left border, fast interior, right border (preserves raster PRNG order)
    if (!hasGrain) {
      for (let y = 1; y < h - 1; y++) {
        seed = processBorderPixelUnmasked(0, y, seed);
        const rowOffset = y * rowStride;
        const rowEnd = rowOffset + rowStride - 4;
        for (let idx = rowOffset + 4; idx < rowEnd; idx += 4) {
          const t = idx - rowStride;
          const b = idx + rowStride;
          const tl = t - 4;
          const tr = t + 4;
          const l = idx - 4;
          const r = idx + 4;
          const bl = b - 4;
          const br = b + 4;

          const c0 = srcRgba[idx];
          const c1 = srcRgba[idx + 1];
          const c2 = srcRgba[idx + 2];

          const blur0 =
            (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
             ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
             (c0 << 2)) * 0.0625;
          const blur1 =
            (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
             ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
             (c1 << 2)) * 0.0625;
          const blur2 =
            (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
             ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
             (c2 << 2)) * 0.0625;

          out[idx] = Math.round(c0 + (c0 - blur0) * amount);
          out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount);
          out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount);
          out[idx + 3] = srcRgba[idx + 3];
        }
        seed = processBorderPixelUnmasked(w - 1, y, seed);
      }
    } else {
      for (let y = 1; y < h - 1; y++) {
        seed = processBorderPixelUnmasked(0, y, seed);
        const rowOffset = y * rowStride;
        const rowEnd = rowOffset + rowStride - 4;
        for (let idx = rowOffset + 4; idx < rowEnd; idx += 4) {
          const t = idx - rowStride;
          const b = idx + rowStride;
          const tl = t - 4;
          const tr = t + 4;
          const l = idx - 4;
          const r = idx + 4;
          const bl = b - 4;
          const br = b + 4;

          const c0 = srcRgba[idx];
          const c1 = srcRgba[idx + 1];
          const c2 = srcRgba[idx + 2];

          seed = (seed * 1664525 + 1013904223) >>> 0;
          const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
          const midWeight = 4 * lum * (1 - lum);
          const grain = (seed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);

          const blur0 =
            (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
             ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
             (c0 << 2)) * 0.0625;
          const blur1 =
            (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
             ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
             (c1 << 2)) * 0.0625;
          const blur2 =
            (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
             ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
             (c2 << 2)) * 0.0625;

          out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
          out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
          out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
          out[idx + 3] = srcRgba[idx + 3];
        }
        seed = processBorderPixelUnmasked(w - 1, y, seed);
      }
    }

    // Bottom border row
    for (let x = 0; x < w; x++) {
      seed = processBorderPixelUnmasked(x, h - 1, seed);
    }
    return out;
  }

  // Masked path
  if (w <= 2 || h <= 2) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        seed = processBorderPixelMasked(x, y, maskRgba, seed);
      }
    }
    return out;
  }

  for (let x = 0; x < w; x++) {
    seed = processBorderPixelMasked(x, 0, maskRgba, seed);
  }

  for (let y = 1; y < h - 1; y++) {
    seed = processBorderPixelMasked(0, y, maskRgba, seed);
    const rowOffset = y * rowStride;
    const rowEnd = rowOffset + rowStride - 4;
    for (let idx = rowOffset + 4; idx < rowEnd; idx += 4) {
      const maskAlpha = 1 - maskRgba[idx] / 255;
      if (maskAlpha <= 0) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
        continue;
      }

      const t = idx - rowStride;
      const b = idx + rowStride;
      const tl = t - 4;
      const tr = t + 4;
      const l = idx - 4;
      const r = idx + 4;
      const bl = b - 4;
      const br = b + 4;

      const c0 = srcRgba[idx];
      const c1 = srcRgba[idx + 1];
      const c2 = srcRgba[idx + 2];

      let grain = 0;
      if (hasGrain) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
        const midWeight = 4 * lum * (1 - lum);
        grain = (seed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
      }

      const blur0 =
        (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
         ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
         (c0 << 2)) * 0.0625;
      const blur1 =
        (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
         ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
         (c1 << 2)) * 0.0625;
      const blur2 =
        (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
         ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
         (c2 << 2)) * 0.0625;

      if (maskAlpha >= 1) {
        out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
        out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
        out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
      } else {
        const invAlpha = 1 - maskAlpha;
        const r0 = Math.round(c0 + (c0 - blur0) * amount + grain);
        const e0 = r0 < 0 ? 0 : r0 > 255 ? 255 : r0;
        const r1 = Math.round(c1 + (c1 - blur1) * amount + grain);
        const e1 = r1 < 0 ? 0 : r1 > 255 ? 255 : r1;
        const r2 = Math.round(c2 + (c2 - blur2) * amount + grain);
        const e2 = r2 < 0 ? 0 : r2 > 255 ? 255 : r2;
        out[idx] = Math.round(c0 * invAlpha + e0 * maskAlpha);
        out[idx + 1] = Math.round(c1 * invAlpha + e1 * maskAlpha);
        out[idx + 2] = Math.round(c2 * invAlpha + e2 * maskAlpha);
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
    seed = processBorderPixelMasked(w - 1, y, maskRgba, seed);
  }

  for (let x = 0; x < w; x++) {
    seed = processBorderPixelMasked(x, h - 1, maskRgba, seed);
  }
  return out;
}

export interface SharpenAndGrainChunkedOptions {
  maskRgba?: Uint8ClampedArray;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (completedRows: number, totalRows: number) => void;
  rowsPerChunk?: number;
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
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

  if (detailPct === 0 && grainPct === 0) {
    const copy = new Uint8ClampedArray(srcRgba);
    onProgress?.(h, h);
    return copy;
  }

  const out = new Uint8ClampedArray(srcRgba.length);
  if (w <= 0 || h <= 0) {
    onProgress?.(h, h);
    return out;
  }

  const amount = (detailPct / 100) * 1.6;
  const grainAmp = (grainPct / 100) * 28;
  const hasGrain = grainAmp > 0;
  const rowStride = w * 4;
  const defaultRowsPerChunk = Math.max(1, Math.min(64, Math.floor(262_144 / Math.max(1, w))));
  const rowsPerChunk = Math.max(1, Math.floor(options?.rowsPerChunk ?? defaultRowsPerChunk));

  let seed = 1337;

  const processBorderPixelUnmasked = (x: number, y: number, currentSeed: number): number => {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    const xm = x > 0 ? x - 1 : 0;
    const xp = x < w - 1 ? x + 1 : w - 1;

    const rTop = ym * rowStride;
    const rMid = y * rowStride;
    const rBot = yp * rowStride;
    const cL = xm * 4;
    const cM = x * 4;
    const cR = xp * 4;

    const tl = rTop + cL;
    const t = rTop + cM;
    const tr = rTop + cR;
    const l = rMid + cL;
    const idx = rMid + cM;
    const r = rMid + cR;
    const bl = rBot + cL;
    const b = rBot + cM;
    const br = rBot + cR;

    const c0 = srcRgba[idx];
    const c1 = srcRgba[idx + 1];
    const c2 = srcRgba[idx + 2];

    let grain = 0;
    if (hasGrain) {
      currentSeed = (currentSeed * 1664525 + 1013904223) >>> 0;
      const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
      const midWeight = 4 * lum * (1 - lum);
      grain = (currentSeed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
    }

    const blur0 =
      (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
       ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
       (c0 << 2)) * 0.0625;
    const blur1 =
      (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
       ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
       (c1 << 2)) * 0.0625;
    const blur2 =
      (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
       ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
       (c2 << 2)) * 0.0625;

    out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
    out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
    out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
    out[idx + 3] = srcRgba[idx + 3];
    return currentSeed;
  };

  const processBorderPixelMasked = (x: number, y: number, mask: Uint8ClampedArray, currentSeed: number): number => {
    const rMid = y * rowStride;
    const cM = x * 4;
    const idx = rMid + cM;
    const maskAlpha = 1 - mask[idx] / 255;

    if (maskAlpha <= 0) {
      out[idx] = srcRgba[idx];
      out[idx + 1] = srcRgba[idx + 1];
      out[idx + 2] = srcRgba[idx + 2];
      out[idx + 3] = srcRgba[idx + 3];
      return currentSeed;
    }

    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    const xm = x > 0 ? x - 1 : 0;
    const xp = x < w - 1 ? x + 1 : w - 1;

    const rTop = ym * rowStride;
    const rBot = yp * rowStride;
    const cL = xm * 4;
    const cR = xp * 4;

    const tl = rTop + cL;
    const t = rTop + cM;
    const tr = rTop + cR;
    const l = rMid + cL;
    const r = rMid + cR;
    const bl = rBot + cL;
    const b = rBot + cM;
    const br = rBot + cR;

    const c0 = srcRgba[idx];
    const c1 = srcRgba[idx + 1];
    const c2 = srcRgba[idx + 2];

    let grain = 0;
    if (hasGrain) {
      currentSeed = (currentSeed * 1664525 + 1013904223) >>> 0;
      const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
      const midWeight = 4 * lum * (1 - lum);
      grain = (currentSeed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
    }

    const blur0 =
      (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
       ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
       (c0 << 2)) * 0.0625;
    const blur1 =
      (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
       ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
       (c1 << 2)) * 0.0625;
    const blur2 =
      (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
       ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
       (c2 << 2)) * 0.0625;

    if (maskAlpha >= 1) {
      out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
      out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
      out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
    } else {
      const invAlpha = 1 - maskAlpha;
      const r0 = Math.round(c0 + (c0 - blur0) * amount + grain);
      const e0 = r0 < 0 ? 0 : r0 > 255 ? 255 : r0;
      const r1 = Math.round(c1 + (c1 - blur1) * amount + grain);
      const e1 = r1 < 0 ? 0 : r1 > 255 ? 255 : r1;
      const r2 = Math.round(c2 + (c2 - blur2) * amount + grain);
      const e2 = r2 < 0 ? 0 : r2 > 255 ? 255 : r2;
      out[idx] = Math.round(c0 * invAlpha + e0 * maskAlpha);
      out[idx + 1] = Math.round(c1 * invAlpha + e1 * maskAlpha);
      out[idx + 2] = Math.round(c2 * invAlpha + e2 * maskAlpha);
    }
    out[idx + 3] = srcRgba[idx + 3];
    return currentSeed;
  };

  for (let chunkStart = 0; chunkStart < h; chunkStart += rowsPerChunk) {
    checkCancelled();
    const chunkEnd = Math.min(h, chunkStart + rowsPerChunk);

    for (let y = chunkStart; y < chunkEnd; y++) {
      if (!maskRgba) {
        if (w <= 2 || h <= 2 || y === 0 || y === h - 1) {
          for (let x = 0; x < w; x++) {
            seed = processBorderPixelUnmasked(x, y, seed);
          }
          continue;
        }

        seed = processBorderPixelUnmasked(0, y, seed);
        const rowOffset = y * rowStride;
        const rowEnd = rowOffset + rowStride - 4;
        if (!hasGrain) {
          for (let idx = rowOffset + 4; idx < rowEnd; idx += 4) {
            const t = idx - rowStride;
            const b = idx + rowStride;
            const tl = t - 4;
            const tr = t + 4;
            const l = idx - 4;
            const r = idx + 4;
            const bl = b - 4;
            const br = b + 4;

            const c0 = srcRgba[idx];
            const c1 = srcRgba[idx + 1];
            const c2 = srcRgba[idx + 2];

            const blur0 =
              (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
               ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
               (c0 << 2)) * 0.0625;
            const blur1 =
              (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
               ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
               (c1 << 2)) * 0.0625;
            const blur2 =
              (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
               ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
               (c2 << 2)) * 0.0625;

            out[idx] = Math.round(c0 + (c0 - blur0) * amount);
            out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount);
            out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount);
            out[idx + 3] = srcRgba[idx + 3];
          }
        } else {
          for (let idx = rowOffset + 4; idx < rowEnd; idx += 4) {
            const t = idx - rowStride;
            const b = idx + rowStride;
            const tl = t - 4;
            const tr = t + 4;
            const l = idx - 4;
            const r = idx + 4;
            const bl = b - 4;
            const br = b + 4;

            const c0 = srcRgba[idx];
            const c1 = srcRgba[idx + 1];
            const c2 = srcRgba[idx + 2];

            seed = (seed * 1664525 + 1013904223) >>> 0;
            const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
            const midWeight = 4 * lum * (1 - lum);
            const grain = (seed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);

            const blur0 =
              (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
               ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
               (c0 << 2)) * 0.0625;
            const blur1 =
              (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
               ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
               (c1 << 2)) * 0.0625;
            const blur2 =
              (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
               ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
               (c2 << 2)) * 0.0625;

            out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
            out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
            out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
            out[idx + 3] = srcRgba[idx + 3];
          }
        }
        seed = processBorderPixelUnmasked(w - 1, y, seed);
      } else {
        if (w <= 2 || h <= 2 || y === 0 || y === h - 1) {
          for (let x = 0; x < w; x++) {
            seed = processBorderPixelMasked(x, y, maskRgba, seed);
          }
          continue;
        }

        seed = processBorderPixelMasked(0, y, maskRgba, seed);
        const rowOffset = y * rowStride;
        const rowEnd = rowOffset + rowStride - 4;
        for (let idx = rowOffset + 4; idx < rowEnd; idx += 4) {
          const maskAlpha = 1 - maskRgba[idx] / 255;
          if (maskAlpha <= 0) {
            out[idx] = srcRgba[idx];
            out[idx + 1] = srcRgba[idx + 1];
            out[idx + 2] = srcRgba[idx + 2];
            out[idx + 3] = srcRgba[idx + 3];
            continue;
          }

          const t = idx - rowStride;
          const b = idx + rowStride;
          const tl = t - 4;
          const tr = t + 4;
          const l = idx - 4;
          const r = idx + 4;
          const bl = b - 4;
          const br = b + 4;

          const c0 = srcRgba[idx];
          const c1 = srcRgba[idx + 1];
          const c2 = srcRgba[idx + 2];

          let grain = 0;
          if (hasGrain) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            const lum = (0.299 * c0 + 0.587 * c1 + 0.114 * c2) / 255;
            const midWeight = 4 * lum * (1 - lum);
            grain = (seed / 4294967296 - 0.5) * grainAmp * (0.35 + 0.65 * midWeight);
          }

          const blur0 =
            (srcRgba[tl] + srcRgba[tr] + srcRgba[bl] + srcRgba[br] +
             ((srcRgba[t] + srcRgba[l] + srcRgba[r] + srcRgba[b]) << 1) +
             (c0 << 2)) * 0.0625;
          const blur1 =
            (srcRgba[tl + 1] + srcRgba[tr + 1] + srcRgba[bl + 1] + srcRgba[br + 1] +
             ((srcRgba[t + 1] + srcRgba[l + 1] + srcRgba[r + 1] + srcRgba[b + 1]) << 1) +
             (c1 << 2)) * 0.0625;
          const blur2 =
            (srcRgba[tl + 2] + srcRgba[tr + 2] + srcRgba[bl + 2] + srcRgba[br + 2] +
             ((srcRgba[t + 2] + srcRgba[l + 2] + srcRgba[r + 2] + srcRgba[b + 2]) << 1) +
             (c2 << 2)) * 0.0625;

          if (maskAlpha >= 1) {
            out[idx] = Math.round(c0 + (c0 - blur0) * amount + grain);
            out[idx + 1] = Math.round(c1 + (c1 - blur1) * amount + grain);
            out[idx + 2] = Math.round(c2 + (c2 - blur2) * amount + grain);
          } else {
            const invAlpha = 1 - maskAlpha;
            const r0 = Math.round(c0 + (c0 - blur0) * amount + grain);
            const e0 = r0 < 0 ? 0 : r0 > 255 ? 255 : r0;
            const r1 = Math.round(c1 + (c1 - blur1) * amount + grain);
            const e1 = r1 < 0 ? 0 : r1 > 255 ? 255 : r1;
            const r2 = Math.round(c2 + (c2 - blur2) * amount + grain);
            const e2 = r2 < 0 ? 0 : r2 > 255 ? 255 : r2;
            out[idx] = Math.round(c0 * invAlpha + e0 * maskAlpha);
            out[idx + 1] = Math.round(c1 * invAlpha + e1 * maskAlpha);
            out[idx + 2] = Math.round(c2 * invAlpha + e2 * maskAlpha);
          }
          out[idx + 3] = srcRgba[idx + 3];
        }
        seed = processBorderPixelMasked(w - 1, y, maskRgba, seed);
      }
    }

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


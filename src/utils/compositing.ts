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

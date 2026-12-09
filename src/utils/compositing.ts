/**
 * Pure RGBA compositing helper: blends `repaired` over `original` using `mask`
 * (mask R channel: 0 = full repair, 255 = preserve original) while preserving original alpha.
 */
export function compositeMaskedRegion(
  originalRgba: Uint8ClampedArray,
  repairedRgba: Uint8ClampedArray,
  maskRgba: Uint8ClampedArray,
): Uint8ClampedArray {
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
      out[p] = Math.round(
        originalRgba[p] * (1 - alpha) + repairedRgba[p] * alpha,
      );
      out[p + 1] = Math.round(
        originalRgba[p + 1] * (1 - alpha) + repairedRgba[p + 1] * alpha,
      );
      out[p + 2] = Math.round(
        originalRgba[p + 2] * (1 - alpha) + repairedRgba[p + 2] * alpha,
      );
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
  maskRgba?: Uint8ClampedArray,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  const amount = (detailPct / 100) * 1.6;
  const grainAmp = (grainPct / 100) * 28;

  let seed = 1337;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };

  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      const idx = (y * w + x) * 4;
      const maskAlpha = maskRgba ? 1 - maskRgba[idx] / 255 : 1;

      if (maskAlpha <= 0) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
        continue;
      }

      const lum =
        (0.299 * srcRgba[idx] +
          0.587 * srcRgba[idx + 1] +
          0.114 * srcRgba[idx + 2]) /
        255;
      const midWeight = 4 * lum * (1 - lum);
      const grain = nextRand() * grainAmp * (0.35 + 0.65 * midWeight);

      for (let c = 0; c < 3; c++) {
        const center = srcRgba[idx + c];
        const blur =
          (srcRgba[(ym * w + xm) * 4 + c] +
            srcRgba[(ym * w + x) * 4 + c] * 2 +
            srcRgba[(ym * w + xp) * 4 + c] +
            srcRgba[(y * w + xm) * 4 + c] * 2 +
            center * 4 +
            srcRgba[(y * w + xp) * 4 + c] * 2 +
            srcRgba[(yp * w + xm) * 4 + c] +
            srcRgba[(yp * w + x) * 4 + c] * 2 +
            srcRgba[(yp * w + xp) * 4 + c]) /
          16;
        const enhanced = Math.max(
          0,
          Math.min(255, Math.round(center + (center - blur) * amount + grain)),
        );
        out[idx + c] =
          maskAlpha >= 1
            ? enhanced
            : Math.round(center * (1 - maskAlpha) + enhanced * maskAlpha);
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
  }
  return out;
}

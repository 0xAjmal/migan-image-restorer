import { describe, expect, it } from "vitest";
import { applyPixelAdjustments, DEFAULT_ADJUSTMENTS, type AdjustmentValues } from "./imageOps";

function referenceApplyPixelAdjustments(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  adj: AdjustmentValues,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(srcRgba.length);
  const bright = (adj.brightness / 100) * 255;
  const expGain = Math.pow(2, adj.exposure / 50);
  const contrastFactor = adj.contrast === 0 ? 1 : (259 * (adj.contrast * 2.55 + 255)) / (255 * (259 - adj.contrast * 2.55));
  const satFactor = 1 + adj.saturation / 100;
  const tempShift = adj.temperature * 0.7;
  const tintShift = adj.tint * 0.6;
  const vigStrength = adj.vignette / 100;
  const block = Math.max(1, Math.round(adj.pixelate));
  const cx = w / 2;
  const cy = h / 2;
  const maxDist = Math.hypot(cx, cy) || 1;

  for (let y = 0; y < h; y++) {
    const sy = block > 1 ? Math.min(h - 1, Math.floor(y / block) * block + Math.floor(block / 2)) : y;
    for (let x = 0; x < w; x++) {
      const sx = block > 1 ? Math.min(w - 1, Math.floor(x / block) * block + Math.floor(block / 2)) : x;
      const idx = (y * w + x) * 4;
      const sIdx = (sy * w + sx) * 4;
      const maskAlpha = maskRgba ? 1 - maskRgba[idx] / 255 : 1;

      if (maskAlpha <= 0) {
        out[idx] = srcRgba[idx];
        out[idx + 1] = srcRgba[idx + 1];
        out[idx + 2] = srcRgba[idx + 2];
        out[idx + 3] = srcRgba[idx + 3];
        continue;
      }

      let r = srcRgba[sIdx] * expGain + bright + tempShift;
      let g = srcRgba[sIdx + 1] * expGain + bright - tintShift;
      let b = srcRgba[sIdx + 2] * expGain + bright - tempShift;

      r = contrastFactor * (r - 128) + 128;
      g = contrastFactor * (g - 128) + 128;
      b = contrastFactor * (b - 128) + 128;

      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      if (adj.grayscale) {
        r = g = b = gray;
      } else if (adj.saturation !== 0) {
        r = gray + (r - gray) * satFactor;
        g = gray + (g - gray) * satFactor;
        b = gray + (b - gray) * satFactor;
      }

      if (vigStrength > 0) {
        const d = Math.hypot(x - cx, y - cy) / maxDist;
        const factor = Math.max(0, 1 - vigStrength * d * d * 0.9);
        r *= factor;
        g *= factor;
        b *= factor;
      }

      const nr = Math.max(0, Math.min(255, Math.round(r)));
      const ng = Math.max(0, Math.min(255, Math.round(g)));
      const nb = Math.max(0, Math.min(255, Math.round(b)));

      if (maskAlpha >= 1) {
        out[idx] = nr;
        out[idx + 1] = ng;
        out[idx + 2] = nb;
      } else {
        out[idx] = Math.round(srcRgba[idx] * (1 - maskAlpha) + nr * maskAlpha);
        out[idx + 1] = Math.round(srcRgba[idx + 1] * (1 - maskAlpha) + ng * maskAlpha);
        out[idx + 2] = Math.round(srcRgba[idx + 2] * (1 - maskAlpha) + nb * maskAlpha);
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
  }
  return out;
}

function makeTestBuffer(w: number, h: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const idx = i * 4;
    buf[idx] = (i * 37 + 13) & 255;
    buf[idx + 1] = (i * 73 + 59) & 255;
    buf[idx + 2] = (i * 109 + 211) & 255;
    buf[idx + 3] = (i * 29 + 17) & 255;
  }
  return buf;
}

describe("applyPixelAdjustments", () => {
  it("converts to grayscale while preserving alpha", () => {
    const src = new Uint8ClampedArray([200, 100, 50, 140]);
    const out = applyPixelAdjustments(src, 1, 1, { ...DEFAULT_ADJUSTMENTS, grayscale: true });
    expect(out[0]).toBe(out[1]);
    expect(out[1]).toBe(out[2]);
    expect(out[3]).toBe(140);
  });

  it("applies selective adjustments only to masked pixels", () => {
    const src = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 255
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // untouched
      0, 0, 0, 255 // adjusted
    ]);
    const out = applyPixelAdjustments(src, 2, 1, { ...DEFAULT_ADJUSTMENTS, brightness: 50 }, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[4]).toBeGreaterThan(200);
  });

  it("pixelates blocks cleanly", () => {
    const src = new Uint8ClampedArray([
      10, 10, 10, 255, 200, 200, 200, 255,
      10, 10, 10, 255, 200, 200, 200, 255
    ]);
    const out = applyPixelAdjustments(src, 2, 2, { ...DEFAULT_ADJUSTMENTS, pixelate: 2 });
    // Center sample (1,1) is 200 across the whole 2x2 block
    expect(out[0]).toBe(200);
    expect(out[4]).toBe(200);
  });

  it("returns an identical copy on default no-op adjustments", () => {
    const src = makeTestBuffer(16, 12);
    const out = applyPixelAdjustments(src, 16, 12, { ...DEFAULT_ADJUSTMENTS });
    expect(out).not.toBe(src);
    expect(out).toEqual(src);
  });

  it("matches reference math on LUT fast path (exposure, brightness, contrast, temperature, tint)", () => {
    const w = 16;
    const h = 16;
    const src = makeTestBuffer(w, h);
    const cases: AdjustmentValues[] = [
      { ...DEFAULT_ADJUSTMENTS, exposure: 35 },
      { ...DEFAULT_ADJUSTMENTS, brightness: -40 },
      { ...DEFAULT_ADJUSTMENTS, contrast: 55 },
      { ...DEFAULT_ADJUSTMENTS, temperature: 45 },
      { ...DEFAULT_ADJUSTMENTS, tint: -30 },
      { ...DEFAULT_ADJUSTMENTS, exposure: 25, brightness: 15, contrast: 30, temperature: -20, tint: 22 }
    ];
    for (const adj of cases) {
      const actual = applyPixelAdjustments(src, w, h, adj);
      const expected = referenceApplyPixelAdjustments(src, w, h, adj);
      expect(actual).toEqual(expected);
    }
  });

  it("preserves half-up rounding on .5 boundaries instead of round-to-even", () => {
    // tint = 5 => tintShift = 3.0; temperature = 5 => tempShift = 3.5 (exact .5)
    const src = new Uint8ClampedArray([
      2, 2, 2, 255, // r = 2 + 3.5 = 5.5 -> 6 (half-up)
      3, 3, 3, 255  // r = 3 + 3.5 = 6.5 -> 7 (half-up, round-to-even would give 6)
    ]);
    const adj: AdjustmentValues = { ...DEFAULT_ADJUSTMENTS, temperature: 5 };
    const actual = applyPixelAdjustments(src, 2, 1, adj);
    const expected = referenceApplyPixelAdjustments(src, 2, 1, adj);
    expect(actual).toEqual(expected);
    expect(actual[0]).toBe(6);
    expect(actual[4]).toBe(7);
  });

  it("matches reference math for saturation and grayscale", () => {
    const w = 17;
    const h = 13;
    const src = makeTestBuffer(w, h);
    for (const adj of [
      { ...DEFAULT_ADJUSTMENTS, saturation: 60 },
      { ...DEFAULT_ADJUSTMENTS, saturation: -50, brightness: 10, contrast: 15 },
      { ...DEFAULT_ADJUSTMENTS, grayscale: true, exposure: -20, contrast: 25 }
    ]) {
      expect(applyPixelAdjustments(src, w, h, adj)).toEqual(referenceApplyPixelAdjustments(src, w, h, adj));
    }
  });

  it("matches reference math for vignette including 1x1 images", () => {
    const w = 19;
    const h = 15;
    const src = makeTestBuffer(w, h);
    const adj: AdjustmentValues = { ...DEFAULT_ADJUSTMENTS, vignette: 65, brightness: 8, contrast: 12 };
    expect(applyPixelAdjustments(src, w, h, adj)).toEqual(referenceApplyPixelAdjustments(src, w, h, adj));

    // 1x1 edge case
    const single = new Uint8ClampedArray([180, 120, 90, 200]);
    expect(applyPixelAdjustments(single, 1, 1, { ...DEFAULT_ADJUSTMENTS, vignette: 50 })).toEqual(
      referenceApplyPixelAdjustments(single, 1, 1, { ...DEFAULT_ADJUSTMENTS, vignette: 50 })
    );
  });

  it("matches reference math for partial masks, pixelation, and combined adjustments", () => {
    const w = 17;
    const h = 13;
    const src = makeTestBuffer(w, h);
    const mask = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const m = i % 3 === 0 ? 0 : i % 3 === 1 ? 255 : (i * 19) % 254 + 1;
      mask[i * 4] = m;
      mask[i * 4 + 1] = m;
      mask[i * 4 + 2] = m;
      mask[i * 4 + 3] = 255;
    }

    const cases: AdjustmentValues[] = [
      { ...DEFAULT_ADJUSTMENTS, pixelate: 5, contrast: 20 },
      { ...DEFAULT_ADJUSTMENTS, brightness: 20, saturation: 35, vignette: 40 },
      {
        ...DEFAULT_ADJUSTMENTS,
        brightness: 12,
        contrast: 22,
        saturation: 30,
        exposure: 15,
        temperature: 18,
        tint: -12,
        vignette: 35,
        pixelate: 4
      }
    ];

    for (const adj of cases) {
      expect(applyPixelAdjustments(src, w, h, adj, mask)).toEqual(referenceApplyPixelAdjustments(src, w, h, adj, mask));
    }
  });
});

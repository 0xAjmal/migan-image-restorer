import { describe, expect, it } from "vitest";
import {
  applyColorizeAbToRgba,
  COLORIZE_INPUT_SIZE,
  linearToSrgb,
  prepareColorizeInput,
  rgbToLabL,
  srgbToLinear
} from "./colorize";
import { blendRestoredRgba } from "./faceRestore";

const REF_XN = 0.95047;
const REF_ZN = 1.08883;
const REF_LAB_EPSILON = 216 / 24389;
const REF_LAB_KAPPA = 24389 / 27;
const REF_LAB_DELTA = 6 / 29;

function refLabF(t: number): number {
  return t > REF_LAB_EPSILON ? Math.cbrt(t) : (REF_LAB_KAPPA * t + 16) / 116;
}

function refLabFInv(t: number): number {
  return t > REF_LAB_DELTA ? t * t * t : (116 * t - 16) / REF_LAB_KAPPA;
}

/** Test-only float CIE 1976 L*a*b* (D65) reference oracle for applyColorizeAbToRgba assertions. */
function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r / 255);
  const gl = srgbToLinear(g / 255);
  const bl = srgbToLinear(b / 255);

  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / REF_XN;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
  const z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / REF_ZN;

  const fx = refLabF(x);
  const fy = refLabF(y);
  const fz = refLabF(z);

  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/** Test-only float CIE 1976 L*a*b* -> sRGB reference oracle for applyColorizeAbToRgba assertions. */
function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;

  const x = REF_XN * refLabFInv(fx);
  const y = L > REF_LAB_KAPPA * REF_LAB_EPSILON ? fy * fy * fy : L / REF_LAB_KAPPA;
  const z = REF_ZN * refLabFInv(fz);

  const rl = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  const bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  return [
    Math.round(linearToSrgb(rl) * 255),
    Math.round(linearToSrgb(gl) * 255),
    Math.round(linearToSrgb(bl) * 255)
  ];
}

describe("rgbToLabL", () => {
  it("computes CIE LAB L* luminance accurately across representative sRGB colors", () => {
    expect(rgbToLabL(0, 0, 0)).toBeCloseTo(0, 6);
    expect(rgbToLabL(255, 255, 255)).toBeCloseTo(100, 4);

    const samples: Array<[number, number, number]> = [
      [0, 0, 0],
      [255, 255, 255],
      [128, 128, 128],
      [220, 40, 40],
      [40, 200, 60],
      [35, 90, 230],
      [240, 210, 60],
      [50, 200, 210],
      [195, 140, 110], // portrait skin tone
      [140, 112, 78] // sepia paper tone
    ];

    for (const [r, g, b] of samples) {
      const [expectedL] = rgbToLab(r, g, b);
      expect(rgbToLabL(r, g, b)).toBeCloseTo(expectedL, 6);
    }
  });
});

describe("prepareColorizeInput", () => {
  it("normalizes sepia-tinted inputs to pure neutral grayscale luminance (R === G === B)", () => {
    const w = 8;
    const h = 6;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        // Strong warm sepia tint (R > G > B) with horizontal gradient
        const t = x / (w - 1);
        rgba[idx] = Math.round(90 + t * 120);
        rgba[idx + 1] = Math.round(68 + t * 92);
        rgba[idx + 2] = Math.round(42 + t * 56);
        rgba[idx + 3] = 255;
      }
    }

    const inputSize = 16;
    const tensor = prepareColorizeInput(rgba, w, h, inputSize);
    const plane = inputSize * inputSize;
    expect(tensor.length).toBe(3 * plane);

    for (let p = 0; p < plane; p++) {
      const r = tensor[p];
      const g = tensor[plane + p];
      const b = tensor[2 * plane + p];
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1);
      expect(r).toBe(g);
      expect(g).toBe(b);
    }

    // Left edge should be darker than right edge
    expect(tensor[0]).toBeLessThan(tensor[inputSize - 1]);
  });

  it("defaults to COLORIZE_INPUT_SIZE (512)", () => {
    const rgba = new Uint8ClampedArray([120, 120, 120, 255]);
    const tensor = prepareColorizeInput(rgba, 1, 1);
    expect(tensor.length).toBe(3 * COLORIZE_INPUT_SIZE * COLORIZE_INPUT_SIZE);
  });
});

describe("applyColorizeAbToRgba", () => {
  function makeGrayImage(w: number, h: number, luma: number, alpha = 255): Uint8ClampedArray {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      rgba[i * 4] = luma;
      rgba[i * 4 + 1] = luma;
      rgba[i * 4 + 2] = luma;
      rgba[i * 4 + 3] = alpha;
    }
    return rgba;
  }

  function makeUniformAb(abW: number, abH: number, aVal: number, bVal: number): Float32Array {
    const plane = abW * abH;
    const ab = new Float32Array(2 * plane);
    ab.fill(aVal, 0, plane);
    ab.fill(bVal, plane, 2 * plane);
    return ab;
  }

  it("transfers chroma while preserving native-resolution L* luminance and alpha", () => {
    const w = 6;
    const h = 4;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const luma = 50 + ((i * 7) % 150);
      rgba[i * 4] = luma;
      rgba[i * 4 + 1] = luma;
      rgba[i * 4 + 2] = luma;
      rgba[i * 4 + 3] = (i * 19) % 256;
    }

    const ab = makeUniformAb(4, 4, 24, 18);
    const out = applyColorizeAbToRgba(rgba, w, h, ab, 4, 4, 100, 100);

    expect(out.length).toBe(rgba.length);
    for (let i = 0; i < w * h; i++) {
      const idx = i * 4;
      // Alpha is preserved byte-for-byte
      expect(out[idx + 3]).toBe(rgba[idx + 3]);

      const [origL] = rgbToLab(rgba[idx], rgba[idx + 1], rgba[idx + 2]);
      const [outL, outA, outB] = rgbToLab(out[idx], out[idx + 1], out[idx + 2]);
      // Original luminance L* preserved within rounding tolerance
      expect(Math.abs(outL - origL)).toBeLessThan(1.0);
      // Warm chroma transferred
      expect(outA).toBeGreaterThan(15);
      expect(outB).toBeGreaterThan(10);
    }
  });

  it("scales chroma according to saturationPct (0%, 100%, 150%)", () => {
    const rgba = makeGrayImage(4, 4, 130, 255);
    const ab = makeUniformAb(4, 4, 20, 15);

    const sat0 = applyColorizeAbToRgba(rgba, 4, 4, ab, 4, 4, 0, 100);
    const sat100 = applyColorizeAbToRgba(rgba, 4, 4, ab, 4, 4, 100, 100);
    const sat150 = applyColorizeAbToRgba(rgba, 4, 4, ab, 4, 4, 150, 100);

    const [, a0, b0] = rgbToLab(sat0[0], sat0[1], sat0[2]);
    const [, a100, b100] = rgbToLab(sat100[0], sat100[1], sat100[2]);
    const [, a150, b150] = rgbToLab(sat150[0], sat150[1], sat150[2]);

    expect(Math.abs(a0)).toBeLessThan(1);
    expect(Math.abs(b0)).toBeLessThan(1);
    expect(a100).toBeGreaterThan(15);
    expect(b100).toBeGreaterThan(10);
    expect(a150).toBeGreaterThan(a100 + 5);
    expect(b150).toBeGreaterThan(b100 + 4);
  });

  it("honors blendPct and maskRgba (R=0 applies effect, R=255 preserves original)", () => {
    const rgba = makeGrayImage(2, 1, 128, 200);
    const ab = makeUniformAb(2, 1, 30, 25);
    // Pixel 0 masked in (R=0), Pixel 1 masked out (R=255)
    const mask = new Uint8ClampedArray([
      0, 0, 0, 255,
      255, 255, 255, 255
    ]);

    const masked = applyColorizeAbToRgba(rgba, 2, 1, ab, 2, 1, 100, 100, mask);
    // Pixel 0 is colorized (R > B)
    expect(masked[0]).toBeGreaterThan(masked[2] + 15);
    expect(masked[3]).toBe(200);
    // Pixel 1 is untouched original gray
    expect(masked[4]).toBe(128);
    expect(masked[5]).toBe(128);
    expect(masked[6]).toBe(128);
    expect(masked[7]).toBe(200);

    const blendZero = applyColorizeAbToRgba(rgba, 2, 1, ab, 2, 1, 100, 0);
    expect(Array.from(blendZero)).toEqual(Array.from(rgba));

    const blendHalf = applyColorizeAbToRgba(rgba, 2, 1, ab, 2, 1, 100, 50);
    expect(blendHalf[0]).toBeGreaterThan(128);
    expect(blendHalf[0]).toBeLessThan(masked[0]);
  });

  it("sanitizes non-finite ab values without producing NaN", () => {
    const rgba = makeGrayImage(2, 2, 128, 255);
    const ab = new Float32Array(2 * 4);
    ab[0] = Number.NaN;
    ab[4] = Number.POSITIVE_INFINITY;
    const out = applyColorizeAbToRgba(rgba, 2, 2, ab, 2, 2, 100, 100);
    for (let i = 0; i < out.length; i++) {
      expect(Number.isFinite(out[i])).toBe(true);
    }
    expect(out[0]).toBe(128);
    expect(out[1]).toBe(128);
    expect(out[2]).toBe(128);
  });

  it("matches reference float LAB + blendRestoredRgba path within 1 uint8 step across colors, masks, and blends", () => {
    function referenceApplyColorizeAbToRgba(
      originalRgba: Uint8ClampedArray,
      width: number,
      height: number,
      abData: Float32Array,
      abW: number,
      abH: number,
      saturationPct: number,
      blendPct: number,
      maskRgba?: Uint8ClampedArray
    ): Uint8ClampedArray {
      const clampVal = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
      const colorized = new Uint8ClampedArray(width * height * 4);
      const satScale = clampVal(Number.isFinite(saturationPct) ? saturationPct : 100, 0, 150) / 100;
      const abPlane = abW * abH;
      const scaleX = abW / Math.max(1, width);
      const scaleY = abH / Math.max(1, height);
      const maxAbX = Math.max(0, abW - 1);
      const maxAbY = Math.max(0, abH - 1);

      for (let y = 0; y < height; y++) {
        const sy = clampVal((y + 0.5) * scaleY - 0.5, 0, maxAbY);
        const y0 = Math.floor(sy);
        const y1 = Math.min(maxAbY, y0 + 1);
        const fy = sy - y0;
        const wy0 = 1 - fy;
        const abRow0 = y0 * abW;
        const abRow1 = y1 * abW;
        const dstRow = y * width;

        for (let x = 0; x < width; x++) {
          const idx = (dstRow + x) * 4;
          const L = rgbToLabL(originalRgba[idx], originalRgba[idx + 1], originalRgba[idx + 2]);
          const sx = clampVal((x + 0.5) * scaleX - 0.5, 0, maxAbX);
          const x0 = Math.floor(sx);
          const x1 = Math.min(maxAbX, x0 + 1);
          const fx = sx - x0;
          const wx0 = 1 - fx;

          const p00 = abRow0 + x0;
          const p10 = abRow0 + x1;
          const p01 = abRow1 + x0;
          const p11 = abRow1 + x1;

          const w00 = wx0 * wy0;
          const w10 = fx * wy0;
          const w01 = wx0 * fy;
          const w11 = fx * fy;

          const rawA =
            abData[p00] * w00 +
            abData[p10] * w10 +
            abData[p01] * w01 +
            abData[p11] * w11;
          const rawB =
            abData[abPlane + p00] * w00 +
            abData[abPlane + p10] * w10 +
            abData[abPlane + p01] * w01 +
            abData[abPlane + p11] * w11;

          const a = Number.isFinite(rawA) ? clampVal(rawA * satScale, -128, 127) : 0;
          const b = Number.isFinite(rawB) ? clampVal(rawB * satScale, -128, 127) : 0;
          const [r, g, bOut] = labToRgb(L, a, b);
          colorized[idx] = r;
          colorized[idx + 1] = g;
          colorized[idx + 2] = bOut;
          colorized[idx + 3] = originalRgba[idx + 3];
        }
      }

      const safeBlend = Number.isFinite(blendPct) ? blendPct : 100;
      return blendRestoredRgba(originalRgba, colorized, safeBlend, maskRgba);
    }

    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      // Span dark/near-zero values, midtones, saturated colors, and highlights
      rgba[i * 4] = i;
      rgba[i * 4 + 1] = (i * 5) & 255;
      rgba[i * 4 + 2] = (255 - i * 3) & 255;
      rgba[i * 4 + 3] = (i * 13) & 255;
    }

    const abW = 8;
    const abH = 8;
    const plane = abW * abH;
    const ab = new Float32Array(2 * plane);
    for (let i = 0; i < plane; i++) {
      // Include wide chroma range that exercises out-of-gamut clamping (< 0 and > 1 linear RGB)
      ab[i] = ((i % 16) - 8) * 14;
      ab[plane + i] = (Math.floor(i / 4) - 8) * 14;
    }

    const mask = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const m = i % 3 === 0 ? 0 : i % 3 === 1 ? 128 : 255;
      mask[i * 4] = m;
      mask[i * 4 + 1] = m;
      mask[i * 4 + 2] = m;
      mask[i * 4 + 3] = 255;
    }

    const cases: Array<{ sat: number; blend: number; mask?: Uint8ClampedArray }> = [
      { sat: 0, blend: 100 },
      { sat: 100, blend: 100 },
      { sat: 150, blend: 100 },
      { sat: 105, blend: 90 },
      { sat: 105, blend: 50, mask },
      { sat: 120, blend: 100, mask },
      { sat: 100, blend: 0, mask },
      { sat: 100, blend: -25 },
      { sat: Number.NaN, blend: Number.NaN, mask }
    ];

    for (const { sat, blend, mask: m } of cases) {
      const actual = applyColorizeAbToRgba(rgba, w, h, ab, abW, abH, sat, blend, m);
      const expected = referenceApplyColorizeAbToRgba(rgba, w, h, ab, abW, abH, sat, blend, m);

      expect(actual.length).toBe(expected.length);
      expect(actual).not.toBe(rgba);

      for (let i = 0; i < w * h; i++) {
        const idx = i * 4;
        expect(Math.abs(actual[idx] - expected[idx])).toBeLessThanOrEqual(1);
        expect(Math.abs(actual[idx + 1] - expected[idx + 1])).toBeLessThanOrEqual(1);
        expect(Math.abs(actual[idx + 2] - expected[idx + 2])).toBeLessThanOrEqual(1);
        expect(actual[idx + 3]).toBe(rgba[idx + 3]);
      }
    }
  });
});

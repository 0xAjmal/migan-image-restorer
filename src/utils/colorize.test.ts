import { describe, expect, it } from "vitest";
import {
  applyColorizeAbToRgba,
  COLORIZE_INPUT_SIZE,
  labToRgb,
  prepareColorizeInput,
  rgbToLab,
  rgbToLabL
} from "./colorize";

describe("CIE LAB conversion", () => {
  it("round-trips representative sRGB colors within 1 uint8 step", () => {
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
      const [L, a, bStar] = rgbToLab(r, g, b);
      const [rr, gg, bb] = labToRgb(L, a, bStar);
      expect(Math.abs(rr - r)).toBeLessThanOrEqual(1);
      expect(Math.abs(gg - g)).toBeLessThanOrEqual(1);
      expect(Math.abs(bb - b)).toBeLessThanOrEqual(1);
      expect(rgbToLabL(r, g, b)).toBeCloseTo(L, 6);
    }
  });

  it("maps neutral grays to a* ≈ 0 and b* ≈ 0", () => {
    for (const v of [0, 64, 128, 192, 255]) {
      const [, a, b] = rgbToLab(v, v, v);
      expect(Math.abs(a)).toBeLessThan(0.05);
      expect(Math.abs(b)).toBeLessThan(0.05);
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
});

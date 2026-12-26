/**
 * Pure, DOM-free CIE LAB color conversion and chroma transfer helpers for on-device
 * AI photo colorization (DDColor Tiny).
 * Safe to import in both Web Workers and unit tests.
 */

import { createBilinearAxisTable } from "./bilinearResize";

export const COLORIZE_INPUT_SIZE = 512;

// CIE D65 reference white point
const XN = 0.95047;
const YN = 1.0;
const ZN = 1.08883;
const LAB_EPSILON = 216 / 24389; // (6/29)^3
const LAB_KAPPA = 24389 / 27; // (29/3)^3
const LAB_DELTA = 6 / 29;
const LAB_OFFSET = 16 / 116;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Converts normalized sRGB channel [0, 1] to linear RGB [0, 1]. */
export function srgbToLinear(c: number): number {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.04045 ? clamped / 12.92 : Math.pow((clamped + 0.055) / 1.055, 2.4);
}

/** Converts linear RGB channel [0, 1] to normalized sRGB [0, 1]. */
export function linearToSrgb(c: number): number {
  const clamped = clamp(c, 0, 1);
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
}

// Precomputed lookup tables for fast 8-bit sRGB <-> linear RGB conversion in applyColorizeAbToRgba.
// 4097 entries (0..4096) keep linear->sRGB quantization error <= 0.41 LSB (< 1 uint8 step) across [0, 1].
const SRGB8_TO_LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  SRGB8_TO_LINEAR[i] = srgbToLinear(i / 255);
}

const LINEAR_TO_SRGB8_MAX = 4096;
const LINEAR_TO_SRGB8 = new Uint8Array(LINEAR_TO_SRGB8_MAX + 1);
for (let i = 0; i <= LINEAR_TO_SRGB8_MAX; i++) {
  LINEAR_TO_SRGB8[i] = Math.round(linearToSrgb(i / LINEAR_TO_SRGB8_MAX) * 255);
}

function labF(t: number): number {
  return t > LAB_EPSILON ? Math.cbrt(t) : (LAB_KAPPA * t + 16) / 116;
}

function labFInv(t: number): number {
  return t > LAB_DELTA ? t * t * t : (116 * t - 16) / LAB_KAPPA;
}

/**
 * Converts sRGB channels in [0, 255] to CIE 1976 L*a*b* (D65).
 * L* in [0, 100], a* and b* roughly in [-128, 127].
 */
export function rgbToLab(r: number, g: number, b: number): [number, number, number] {
  const rl = srgbToLinear(r / 255);
  const gl = srgbToLinear(g / 255);
  const bl = srgbToLinear(b / 255);

  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / XN;
  const y = (0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl) / YN;
  const z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / ZN;

  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);

  const L = 116 * fy - 16;
  const a = 500 * (fx - fy);
  const bStar = 200 * (fy - fz);
  return [L, a, bStar];
}

/**
 * Computes only CIE LAB L* luminance [0, 100] from sRGB channels in [0, 255].
 */
export function rgbToLabL(r: number, g: number, b: number): number {
  const rl = srgbToLinear(r / 255);
  const gl = srgbToLinear(g / 255);
  const bl = srgbToLinear(b / 255);
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
  return 116 * labF(y) - 16;
}

/**
 * Converts CIE 1976 L*a*b* (D65) to clamped sRGB uint8 channels [0, 255].
 */
export function labToRgb(L: number, a: number, b: number): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;

  const x = XN * labFInv(fx);
  const y = YN * (L > LAB_KAPPA * LAB_EPSILON ? fy * fy * fy : L / LAB_KAPPA);
  const z = ZN * labFInv(fz);

  const rl = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  const gl = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  const bl = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  return [
    Math.round(linearToSrgb(rl) * 255),
    Math.round(linearToSrgb(gl) * 255),
    Math.round(linearToSrgb(bl) * 255)
  ];
}

/**
 * Converts a CIE LAB L* value (with a* = 0, b* = 0) directly to neutral grayscale sRGB in [0, 1].
 * Since a* = b* = 0 implies x/Xn = y/Yn = z/Zn = Y, linear R = G = B = Y.
 */
function labLToGraySrgb01(L: number): number {
  const fy = (L + 16) / 116;
  const y = L > LAB_KAPPA * LAB_EPSILON ? fy * fy * fy : L / LAB_KAPPA;
  return linearToSrgb(y);
}

/**
 * Downscales an RGBA image to `inputSize × inputSize` via bilinear interpolation,
 * normalizes tinted/sepia inputs to pure CIE LAB grayscale luminance (L*, a*=0, b*=0),
 * and packs the resulting neutral gray sRGB [0, 1] into an NCHW Float32Array [1, 3, H, W].
 */
export function prepareColorizeInput(
  rgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  inputSize: number = COLORIZE_INPUT_SIZE
): Float32Array<ArrayBuffer> {
  const dstW = Math.max(1, Math.round(inputSize));
  const dstH = Math.max(1, Math.round(inputSize));
  const planeSize = dstW * dstH;
  const tensor = new Float32Array(3 * planeSize);

  if (srcW <= 0 || srcH <= 0 || rgba.length < srcW * srcH * 4) {
    return tensor;
  }

  const xTable = createBilinearAxisTable(srcW, dstW, srcW / dstW);
  const yTable = createBilinearAxisTable(srcH, dstH, srcH / dstH);
  const x0Arr = xTable.i0;
  const x1Arr = xTable.i1;
  const wx0Arr = xTable.w0;
  const wx1Arr = xTable.w1;
  const y0Arr = yTable.i0;
  const y1Arr = yTable.i1;
  const wy0Arr = yTable.w0;
  const wy1Arr = yTable.w1;

  for (let dy = 0; dy < dstH; dy++) {
    const row0 = y0Arr[dy] * srcW;
    const row1 = y1Arr[dy] * srcW;
    const wy0 = wy0Arr[dy];
    const wy1 = wy1Arr[dy];
    const dstRow = dy * dstW;

    for (let dx = 0; dx < dstW; dx++) {
      const x0 = x0Arr[dx];
      const x1 = x1Arr[dx];
      const wx0 = wx0Arr[dx];
      const wx1 = wx1Arr[dx];

      const i00 = (row0 + x0) * 4;
      const i10 = (row0 + x1) * 4;
      const i01 = (row1 + x0) * 4;
      const i11 = (row1 + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx1 * wy0;
      const w01 = wx0 * wy1;
      const w11 = wx1 * wy1;

      const r = rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11;
      const g = rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11;
      const b = rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11;

      const L = rgbToLabL(r, g, b);
      const gray = labLToGraySrgb01(L);

      const p = dstRow + dx;
      tensor[p] = gray;
      tensor[planeSize + p] = gray;
      tensor[2 * planeSize + p] = gray;
    }
  }

  return tensor;
}

/**
 * Transfers upsampled predicted CIE LAB `a*` and `b*` chroma channels ([1, 2, abH, abW])
 * onto the native-resolution `L*` luminance of `originalRgba`, scales chroma by
 * `saturationPct` (0..150%), preserves original alpha, and composites with `originalRgba`
 * according to `blendPct` (0..100%) and optional `maskRgba` (R=0 applies effect, R=255 preserves original).
 */
export function applyColorizeAbToRgba(
  originalRgba: Uint8ClampedArray,
  width: number,
  height: number,
  abData: Float32Array,
  abW: number,
  abH: number,
  saturationPct: number,
  blendPct: number,
  maskRgba?: Uint8ClampedArray
): Uint8ClampedArray<ArrayBuffer> {
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);
  const blend = clamp(Number.isFinite(blendPct) ? blendPct : 100, 0, 100) / 100;

  if (blend <= 0) {
    out.set(originalRgba.subarray(0, out.length));
    return out;
  }

  const satScale = clamp(Number.isFinite(saturationPct) ? saturationPct : 100, 0, 150) / 100;
  const abPlane = abW * abH;

  const xTable = createBilinearAxisTable(abW, width, abW / Math.max(1, width));
  const yTable = createBilinearAxisTable(abH, height, abH / Math.max(1, height));
  const x0Arr = xTable.i0;
  const x1Arr = xTable.i1;
  const wx0Arr = xTable.w0;
  const wx1Arr = xTable.w1;
  const y0Arr = yTable.i0;
  const y1Arr = yTable.i1;
  const wy0Arr = yTable.w0;
  const wy1Arr = yTable.w1;

  for (let y = 0; y < height; y++) {
    const abRow0 = y0Arr[y] * abW;
    const abRow1 = y1Arr[y] * abW;
    const wy0 = wy0Arr[y];
    const wy1 = wy1Arr[y];
    const dstRow = y * width;

    for (let x = 0; x < width; x++) {
      const idx = (dstRow + x) * 4;
      const origR = originalRgba[idx];
      const origG = originalRgba[idx + 1];
      const origB = originalRgba[idx + 2];
      const origA = originalRgba[idx + 3];

      const w = maskRgba ? blend * (1 - maskRgba[idx] / 255) : blend;
      if (w <= 0) {
        out[idx] = origR;
        out[idx + 1] = origG;
        out[idx + 2] = origB;
        out[idx + 3] = origA;
        continue;
      }

      const x0 = x0Arr[x];
      const x1 = x1Arr[x];
      const wx0 = wx0Arr[x];
      const wx1 = wx1Arr[x];

      const w00 = wx0 * wy0;
      const w10 = wx1 * wy0;
      const w01 = wx0 * wy1;
      const w11 = wx1 * wy1;

      const p00 = abRow0 + x0;
      const p10 = abRow0 + x1;
      const p01 = abRow1 + x0;
      const p11 = abRow1 + x1;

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

      const a = Number.isFinite(rawA) ? clamp(rawA * satScale, -128, 127) : 0;
      const b = Number.isFinite(rawB) ? clamp(rawB * satScale, -128, 127) : 0;

      // Inlined scalar sRGB -> CIE LAB Y/fy -> CIE XYZ -> linear RGB -> sRGB LUT
      const rl = SRGB8_TO_LINEAR[origR];
      const gl = SRGB8_TO_LINEAR[origG];
      const bl = SRGB8_TO_LINEAR[origB];
      const yLin = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
      const labFy = yLin > LAB_EPSILON ? Math.cbrt(yLin) : (LAB_KAPPA * yLin + 16) / 116;

      const labFx = labFy + a / 500;
      const labFz = labFy - b / 200;
      const xyzX = XN * (labFx > LAB_DELTA ? labFx * labFx * labFx : (116 * labFx - 16) / LAB_KAPPA);
      const xyzZ = ZN * (labFz > LAB_DELTA ? labFz * labFz * labFz : (116 * labFz - 16) / LAB_KAPPA);

      const outRl = 3.2404542 * xyzX - 1.5371385 * yLin - 0.4985314 * xyzZ;
      const outGl = -0.9692660 * xyzX + 1.8760108 * yLin + 0.0415560 * xyzZ;
      const outBl = 0.0556434 * xyzX - 0.2040259 * yLin + 1.0572252 * xyzZ;

      const r = outRl <= 0 ? 0 : outRl >= 1 ? 255 : LINEAR_TO_SRGB8[(outRl * LINEAR_TO_SRGB8_MAX + 0.5) | 0];
      const g = outGl <= 0 ? 0 : outGl >= 1 ? 255 : LINEAR_TO_SRGB8[(outGl * LINEAR_TO_SRGB8_MAX + 0.5) | 0];
      const bOut = outBl <= 0 ? 0 : outBl >= 1 ? 255 : LINEAR_TO_SRGB8[(outBl * LINEAR_TO_SRGB8_MAX + 0.5) | 0];

      if (w >= 1) {
        out[idx] = r;
        out[idx + 1] = g;
        out[idx + 2] = bOut;
        out[idx + 3] = origA;
      } else {
        const inv = 1 - w;
        out[idx] = Math.round(origR * inv + r * w);
        out[idx + 1] = Math.round(origG * inv + g * w);
        out[idx + 2] = Math.round(origB * inv + bOut * w);
        out[idx + 3] = origA;
      }
    }
  }

  return out;
}

// Re-export constant for convenience in tests/diagnostics
export { LAB_OFFSET };

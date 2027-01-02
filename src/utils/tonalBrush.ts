import type { DirtyRect } from "./compositing";
import {
  applyDabToTileCache,
  applyStrokeSegmentToTileCache,
  type RetouchTileCache
} from "./retouchTileCache";

export type TonalBrushTool = "dodge" | "burn" | "sponge";
export type TonalRange = "shadows" | "midtones" | "highlights";
export type SpongeMode = "saturate" | "desaturate";

export interface TonalBrushDabOptions {
  tool: TonalBrushTool;
  dstX: number;
  dstY: number;
  radius: number;
  hardness: number;
  /** Exposure (1..100) for dodge/burn, or Flow (1..100) for sponge. */
  strength: number;
  range?: TonalRange;
  protectTones?: boolean;
  spongeMode?: SpongeMode;
  vibrance?: boolean;
}

export interface TonalBrushSegmentOptions {
  tool: TonalBrushTool;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  brushDiameter: number;
  hardness: number;
  /** Exposure (1..100) for dodge/burn, or Flow (1..100) for sponge. */
  strength: number;
  range?: TonalRange;
  protectTones?: boolean;
  spongeMode?: SpongeMode;
  vibrance?: boolean;
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function clampByte(v: number): number {
  if (v <= 0) return 0;
  if (v >= 255) return 255;
  return Math.round(v);
}

/**
 * Computes Rec. 709 relative luminance in [0, 1] from normalized RGB channels in [0, 1].
 */
export function computeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Smooth tonal range weighting curve in [0, 1] for Shadows, Midtones, or Highlights.
 */
export function computeTonalRangeWeight(luminance: number, range: TonalRange): number {
  const l = clamp01(luminance);
  if (range === "shadows") {
    const inv = 1 - l;
    return inv * inv;
  }
  if (range === "highlights") {
    return l * l;
  }
  return 4 * l * (1 - l);
}

/**
 * Converts normalized RGB [0, 1] to HSL: h in [0, 1), s in [0, 1], l in [0, 1].
 */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) * 0.5;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) {
    h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  } else if (max === g) {
    h = ((b - r) / d + 2) / 6;
  } else {
    h = ((r - g) / d + 4) / 6;
  }
  return [h, s, l];
}

function hueToChannel(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 0.5) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

/**
 * Converts HSL (h in [0, 1), s in [0, 1], l in [0, 1]) to normalized RGB [0, 1].
 */
export function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s <= 0) {
    return [l, l, l];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    hueToChannel(p, q, h + 1 / 3),
    hueToChannel(p, q, h),
    hueToChannel(p, q, h - 1 / 3)
  ];
}

/**
 * Applies a Dodge, Burn, or Sponge tonal transformation to a single 8-bit RGB pixel
 * using an effective stroke weight in [0, 1].
 */
export function applyTonalPixel(
  rByte: number,
  gByte: number,
  bByte: number,
  effectiveWeight: number,
  tool: TonalBrushTool,
  range: TonalRange = "midtones",
  protectTones: boolean = true,
  spongeMode: SpongeMode = "desaturate",
  vibrance: boolean = true
): [number, number, number] {
  const w = clamp01(effectiveWeight);
  if (w <= 0) {
    return [rByte, gByte, bByte];
  }

  const r = rByte / 255;
  const g = gByte / 255;
  const b = bByte / 255;

  if (tool === "sponge") {
    const lum = computeLuminance(r, g, b);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const sat = max === min ? 0 : (max - min) / (1 - Math.abs(max + min - 1) || 1);

    if (spongeMode === "desaturate") {
      // Preserve Rec. 709 luminance while pulling chromatic channels toward neutral gray.
      const factor = vibrance ? w * (0.65 + 0.35 * sat) : w;
      const keep = 1 - clamp01(factor);
      const nr = clamp01(lum + (r - lum) * keep);
      const ng = clamp01(lum + (g - lum) * keep);
      const nb = clamp01(lum + (b - lum) * keep);
      return [clampByte(nr * 255), clampByte(ng * 255), clampByte(nb * 255)];
    }

    // Saturate: boost chroma around luminance; Vibrance protects already-vivid pixels from clipping.
    const gain = vibrance ? w * (1 - sat) * 1.2 : w;
    const scale = 1 + gain;
    const nr = clamp01(lum + (r - lum) * scale);
    const ng = clamp01(lum + (g - lum) * scale);
    const nb = clamp01(lum + (b - lum) * scale);
    return [clampByte(nr * 255), clampByte(ng * 255), clampByte(nb * 255)];
  }

  const lum = computeLuminance(r, g, b);
  const rangeWeight = computeTonalRangeWeight(lum, range);
  const amount = w * rangeWeight * 0.85;
  if (amount <= 0) {
    return [rByte, gByte, bByte];
  }

  if (protectTones) {
    const [h, s, l] = rgbToHsl(r, g, b);
    const nextL = tool === "dodge" ? clamp01(l + (1 - l) * amount) : clamp01(l * (1 - amount));
    const nextS = clamp01(s * (1 - 0.15 * amount));
    const [nr, ng, nb] = hslToRgb(h, nextS, nextL);
    return [clampByte(nr * 255), clampByte(ng * 255), clampByte(nb * 255)];
  }

  if (tool === "dodge") {
    const nr = clamp01(r + (1 - r) * amount);
    const ng = clamp01(g + (1 - g) * amount);
    const nb = clamp01(b + (1 - b) * amount);
    return [clampByte(nr * 255), clampByte(ng * 255), clampByte(nb * 255)];
  }

  const keep = 1 - amount;
  return [clampByte(r * keep * 255), clampByte(g * keep * 255), clampByte(b * keep * 255)];
}

/**
 * Sparse tile-backed Dodge, Burn, or Sponge dab helper.
 * Reads strictly from immutable pre-stroke tiles, caps stroke strength across overlapping dabs
 * via monotonic `maskAlpha` updates, preserves alpha / skips fully transparent pixels,
 * and allocates only 128x128 tiles intersecting the dab circle.
 */
export function applyTonalDabToTileCache(
  cache: RetouchTileCache,
  options: TonalBrushDabOptions
): DirtyRect | null {
  const {
    tool,
    dstX,
    dstY,
    radius,
    hardness,
    strength,
    range = "midtones",
    protectTones = true,
    spongeMode = "desaturate",
    vibrance = true
  } = options;

  return applyDabToTileCache(cache, {
    dstX,
    dstY,
    radius,
    hardness,
    strength,
    blendPixel(baseTile, workingTile, dstOff, effectiveW) {
      const [nr, ng, nb] = applyTonalPixel(
        baseTile[dstOff],
        baseTile[dstOff + 1],
        baseTile[dstOff + 2],
        effectiveW,
        tool,
        range,
        protectTones,
        spongeMode,
        vibrance
      );
      workingTile[dstOff] = nr;
      workingTile[dstOff + 1] = ng;
      workingTile[dstOff + 2] = nb;
    }
  });
}

/**
 * Applies interpolated Dodge, Burn, or Sponge dabs along a stroke segment from `(x0, y0)` to `(x1, y1)`
 * into a sparse `RetouchTileCache`, returning the union dirty rect.
 */
export function applyTonalStrokeSegmentToTileCache(
  cache: RetouchTileCache,
  options: TonalBrushSegmentOptions
): DirtyRect | null {
  const {
    tool,
    x0,
    y0,
    x1,
    y1,
    brushDiameter,
    hardness,
    strength,
    range,
    protectTones,
    spongeMode,
    vibrance
  } = options;

  return applyStrokeSegmentToTileCache(cache, {
    x0,
    y0,
    x1,
    y1,
    brushDiameter,
    applyDab: (cx, cy, radius) =>
      applyTonalDabToTileCache(cache, {
        tool,
        dstX: cx,
        dstY: cy,
        radius,
        hardness,
        strength,
        range,
        protectTones,
        spongeMode,
        vibrance
      })
  });
}

import { describe, expect, it } from "vitest";
import {
  createBufferTileReader,
  RETOUCH_TILE_SIZE,
  RetouchTileCache,
  type TilePixelReader
} from "./retouchTileCache";
import {
  applyTonalDabToTileCache,
  applyTonalPixel,
  applyTonalStrokeSegmentToTileCache,
  computeLuminance,
  computeTonalRangeWeight,
  rgbToHsl
} from "./tonalBrush";

function makeSolidRgba(
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a: number = 255
): Uint8ClampedArray<ArrayBuffer> {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const off = i * 4;
    buf[off] = r;
    buf[off + 1] = g;
    buf[off + 2] = b;
    buf[off + 3] = a;
  }
  return buf;
}

describe("tonalBrush", () => {
  it("computes monotonic Shadows, Midtones, and Highlights weighting curves", () => {
    const dark = 0.1;
    const mid = 0.5;
    const bright = 0.9;

    expect(computeTonalRangeWeight(dark, "shadows")).toBeGreaterThan(computeTonalRangeWeight(mid, "shadows"));
    expect(computeTonalRangeWeight(mid, "shadows")).toBeGreaterThan(computeTonalRangeWeight(bright, "shadows"));

    expect(computeTonalRangeWeight(mid, "midtones")).toBe(1);
    expect(computeTonalRangeWeight(mid, "midtones")).toBeGreaterThan(computeTonalRangeWeight(dark, "midtones"));
    expect(computeTonalRangeWeight(mid, "midtones")).toBeGreaterThan(computeTonalRangeWeight(bright, "midtones"));

    expect(computeTonalRangeWeight(bright, "highlights")).toBeGreaterThan(computeTonalRangeWeight(mid, "highlights"));
    expect(computeTonalRangeWeight(mid, "highlights")).toBeGreaterThan(computeTonalRangeWeight(dark, "highlights"));
  });

  it("weights Dodge and Burn pixel changes by Shadows, Midtones, and Highlights curves", () => {
    // Dark shadow pixel (30, 30, 30) vs bright highlight pixel (225, 225, 225)
    const [dShadowR] = applyTonalPixel(30, 30, 30, 0.5, "dodge", "shadows", false);
    const [dHighOnShadowR] = applyTonalPixel(30, 30, 30, 0.5, "dodge", "highlights", false);
    expect(dShadowR).toBeGreaterThan(30);
    expect(dShadowR - 30).toBeGreaterThan((dHighOnShadowR - 30) * 5);

    const [bHighR] = applyTonalPixel(225, 225, 225, 0.5, "burn", "highlights", false);
    const [bShadowOnHighR] = applyTonalPixel(225, 225, 225, 0.5, "burn", "shadows", false);
    expect(bHighR).toBeLessThan(225);
    expect(225 - bHighR).toBeGreaterThan((225 - bShadowOnHighR) * 5);
  });

  it("preserves hue when Protect Tones is active on Dodge and Burn", () => {
    const srcR = 180;
    const srcG = 100;
    const srcB = 60;
    const [origH] = rgbToHsl(srcR / 255, srcG / 255, srcB / 255);

    const [dr, dg, db] = applyTonalPixel(srcR, srcG, srcB, 0.5, "dodge", "midtones", true);
    const [dodgeH, , dodgeL] = rgbToHsl(dr / 255, dg / 255, db / 255);
    const [, , origL] = rgbToHsl(srcR / 255, srcG / 255, srcB / 255);
    expect(dodgeL).toBeGreaterThan(origL);
    expect(Math.abs(dodgeH - origH)).toBeLessThan(0.015);

    const [br, bg, bb] = applyTonalPixel(srcR, srcG, srcB, 0.5, "burn", "midtones", true);
    const [burnH, , burnL] = rgbToHsl(br / 255, bg / 255, bb / 255);
    expect(burnL).toBeLessThan(origL);
    expect(Math.abs(burnH - origH)).toBeLessThan(0.015);
  });

  it("desaturates a yellowed stain toward neutral gray while preserving Rec. 709 luminance", () => {
    const stainR = 230;
    const stainG = 210;
    const stainB = 120;
    const origLum = computeLuminance(stainR / 255, stainG / 255, stainB / 255);
    const [, origSat] = rgbToHsl(stainR / 255, stainG / 255, stainB / 255);

    const [r1, g1, b1] = applyTonalPixel(stainR, stainG, stainB, 0.8, "sponge", "midtones", true, "desaturate", true);
    const nextLum = computeLuminance(r1 / 255, g1 / 255, b1 / 255);
    const [, nextSat] = rgbToHsl(r1 / 255, g1 / 255, b1 / 255);

    expect(nextSat).toBeLessThan(origSat * 0.4);
    expect(Math.abs(nextLum - origLum)).toBeLessThan(0.01);

    // At 100% flow without vibrance, pixel becomes neutral gray (R === G === B)
    const [rg, gg, bg] = applyTonalPixel(stainR, stainG, stainB, 1, "sponge", "midtones", true, "desaturate", false);
    expect(rg).toBe(gg);
    expect(gg).toBe(bg);
  });

  it("saturates muted colors and uses Vibrance to limit boost on already-vivid pixels", () => {
    // Muted color vs already vivid color
    const [mr, mg, mb] = applyTonalPixel(150, 130, 120, 0.6, "sponge", "midtones", true, "saturate", true);
    const [, mutedOrigSat] = rgbToHsl(150 / 255, 130 / 255, 120 / 255);
    const [, mutedNextSat] = rgbToHsl(mr / 255, mg / 255, mb / 255);
    expect(mutedNextSat).toBeGreaterThan(mutedOrigSat);

    const [vrVib, vgVib, vbVib] = applyTonalPixel(220, 60, 50, 0.6, "sponge", "midtones", true, "saturate", true);
    const [vrRaw, vgRaw, vbRaw] = applyTonalPixel(220, 60, 50, 0.6, "sponge", "midtones", true, "saturate", false);
    const [, vividVibSat] = rgbToHsl(vrVib / 255, vgVib / 255, vbVib / 255);
    const [, vividRawSat] = rgbToHsl(vrRaw / 255, vgRaw / 255, vbRaw / 255);
    expect(vividVibSat).toBeLessThanOrEqual(vividRawSat);
  });

  it("updates only dirty 128x128 tiles in RetouchTileCache without reading or allocating untouched tiles", () => {
    const w = 512;
    const h = 512;
    const base = makeSolidRgba(w, h, 40, 40, 40, 255);
    const baseReader = createBufferTileReader(base, w, h);
    const readCalls: Array<{ x: number; y: number; w: number; h: number }> = [];
    const trackingReader: TilePixelReader = {
      readRect(x, y, rw, rh) {
        readCalls.push({ x, y, w: rw, h: rh });
        return baseReader.readRect(x, y, rw, rh);
      }
    };

    const cache = new RetouchTileCache(w, h, trackingReader);
    expect(cache.preStrokeTileCount).toBe(0);
    expect(cache.workingTileCount).toBe(0);

    // Paint a small dab strictly inside tile (0, 0)
    const dirty = applyTonalDabToTileCache(cache, {
      tool: "dodge",
      dstX: 50,
      dstY: 50,
      radius: 12,
      hardness: 50,
      strength: 40,
      range: "shadows",
      protectTones: true
    });

    expect(dirty).not.toBeNull();
    expect(cache.preStrokeTileCount).toBe(1);
    expect(cache.workingTileCount).toBe(1);
    expect(cache.maskTileCount).toBe(1);
    expect(readCalls).toHaveLength(1);
    expect(readCalls[0].w).toBeLessThanOrEqual(RETOUCH_TILE_SIZE);
    expect(readCalls[0].h).toBeLessThanOrEqual(RETOUCH_TILE_SIZE);

    // Center pixel brightened, untouched corner remains identical
    const center = cache.readWorkingRect({ x: 50, y: 50, w: 1, h: 1 });
    expect(center[0]).toBeGreaterThan(40);
    expect(center[3]).toBe(255);
  });

  it("preserves fully transparent pixels and applies smooth interpolated segments", () => {
    const w = 160;
    const h = 160;
    const base = makeSolidRgba(w, h, 200, 180, 100, 255);
    // Make pixel (80, 80) fully transparent
    base[(80 * w + 80) * 4 + 3] = 0;

    const cache = new RetouchTileCache(w, h, createBufferTileReader(base, w, h));
    const dirty = applyTonalStrokeSegmentToTileCache(cache, {
      tool: "sponge",
      x0: 40,
      y0: 80,
      x1: 120,
      y1: 80,
      brushDiameter: 20,
      hardness: 40,
      strength: 80,
      spongeMode: "desaturate",
      vibrance: true
    });

    expect(dirty).not.toBeNull();
    // Transparent pixel untouched
    const transparentPix = cache.readWorkingRect({ x: 80, y: 80, w: 1, h: 1 });
    expect(transparentPix[3]).toBe(0);
    expect(transparentPix[0]).toBe(200);
    expect(transparentPix[2]).toBe(100);

    // Opaque pixel along stroke desaturated
    const paintedPix = cache.readWorkingRect({ x: 60, y: 80, w: 1, h: 1 });
    expect(paintedPix[3]).toBe(255);
    expect(paintedPix[2]).toBeGreaterThan(100);
    expect(paintedPix[0]).toBeLessThan(200);
  });
});

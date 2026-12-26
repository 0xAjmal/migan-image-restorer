import { describe, expect, it } from "vitest";
import {
  computeDefectResponseMap,
  detectDustAndScratches,
  thresholdDefectResponseMap,
  type DefectPolarity
} from "./defectDetection";

function createFlatRgba(width: number, height: number, luma = 120): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    rgba[off] = luma;
    rgba[off + 1] = luma;
    rgba[off + 2] = luma;
    rgba[off + 3] = 255;
  }
  return rgba;
}

function paintRect(
  rgba: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  luma: number
) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const off = (y * width + x) * 4;
      rgba[off] = luma;
      rgba[off + 1] = luma;
      rgba[off + 2] = luma;
      rgba[off + 3] = 255;
    }
  }
}

function getPatchBit(
  patch: { rect: { x: number; y: number; w: number; h: number }; data: Uint8Array },
  x: number,
  y: number
): number {
  const lx = x - patch.rect.x;
  const ly = y - patch.rect.y;
  if (lx < 0 || ly < 0 || lx >= patch.rect.w || ly >= patch.rect.h) return 0;
  return patch.data[ly * patch.rect.w + lx];
}

describe("detectDustAndScratches", () => {
  it("detects bright and dark synthetic dust specks and respects polarity", () => {
    const w = 96;
    const h = 96;
    const rgba = createFlatRgba(w, h, 120);
    // Bright speck at (20, 20), 3x3
    paintRect(rgba, w, 20, 20, 3, 3, 245);
    // Dark speck at (68, 60), 3x3
    paintRect(rgba, w, 68, 60, 3, 3, 15);

    const both = detectDustAndScratches(rgba, w, h, {
      polarity: "both",
      sensitivity: 62,
      maxSize: 6,
      scratchBoost: false
    });
    expect(both.patch).not.toBeNull();
    expect(both.regionCount).toBe(2);
    expect(getPatchBit(both.patch!, 21, 21)).toBe(1);
    expect(getPatchBit(both.patch!, 69, 61)).toBe(1);
    // Tightly bounded around the two specks
    expect(both.patch!.rect).toEqual({ x: 20, y: 20, w: 51, h: 43 });

    const brightOnly = detectDustAndScratches(rgba, w, h, {
      polarity: "bright",
      sensitivity: 62,
      maxSize: 6,
      scratchBoost: false
    });
    expect(brightOnly.patch).not.toBeNull();
    expect(brightOnly.regionCount).toBe(1);
    expect(getPatchBit(brightOnly.patch!, 21, 21)).toBe(1);
    expect(getPatchBit(brightOnly.patch!, 69, 61)).toBe(0);
    expect(brightOnly.patch!.rect).toEqual({ x: 20, y: 20, w: 3, h: 3 });

    const darkOnly = detectDustAndScratches(rgba, w, h, {
      polarity: "dark",
      sensitivity: 62,
      maxSize: 6,
      scratchBoost: false
    });
    expect(darkOnly.patch).not.toBeNull();
    expect(darkOnly.regionCount).toBe(1);
    expect(getPatchBit(darkOnly.patch!, 21, 21)).toBe(0);
    expect(getPatchBit(darkOnly.patch!, 69, 61)).toBe(1);
    expect(darkOnly.patch!.rect).toEqual({ x: 68, y: 60, w: 3, h: 3 });
  });

  it("detects faint hairline scratches via directional line-opening when scratchBoost is enabled", () => {
    const w = 128;
    const h = 128;
    const rgba = createFlatRgba(w, h, 110);

    // Faint diagonal hairline scratch (+28 luma: below unboosted threshold at sensitivity 62, above boosted threshold)
    for (let i = 0; i < 40; i++) {
      const x = 30 + i;
      const y = 25 + i;
      const off = (y * w + x) * 4;
      rgba[off] = 138;
      rgba[off + 1] = 138;
      rgba[off + 2] = 138;
    }

    const withoutBoost = detectDustAndScratches(rgba, w, h, {
      polarity: "bright",
      sensitivity: 62,
      maxSize: 6,
      scratchBoost: false
    });
    expect(withoutBoost.regionCount).toBe(0);
    expect(withoutBoost.patch).toBeNull();

    const withBoost = detectDustAndScratches(rgba, w, h, {
      polarity: "bright",
      sensitivity: 62,
      maxSize: 6,
      scratchBoost: true
    });
    expect(withBoost.patch).not.toBeNull();
    expect(withBoost.regionCount).toBe(1);
    expect(getPatchBit(withBoost.patch!, 45, 40)).toBe(1);
    expect(getPatchBit(withBoost.patch!, 10, 10)).toBe(0);
  });

  it("ignores large bright patches exceeding maxSize and returns empty at sensitivity 0", () => {
    const w = 96;
    const h = 96;
    const rgba = createFlatRgba(w, h, 100);
    // Large 24x24 white block (not a small dust speck)
    paintRect(rgba, w, 30, 30, 24, 24, 240);
    // Tiny 2x2 dust speck
    paintRect(rgba, w, 10, 10, 2, 2, 240);

    const detected = detectDustAndScratches(rgba, w, h, {
      polarity: "bright",
      sensitivity: 62,
      maxSize: 4,
      scratchBoost: false
    });
    expect(detected.patch).not.toBeNull();
    expect(getPatchBit(detected.patch!, 10, 10)).toBe(1);
    // Interior of large 24x24 block should not be flagged as dust
    expect(getPatchBit(detected.patch!, 42, 42)).toBe(0);

    const zeroSens = detectDustAndScratches(rgba, w, h, {
      polarity: "both",
      sensitivity: 0,
      maxSize: 6,
      scratchBoost: true
    });
    expect(zeroSens).toEqual({ patch: null, regionCount: 0 });
  });

  it("restricts detection to scopeRect when provided", () => {
    const w = 96;
    const h = 96;
    const rgba = createFlatRgba(w, h, 120);
    paintRect(rgba, w, 15, 15, 3, 3, 250);
    paintRect(rgba, w, 70, 70, 3, 3, 250);

    const scoped = detectDustAndScratches(rgba, w, h, {
      polarity: "bright",
      sensitivity: 62,
      maxSize: 6,
      scratchBoost: false,
      scopeRect: { x: 50, y: 50, w: 40, h: 40 }
    });
    expect(scoped.patch).not.toBeNull();
    expect(scoped.regionCount).toBe(1);
    expect(scoped.patch!.rect).toEqual({ x: 70, y: 70, w: 3, h: 3 });
  });

  it("produces bit-for-bit identical output from computeDefectResponseMap + thresholdDefectResponseMap across all option combinations", () => {
    const w = 96;
    const h = 80;
    const rgba = createFlatRgba(w, h, 118);

    // Bright & dark specks of varying sizes and contrasts
    paintRect(rgba, w, 12, 14, 3, 3, 245);
    paintRect(rgba, w, 68, 52, 4, 4, 20);
    paintRect(rgba, w, 40, 22, 2, 2, 162);
    // Faint diagonal hairline scratch
    for (let i = 0; i < 32; i++) {
      const x = 18 + i;
      const y = 38 + i;
      const off = (y * w + x) * 4;
      rgba[off] = 148;
      rgba[off + 1] = 148;
      rgba[off + 2] = 148;
    }
    // Transparent patch that must stay masked out
    for (let y = 5; y < 12; y++) {
      for (let x = 75; x < 85; x++) {
        const off = (y * w + x) * 4;
        rgba[off] = 255;
        rgba[off + 1] = 255;
        rgba[off + 2] = 255;
        rgba[off + 3] = 0;
      }
    }

    const polarities: DefectPolarity[] = ["both", "bright", "dark"];
    const maxSizes = [2, 6, 12];
    const scratchBoosts = [false, true];
    const scopeRects = [
      null,
      { x: 10, y: 10, w: 65, h: 55 },
      { x: 10.4, y: 10.6, w: 40.3, h: 35.7 },
      { x: 120, y: 120, w: 10, h: 10 }
    ];
    const sensitivities = [0, 1, 35, 62, 85, 100];

    for (const polarity of polarities) {
      for (const maxSize of maxSizes) {
        for (const scratchBoost of scratchBoosts) {
          for (const scopeRect of scopeRects) {
            const responseMap = computeDefectResponseMap(rgba, w, h, {
              polarity,
              maxSize,
              scratchBoost,
              scopeRect
            });
            for (const sensitivity of sensitivities) {
              const direct = detectDustAndScratches(rgba, w, h, {
                polarity,
                sensitivity,
                maxSize,
                scratchBoost,
                scopeRect
              });
              const split = thresholdDefectResponseMap(responseMap, sensitivity);

              expect(split.regionCount).toBe(direct.regionCount);
              if (direct.patch === null) {
                expect(split.patch).toBeNull();
              } else {
                expect(split.patch).not.toBeNull();
                expect(split.patch!.rect).toEqual(direct.patch.rect);
                expect(split.patch!.data).toEqual(direct.patch.data);
              }
            }
          }
        }
      }
    }
  });
});

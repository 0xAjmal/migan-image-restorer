import { describe, expect, it } from "vitest";
import {
  computeHealRoi,
  extractHealRoiBuffers,
  HEAL_BOUNDARY_RING_PX,
  HealCancelledError,
  poissonHealRoi,
  poissonHealRoiChunked
} from "./healing";

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number, a = 255): Uint8ClampedArray<ArrayBuffer> {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = a;
  }
  return buf;
}

describe("computeHealRoi", () => {
  it("expands stroke bounds by the 16 px boundary ring and clamps to image dimensions", () => {
    expect(HEAL_BOUNDARY_RING_PX).toBe(16);
    expect(computeHealRoi({ x: 40, y: 50, w: 20, h: 30 }, 200, 200)).toEqual({
      x: 24,
      y: 34,
      w: 52,
      h: 62
    });
    expect(computeHealRoi({ x: 5, y: 4, w: 20, h: 15 }, 30, 25)).toEqual({
      x: 0,
      y: 0,
      w: 30,
      h: 25
    });
  });

  it("returns null for degenerate bounds or dimensions", () => {
    expect(computeHealRoi({ x: 0, y: 0, w: 0, h: 10 }, 100, 100)).toBeNull();
    expect(computeHealRoi({ x: 0, y: 0, w: 10, h: 10 }, 0, 100)).toBeNull();
  });
});

describe("extractHealRoiBuffers", () => {
  it("extracts offset-shifted source pixels and zeroes maskAlpha where source is out of bounds", () => {
    const w = 10;
    const h = 10;
    const img = makeSolidRgba(w, h, 100, 120, 140, 255);
    const fullMask = new Uint8Array(w * h).fill(255);
    const roi = { x: 0, y: 0, w: 4, h: 4 };

    const { targetRgba, sourceRgba, maskAlpha } = extractHealRoiBuffers(img, w, h, fullMask, roi, -2, 0);
    // x=0,1 have srcX = -2,-1 (out of bounds) -> source alpha 0 and maskAlpha 0
    expect(sourceRgba[0 * 4 + 3]).toBe(0);
    expect(maskAlpha[0]).toBe(0);
    expect(maskAlpha[1]).toBe(0);
    // x=2,3 have srcX = 0,1 (in bounds) -> maskAlpha 255
    expect(sourceRgba[2 * 4 + 3]).toBe(255);
    expect(maskAlpha[2]).toBe(255);
    expect(targetRgba[0]).toBe(100);
  });
});

describe("poissonHealRoi", () => {
  it("adapts illumination in normal mode so a dark textured source heals seamlessly onto a bright target", () => {
    const w = 48;
    const h = 48;
    // Target is bright (200, 190, 180) with a dark blemish in the center
    const target = makeSolidRgba(w, h, 200, 190, 180, 255);
    for (let y = 18; y <= 30; y++) {
      for (let x = 18; x <= 30; x++) {
        const off = (y * w + x) * 4;
        target[off] = 40;
        target[off + 1] = 35;
        target[off + 2] = 30;
      }
    }

    // Source is darker (80, 80, 80) with clean subtle texture (+/- 8)
    const source = makeSolidRgba(w, h, 80, 80, 80, 255);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const off = (y * w + x) * 4;
        const grain = ((x + y) % 2 === 0 ? 6 : -6);
        source[off] = 80 + grain;
        source[off + 1] = 80 + grain;
        source[off + 2] = 80 + grain;
      }
    }

    const maskAlpha = new Uint8Array(w * h);
    for (let y = 16; y <= 32; y++) {
      for (let x = 16; x <= 32; x++) {
        maskAlpha[y * w + x] = 255;
      }
    }

    const out = poissonHealRoi({
      targetRgba: target,
      sourceRgba: source,
      maskAlpha,
      width: w,
      height: h,
      blendMode: "normal",
      maxIterations: 400
    });

    // Center pixel should adapt to the bright target surroundings (~200, 190, 180), NOT stay at source (80) or blemish (40)
    const centerOff = (24 * w + 24) * 4;
    expect(out[centerOff]).toBeGreaterThan(175);
    expect(out[centerOff + 1]).toBeGreaterThan(165);
    expect(out[centerOff + 2]).toBeGreaterThan(155);
    expect(out[centerOff + 3]).toBe(255);

    // Deterministic: repeated runs produce bit-for-bit identical results
    const out2 = poissonHealRoi({
      targetRgba: target,
      sourceRgba: source,
      maskAlpha,
      width: w,
      height: h,
      blendMode: "normal",
      maxIterations: 400
    });
    expect(out2).toEqual(out);
  });

  it("preserves target chrominance in luminance blend mode", () => {
    const w = 36;
    const h = 36;
    // Warm reddish target (210, 110, 90)
    const target = makeSolidRgba(w, h, 210, 110, 90, 255);
    // Cool bluish source (70, 120, 220) with a bright horizontal detail
    const source = makeSolidRgba(w, h, 70, 120, 220, 255);
    for (let x = 10; x <= 26; x++) {
      const off = (18 * w + x) * 4;
      source[off] = 110;
      source[off + 1] = 160;
      source[off + 2] = 245;
    }

    const maskAlpha = new Uint8Array(w * h);
    for (let y = 12; y <= 24; y++) {
      for (let x = 12; x <= 24; x++) {
        maskAlpha[y * w + x] = 255;
      }
    }

    const out = poissonHealRoi({
      targetRgba: target,
      sourceRgba: source,
      maskAlpha,
      width: w,
      height: h,
      blendMode: "luminance",
      maxIterations: 320
    });

    const centerOff = (18 * w + 18) * 4;
    // Target warmth (R > G > B) must be preserved even though source was blue-dominant
    expect(out[centerOff]).toBeGreaterThan(out[centerOff + 1]);
    expect(out[centerOff + 1]).toBeGreaterThan(out[centerOff + 2]);
  });

  it("preserves transparent pixels untouched", () => {
    const w = 20;
    const h = 20;
    const target = makeSolidRgba(w, h, 180, 160, 140, 255);
    const source = makeSolidRgba(w, h, 90, 90, 90, 255);
    const maskAlpha = new Uint8Array(w * h).fill(255);

    // Mark a transparent pixel inside the mask
    const tOff = (10 * w + 10) * 4;
    target[tOff] = 12;
    target[tOff + 1] = 34;
    target[tOff + 2] = 56;
    target[tOff + 3] = 0;

    const out = poissonHealRoi({
      targetRgba: target,
      sourceRgba: source,
      maskAlpha,
      width: w,
      height: h,
      blendMode: "normal"
    });

    expect(out[tOff]).toBe(12);
    expect(out[tOff + 1]).toBe(34);
    expect(out[tOff + 2]).toBe(56);
    expect(out[tOff + 3]).toBe(0);
  });

  it("throws HealCancelledError when shouldCancel returns true", () => {
    const w = 24;
    const h = 24;
    const target = makeSolidRgba(w, h, 150, 150, 150, 255);
    const source = makeSolidRgba(w, h, 100, 100, 100, 255);
    const maskAlpha = new Uint8Array(w * h).fill(255);

    expect(() =>
      poissonHealRoi({
        targetRgba: target,
        sourceRgba: source,
        maskAlpha,
        width: w,
        height: h,
        blendMode: "normal",
        shouldCancel: () => true
      })
    ).toThrow(HealCancelledError);
  });

  it("handles ROI edge pixels, transparent boundaries, partial masks, and isolated deg === 0 pixels identically in sync and chunked modes", async () => {
    const w = 32;
    const h = 28;
    const target = new Uint8ClampedArray(w * h * 4);
    const source = new Uint8ClampedArray(w * h * 4);
    const maskAlpha = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const off = idx * 4;
        target[off] = (140 + x * 3 + y * 2) & 255;
        target[off + 1] = (110 + x * 2 + y * 3) & 255;
        target[off + 2] = (90 + x + y * 4) & 255;
        target[off + 3] = 255;

        source[off] = (60 + ((x * 5 + y * 7) % 40)) & 255;
        source[off + 1] = (80 + ((x * 3 + y * 11) % 40)) & 255;
        source[off + 2] = (100 + ((x * 7 + y * 5) % 40)) & 255;
        source[off + 3] = 255;

        // Touch all four ROI edges (x=0, x=w-1, y=0, y=h-1) with partial and full mask weights
        if (x <= 5 || x >= w - 4 || y <= 3 || y >= h - 3 || (x >= 10 && x <= 22 && y >= 8 && y <= 20)) {
          maskAlpha[idx] = (x + y) % 3 === 0 ? 128 : 255;
        }
      }
    }

    // Create a transparent target boundary and transparent source pixels
    for (let x = 12; x <= 16; x++) {
      target[(10 * w + x) * 4 + 3] = 0;
      source[(18 * w + x) * 4 + 3] = 0;
    }

    // Create an isolated interior pixel (deg === 0): opaque pixel surrounded by 4 transparent target neighbors
    const isoX = 25;
    const isoY = 14;
    maskAlpha[isoY * w + isoX] = 255;
    target[(isoY * w + (isoX - 1)) * 4 + 3] = 0;
    target[(isoY * w + (isoX + 1)) * 4 + 3] = 0;
    target[((isoY - 1) * w + isoX) * 4 + 3] = 0;
    target[((isoY + 1) * w + isoX) * 4 + 3] = 0;

    for (const blendMode of ["normal", "luminance"] as const) {
      const syncProgress: Array<[number, number]> = [];
      const chunkedProgress: Array<[number, number]> = [];

      const syncOut = poissonHealRoi({
        targetRgba: target,
        sourceRgba: source,
        maskAlpha,
        width: w,
        height: h,
        blendMode,
        maxIterations: 120,
        onProgress: (c, t) => syncProgress.push([c, t])
      });

      const chunkedOut = await poissonHealRoiChunked({
        targetRgba: target,
        sourceRgba: source,
        maskAlpha,
        width: w,
        height: h,
        blendMode,
        maxIterations: 120,
        onProgress: (c, t) => chunkedProgress.push([c, t])
      });

      expect(chunkedOut).toEqual(syncOut);
      expect(chunkedProgress).toEqual(syncProgress);
    }
  });

  it("returns unchanged target copy for empty masks in both sync and chunked modes", async () => {
    const w = 12;
    const h = 12;
    const target = makeSolidRgba(w, h, 120, 130, 140, 255);
    const source = makeSolidRgba(w, h, 40, 50, 60, 255);
    const maskAlpha = new Uint8Array(w * h);

    const syncOut = poissonHealRoi({
      targetRgba: target,
      sourceRgba: source,
      maskAlpha,
      width: w,
      height: h,
      blendMode: "normal"
    });
    const chunkedOut = await poissonHealRoiChunked({
      targetRgba: target,
      sourceRgba: source,
      maskAlpha,
      width: w,
      height: h,
      blendMode: "normal"
    });

    expect(syncOut).toEqual(target);
    expect(chunkedOut).toEqual(syncOut);
  });

  it("cancels poissonHealRoiChunked immediately and mid-solve after yielding", async () => {
    const w = 48;
    const h = 48;
    const target = makeSolidRgba(w, h, 210, 195, 180, 255);
    const source = makeSolidRgba(w, h, 70, 70, 70, 255);
    const maskAlpha = new Uint8Array(w * h);
    for (let y = 8; y < h - 8; y++) {
      for (let x = 8; x < w - 8; x++) {
        const off = (y * w + x) * 4;
        target[off] = 20;
        target[off + 1] = 20;
        target[off + 2] = 20;
        maskAlpha[y * w + x] = 255;
      }
    }

    for (const blendMode of ["normal", "luminance"] as const) {
      expect(() =>
        poissonHealRoi({
          targetRgba: target,
          sourceRgba: source,
          maskAlpha,
          width: w,
          height: h,
          blendMode,
          shouldCancel: () => true
        })
      ).toThrow(HealCancelledError);

      await expect(
        poissonHealRoiChunked({
          targetRgba: target,
          sourceRgba: source,
          maskAlpha,
          width: w,
          height: h,
          blendMode,
          shouldCancel: () => true
        })
      ).rejects.toThrow(HealCancelledError);

      let cancelFlag = false;
      let progressCalls = 0;
      await expect(
        poissonHealRoiChunked({
          targetRgba: target,
          sourceRgba: source,
          maskAlpha,
          width: w,
          height: h,
          blendMode,
          maxIterations: 320,
          shouldCancel: () => cancelFlag,
          onProgress: () => {
            progressCalls++;
            cancelFlag = true;
          }
        })
      ).rejects.toThrow(HealCancelledError);
      expect(progressCalls).toBe(1);
    }
  });

  it("preserves upfront cancel in chunked mode and no-op return in sync mode for empty or zero-sized ROIs", async () => {
    const emptyMask = new Uint8Array(16);
    const target = makeSolidRgba(4, 4, 100, 110, 120, 255);
    const source = makeSolidRgba(4, 4, 30, 40, 50, 255);

    expect(
      poissonHealRoi({
        targetRgba: target,
        sourceRgba: source,
        maskAlpha: emptyMask,
        width: 4,
        height: 4,
        blendMode: "luminance",
        shouldCancel: () => true
      })
    ).toEqual(target);

    expect(
      poissonHealRoi({
        targetRgba: new Uint8ClampedArray(0),
        sourceRgba: new Uint8ClampedArray(0),
        maskAlpha: new Uint8Array(0),
        width: 0,
        height: 0,
        blendMode: "normal",
        shouldCancel: () => true
      })
    ).toEqual(new Uint8ClampedArray(0));

    await expect(
      poissonHealRoiChunked({
        targetRgba: target,
        sourceRgba: source,
        maskAlpha: emptyMask,
        width: 4,
        height: 4,
        blendMode: "luminance",
        shouldCancel: () => true
      })
    ).rejects.toThrow(HealCancelledError);

    await expect(
      poissonHealRoiChunked({
        targetRgba: new Uint8ClampedArray(0),
        sourceRgba: new Uint8ClampedArray(0),
        maskAlpha: new Uint8Array(0),
        width: 0,
        height: 0,
        blendMode: "normal",
        shouldCancel: () => true
      })
    ).rejects.toThrow(HealCancelledError);
  });
});

import { describe, expect, it } from "vitest";
import {
  applyCloneDab,
  applyCloneStrokeSegment,
  applySharpenAndGrain,
  applySharpenAndGrainChunked,
  compositeMaskedRegion
} from "./compositing";

describe("compositeMaskedRegion", () => {
  it("preserves untouched alpha and makes repaired transparent pixels opaque", () => {
    const orig = new Uint8ClampedArray([10, 20, 30, 0, 40, 50, 60, 0]);
    const repaired = new Uint8ClampedArray([200, 210, 220, 255, 100, 110, 120, 255]);
    const mask = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255]); // px0 preserve, px1 repair

    const out = compositeMaskedRegion(orig, repaired, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([10, 20, 30, 0]);
    expect(Array.from(out.slice(4, 8))).toEqual([100, 110, 120, 255]);
  });

  it("blends feathered boundary pixels proportionally", () => {
    const orig = new Uint8ClampedArray([0, 0, 0, 255]);
    const repaired = new Uint8ClampedArray([255, 255, 255, 255]);
    const mask = new Uint8ClampedArray([128, 128, 128, 255]);

    const out = compositeMaskedRegion(orig, repaired, mask);
    expect(out[0]).toBeGreaterThan(120);
    expect(out[0]).toBeLessThan(135);
    expect(out[3]).toBe(255);
  });

  it("returns an exclusively owned ArrayBuffer-backed array with byteOffset 0", () => {
    const orig = new Uint8ClampedArray([10, 20, 30, 255]);
    const repaired = new Uint8ClampedArray([200, 210, 220, 255]);
    const mask = new Uint8ClampedArray([0, 0, 0, 255]);

    const out = compositeMaskedRegion(orig, repaired, mask);
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(orig.buffer);
    expect(out.buffer).not.toBe(repaired.buffer);
    expect(out.buffer).not.toBe(mask.buffer);
  });
});

function referenceSharpenAndGrain(
  srcRgba: Uint8ClampedArray,
  w: number,
  h: number,
  detailPct: number,
  grainPct: number,
  maskRgba?: Uint8ClampedArray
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

      const lum = (0.299 * srcRgba[idx] + 0.587 * srcRgba[idx + 1] + 0.114 * srcRgba[idx + 2]) / 255;
      const midWeight = 4 * lum * (1 - lum);
      const grain = nextRand() * grainAmp * (0.35 + 0.65 * midWeight);

      for (let c = 0; c < 3; c++) {
        const center = srcRgba[idx + c];
        const blur =
          (srcRgba[(ym * w + xm) * 4 + c] + srcRgba[(ym * w + x) * 4 + c] * 2 + srcRgba[(ym * w + xp) * 4 + c] +
           srcRgba[(y * w + xm) * 4 + c] * 2 + center * 4 + srcRgba[(y * w + xp) * 4 + c] * 2 +
           srcRgba[(yp * w + xm) * 4 + c] + srcRgba[(yp * w + x) * 4 + c] * 2 + srcRgba[(yp * w + xp) * 4 + c]) / 16;
        const enhanced = Math.max(0, Math.min(255, Math.round(center + (center - blur) * amount + grain)));
        out[idx + c] = maskAlpha >= 1 ? enhanced : Math.round(center * (1 - maskAlpha) + enhanced * maskAlpha);
      }
      out[idx + 3] = srcRgba[idx + 3];
    }
  }
  return out;
}

function makeTestBuffer(w: number, h: number, seedInit = 42): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  let s = seedInit;
  for (let i = 0; i < buf.length; i += 4) {
    s = (s * 1664525 + 1013904223) >>> 0;
    // Include extreme 0/255 values periodically to stress clamping
    const bucket = i % 28;
    buf[i] = bucket === 0 ? 0 : bucket === 4 ? 255 : (s >>> 24) & 255;
    buf[i + 1] = bucket === 8 ? 0 : bucket === 12 ? 255 : (s >>> 16) & 255;
    buf[i + 2] = bucket === 16 ? 0 : bucket === 20 ? 255 : (s >>> 8) & 255;
    buf[i + 3] = s & 255;
  }
  return buf;
}

describe("applySharpenAndGrain", () => {
  it("only modifies masked pixels when maskRgba is provided", () => {
    const src = new Uint8ClampedArray([
      100, 100, 100, 255,
      100, 100, 100, 180
    ]);
    const mask = new Uint8ClampedArray([
      255, 255, 255, 255, // preserved
      0, 0, 0, 255 // enhanced
    ]);

    const out = applySharpenAndGrain(src, 2, 1, 50, 50, mask);
    expect(Array.from(out.slice(0, 4))).toEqual([100, 100, 100, 255]);
    expect(out[7]).toBe(180); // alpha preserved
  });

  it("matches reference bit-for-bit on unmasked buffers across detail and grain settings", () => {
    const w = 13;
    const h = 11;
    const src = makeTestBuffer(w, h, 101);

    for (const [detail, grain] of [
      [0, 0],
      [60, 0],
      [0, 35],
      [50, 14],
      [100, 100]
    ]) {
      const actual = applySharpenAndGrain(src, w, h, detail, grain);
      const expected = referenceSharpenAndGrain(src, w, h, detail, grain);
      expect(actual).toEqual(expected);
      expect(actual).not.toBe(src);
    }
  });

  it("matches reference bit-for-bit on binary-masked buffers with grain=0 and grain>0", () => {
    const w = 12;
    const h = 10;
    const src = makeTestBuffer(w, h, 202);
    const mask = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const val = (x + y) % 3 === 0 ? 0 : 255;
        mask[idx] = val;
        mask[idx + 1] = val;
        mask[idx + 2] = val;
        mask[idx + 3] = 255;
      }
    }

    for (const [detail, grain] of [
      [0, 0],
      [75, 0],
      [0, 40],
      [80, 25]
    ]) {
      const actual = applySharpenAndGrain(src, w, h, detail, grain, mask);
      const expected = referenceSharpenAndGrain(src, w, h, detail, grain, mask);
      expect(actual).toEqual(expected);
    }
  });

  it("matches reference bit-for-bit on feathered-masked buffers with partial mask alphas", () => {
    const w = 11;
    const h = 9;
    const src = makeTestBuffer(w, h, 303);
    const mask = new Uint8ClampedArray(w * h * 4);
    const maskLevels = [0, 1, 64, 127, 128, 192, 254, 255];
    for (let i = 0; i < w * h; i++) {
      const val = maskLevels[i % maskLevels.length];
      mask[i * 4] = val;
      mask[i * 4 + 1] = val;
      mask[i * 4 + 2] = val;
      mask[i * 4 + 3] = 255;
    }

    for (const [detail, grain] of [
      [0, 0],
      [90, 0],
      [0, 50],
      [100, 60]
    ]) {
      const actual = applySharpenAndGrain(src, w, h, detail, grain, mask);
      const expected = referenceSharpenAndGrain(src, w, h, detail, grain, mask);
      expect(actual).toEqual(expected);
    }
  });

  it("matches reference bit-for-bit on small and degenerate dimensions", () => {
    const dims: Array<[number, number]> = [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
      [3, 3],
      [2, 5],
      [5, 2]
    ];

    for (const [w, h] of dims) {
      const src = makeTestBuffer(w, h, w * 31 + h * 17);
      const mask = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const val = i % 3 === 0 ? 0 : i % 3 === 1 ? 128 : 255;
        mask[i * 4] = val;
        mask[i * 4 + 1] = val;
        mask[i * 4 + 2] = val;
        mask[i * 4 + 3] = 255;
      }

      for (const [detail, grain] of [
        [0, 0],
        [50, 0],
        [50, 20]
      ]) {
        expect(applySharpenAndGrain(src, w, h, detail, grain)).toEqual(
          referenceSharpenAndGrain(src, w, h, detail, grain)
        );
        expect(applySharpenAndGrain(src, w, h, detail, grain, mask)).toEqual(
          referenceSharpenAndGrain(src, w, h, detail, grain, mask)
        );
      }
    }
  });

  it("returns an exclusively owned ArrayBuffer-backed array with byteOffset 0", () => {
    const src = new Uint8ClampedArray([100, 120, 140, 255, 80, 90, 100, 200]);

    const out = applySharpenAndGrain(src, 2, 1, 30, 10);
    expect(out.buffer).toBeInstanceOf(ArrayBuffer);
    expect(out.byteOffset).toBe(0);
    expect(out.byteLength).toBe(out.buffer.byteLength);
    expect(out.buffer).not.toBe(src.buffer);
  });
});

describe("applySharpenAndGrainChunked", () => {
  it("matches synchronous applySharpenAndGrain bit-for-bit across unmasked, binary-masked, and feathered-masked buffers", async () => {
    const w = 15;
    const h = 13;
    const src = makeTestBuffer(w, h, 404);
    const mask = new Uint8ClampedArray(w * h * 4);
    const levels = [0, 32, 128, 224, 255];
    for (let i = 0; i < w * h; i++) {
      const val = levels[i % levels.length];
      mask[i * 4] = val;
      mask[i * 4 + 1] = val;
      mask[i * 4 + 2] = val;
      mask[i * 4 + 3] = 255;
    }

    for (const [detail, grain] of [
      [0, 0],
      [60, 0],
      [0, 35],
      [70, 25],
      [100, 100]
    ]) {
      const chunkedUnmasked = await applySharpenAndGrainChunked(src, w, h, detail, grain, { rowsPerChunk: 3 });
      expect(chunkedUnmasked).toEqual(applySharpenAndGrain(src, w, h, detail, grain));

      const chunkedMasked = await applySharpenAndGrainChunked(src, w, h, detail, grain, {
        maskRgba: mask,
        rowsPerChunk: 3
      });
      expect(chunkedMasked).toEqual(applySharpenAndGrain(src, w, h, detail, grain, mask));
    }
  });

  it("reports monotonic progress and yields to the event loop between chunks", async () => {
    const w = 16;
    const h = 20;
    const src = makeTestBuffer(w, h, 505);
    const progressEvents: Array<[number, number]> = [];
    let timerRanDuringProcessing = false;

    const promise = applySharpenAndGrainChunked(src, w, h, 50, 15, {
      rowsPerChunk: 4,
      onProgress: (completed, total) => {
        progressEvents.push([completed, total]);
        if (progressEvents.length === 1) {
          setTimeout(() => {
            timerRanDuringProcessing = true;
          }, 0);
        }
      }
    });

    const out = await promise;
    expect(out).toEqual(applySharpenAndGrain(src, w, h, 50, 15));
    expect(progressEvents).toEqual([
      [4, 20],
      [8, 20],
      [12, 20],
      [16, 20],
      [20, 20]
    ]);
    expect(timerRanDuringProcessing).toBe(true);
  });

  it("aborts immediately when signal is pre-aborted or aborted mid-flight", async () => {
    const w = 16;
    const h = 24;
    const src = makeTestBuffer(w, h, 606);

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(
      applySharpenAndGrainChunked(src, w, h, 50, 20, { signal: preAborted.signal, rowsPerChunk: 4 })
    ).rejects.toMatchObject({ name: "AbortError" });

    const midFlight = new AbortController();
    let chunksProcessed = 0;
    await expect(
      applySharpenAndGrainChunked(src, w, h, 50, 20, {
        signal: midFlight.signal,
        rowsPerChunk: 4,
        onProgress: () => {
          chunksProcessed += 1;
          if (chunksProcessed === 2) {
            midFlight.abort();
          }
        }
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(chunksProcessed).toBe(2);
  });

  it("matches synchronous applySharpenAndGrain bit-for-bit with rowsPerChunk: 1 and exclusive ArrayBuffer ownership", async () => {
    const w = 11;
    const h = 9;
    const src = makeTestBuffer(w, h, 707);
    const binaryMask = new Uint8ClampedArray(w * h * 4);
    const featheredMask = new Uint8ClampedArray(w * h * 4);
    const levels = [0, 32, 128, 224, 255];
    for (let i = 0; i < w * h; i++) {
      const binVal = i % 3 === 0 ? 0 : 255;
      binaryMask[i * 4] = binVal;
      binaryMask[i * 4 + 1] = binVal;
      binaryMask[i * 4 + 2] = binVal;
      binaryMask[i * 4 + 3] = 255;

      const feathVal = levels[i % levels.length];
      featheredMask[i * 4] = feathVal;
      featheredMask[i * 4 + 1] = feathVal;
      featheredMask[i * 4 + 2] = feathVal;
      featheredMask[i * 4 + 3] = 255;
    }

    for (const [detail, grain] of [
      [0, 0],
      [60, 0],
      [0, 35],
      [75, 45]
    ]) {
      const unmasked = await applySharpenAndGrainChunked(src, w, h, detail, grain, { rowsPerChunk: 1 });
      expect(unmasked).toEqual(applySharpenAndGrain(src, w, h, detail, grain));
      expect(unmasked.buffer).toBeInstanceOf(ArrayBuffer);
      expect(unmasked.byteOffset).toBe(0);
      expect(unmasked.byteLength).toBe(unmasked.buffer.byteLength);
      expect(unmasked.buffer).not.toBe(src.buffer);

      const binary = await applySharpenAndGrainChunked(src, w, h, detail, grain, {
        maskRgba: binaryMask,
        rowsPerChunk: 1
      });
      expect(binary).toEqual(applySharpenAndGrain(src, w, h, detail, grain, binaryMask));

      const feathered = await applySharpenAndGrainChunked(src, w, h, detail, grain, {
        maskRgba: featheredMask,
        rowsPerChunk: 1
      });
      expect(feathered).toEqual(applySharpenAndGrain(src, w, h, detail, grain, featheredMask));
    }
  });

  it("matches synchronous applySharpenAndGrain bit-for-bit on small dimensions (1x1 through 5x2)", async () => {
    const dims: Array<[number, number]> = [
      [1, 1],
      [2, 1],
      [1, 2],
      [2, 2],
      [3, 3],
      [2, 5],
      [5, 2]
    ];

    for (const [w, h] of dims) {
      const src = makeTestBuffer(w, h, w * 43 + h * 29);
      const mask = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const val = i % 3 === 0 ? 0 : i % 3 === 1 ? 128 : 255;
        mask[i * 4] = val;
        mask[i * 4 + 1] = val;
        mask[i * 4 + 2] = val;
        mask[i * 4 + 3] = 255;
      }

      for (const [detail, grain] of [
        [0, 0],
        [50, 0],
        [50, 20]
      ]) {
        const chunkedUnmasked = await applySharpenAndGrainChunked(src, w, h, detail, grain, { rowsPerChunk: 1 });
        expect(chunkedUnmasked).toEqual(applySharpenAndGrain(src, w, h, detail, grain));

        const chunkedMasked = await applySharpenAndGrainChunked(src, w, h, detail, grain, {
          maskRgba: mask,
          rowsPerChunk: 1
        });
        expect(chunkedMasked).toEqual(applySharpenAndGrain(src, w, h, detail, grain, mask));
      }
    }
  });

  it("aborts immediately when shouldCancel returns true before or during processing", async () => {
    const w = 16;
    const h = 20;
    const src = makeTestBuffer(w, h, 808);

    await expect(
      applySharpenAndGrainChunked(src, w, h, 50, 20, {
        rowsPerChunk: 4,
        shouldCancel: () => true
      })
    ).rejects.toMatchObject({ name: "AbortError" });

    let cancelled = false;
    let chunksProcessed = 0;
    await expect(
      applySharpenAndGrainChunked(src, w, h, 50, 20, {
        rowsPerChunk: 4,
        shouldCancel: () => cancelled,
        onProgress: () => {
          chunksProcessed += 1;
          if (chunksProcessed === 2) {
            cancelled = true;
          }
        }
      })
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(chunksProcessed).toBe(2);
  });

  it("handles zero-dimension inputs safely for both sync and chunked variants", async () => {
    const cases: Array<[number, number]> = [
      [0, 0],
      [0, 4],
      [4, 0]
    ];

    for (const [w, h] of cases) {
      const emptySrc = new Uint8ClampedArray(0);
      for (const [detail, grain] of [
        [0, 0],
        [50, 20]
      ]) {
        const syncOut = applySharpenAndGrain(emptySrc, w, h, detail, grain);
        expect(syncOut).toHaveLength(0);
        expect(syncOut.buffer).not.toBe(emptySrc.buffer);

        const progressEvents: Array<[number, number]> = [];
        const chunkedOut = await applySharpenAndGrainChunked(emptySrc, w, h, detail, grain, {
          rowsPerChunk: 1,
          onProgress: (completed, total) => progressEvents.push([completed, total])
        });
        expect(chunkedOut).toEqual(syncOut);
        expect(chunkedOut.buffer).not.toBe(emptySrc.buffer);
        expect(progressEvents).toEqual([[h, h]]);
      }
    }
  });
});

describe("applyCloneDab", () => {
  it("copies source pixels to destination with hardness and opacity while preserving alpha", () => {
    const w = 16;
    const h = 16;
    const src = new Uint8ClampedArray(w * h * 4);
    const dst = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 200;
      src[i * 4 + 1] = 100;
      src[i * 4 + 2] = 50;
      src[i * 4 + 3] = 255;

      dst[i * 4] = 20;
      dst[i * 4 + 1] = 40;
      dst[i * 4 + 2] = 60;
      dst[i * 4 + 3] = 255;
    }

    // Hard 100% opacity dab at (10, 10) sampling from (4, 4)
    const dirty = applyCloneDab(src, dst, {
      width: w,
      height: h,
      dstX: 10,
      dstY: 10,
      srcX: 4,
      srcY: 4,
      radius: 3,
      hardness: 100,
      opacity: 100
    });
    expect(dirty).not.toBeNull();
    const center = (10 * w + 10) * 4;
    expect(dst[center]).toBe(200);
    expect(dst[center + 1]).toBe(100);
    expect(dst[center + 2]).toBe(50);
    expect(dst[center + 3]).toBe(255);
    // Unrelated corner pixel remains untouched
    expect(dst[0]).toBe(20);
  });

  it("preserves transparent target pixels and caps opacity across overlapping dabs when baseRgba is provided", () => {
    const w = 16;
    const h = 16;
    const base = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      base[i * 4] = i % w < 8 ? 200 : 0;
      base[i * 4 + 1] = 0;
      base[i * 4 + 2] = 0;
      base[i * 4 + 3] = 255;
    }
    // Make (12, 8) transparent
    const transOff = (8 * w + 12) * 4;
    base[transOff + 3] = 0;

    const working = new Uint8ClampedArray(base);
    const maskAlpha = new Uint8Array(w * h);

    // Paint overlapping segment at 50% opacity from left half (200,0,0) onto right half (0,0,0)
    const dirty = applyCloneStrokeSegment(base, working, w, h, 10, 8, 12, 8, -8, 0, 6, 100, 50, maskAlpha, base);
    expect(dirty).not.toBeNull();
    // Overlapping interior pixel (11, 8) should stay capped at ~50% (100), not compound toward 200
    const midOff = (8 * w + 11) * 4;
    expect(working[midOff]).toBeGreaterThanOrEqual(98);
    expect(working[midOff]).toBeLessThanOrEqual(102);
    // Transparent pixel (12, 8) must remain transparent and untouched
    expect(working[transOff + 3]).toBe(0);
    expect(working[transOff]).toBe(0);
  });

  it("returns null for zero opacity or out-of-bounds source", () => {
    const buf = new Uint8ClampedArray(4 * 4 * 4).fill(255);
    expect(
      applyCloneDab(buf, buf, { width: 4, height: 4, dstX: 2, dstY: 2, srcX: 2, srcY: 2, radius: 2, hardness: 100, opacity: 0 })
    ).toBeNull();
    expect(
      applyCloneDab(buf, buf, { width: 4, height: 4, dstX: 2, dstY: 2, srcX: 50, srcY: 50, radius: 2, hardness: 100, opacity: 100 })
    ).toBeNull();
  });
});

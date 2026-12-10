import { describe, expect, it } from "vitest";
import { applySharpenAndGrain, applySharpenAndGrainChunked, compositeMaskedRegion } from "./compositing";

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
});

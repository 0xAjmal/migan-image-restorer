import { describe, expect, it } from "vitest";
import {
  createBilinearAxisTable,
  resizeRgbaToNchwFloat32,
  resizeSingleChannelToUint8
} from "./bilinearResize";

describe("createBilinearAxisTable", () => {
  it("returns Int32Array indices and Float64Array weights preserving float64 precision", () => {
    const table = createBilinearAxisTable(7, 13, 7 / 13);
    expect(table.i0).toBeInstanceOf(Int32Array);
    expect(table.i1).toBeInstanceOf(Int32Array);
    expect(table.w0).toBeInstanceOf(Float64Array);
    expect(table.w1).toBeInstanceOf(Float64Array);
    expect(table.i0.length).toBe(13);

    for (let k = 0; k < 13; k++) {
      const s = Math.max(0, Math.min(6, (k + 0.5) * (7 / 13) - 0.5));
      const p0 = Math.floor(s);
      const p1 = Math.min(6, p0 + 1);
      const f = s - p0;
      expect(table.i0[k]).toBe(p0);
      expect(table.i1[k]).toBe(p1);
      expect(table.w0[k]).toBe(1 - f);
      expect(table.w1[k]).toBe(f);
    }
  });

  it("handles 1px source dimensions without negative indices", () => {
    const table = createBilinearAxisTable(1, 5, 1 / 5);
    expect(Array.from(table.i0)).toEqual([0, 0, 0, 0, 0]);
    expect(Array.from(table.i1)).toEqual([0, 0, 0, 0, 0]);
    expect(Array.from(table.w0)).toEqual([1, 1, 1, 1, 1]);
    expect(Array.from(table.w1)).toEqual([0, 0, 0, 0, 0]);
  });

  it("produces exact identity mapping when scale is 1", () => {
    const table = createBilinearAxisTable(4, 4, 1);
    expect(Array.from(table.i0)).toEqual([0, 1, 2, 3]);
    expect(Array.from(table.i1)).toEqual([1, 2, 3, 3]);
    expect(Array.from(table.w0)).toEqual([1, 1, 1, 1]);
    expect(Array.from(table.w1)).toEqual([0, 0, 0, 0]);
  });

  it("supports non-zero startOffset and custom scale matching full-axis slices", () => {
    const srcSize = 16;
    const totalCount = 40;
    const customScale = 12.5 / totalCount;
    const full = createBilinearAxisTable(srcSize, totalCount, customScale, 0);

    const startOffset = 11;
    const sliceCount = 9;
    const slice = createBilinearAxisTable(srcSize, sliceCount, customScale, startOffset);

    for (let k = 0; k < sliceCount; k++) {
      expect(slice.i0[k]).toBe(full.i0[startOffset + k]);
      expect(slice.i1[k]).toBe(full.i1[startOffset + k]);
      expect(slice.w0[k]).toBe(full.w0[startOffset + k]);
      expect(slice.w1[k]).toBe(full.w1[startOffset + k]);
    }
  });

  it("handles zero count and non-positive srcSize safely", () => {
    const empty = createBilinearAxisTable(8, 0, 1);
    expect(empty.i0.length).toBe(0);
    expect(empty.w0.length).toBe(0);

    const zeroSrc = createBilinearAxisTable(0, 3, 1);
    expect(Array.from(zeroSrc.i0)).toEqual([0, 0, 0]);
    expect(Array.from(zeroSrc.i1)).toEqual([0, 0, 0]);
  });
});

describe("resizeSingleChannelToUint8", () => {
  it("resizes 1x1 sources to arbitrary destination dimensions", () => {
    const src = new Float32Array([0.5]);
    const out = resizeSingleChannelToUint8(src, 1, 1, 3, 2, 255);
    expect(Array.from(out)).toEqual([128, 128, 128, 128, 128, 128]);
  });

  it("preserves values on identity resize for both uint8 and float32 inputs", () => {
    const u8 = new Uint8ClampedArray([0, 64, 128, 255]);
    expect(Array.from(resizeSingleChannelToUint8(u8, 2, 2, 2, 2, 1))).toEqual([0, 64, 128, 255]);

    const f32 = new Float32Array([0, 0.25, 0.5, 1]);
    expect(Array.from(resizeSingleChannelToUint8(f32, 2, 2, 2, 2, 255))).toEqual([0, 64, 128, 255]);
  });

  it("upscales with center-aligned bilinear weights", () => {
    // 2x1 [0, 200] -> 4x1: center-aligned coords are -0.25->0, 0.25, 0.75, 1.25->1
    // Expected values: 0, 50, 150, 200
    const src = new Uint8ClampedArray([0, 200]);
    const out = resizeSingleChannelToUint8(src, 2, 1, 4, 1, 1);
    expect(Array.from(out)).toEqual([0, 50, 150, 200]);
  });

  it("downscales with center-aligned bilinear weights", () => {
    // 4x1 [0, 100, 200, 250] -> 2x1: center-aligned coords are 0.5 and 2.5
    // Expected values: (0+100)/2 = 50, (200+250)/2 = 225
    const src = new Uint8ClampedArray([0, 100, 200, 250]);
    const out = resizeSingleChannelToUint8(src, 4, 1, 2, 1, 1);
    expect(Array.from(out)).toEqual([50, 225]);
  });

  it("clamps out-of-range float32 values to [0, 255] and rounds accurately", () => {
    const src = new Float32Array([-0.5, 1.5, 0.5 / 255, 254.6 / 255]);
    const out = resizeSingleChannelToUint8(src, 2, 2, 2, 2, 255);
    expect(Array.from(out)).toEqual([0, 255, 1, 255]);
  });

  it("returns an empty or zeroed array for non-positive dimensions", () => {
    expect(resizeSingleChannelToUint8(new Uint8ClampedArray(0), 0, 4, 2, 2).length).toBe(4);
    expect(Array.from(resizeSingleChannelToUint8(new Uint8ClampedArray(0), 0, 4, 2, 2))).toEqual([0, 0, 0, 0]);
    expect(resizeSingleChannelToUint8(new Uint8ClampedArray(4), 2, 2, 0, 2).length).toBe(0);
  });
});

describe("resizeRgbaToNchwFloat32", () => {
  it("resizes RGBA to RGB NCHW normalized by / 255", () => {
    // 2x1 source: pixel 0 = (0, 100, 200, 255), pixel 1 = (200, 100, 0, 128)
    const rgba = new Uint8ClampedArray([0, 100, 200, 255, 200, 100, 0, 128]);
    const inv255 = 1 / 255;
    const out = resizeRgbaToNchwFloat32(rgba, 2, 1, {
      dstW: 4,
      dstH: 1,
      channelScale: [inv255, inv255, inv255]
    });

    expect(out.length).toBe(3 * 4);
    // R plane: [0, 50, 150, 200] / 255
    expect(out[0]).toBeCloseTo(0 / 255, 6);
    expect(out[1]).toBeCloseTo(50 / 255, 6);
    expect(out[2]).toBeCloseTo(150 / 255, 6);
    expect(out[3]).toBeCloseTo(200 / 255, 6);
    // G plane: constant 100 / 255
    for (let x = 0; x < 4; x++) {
      expect(out[4 + x]).toBeCloseTo(100 / 255, 6);
    }
    // B plane: [200, 150, 50, 0] / 255
    expect(out[8]).toBeCloseTo(200 / 255, 6);
    expect(out[9]).toBeCloseTo(150 / 255, 6);
    expect(out[10]).toBeCloseTo(50 / 255, 6);
    expect(out[11]).toBeCloseTo(0 / 255, 6);
  });

  it("supports BGR channel order and zero-padded letterboxing", () => {
    const rgba = new Uint8ClampedArray([210, 120, 40, 255]);
    const out = resizeRgbaToNchwFloat32(rgba, 1, 1, {
      dstW: 2,
      dstH: 1,
      dstStride: 4,
      planeHeight: 3,
      channelOrder: "bgr"
    });

    const plane = 4 * 3;
    expect(out.length).toBe(3 * plane);

    // Populated region (y=0, x=0..1): B=40, G=120, R=210
    for (let x = 0; x < 2; x++) {
      expect(out[x]).toBe(40);
      expect(out[plane + x]).toBe(120);
      expect(out[2 * plane + x]).toBe(210);
    }
    // Right padding (y=0, x=2..3) and bottom padding (y=1..2) must be 0
    for (let c = 0; c < 3; c++) {
      expect(out[c * plane + 2]).toBe(0);
      expect(out[c * plane + 3]).toBe(0);
      for (let y = 1; y < 3; y++) {
        for (let x = 0; x < 4; x++) {
          expect(out[c * plane + y * 4 + x]).toBe(0);
        }
      }
    }
  });

  it("supports per-channel ImageNet mean/std normalization", () => {
    const mean = [0.485, 0.456, 0.406] as const;
    const std = [0.229, 0.224, 0.225] as const;
    const rgba = new Uint8ClampedArray([51, 153, 255, 255]);

    const out = resizeRgbaToNchwFloat32(rgba, 1, 1, {
      dstW: 2,
      dstH: 2,
      channelScale: [1 / (255 * std[0]), 1 / (255 * std[1]), 1 / (255 * std[2])],
      channelOffset: [-mean[0] / std[0], -mean[1] / std[1], -mean[2] / std[2]]
    });

    const plane = 4;
    const expectedR = (51 / 255 - mean[0]) / std[0];
    const expectedG = (153 / 255 - mean[1]) / std[1];
    const expectedB = (255 / 255 - mean[2]) / std[2];

    for (let i = 0; i < plane; i++) {
      expect(out[i]).toBeCloseTo(expectedR, 6);
      expect(out[plane + i]).toBeCloseTo(expectedG, 6);
      expect(out[2 * plane + i]).toBeCloseTo(expectedB, 6);
    }
  });

  it("returns zeroed tensor when source dimensions are non-positive", () => {
    const out = resizeRgbaToNchwFloat32(new Uint8ClampedArray(0), 0, 0, {
      dstW: 2,
      dstH: 2,
      dstStride: 4,
      planeHeight: 4
    });
    expect(out.length).toBe(3 * 16);
    expect(out.every((v) => v === 0)).toBe(true);
  });
});

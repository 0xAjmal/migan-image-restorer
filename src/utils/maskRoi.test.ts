import { describe, expect, it } from "vitest";
import { extractRoiClusters } from "./maskRoi";

function createMockMaskCanvas(
  w: number,
  h: number,
  paintedRects: { x: number; y: number; w: number; h: number }[],
) {
  const data = new Uint8ClampedArray(w * h * 4).fill(255);
  for (const r of paintedRects) {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        const idx = (y * w + x) * 4;
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
      }
    }
  }
  return {
    width: w,
    height: h,
    getContext: () => ({
      getImageData: (bx: number, by: number, bw: number, bh: number) => {
        const sub = new Uint8ClampedArray(bw * bh * 4);
        for (let y = 0; y < bh; y++) {
          for (let x = 0; x < bw; x++) {
            const sIdx = ((by + y) * w + (bx + x)) * 4;
            const dIdx = (y * bw + x) * 4;
            sub[dIdx] = data[sIdx];
            sub[dIdx + 1] = data[sIdx + 1];
            sub[dIdx + 2] = data[sIdx + 2];
            sub[dIdx + 3] = data[sIdx + 3];
          }
        }
        return { data: sub };
      },
    }),
  } as unknown as HTMLCanvasElement;
}

describe("extractRoiClusters", () => {
  it("separates distant painted regions into independent ROIs", () => {
    const canvas = createMockMaskCanvas(2000, 2000, [
      { x: 20, y: 20, w: 32, h: 32 },
      { x: 1800, y: 1800, w: 32, h: 32 },
    ]);
    const clusters = extractRoiClusters(
      canvas,
      { x: 0, y: 0, w: 2000, h: 2000 },
      2048,
    );
    expect(clusters.length).toBe(2);
    expect(clusters[0].roi.w).toBeLessThan(600);
    expect(clusters[1].roi.w).toBeLessThan(600);
  });

  it("merges overlapping padded regions", () => {
    const canvas = createMockMaskCanvas(1000, 1000, [
      { x: 100, y: 100, w: 32, h: 32 },
      { x: 220, y: 100, w: 32, h: 32 },
    ]);
    const clusters = extractRoiClusters(
      canvas,
      { x: 0, y: 0, w: 1000, h: 1000 },
      2048,
    );
    expect(clusters.length).toBe(1);
  });

  it("enforces maxInferDim budget with downscale flag", () => {
    const canvas = createMockMaskCanvas(3000, 3000, [
      { x: 100, y: 100, w: 1500, h: 1500 },
    ]);
    const clusters = extractRoiClusters(
      canvas,
      { x: 0, y: 0, w: 3000, h: 3000 },
      1024,
    );
    expect(clusters.length).toBe(1);
    expect(clusters[0].downscaled).toBe(true);
    expect(Math.max(clusters[0].inferW, clusters[0].inferH)).toBe(1024);
  });
});

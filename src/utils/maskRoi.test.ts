import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  extractRoiClusters,
  LAMA_INPUT_SIZE,
  mergeOverlappingRects,
  resolveInpaintTransferDimensions
} from "./maskRoi";

function createMockMaskCanvas(w: number, h: number, paintedRects: { x: number; y: number; w: number; h: number }[]) {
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
      }
    })
  } as unknown as HTMLCanvasElement;
}

describe("extractRoiClusters", () => {
  it("separates distant painted regions into independent ROIs", () => {
    const canvas = createMockMaskCanvas(2000, 2000, [
      { x: 20, y: 20, w: 32, h: 32 },
      { x: 1800, y: 1800, w: 32, h: 32 }
    ]);
    const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w: 2000, h: 2000 }, 2048);
    expect(clusters.length).toBe(2);
    expect(clusters[0].roi.w).toBeLessThan(600);
    expect(clusters[1].roi.w).toBeLessThan(600);
  });

  it("merges overlapping padded regions", () => {
    const canvas = createMockMaskCanvas(1000, 1000, [
      { x: 100, y: 100, w: 32, h: 32 },
      { x: 220, y: 100, w: 32, h: 32 }
    ]);
    const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w: 1000, h: 1000 }, 2048);
    expect(clusters.length).toBe(1);
  });

  it("enforces maxInferDim budget with downscale flag", () => {
    const canvas = createMockMaskCanvas(3000, 3000, [{ x: 100, y: 100, w: 1500, h: 1500 }]);
    const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w: 3000, h: 3000 }, 1024);
    expect(clusters.length).toBe(1);
    expect(clusters[0].downscaled).toBe(true);
    expect(Math.max(clusters[0].inferW, clusters[0].inferH)).toBe(1024);
  });

  it("returns empty array for empty masks and single cluster without merging", () => {
    const emptyCanvas = createMockMaskCanvas(512, 512, []);
    expect(extractRoiClusters(emptyCanvas, { x: 0, y: 0, w: 512, h: 512 }, 2048)).toEqual([]);

    const singleCanvas = createMockMaskCanvas(512, 512, [{ x: 200, y: 200, w: 16, h: 16 }]);
    const clusters = extractRoiClusters(singleCanvas, { x: 0, y: 0, w: 512, h: 512 }, 2048);
    expect(clusters.length).toBe(1);
  });

  it("scales cleanly with leading isolated specks and thousands of scattered components", () => {
    const w = 2048;
    const h = 2048;
    const paintedRects: { x: number; y: number; w: number; h: number }[] = [
      // 3 leading isolated specks spaced > 520px apart horizontally
      { x: 16, y: 16, w: 4, h: 4 },
      { x: 700, y: 16, w: 4, h: 4 },
      { x: 1400, y: 16, w: 4, h: 4 }
    ];
    // ~3,600 scattered specks in the lower band that all overlap after 256px padding
    for (let y = 700; y < 1900; y += 20) {
      for (let x = 100; x < 1900; x += 30) {
        paintedRects.push({ x, y, w: 4, h: 4 });
      }
    }
    const canvas = createMockMaskCanvas(w, h, paintedRects);
    const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w, h }, 2048);

    expect(clusters.length).toBe(4);
    // Deterministic y-then-x ordering: 3 top isolated specks followed by 1 merged lower band
    expect(clusters[0].roi.y).toBe(0);
    expect(clusters[1].roi.y).toBe(0);
    expect(clusters[2].roi.y).toBe(0);
    expect(clusters[0].roi.x).toBe(0);
    expect(clusters[0].roi.x).toBeLessThan(clusters[1].roi.x);
    expect(clusters[1].roi.x).toBeLessThan(clusters[2].roi.x);
    expect(clusters[3].roi.y).toBe(696 - 256);
    expect(clusters[3].roi.w).toBeGreaterThan(1800);
    expect(clusters[3].roi.h).toBeGreaterThan(1200);
    expect(clusters.every(c => !c.downscaled)).toBe(true);
  });

  it("tiles oversized scattered speckle clusters at native resolution with overlap and non-overlapping writeRects", () => {
    const w = 4000;
    const h = 3000;
    const specks: { x: number; y: number; w: number; h: number }[] = [];
    // Scatter small dust specks across the 4000x3000 canvas spaced 350px apart
    // so 256px padding merges them into one full-canvas bounding region.
    for (let y = 120; y < 2900; y += 350) {
      for (let x = 120; x < 3900; x += 350) {
        specks.push({ x, y, w: 4, h: 4 });
      }
    }
    const canvas = createMockMaskCanvas(w, h, specks);
    const clusters = extractRoiClusters(canvas, { x: 0, y: 0, w, h }, 1024);

    // Must split into multiple native-resolution tiles instead of 1 downscaled ROI
    expect(clusters.length).toBeGreaterThan(4);
    for (const c of clusters) {
      expect(c.downscaled).toBe(false);
      expect(c.inferW).toBe(c.roi.w);
      expect(c.inferH).toBe(c.roi.h);
      expect(Math.max(c.roi.w, c.roi.h)).toBeLessThanOrEqual(1024);
      expect(c.writeRect).toBeDefined();
      const wr = c.writeRect!;
      expect(wr.x).toBeGreaterThanOrEqual(c.roi.x);
      expect(wr.y).toBeGreaterThanOrEqual(c.roi.y);
      expect(wr.x + wr.w).toBeLessThanOrEqual(c.roi.x + c.roi.w);
      expect(wr.y + wr.h).toBeLessThanOrEqual(c.roi.y + c.roi.h);
    }

    // Verify writeRects are pairwise non-overlapping and cover every dust speck
    for (let i = 0; i < clusters.length; i++) {
      const a = clusters[i].writeRect!;
      for (let j = i + 1; j < clusters.length; j++) {
        const b = clusters[j].writeRect!;
        const overlaps =
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
        expect(overlaps).toBe(false);
      }
    }
    for (const s of specks) {
      const covered = clusters.some(c => {
        const wr = c.writeRect!;
        return s.x >= wr.x && s.x < wr.x + wr.w && s.y >= wr.y && s.y < wr.y + wr.h;
      });
      expect(covered).toBe(true);
    }
  });
});

describe("mergeOverlappingRects", () => {
  it("handles empty and single-rectangle inputs immediately", () => {
    expect(mergeOverlappingRects([])).toEqual([]);
    const single = [{ x: 10, y: 20, w: 30, h: 40 }];
    expect(mergeOverlappingRects(single)).toEqual(single);
  });

  it("resolves transitive three-rectangle overlap chains across retired boxes", () => {
    // A is retired when C is visited (A.x + A.w = 10 <= C.x = 15),
    // then C merges with B (x: 5..25), expanding leftward to overlap A (0..10, 0..10).
    const merged = mergeOverlappingRects([
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 5, y: 20, w: 20, h: 10 },
      { x: 15, y: 5, w: 10, h: 20 }
    ]);
    expect(merged).toEqual([{ x: 0, y: 0, w: 25, h: 30 }]);
  });

  it("resolves transitive overlaps within the active set", () => {
    // D and B are edge-touching (not overlapping). C overlaps B; merging C+B creates
    // a box that overlaps D while D is still active.
    const merged = mergeOverlappingRects([
      { x: 5, y: 0, w: 11, h: 10 },
      { x: 16, y: 5, w: 4, h: 10 },
      { x: 15, y: 12, w: 10, h: 8 }
    ]);
    expect(merged).toEqual([{ x: 5, y: 0, w: 20, h: 20 }]);
  });

  it("does not merge edge-touching rectangles", () => {
    const rects = [
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 10, y: 0, w: 10, h: 10 },
      { x: 0, y: 10, w: 10, h: 10 }
    ];
    expect(mergeOverlappingRects(rects)).toEqual([
      { x: 0, y: 0, w: 10, h: 10 },
      { x: 10, y: 0, w: 10, h: 10 },
      { x: 0, y: 10, w: 10, h: 10 }
    ]);
  });
});

describe("resolveInpaintTransferDimensions", () => {
  it("caps LaMa transfer dimensions to LAMA_INPUT_SIZE (512) per side while preserving smaller dimensions", () => {
    expect(LAMA_INPUT_SIZE).toBe(512);
    expect(resolveInpaintTransferDimensions("lama", 4096, 4096)).toEqual({ width: 512, height: 512 });
    expect(resolveInpaintTransferDimensions("lama", 2048, 2048)).toEqual({ width: 512, height: 512 });
    expect(resolveInpaintTransferDimensions("lama", 4096, 2048)).toEqual({ width: 512, height: 512 });
    expect(resolveInpaintTransferDimensions("lama", 300, 800)).toEqual({ width: 300, height: 512 });
    expect(resolveInpaintTransferDimensions("lama", 1024, 256)).toEqual({ width: 512, height: 256 });
    expect(resolveInpaintTransferDimensions("lama", 300, 200)).toEqual({ width: 300, height: 200 });
  });

  it("preserves MI-GAN transfer dimensions up to 4096 without capping to 512", () => {
    expect(resolveInpaintTransferDimensions("migan", 4096, 2048)).toEqual({ width: 4096, height: 2048 });
    expect(resolveInpaintTransferDimensions("migan", 2048, 2048)).toEqual({ width: 2048, height: 2048 });
    expect(resolveInpaintTransferDimensions("migan", 512, 300)).toEqual({ width: 512, height: 300 });
  });

  it("regression: Expand restore() and Geometry AI Fill applyGeometry() cap LaMa transfers, avoid full-res pre-fill canvases, and release per-ROI canvases", () => {
    const appSrc = readFileSync(new URL("../App.tsx", import.meta.url), "utf8");
    expect(appSrc).not.toContain("filledCanvas");
    expect(appSrc).not.toContain("warpedFilled");
    expect(appSrc).toContain('resolveInpaintTransferDimensions("lama", inferW, inferH)');
    expect(appSrc).toContain("resolveInpaintTransferDimensions(inpaintModelKey, inferW, inferH)");
    expect(appSrc).toContain("releaseCanvas(roiImgCanvas)");
    expect(appSrc).toContain("releaseCanvas(roiMaskCanvas)");
    expect(appSrc).toContain("releaseCanvas(rawRoi)");
    expect(appSrc).toContain("releaseCanvas(roiScaled)");
    expect(appSrc).toContain("releaseCanvas(featherMaskCanvas)");
  });
});

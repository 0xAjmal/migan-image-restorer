import { describe, expect, it } from "vitest";
import {
  buildLensBlurCacheKey,
  computeCircleOfConfusion,
  computeDepthMapDimensions,
  DEFAULT_LENS_BLUR_PARAMS,
  DEPTH_INPUT_SIZE,
  findForegroundFocusPoint,
  formatFocusDepthLabel,
  isDefaultLensBlurParams,
  normalizeDepthMap,
  prepareDepthInput,
  renderDepthLensBlur,
  renderDepthMapPreview,
  sampleDepthAt
} from "./lensBlur";

function makeCheckerboard(w: number, h: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const on = ((x >> 1) + (y >> 1)) % 2 === 0;
      const v = on ? 235 : 25;
      rgba[idx] = v;
      rgba[idx + 1] = v;
      rgba[idx + 2] = v;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function measureRegionContrast(
  rgba: Uint8ClampedArray,
  w: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): number {
  let sumDiff = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1 - 1; x++) {
      const i0 = (y * w + x) * 4;
      const i1 = (y * w + x + 1) * 4;
      sumDiff += Math.abs(rgba[i0] - rgba[i1]);
      count += 1;
    }
  }
  return count > 0 ? sumDiff / count : 0;
}

describe("lensBlur depth utilities", () => {
  it("prepares ImageNet-normalized NCHW float32 depth input", () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4);
    for (let i = 0; i < 16; i++) {
      rgba[i * 4] = 255;
      rgba[i * 4 + 1] = 0;
      rgba[i * 4 + 2] = 128;
      rgba[i * 4 + 3] = 255;
    }
    const tensor = prepareDepthInput(rgba, 4, 4, 14);
    expect(tensor.length).toBe(3 * 14 * 14);
    // R = 1.0 -> (1.0 - 0.485) / 0.229 ≈ 2.2489
    expect(tensor[0]).toBeCloseTo((1 - 0.485) / 0.229, 2);
    // G = 0.0 -> (0.0 - 0.456) / 0.224 ≈ -2.0357
    expect(tensor[14 * 14]).toBeCloseTo((0 - 0.456) / 0.224, 2);
    // B ≈ 0.502 -> (0.502 - 0.406) / 0.225 ≈ 0.426
    expect(tensor[2 * 14 * 14]).toBeCloseTo((128 / 255 - 0.406) / 0.225, 2);
  });

  it("computes aspect-preserving depth map dimensions capped at DEPTH_INPUT_SIZE", () => {
    expect(computeDepthMapDimensions(400, 300)).toEqual({ width: 400, height: 300 });
    expect(computeDepthMapDimensions(2072, 1036, DEPTH_INPUT_SIZE)).toEqual({
      width: 518,
      height: 259
    });
  });

  it("normalizes Depth Anything V2 inverse depth so high raw value = near (0) and low raw value = far (1)", () => {
    const raw = new Float32Array([10, 5, 0, 10]); // 2×2
    const norm = normalizeDepthMap(raw, 2, 2, 2, 2);
    expect(norm[0]).toBeCloseTo(0, 4); // nearest
    expect(norm[1]).toBeCloseTo(0.5, 4); // mid
    expect(norm[2]).toBeCloseTo(1, 4); // farthest
    expect(norm[3]).toBeCloseTo(0, 4); // nearest
  });

  it("handles flat depth maps gracefully by returning 0.5", () => {
    const flat = new Float32Array([3.14, 3.14, 3.14, 3.14]);
    const norm = normalizeDepthMap(flat, 2, 2, 4, 4);
    expect(Array.from(norm).every(v => Math.abs(v - 0.5) < 1e-5)).toBe(true);
  });

  it("samples depth cleanly and finds foreground subject focus point", () => {
    const w = 20;
    const h = 20;
    const depth = new Float32Array(w * h).fill(0.9);
    // Place near object at (6..8, 10..12)
    for (let y = 10; y <= 12; y++) {
      for (let x = 6; x <= 8; x++) {
        depth[y * w + x] = 0.1;
      }
    }
    const fg = findForegroundFocusPoint(depth, w, h);
    expect(fg.x).toBeCloseTo(7 / 19, 1);
    expect(fg.y).toBeCloseTo(11 / 19, 1);
    expect(fg.depth).toBeLessThan(0.2);

    expect(sampleDepthAt(depth, w, h, 0.95, 0.05)).toBeCloseTo(0.9, 2);
  });

  it("formats focus depth labels for Near, Mid, and Far", () => {
    expect(formatFocusDepthLabel(15)).toBe("Focus · Near");
    expect(formatFocusDepthLabel(28)).toBe("Focus · Near");
    expect(formatFocusDepthLabel(50)).toBe("Focus · Mid");
    expect(formatFocusDepthLabel(82)).toBe("Focus · Far");
  });

  it("renders near-bright to far-dark grayscale depth map visualization", () => {
    const depth = new Float32Array([0, 1]);
    const rgba = renderDepthMapPreview(depth, 2, 1, 2, 1);
    expect(rgba[0]).toBe(255); // near = white
    expect(rgba[3]).toBe(255);
    expect(rgba[4]).toBe(0); // far = black
    expect(rgba[7]).toBe(255);
  });

  it("shifts sharp focal plane cleanly between foreground and background", () => {
    const w = 64;
    const h = 32;
    const src = makeCheckerboard(w, h);
    // Left half = near (0.1), right half = far (0.9)
    const depth = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        depth[y * w + x] = x < w / 2 ? 0.1 : 0.9;
      }
    }

    // Focus near -> left sharp, right blurred
    const nearFocus = renderDepthLensBlur(src, w, h, depth, w, h, {
      ...DEFAULT_LENS_BLUR_PARAMS,
      aperturePct: 85,
      focusDepthPct: 10,
      focusRangePct: 15,
      bokehBoostPct: 0
    });
    const leftContrastNear = measureRegionContrast(nearFocus, w, 4, 4, 26, 28);
    const rightContrastNear = measureRegionContrast(nearFocus, w, 38, 4, 60, 28);
    expect(leftContrastNear).toBeGreaterThan(rightContrastNear * 2);

    // Focus far -> right sharp, left blurred
    const farFocus = renderDepthLensBlur(src, w, h, depth, w, h, {
      ...DEFAULT_LENS_BLUR_PARAMS,
      aperturePct: 85,
      focusDepthPct: 90,
      focusRangePct: 15,
      bokehBoostPct: 0
    });
    const leftContrastFar = measureRegionContrast(farFocus, w, 4, 4, 26, 28);
    const rightContrastFar = measureRegionContrast(farFocus, w, 38, 4, 60, 28);
    expect(rightContrastFar).toBeGreaterThan(leftContrastFar * 2);
  });

  it("suppresses sharp foreground color bleeding onto blurred background", () => {
    const w = 48;
    const h = 32;
    const src = new Uint8ClampedArray(w * h * 4);
    const depth = new Float32Array(w * h);
    // Left half: bright red foreground (depth 0.1), Right half: solid blue background (depth 0.9)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        if (x < 24) {
          src[idx] = 255;
          src[idx + 1] = 0;
          src[idx + 2] = 0;
          src[idx + 3] = 255;
          depth[y * w + x] = 0.1;
        } else {
          src[idx] = 0;
          src[idx + 1] = 0;
          src[idx + 2] = 220;
          src[idx + 3] = 255;
          depth[y * w + x] = 0.9;
        }
      }
    }

    // Focus on sharp red foreground -> blue background is blurred,
    // and background pixels right next to the boundary (x = 25) should NOT pick up red halo bleeding.
    const out = renderDepthLensBlur(src, w, h, depth, w, h, {
      aperturePct: 90,
      focusDepthPct: 10,
      focusRangePct: 15,
      bokehBoostPct: 0
    });
    const boundaryBgIdx = (16 * w + 25) * 4;
    expect(out[boundaryBgIdx]).toBeLessThan(20); // Red channel suppressed
    expect(out[boundaryBgIdx + 2]).toBeGreaterThan(200); // Blue background intact
  });

  it("computes zero CoC inside focus range and boosts bright bokeh highlights when enabled", () => {
    expect(computeCircleOfConfusion(0.3, 0.28, 22 / 100, 16)).toBe(0);
    expect(computeCircleOfConfusion(0.9, 0.28, 22 / 100, 16)).toBeGreaterThan(8);

    const w = 128;
    const h = 128;
    const src = new Uint8ClampedArray(w * h * 4);
    const depth = new Float32Array(w * h).fill(0.95);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 30;
      src[i * 4 + 1] = 30;
      src[i * 4 + 2] = 30;
      src[i * 4 + 3] = 255;
    }
    // Single bright specular dot at center (64, 64)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const idx = ((64 + dy) * w + (64 + dx)) * 4;
        src[idx] = 255;
        src[idx + 1] = 255;
        src[idx + 2] = 255;
      }
    }

    const noBoost = renderDepthLensBlur(src, w, h, depth, w, h, {
      aperturePct: 100,
      focusDepthPct: 10,
      focusRangePct: 10,
      bokehBoostPct: 0
    });
    const withBoost = renderDepthLensBlur(src, w, h, depth, w, h, {
      aperturePct: 100,
      focusDepthPct: 10,
      focusRangePct: 10,
      bokehBoostPct: 100
    });
    const ringIdx = (64 * w + 66) * 4;
    expect(withBoost[ringIdx]).toBeGreaterThan(noBoost[ringIdx]);
  });

  it("builds stable cache keys scoped to document, image version, and all four sliders", () => {
    const k1 = buildLensBlurCacheKey(1, 3, DEFAULT_LENS_BLUR_PARAMS);
    const k2 = buildLensBlurCacheKey(1, 3, { ...DEFAULT_LENS_BLUR_PARAMS });
    expect(k1).toBe(k2);
    expect(buildLensBlurCacheKey(2, 3, DEFAULT_LENS_BLUR_PARAMS)).not.toBe(k1);
    expect(buildLensBlurCacheKey(1, 4, DEFAULT_LENS_BLUR_PARAMS)).not.toBe(k1);
    expect(buildLensBlurCacheKey(1, 3, { ...DEFAULT_LENS_BLUR_PARAMS, aperturePct: 50 })).not.toBe(k1);
    expect(buildLensBlurCacheKey(1, 3, { ...DEFAULT_LENS_BLUR_PARAMS, focusDepthPct: 50 })).not.toBe(k1);
    expect(buildLensBlurCacheKey(1, 3, { ...DEFAULT_LENS_BLUR_PARAMS, focusRangePct: 50 })).not.toBe(k1);
    expect(buildLensBlurCacheKey(1, 3, { ...DEFAULT_LENS_BLUR_PARAMS, bokehBoostPct: 50 })).not.toBe(k1);
  });

  it("detects default vs modified Lens Blur parameters", () => {
    expect(isDefaultLensBlurParams({ ...DEFAULT_LENS_BLUR_PARAMS })).toBe(true);
    expect(isDefaultLensBlurParams({ ...DEFAULT_LENS_BLUR_PARAMS, aperturePct: 42 })).toBe(false);
    expect(isDefaultLensBlurParams({ ...DEFAULT_LENS_BLUR_PARAMS, focusDepthPct: 75 })).toBe(false);
    expect(isDefaultLensBlurParams({ ...DEFAULT_LENS_BLUR_PARAMS, focusRangePct: 10 })).toBe(false);
    expect(isDefaultLensBlurParams({ ...DEFAULT_LENS_BLUR_PARAMS, bokehBoostPct: 80 })).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  applyFlowMatchEulerStep,
  chwToRgba,
  generateGaussianLatents
} from "./nitroSampler";

describe("nitroSampler", () => {
  it("generates deterministic Gaussian latents per seed", () => {
    const a = generateGaussianLatents(256, 42);
    const b = generateGaussianLatents(256, 42);
    const c = generateGaussianLatents(256, 43);

    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    for (let i = 0; i < a.length; i++) {
      expect(Number.isFinite(a[i])).toBe(true);
    }
  });

  it("applies Euler flow-match step x += (sigmaNext - sigma) * v", () => {
    const sample = new Float32Array([1.0, 2.0, -1.0]);
    const velocity = new Float32Array([2.0, -4.0, 3.0]);
    applyFlowMatchEulerStep(sample, velocity, 1.0, 0.5);
    expect(sample[0]).toBeCloseTo(0.0, 5);
    expect(sample[1]).toBeCloseTo(4.0, 5);
    expect(sample[2]).toBeCloseTo(-2.5, 5);
  });

  it("converts CHW [-1, 1] float tensors to RGBA Uint8ClampedArray with clamping", () => {
    // 2x1 image: pixel0=(-1, 0, 1), pixel1=(2, -2, 0.5)
    const chw = new Float32Array([
      -1, 2,    // R
      0, -2,    // G
      1, 0.5    // B
    ]);
    const rgba = chwToRgba(chw, 2, 1);
    expect(Array.from(rgba)).toEqual([
      0, 128, 255, 255,
      255, 0, 191, 255
    ]);
  });
});

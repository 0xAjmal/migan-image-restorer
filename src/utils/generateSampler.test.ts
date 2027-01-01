import { describe, expect, it } from "vitest";
import {
  applyFlowMatchEulerStep,
  chwToRgba,
  generateGaussianLatents
} from "./generateSampler";

describe("generateSampler", () => {
  it("generates deterministic standard-normal Gaussian latents for a fixed seed", () => {
    const a = generateGaussianLatents(64, 42);
    const b = generateGaussianLatents(64, 42);
    const c = generateGaussianLatents(64, 43);
    expect(Array.from(a)).toEqual(Array.from(b));
    expect(Array.from(a)).not.toEqual(Array.from(c));
    expect(a.every(Number.isFinite)).toBe(true);
  });

  it("applies one FlowMatch Euler step in-place", () => {
    const x = new Float32Array([1.0, 2.0, -1.0]);
    const v = new Float32Array([0.5, -1.0, 2.0]);
    applyFlowMatchEulerStep(x, v, 1.0, 0.5);
    expect(Array.from(x)).toEqual([0.75, 2.5, -2.0]);
  });

  it("converts CHW [-1, 1] RGB tensors into clamped RGBA pixels", () => {
    const chw = new Float32Array([
      -1, 1, // R
      0, 2, // G (2 clamps to 1)
      -2, 0 // B (-2 clamps to -1)
    ]);
    const rgba = chwToRgba(chw, 2, 1);
    expect(Array.from(rgba)).toEqual([0, 128, 0, 255, 255, 255, 128, 255]);
  });
});

/**
 * Deterministic PRNG + Flow-Match Euler sampler helpers for on-device T2I generators.
 */

export function createMulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates deterministic standard-normal Gaussian noise using Box-Muller transform.
 */
export function generateGaussianLatents(length: number, seed: number): Float32Array {
  const rng = createMulberry32(seed);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 2) {
    let u1 = rng();
    if (u1 < 1e-7) u1 = 1e-7;
    const u2 = rng();
    const mag = Math.sqrt(-2.0 * Math.log(u1));
    const angle = 2.0 * Math.PI * u2;
    out[i] = mag * Math.cos(angle);
    if (i + 1 < length) {
      out[i + 1] = mag * Math.sin(angle);
    }
  }
  return out;
}

/**
 * Performs one FlowMatchEulerDiscreteScheduler step in-place:
 * x_{t+1} = x_t + (sigma_next - sigma) * model_output
 */
export function applyFlowMatchEulerStep(
  sample: Float32Array,
  velocity: Float32Array,
  sigma: number,
  sigmaNext: number
): void {
  if (sample.length !== velocity.length) {
    throw new Error(
      `FlowMatch Euler length mismatch: sample=${sample.length}, velocity=${velocity.length}`
    );
  }
  const dt = sigmaNext - sigma;
  for (let i = 0; i < sample.length; i++) {
    sample[i] += dt * velocity[i];
  }
}

/**
 * Converts CHW float32 image tensor in [-1, 1] (shape [1, 3, H, W] or [3, H, W])
 * into interleaved RGBA Uint8ClampedArray (length H * W * 4).
 */
export function chwToRgba(
  chw: Float32Array,
  width: number,
  height: number
): Uint8ClampedArray {
  const plane = width * height;
  if (chw.length < plane * 3) {
    throw new Error(`Expected at least ${plane * 3} floats for CHW RGB tensor, got ${chw.length}`);
  }
  const rgba = new Uint8ClampedArray(plane * 4);
  const gOff = plane;
  const bOff = plane * 2;
  for (let i = 0; i < plane; i++) {
    const r = Math.max(-1, Math.min(1, chw[i])) * 0.5 + 0.5;
    const g = Math.max(-1, Math.min(1, chw[gOff + i])) * 0.5 + 0.5;
    const b = Math.max(-1, Math.min(1, chw[bOff + i])) * 0.5 + 0.5;
    const o = i * 4;
    rgba[o] = Math.round(r * 255);
    rgba[o + 1] = Math.round(g * 255);
    rgba[o + 2] = Math.round(b * 255);
    rgba[o + 3] = 255;
  }
  return rgba;
}

import modelManifest from "../models/manifest.json";
import type { BinaryAsset } from "./dreamlite2Config";
import { generateGaussianLatents } from "./generateSampler";

export type GenerateModelId = "minit2i" | "dreamlite2";

export const DEFAULT_GENERATE_MODEL: GenerateModelId = "minit2i";

export const MINIT2I_HF_REPO = "cfahlgren1/MiniT2I-B-16-MF-compact-webgpu-int8";
export const MINIT2I_HF_COMMIT = "cfdc0d1ed60ac43d922b7ba8da4f365dd8579feb";

export const MINIT2I_RESOLUTION = 512;
export const MINIT2I_PROMPT_LENGTH = 256;
export const MINIT2I_STEPS = 4;
export const MINIT2I_NOISE_SCALE = 2; // scheduler init_noise_sigma

const [miniGraph, miniWeights, miniVocab] = modelManifest.minit2i.assets;

export const MINIT2I_ASSETS = {
  graph: {
    localFile: miniGraph.localFile,
    url: miniGraph.url,
    sha256: miniGraph.sha256,
    maxBytes: miniGraph.maxBytes,
    label: miniGraph.label
  },
  weights: {
    localFile: miniWeights.localFile,
    url: miniWeights.url,
    sha256: miniWeights.sha256,
    maxBytes: miniWeights.maxBytes,
    label: miniWeights.label
  },
  vocab: {
    localFile: miniVocab.localFile,
    url: miniVocab.url,
    sha256: miniVocab.sha256,
    maxBytes: miniVocab.maxBytes,
    label: miniVocab.label
  }
} as const satisfies Record<string, BinaryAsset>;

export const MINIT2I_TOTAL_BYTES =
  MINIT2I_ASSETS.graph.maxBytes +
  MINIT2I_ASSETS.weights.maxBytes +
  MINIT2I_ASSETS.vocab.maxBytes;

/**
 * Generates deterministic Gaussian noise scaled by init_noise_sigma (2.0)
 * for MiniT2I-B-16-MF ([1, 3, 512, 512]).
 */
export function generateMiniT2iNoise(seed: number): Float32Array {
  const noise = generateGaussianLatents(3 * MINIT2I_RESOLUTION * MINIT2I_RESOLUTION, seed);
  for (let i = 0; i < noise.length; i++) {
    noise[i] *= MINIT2I_NOISE_SCALE;
  }
  return noise;
}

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

export const MINIT2I_ASSETS = {
  graph: {
    localFile: "minit2i.onnx",
    url: `https://huggingface.co/${MINIT2I_HF_REPO}/resolve/${MINIT2I_HF_COMMIT}/minit2i.onnx`,
    sha256: "0e8dc9f96ce8fdb8aa484d5f99576b18a2e6677c4b5a80ce8c20ce9eadfe251f",
    maxBytes: 2_336_435,
    label: "MiniT2I-B-16-MF Graph (~2.3 MB)"
  },
  weights: {
    localFile: "minit2i.onnx.data",
    url: `https://huggingface.co/${MINIT2I_HF_REPO}/resolve/${MINIT2I_HF_COMMIT}/minit2i.onnx.data`,
    sha256: "ad297f126bb08e3b6c5a2f9240f85c97216ac5d83cfc775bcf00cba5973ab38e",
    maxBytes: 310_480_256,
    label: "MiniT2I INT8 Weights (~310.5 MB)"
  },
  vocab: {
    localFile: "minit2i_vocab.json",
    url: `https://huggingface.co/${MINIT2I_HF_REPO}/resolve/${MINIT2I_HF_COMMIT}/vocab.json`,
    sha256: "8148978e0f4b4b45e67404b98f7ae4a8b10209d55c38e51a53510439418d500b",
    maxBytes: 1_136_194,
    label: "FLAN-T5 SentencePiece Vocab (~1.1 MB)"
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

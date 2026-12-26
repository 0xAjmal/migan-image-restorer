import modelManifest from "../models/manifest.json";

export const NITRO_HF_REPO = "ajmalpy575/nitro-e-512-webgpu-onnx";
export const NITRO_HF_COMMIT = "37fed42fe8de15fd7d06d1827074ba78bb3a0909";

export const NITRO_RESOLUTION = 512;
export const NITRO_LATENT_SHAPE = [1, 32, 16, 16] as const;
export const NITRO_PROMPT_EMBED_SHAPE = [1, 128, 2048] as const;
export const NITRO_SEQ_LEN = 128;
export const NITRO_HIDDEN_DIM = 2048;

export const NITRO_SCHEDULER = {
  type: "FlowMatchEulerDiscreteScheduler",
  numTrainTimesteps: 1000,
  steps: 4,
  timesteps: [1000.0, 667.0, 334.0, 1.0] as readonly number[],
  sigmas: [1.0, 0.667, 0.334, 0.001, 0.0] as readonly number[],
  guidanceScale: 0.0
} as const;

export const NITRO_DIT_INPUTS = ["hidden_states", "timestep", "encoder_hidden_states"] as const;
export const NITRO_VAE_INPUTS = ["latents"] as const;

export interface NitroBinaryAsset {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
  label: string;
}

export const NITRO_ASSETS = {
  dit: {
    localFile: modelManifest.nitroDit.localFile,
    url: modelManifest.nitroDit.url,
    sha256: modelManifest.nitroDit.sha256,
    maxBytes: 257_932_798,
    label: "Nitro-E DiT Q4 (~258 MB)"
  },
  vae: {
    localFile: modelManifest.nitroVae.localFile,
    url: modelManifest.nitroVae.url,
    sha256: modelManifest.nitroVae.sha256,
    maxBytes: 318_915_997,
    label: "DC-AE Decoder FP16 (~319 MB)"
  },
  lutBin: {
    localFile: "nitro_e_lut_svd256_i8.bin",
    url: `https://huggingface.co/${NITRO_HF_REPO}/resolve/${NITRO_HF_COMMIT}/nitro_e_lut_svd256_i8.bin`,
    sha256: "2ffbec2a9a00a3b8a449614d858fda9cc5bf50d25a1f6e6df370d2bd100ddf43",
    maxBytes: 4_160_814,
    label: "Nitro-E Text LUT SVD-256 (~4.2 MB)"
  },
  lutVocab: {
    localFile: "nitro_e_lut_vocab.json",
    url: `https://huggingface.co/${NITRO_HF_REPO}/resolve/${NITRO_HF_COMMIT}/nitro_e_lut_vocab.json`,
    sha256: "d28a4142ad50d8f82bb8221d5a0b7f8bd5bae32f6810da2b732854d94559c8dc",
    maxBytes: 172_340,
    label: "Nitro-E LUT Vocab (~172 KB)"
  },
  tokenizer: {
    localFile: "llama32_tokenizer.json",
    url: "https://huggingface.co/unsloth/Llama-3.2-1B/resolve/9535bd9b1d1dea6acafbdc4813b728796aeb28da/tokenizer.json",
    sha256: "6b9e4e7fb171f92fd137b777cc2714bf87d11576700a1dcd7a399e7bbe39537b",
    maxBytes: 17_209_920,
    label: "Llama-3.2 Tokenizer (~17.2 MB)"
  }
} as const satisfies Record<string, NitroBinaryAsset>;

export const NITRO_TOTAL_BYTES =
  NITRO_ASSETS.dit.maxBytes +
  NITRO_ASSETS.vae.maxBytes +
  NITRO_ASSETS.lutBin.maxBytes +
  NITRO_ASSETS.lutVocab.maxBytes +
  NITRO_ASSETS.tokenizer.maxBytes;

export const NITRO_EXAMPLE_PROMPTS = [
  "a futuristic greenhouse inside a misty pine forest, photorealistic",
  "a watercolor lighthouse beside a calm waterfall at sunset",
  "a ceramic teacup beside fresh lavender in a sunlit meadow, minimalist",
  "a happy corgi sitting on fresh snow under an aurora sky, cinematic"
] as const;

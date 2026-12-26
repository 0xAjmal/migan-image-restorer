import modelManifest from "../models/manifest.json";

export const NITRO_HF_REPO = "ajmalpy575/nitro-e-512-webgpu-onnx";
export const NITRO_HF_COMMIT = "c1bb13fd5a549dcf3f2f4e044beff727fb13dadf";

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
    maxBytes: 319_120_424,
    label: "DC-AE Decoder MP16 (~319 MB)"
  },
  lutBin: {
    localFile: "nitro_e_lut_50k_svd256_i8.bin",
    url: `https://huggingface.co/${NITRO_HF_REPO}/resolve/${NITRO_HF_COMMIT}/nitro_e_lut_50k_svd256_i8.bin`,
    sha256: "e0ae61b3e20496b435338439f35bf516886b0c84f4e5abd3a73a7b75182015d1",
    maxBytes: 14_019_768,
    label: "Nitro-E Text LUT 50K (~14.0 MB)"
  },
  lutVocab: {
    localFile: "nitro_e_lut_50k_vocab.json",
    url: `https://huggingface.co/${NITRO_HF_REPO}/resolve/${NITRO_HF_COMMIT}/nitro_e_lut_50k_vocab.json`,
    sha256: "462755cfd924e77b9df6b0e17fe82c4fe12fe7da6166913d1990d2a9ca7e6e3d",
    maxBytes: 683_398,
    label: "Nitro-E LUT Vocab 50K (~683 KB)"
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

export interface NitroPromptPreset {
  id: string;
  label: string;
  prompt: string;
}

export interface NitroStylePreset {
  id: string;
  label: string;
  suffix: string;
}

export const NITRO_PROMPT_PRESETS: readonly NitroPromptPreset[] = [
  {
    id: "pine-greenhouse",
    label: "Pine Greenhouse",
    prompt: "a futuristic greenhouse inside a misty pine forest, photorealistic"
  },
  {
    id: "sunset-lighthouse",
    label: "Sunset Lighthouse",
    prompt: "a coastal lighthouse on rocky cliffs at golden sunset, dramatic sky"
  },
  {
    id: "lavender-teacup",
    label: "Lavender Teacup",
    prompt: "a ceramic teacup beside fresh lavender in a sunlit meadow, minimalist"
  },
  {
    id: "aurora-corgi",
    label: "Aurora Corgi",
    prompt: "a fluffy corgi sitting on snowy hills under glowing green northern lights"
  }
] as const;

export const NITRO_EXAMPLE_PROMPTS: readonly string[] = NITRO_PROMPT_PRESETS.map(
  preset => preset.prompt
);

export const NITRO_STYLE_PRESETS: readonly NitroStylePreset[] = [
  { id: "photorealistic", label: "Photorealistic", suffix: "photorealistic" },
  { id: "watercolor", label: "Watercolor", suffix: "watercolor" },
  { id: "minimalist", label: "Minimalist", suffix: "minimalist" },
  { id: "cinematic", label: "Cinematic", suffix: "cinematic" }
] as const;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function hasStyleInPrompt(prompt: string, suffix: string): boolean {
  const escaped = escapeRegex(suffix.trim());
  if (!escaped) return false;
  return new RegExp(`(^|[,\\s])${escaped}($|[,\\s])`, "i").test(prompt);
}

export function toggleStyleInPrompt(prompt: string, suffix: string): string {
  const cleanSuffix = suffix.trim();
  if (!cleanSuffix) return prompt;
  if (hasStyleInPrompt(prompt, cleanSuffix)) {
    const escaped = escapeRegex(cleanSuffix);
    const removed = prompt
      .replace(new RegExp(`(?:\\s*,\\s*|\\s+)${escaped}(?=$|\\s*,|\\s)`, "gi"), "")
      .replace(new RegExp(`^${escaped}(?:\\s*,\\s*|\\s+)?`, "gi"), "")
      .replace(/\s*,\s*,+\s*/g, ", ")
      .replace(/^\s*,\s*|\s*,\s*$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    return removed;
  }
  const trimmed = prompt.trim().replace(/,+\s*$/, "").trim();
  return trimmed ? `${trimmed}, ${cleanSuffix}` : cleanSuffix;
}

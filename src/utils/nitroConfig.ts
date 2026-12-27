import modelManifest from "../models/manifest.json";

export const NITRO_HF_REPO = "ajmalpy575/nitro-e-512-webgpu-onnx";
export const NITRO_HF_COMMIT = "5da8018b5f4c22e293233167b015279e63bb3ea3";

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

const [nitroDit, nitroVae, nitroLutBin, nitroLutVocab, nitroTokenizer] = modelManifest.nitroE.assets;

export const NITRO_ASSETS = {
  dit: {
    localFile: nitroDit.localFile,
    url: nitroDit.url,
    sha256: nitroDit.sha256,
    maxBytes: nitroDit.maxBytes,
    label: nitroDit.label
  },
  vae: {
    localFile: nitroVae.localFile,
    url: nitroVae.url,
    sha256: nitroVae.sha256,
    maxBytes: nitroVae.maxBytes,
    label: nitroVae.label
  },
  lutBin: {
    localFile: nitroLutBin.localFile,
    url: nitroLutBin.url,
    sha256: nitroLutBin.sha256,
    maxBytes: nitroLutBin.maxBytes,
    label: nitroLutBin.label
  },
  lutVocab: {
    localFile: nitroLutVocab.localFile,
    url: nitroLutVocab.url,
    sha256: nitroLutVocab.sha256,
    maxBytes: nitroLutVocab.maxBytes,
    label: nitroLutVocab.label
  },
  tokenizer: {
    localFile: nitroTokenizer.localFile,
    url: nitroTokenizer.url,
    sha256: nitroTokenizer.sha256,
    maxBytes: nitroTokenizer.maxBytes,
    label: nitroTokenizer.label
  }
} as const satisfies Record<string, NitroBinaryAsset>;

export const NITRO_TOTAL_BYTES =
  NITRO_ASSETS.dit.maxBytes +
  NITRO_ASSETS.vae.maxBytes +
  NITRO_ASSETS.lutBin.maxBytes +
  NITRO_ASSETS.lutVocab.maxBytes +
  NITRO_ASSETS.tokenizer.maxBytes;

export const NITRO_STEP_OPTIONS = [4, 6, 8] as const;

export function buildFlowMatchSchedule(steps: number): {
  timesteps: number[];
  sigmas: number[];
} {
  const safeSteps = Number.isFinite(steps) ? steps : NITRO_SCHEDULER.steps;
  const n = Math.max(2, Math.min(16, Math.round(safeSteps)));
  const timesteps: number[] = [];
  const sigmas: number[] = [];
  for (let i = 0; i < n; i++) {
    const frac = 1.0 - i / n;
    const t = Math.max(1.0, Math.round(frac * 1000.0));
    timesteps.push(t);
    sigmas.push(t / 1000.0);
  }
  sigmas.push(0.0);
  return { timesteps, sigmas };
}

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

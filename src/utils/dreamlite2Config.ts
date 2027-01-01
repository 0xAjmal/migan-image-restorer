import modelManifest from "../models/manifest.json";

export interface BinaryAsset {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
  label: string;
}

export const DL2_HF_REPO = "ajmalpy575/dreamlite2-mobile-webgpu-onnx";
export const DL2_HF_COMMIT = "9f03e52358a5beb808a5529f3dc0a5ce48f65e12";
export const DL2_LICENSE = "CC BY-NC 4.0";

export const DL2_RESOLUTION = 512;
export const DL2_LATENT_SHAPE = [1, 32, 64, 64] as const;
export const DL2_TE_SEQ_LEN = 96;
export const DL2_DIT_SEQ_LEN = 128;
export const DL2_HIDDEN_DIM = 1024;
export const DL2_DROP_INDEX = 34;
export const DL2_PAD_TOKEN_ID = 123093;
export const DL2_MAX_PROMPT_TOKENS = DL2_TE_SEQ_LEN - DL2_DROP_INDEX - 4; // reserve template suffix

export const DL2_T2I_TEMPLATE =
  "<|im_start|>system\n" +
  "Describe the image by detailing the color, shape, size, texture, " +
  "quantity, text, spatial relationships of the objects and background:" +
  "<|im_end|>\n<|im_start|>user\n{}<|im_end|>\n" +
  "<|im_start|>assistant\n";

export const DL2_SCHEDULER = {
  type: "FlowMatchEulerDiscreteScheduler",
  numTrainTimesteps: 1000,
  steps: 4,
  timesteps: [1000.0, 789.953857421875, 484.96734619140625, 1.8759642839431763] as readonly number[],
  sigmas: [1.0, 0.789953887462616, 0.48496735095977783, 0.0018759643426164985, 0.0] as readonly number[],
  guidanceScale: 1.0
} as const;

export const DL2_ASSETS = {
  textEncoderGraph: {
    localFile: modelManifest.dl2TextEncoder.localFile,
    url: modelManifest.dl2TextEncoder.url,
    sha256: modelManifest.dl2TextEncoder.sha256,
    maxBytes: 5_911_621,
    label: "DreamLite2 Text Encoder Graph (~5.9 MB)"
  },
  textEncoderWeights: {
    localFile: "text_encoder.onnx.data",
    url: `https://huggingface.co/${DL2_HF_REPO}/resolve/${DL2_HF_COMMIT}/text_encoder.onnx.data`,
    sha256: "c777320bc309b4defb9d5e51105aba40c4f5dfe395feac9225a05ed607618951",
    maxBytes: 357_675_320,
    label: "Qwen3.5-0.8B GPTQ INT4 Weights (~357.7 MB)"
  },
  transformerGraph: {
    localFile: modelManifest.dl2Transformer.localFile,
    url: modelManifest.dl2Transformer.url,
    sha256: modelManifest.dl2Transformer.sha256,
    maxBytes: 2_062_928,
    label: "DreamLite2 DiT Graph (~2.1 MB)"
  },
  transformerWeights: {
    localFile: "transformer.onnx.data",
    url: `https://huggingface.co/${DL2_HF_REPO}/resolve/${DL2_HF_COMMIT}/transformer.onnx.data`,
    sha256: "e9214d54d737c848d889fc2b7e3d3753ad8b4b05341d311393aea4747da9c1fa",
    maxBytes: 283_603_968,
    label: "DreamLite2 0.39B DiT GPTQ INT4 (~283.6 MB)"
  },
  vaeDecoder: {
    localFile: modelManifest.dl2VaeDecoder.localFile,
    url: modelManifest.dl2VaeDecoder.url,
    sha256: modelManifest.dl2VaeDecoder.sha256,
    maxBytes: 2_710_714,
    label: "TAEF2 Decoder FP16 (~2.7 MB)"
  },
  tokenizer: {
    localFile: "dl2_tokenizer.json",
    url: `https://huggingface.co/${DL2_HF_REPO}/resolve/${DL2_HF_COMMIT}/tokenizer.json`,
    sha256: "40898f8a68946c9e919f620d34f5da5a3240de1af9d034416c4a4771416061f0",
    maxBytes: 3_772_861,
    label: "Qwen3.5 English Tokenizer (~3.8 MB)"
  }
} as const satisfies Record<string, BinaryAsset>;

export const DL2_TOTAL_BYTES =
  DL2_ASSETS.textEncoderGraph.maxBytes +
  DL2_ASSETS.textEncoderWeights.maxBytes +
  DL2_ASSETS.transformerGraph.maxBytes +
  DL2_ASSETS.transformerWeights.maxBytes +
  DL2_ASSETS.vaeDecoder.maxBytes +
  DL2_ASSETS.tokenizer.maxBytes;

export interface GeneratePromptPreset {
  id: string;
  label: string;
  prompt: string;
}

export interface GenerateStylePreset {
  id: string;
  label: string;
  suffix: string;
}

export const GENERATE_PROMPT_PRESETS: readonly GeneratePromptPreset[] = [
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

export const GENERATE_STYLE_PRESETS: readonly GenerateStylePreset[] = [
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
    return prompt
      .replace(new RegExp(`(?:\\s*,\\s*|\\s+)${escaped}(?=$|\\s*,|\\s)`, "gi"), "")
      .replace(new RegExp(`^${escaped}(?:\\s*,\\s*|\\s+)?`, "gi"), "")
      .replace(/\s*,\s*,+\s*/g, ", ")
      .replace(/^\s*,\s*|\s*,\s*$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim();
  }
  const trimmed = prompt.trim().replace(/,+\s*$/, "").trim();
  return trimmed ? `${trimmed}, ${cleanSuffix}` : cleanSuffix;
}

const PROMPT_CHUNK_REGEX = /[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)?|[^\s\p{L}\p{N}]+/gu;

export interface PromptTokenEstimate {
  count: number;
  maxTokens: number;
  truncated: boolean;
}

export function estimatePromptTokens(
  prompt: string,
  maxTokens: number
): PromptTokenEstimate {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return { count: 0, maxTokens, truncated: false };
  }
  const chunks = trimmed.match(PROMPT_CHUNK_REGEX) ?? [];
  const count = chunks.length;
  return {
    count,
    maxTokens,
    truncated: count > maxTokens
  };
}

/**
 * Slices Qwen3.5 hidden states [1, teSeqLen, hiddenDim] after dropping the constant
 * system prefix (dropIndex) and right-pads into [1, ditSeqLen, hiddenDim] + mask.
 */
export function sliceAndPadDl2Embeddings(
  hiddenStates: Float32Array,
  validTokens: number,
  teSeqLen = DL2_TE_SEQ_LEN,
  ditSeqLen = DL2_DIT_SEQ_LEN,
  hiddenDim = DL2_HIDDEN_DIM,
  dropIndex = DL2_DROP_INDEX
): { embeddings: Float32Array; mask: BigInt64Array; promptTokenCount: number } {
  const safeValid = Math.min(teSeqLen, Math.max(dropIndex + 1, validTokens));
  const promptTokenCount = Math.min(ditSeqLen, Math.max(1, safeValid - dropIndex));
  const embeddings = new Float32Array(ditSeqLen * hiddenDim);
  const mask = new BigInt64Array(ditSeqLen);

  for (let t = 0; t < promptTokenCount; t++) {
    const srcOffset = (dropIndex + t) * hiddenDim;
    const dstOffset = t * hiddenDim;
    embeddings.set(hiddenStates.subarray(srcOffset, srcOffset + hiddenDim), dstOffset);
    mask[t] = 1n;
  }

  return { embeddings, mask, promptTokenCount };
}

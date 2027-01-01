import modelManifest from "../models/manifest.json";

export interface BinaryAsset {
  localFile: string;
  url: string;
  sha256: string;
  maxBytes: number;
  label: string;
}

export const DL2_HF_REPO = "ajmalpy575/dreamlite2-mobile-webgpu-onnx";
export const DL2_HF_COMMIT = "7696423b40c88f18f19a224c59c077107deabc0e";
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

const [
  dl2TextEncoderGraph,
  dl2TextEncoderWeights,
  dl2TransformerGraph,
  dl2TransformerWeights,
  dl2VaeDecoder,
  dl2Tokenizer
] = modelManifest.dreamlite2.assets;

export const DL2_ASSETS = {
  textEncoderGraph: {
    localFile: dl2TextEncoderGraph.localFile,
    url: dl2TextEncoderGraph.url,
    sha256: dl2TextEncoderGraph.sha256,
    maxBytes: dl2TextEncoderGraph.maxBytes,
    label: dl2TextEncoderGraph.label
  },
  textEncoderWeights: {
    localFile: dl2TextEncoderWeights.localFile,
    url: dl2TextEncoderWeights.url,
    sha256: dl2TextEncoderWeights.sha256,
    maxBytes: dl2TextEncoderWeights.maxBytes,
    label: dl2TextEncoderWeights.label
  },
  transformerGraph: {
    localFile: dl2TransformerGraph.localFile,
    url: dl2TransformerGraph.url,
    sha256: dl2TransformerGraph.sha256,
    maxBytes: dl2TransformerGraph.maxBytes,
    label: dl2TransformerGraph.label
  },
  transformerWeights: {
    localFile: dl2TransformerWeights.localFile,
    url: dl2TransformerWeights.url,
    sha256: dl2TransformerWeights.sha256,
    maxBytes: dl2TransformerWeights.maxBytes,
    label: dl2TransformerWeights.label
  },
  vaeDecoder: {
    localFile: dl2VaeDecoder.localFile,
    url: dl2VaeDecoder.url,
    sha256: dl2VaeDecoder.sha256,
    maxBytes: dl2VaeDecoder.maxBytes,
    label: dl2VaeDecoder.label
  },
  tokenizer: {
    localFile: dl2Tokenizer.localFile,
    url: dl2Tokenizer.url,
    sha256: dl2Tokenizer.sha256,
    maxBytes: dl2Tokenizer.maxBytes,
    label: dl2Tokenizer.label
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

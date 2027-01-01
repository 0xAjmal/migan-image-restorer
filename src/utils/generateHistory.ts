import type { InferenceEngine } from "../types/inference";

export const VARIATION_COUNTS = [1, 2, 4] as const;
export type VariationCount = (typeof VARIATION_COUNTS)[number];

export const GENERATE_UPSCALE_FACTORS = [1, 2, 4] as const;
export type GenerateUpscaleFactor = (typeof GENERATE_UPSCALE_FACTORS)[number];
export type SpanUpscaleFactor = 2 | 4;
export type SpanModelKey = "span2x" | "span4x";

export const MAX_GENERATE_HISTORY = 24;

export interface GenerateHistoryItem {
  id: string;
  batchId: string;
  variationIndex: number;
  variationTotal: VariationCount;
  prompt: string;
  seed: number;
  steps?: number;
  width: number;
  height: number;
  upscaleFactor?: GenerateUpscaleFactor;
  upscaleMs?: number;
  modelUsed?: "minit2i" | "dreamlite2";
  engineUsed: InferenceEngine;
  vaeEngineUsed: InferenceEngine;
  ditMs: number;
  decodeMs: number;
  elapsedMs: number;
  batchElapsedMs?: number;
  matchedTokens: number;
  matchedWholeWords: number;
  unmatchedWords: string[];
  blob: Blob;
  baseBlob?: Blob;
  objectUrl: string;
  createdAt: number;
}

export function sanitizeGenerateUpscaleFactor(value: unknown): GenerateUpscaleFactor {
  if (value === 1 || value === 2 || value === 4) return value;
  const num = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value), 10);
  if (num >= 4) return 4;
  if (num >= 2) return 2;
  return 1;
}

export function getSpanModelKeyForFactor(factor: SpanUpscaleFactor): SpanModelKey {
  return factor === 4 ? "span4x" : "span2x";
}

export function getTargetResolution(
  baseResolution: number,
  factor: GenerateUpscaleFactor
): number {
  return baseResolution * factor;
}

export function getItemUpscaleFactor(
  item: Pick<GenerateHistoryItem, "upscaleFactor" | "width" | "height">,
  baseResolution = 512
): GenerateUpscaleFactor {
  if (item.upscaleFactor === 1 || item.upscaleFactor === 2 || item.upscaleFactor === 4) {
    return item.upscaleFactor;
  }
  const maxDim = Math.max(item.width, item.height);
  if (baseResolution > 0) {
    const ratio = maxDim / baseResolution;
    if (ratio >= 3.5) return 4;
    if (ratio >= 1.5) return 2;
  }
  return 1;
}

export function formatResolutionBadge(width: number, height?: number): string {
  const maxDim = Math.max(width, height ?? width);
  return `${Math.max(1, Math.round(maxDim))}px`;
}

export function formatGenerateDownloadFilename(
  modelUsed: "minit2i" | "dreamlite2" | undefined,
  seed: number,
  upscaleFactor: GenerateUpscaleFactor = 1
): string {
  const prefix = modelUsed === "dreamlite2" ? "dreamlite2" : "minit2i";
  const suffix = upscaleFactor > 1 ? `-${upscaleFactor}x` : "";
  return `${prefix}-${seed}${suffix}.png`;
}

export function updateGenerateHistoryItem(
  history: GenerateHistoryItem[],
  id: string,
  updater: (item: GenerateHistoryItem) => GenerateHistoryItem
): {
  nextHistory: GenerateHistoryItem[];
  previous: GenerateHistoryItem | null;
  updated: GenerateHistoryItem | null;
} {
  const idx = history.findIndex(item => item.id === id);
  if (idx === -1) {
    return { nextHistory: history, previous: null, updated: null };
  }
  const previous = history[idx];
  const updated = updater(previous);
  const nextHistory = [...history.slice(0, idx), updated, ...history.slice(idx + 1)];
  return { nextHistory, previous, updated };
}

export function sanitizeVariationCount(value: unknown): VariationCount {
  if (value === 2 || value === 4 || value === 1) return value;
  const num = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value), 10);
  if (num >= 4) return 4;
  if (num >= 2) return 2;
  return 1;
}

export function computeVariationSeeds(baseSeed: number, count: VariationCount): number[] {
  const normalizedBase = Number.isFinite(baseSeed) ? Math.floor(baseSeed) : 42;
  return Array.from({ length: count }, (_, idx) => normalizedBase + idx);
}

export function appendGenerateHistory(
  history: GenerateHistoryItem[],
  item: GenerateHistoryItem,
  maxItems: number = MAX_GENERATE_HISTORY
): { nextHistory: GenerateHistoryItem[]; evicted: GenerateHistoryItem[] } {
  const cap = Math.max(1, Math.floor(maxItems));
  const combined = [item, ...history];
  if (combined.length <= cap) {
    return { nextHistory: combined, evicted: [] };
  }
  return {
    nextHistory: combined.slice(0, cap),
    evicted: combined.slice(cap)
  };
}

export function removeGenerateHistoryItem(
  history: GenerateHistoryItem[],
  id: string,
  currentSelectedId: string | null
): {
  nextHistory: GenerateHistoryItem[];
  removed: GenerateHistoryItem | null;
  nextSelectedId: string | null;
} {
  const idx = history.findIndex(item => item.id === id);
  if (idx === -1) {
    return { nextHistory: history, removed: null, nextSelectedId: currentSelectedId };
  }
  const removed = history[idx];
  const nextHistory = [...history.slice(0, idx), ...history.slice(idx + 1)];
  let nextSelectedId = currentSelectedId;
  if (currentSelectedId === id) {
    if (nextHistory.length === 0) {
      nextSelectedId = null;
    } else {
      const fallbackIdx = Math.min(idx, nextHistory.length - 1);
      nextSelectedId = nextHistory[fallbackIdx].id;
    }
  }
  return { nextHistory, removed, nextSelectedId };
}

export function getBatchHistoryItems(
  history: GenerateHistoryItem[],
  batchId: string | null
): GenerateHistoryItem[] {
  if (!batchId) return [];
  return history
    .filter(item => item.batchId === batchId)
    .sort((a, b) => a.variationIndex - b.variationIndex);
}

export function formatVariationProgressMessage(params: {
  variationIndex: number;
  variationTotal: number;
  stage: "sampling" | "decoding" | "decoding-retry";
  step?: number;
  totalSteps?: number;
  engineLabel: string;
}): string {
  const { variationIndex, variationTotal, stage, step, totalSteps, engineLabel } = params;
  const prefix =
    variationTotal > 1 ? `Variation ${variationIndex + 1} of ${variationTotal} · ` : "";

  if (stage === "sampling") {
    const stepText =
      variationTotal > 1
        ? `Step ${step ?? 1} of ${totalSteps ?? 4}`
        : `Generating step ${step ?? 1}/${totalSteps ?? 4}`;
    return `${prefix}${stepText} (${engineLabel})...`;
  }

  if (stage === "decoding-retry") {
    return `${prefix}WebGPU decode returned flat/NaN output — retrying on WASM...`;
  }

  return `${prefix}Decoding 512×512 image (${engineLabel})...`;
}

export function computeVariationProgressPct(params: {
  variationIndex: number;
  variationTotal: number;
  stage: "sampling" | "decoding";
  step?: number;
  totalSteps: number;
}): number {
  const { variationIndex, variationTotal, stage, step = 0, totalSteps } = params;
  const safeTotal = Math.max(1, variationTotal);
  const unitsPerVariation = totalSteps + 1;
  const totalUnits = safeTotal * unitsPerVariation;
  const offset = variationIndex * unitsPerVariation;
  const withinVariation = stage === "sampling" ? step + 0.1 : totalSteps + 0.6;
  return Math.min(99, Math.max(1, Math.round(((offset + withinVariation) / totalUnits) * 100)));
}

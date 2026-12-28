import {
  getBatchHistoryItems,
  type GenerateHistoryItem,
  type VariationCount
} from "./generateHistory";
import {
  MINIT2I_HF_REPO,
  MINIT2I_RESOLUTION,
  MINIT2I_STEPS,
  type GenerateModelId
} from "./minit2iConfig";
import {
  NITRO_HF_REPO,
  NITRO_RESOLUTION,
  NITRO_SCHEDULER
} from "./nitroConfig";
import {
  embedPngParametersBlob,
  type GenerationPngMetadata
} from "./pngMetadata";

export const NITRO_SEED_MAX = 1_000_000;

export type GenerateSeedMode = "auto" | "locked";

export interface GenerateSeedState {
  seedInput: string;
  mode: GenerateSeedMode;
}

export type GenerateViewMode = "grid" | "focus";

export type FocusProgressMode = "none" | "banner" | "overlay";

export interface GenerateActiveBatchHeaderSource {
  model: GenerateModelId;
  steps: number;
  total?: VariationCount;
}

export interface GenerateCanvasHeaderInfo {
  model: GenerateModelId;
  title: string;
  width: number;
  height: number;
  steps: number;
  metaText: string;
}

export interface GenerateReuseFormState {
  prompt: string;
  seedState: GenerateSeedState;
  steps: number;
  model: GenerateModelId;
  preRunOovWords: string[];
}

export function generateRandomSeed(randomFn: () => number = Math.random): number {
  return Math.floor(randomFn() * NITRO_SEED_MAX);
}

export function resolveRunSeed(
  currentSeed: number,
  seedLocked: boolean,
  randomFn: () => number = Math.random
): number {
  if (seedLocked && Number.isFinite(currentSeed)) {
    return Math.max(0, Math.floor(currentSeed));
  }
  return generateRandomSeed(randomFn);
}

export function parseSeedDraft(seedInput: string): number | null {
  const trimmed = seedInput.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.floor(parsed);
}

export function createInitialSeedState(
  initialSeed?: number,
  randomFn: () => number = Math.random
): GenerateSeedState {
  const normalized =
    typeof initialSeed === "number" && Number.isFinite(initialSeed) && initialSeed >= 0
      ? Math.floor(initialSeed)
      : generateRandomSeed(randomFn);
  return {
    seedInput: String(normalized),
    mode: "auto"
  };
}

export function rollRandomSeed(randomFn: () => number = Math.random): GenerateSeedState {
  return {
    seedInput: String(generateRandomSeed(randomFn)),
    mode: "locked"
  };
}

export function updateSeedInput(rawValue: string): GenerateSeedState {
  const parsed = parseSeedDraft(rawValue);
  if (parsed === null) {
    return {
      seedInput: "",
      mode: "auto"
    };
  }
  return {
    seedInput: String(parsed),
    mode: "locked"
  };
}

export function toggleSeedMode(
  state: GenerateSeedState,
  randomFn: () => number = Math.random
): GenerateSeedState {
  if (state.mode === "locked") {
    return {
      seedInput: state.seedInput,
      mode: "auto"
    };
  }
  const parsed = parseSeedDraft(state.seedInput);
  return {
    seedInput: String(parsed ?? generateRandomSeed(randomFn)),
    mode: "locked"
  };
}

export function resolveSeedStateForRun(
  state: GenerateSeedState,
  randomFn: () => number = Math.random
): { runSeed: number; nextState: GenerateSeedState } {
  const parsed = parseSeedDraft(state.seedInput);
  if (state.mode === "locked" && parsed !== null) {
    const runSeed = resolveRunSeed(parsed, true, randomFn);
    return {
      runSeed,
      nextState: {
        seedInput: String(runSeed),
        mode: "locked"
      }
    };
  }
  const runSeed = resolveRunSeed(NaN, false, randomFn);
  return {
    runSeed,
    nextState: {
      seedInput: String(runSeed),
      mode: "auto"
    }
  };
}

export function applyReuseHistoryItem(
  current: GenerateReuseFormState,
  item: Pick<GenerateHistoryItem, "prompt" | "seed" | "steps" | "modelUsed">
): GenerateReuseFormState {
  const nextModel: GenerateModelId = item.modelUsed ?? current.model;
  const nextSteps = typeof item.steps === "number" ? item.steps : current.steps;
  const normalizedSeed =
    Number.isFinite(item.seed) && item.seed >= 0 ? Math.floor(item.seed) : 0;

  return {
    prompt: item.prompt,
    seedState: {
      seedInput: String(normalizedSeed),
      mode: "locked"
    },
    steps: nextSteps,
    model: nextModel,
    preRunOovWords: nextModel === "minit2i" ? [] : current.preRunOovWords
  };
}

export function selectCanvasHeaderInfo(params: {
  selectedItem: Pick<GenerateHistoryItem, "modelUsed" | "width" | "height" | "steps"> | null;
  running: boolean;
  activeBatch: GenerateActiveBatchHeaderSource | null;
  inspectorModel: GenerateModelId;
  inspectorSteps: number;
}): GenerateCanvasHeaderInfo {
  const { selectedItem, running, activeBatch, inspectorModel, inspectorSteps } = params;

  let model: GenerateModelId;
  let width: number;
  let height: number;
  let steps: number;

  if (selectedItem) {
    model = selectedItem.modelUsed === "minit2i" ? "minit2i" : "nitro-e";
    width = selectedItem.width;
    height = selectedItem.height;
    steps =
      typeof selectedItem.steps === "number"
        ? selectedItem.steps
        : model === "minit2i"
          ? MINIT2I_STEPS
          : NITRO_SCHEDULER.steps;
  } else if (running && activeBatch) {
    model = activeBatch.model;
    const resolution = model === "minit2i" ? MINIT2I_RESOLUTION : NITRO_RESOLUTION;
    width = resolution;
    height = resolution;
    steps = activeBatch.steps;
  } else {
    model = inspectorModel;
    const resolution = model === "minit2i" ? MINIT2I_RESOLUTION : NITRO_RESOLUTION;
    width = resolution;
    height = resolution;
    steps = model === "minit2i" ? MINIT2I_STEPS : inspectorSteps;
  }

  const maxDim = Math.max(width, height);
  const title =
    model === "minit2i"
      ? `GENERATE · MINIT2I ${maxDim}PX`
      : `GENERATE · NITRO-E ${maxDim}PX`;
  const stepLabel = model === "minit2i" ? `${steps} steps MeanFlow` : `${steps} steps`;
  const metaText = `${width} × ${height} · ${stepLabel} · On-device`;

  return {
    model,
    title,
    width,
    height,
    steps,
    metaText
  };
}

export function getGridModeLabel(gridSlotCount: number): "1×2 Grid" | "2×2 Grid" {
  return gridSlotCount === 2 ? "1×2 Grid" : "2×2 Grid";
}

export function getFocusReturnTooltip(gridSlotCount: number): string {
  return `Click to return to ${getGridModeLabel(gridSlotCount)}`;
}

export function getFocusProgressMode(
  running: boolean,
  hasSelectedItem: boolean
): FocusProgressMode {
  if (!running) return "none";
  return hasSelectedItem ? "banner" : "overlay";
}

export function resolveViewModeOnHistorySelect(params: {
  currentViewMode: GenerateViewMode;
  activeBatchId: string | null;
  selectedItem: Pick<GenerateHistoryItem, "batchId">;
  history: readonly GenerateHistoryItem[];
}): GenerateViewMode {
  const { currentViewMode, activeBatchId, selectedItem, history } = params;
  if (currentViewMode !== "grid") {
    return currentViewMode;
  }
  if (selectedItem.batchId === activeBatchId) {
    return "grid";
  }
  const targetBatchItems = getBatchHistoryItems(
    history as GenerateHistoryItem[],
    selectedItem.batchId
  );
  return targetBatchItems.length > 1 ? "grid" : "focus";
}

export function buildGenerationPngMetadata(params: {
  prompt: string;
  steps?: number;
  seed: number;
  width: number;
  height: number;
  modelUsed?: GenerateModelId;
}): GenerationPngMetadata {
  const isMiniT2i = params.modelUsed === "minit2i";
  return {
    prompt: params.prompt,
    steps: params.steps ?? (isMiniT2i ? MINIT2I_STEPS : NITRO_SCHEDULER.steps),
    seed: params.seed,
    width: params.width,
    height: params.height,
    model: isMiniT2i ? MINIT2I_HF_REPO : NITRO_HF_REPO
  };
}

export async function embedGeneratedPngMetadata(
  rawBlob: Blob,
  params: {
    prompt: string;
    steps?: number;
    seed: number;
    width: number;
    height: number;
    modelUsed?: GenerateModelId;
  },
  embedFn: typeof embedPngParametersBlob = embedPngParametersBlob
): Promise<Blob> {
  try {
    return await embedFn(rawBlob, buildGenerationPngMetadata(params));
  } catch {
    return rawBlob;
  }
}

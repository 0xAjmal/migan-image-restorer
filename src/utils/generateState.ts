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
  DL2_HF_REPO,
  DL2_RESOLUTION,
  DL2_SCHEDULER
} from "./dreamlite2Config";
import {
  embedPngParametersBlob,
  type GenerationPngMetadata
} from "./pngMetadata";

export const GENERATE_SEED_MAX = 1_000_000;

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
  model: GenerateModelId;
}

export function generateRandomSeed(randomFn: () => number = Math.random): number {
  return Math.floor(randomFn() * GENERATE_SEED_MAX);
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
  item: Pick<GenerateHistoryItem, "prompt" | "seed" | "modelUsed">
): GenerateReuseFormState {
  const nextModel: GenerateModelId = item.modelUsed ?? current.model;
  const normalizedSeed =
    Number.isFinite(item.seed) && item.seed >= 0 ? Math.floor(item.seed) : 0;

  return {
    prompt: item.prompt,
    seedState: {
      seedInput: String(normalizedSeed),
      mode: "locked"
    },
    model: nextModel
  };
}

export function selectCanvasHeaderInfo(params: {
  selectedItem: Pick<GenerateHistoryItem, "modelUsed" | "width" | "height" | "steps"> | null;
  running: boolean;
  activeBatch: GenerateActiveBatchHeaderSource | null;
  inspectorModel: GenerateModelId;
}): GenerateCanvasHeaderInfo {
  const { selectedItem, running, activeBatch, inspectorModel } = params;

  let model: GenerateModelId;
  let width: number;
  let height: number;
  let steps: number;

  if (selectedItem) {
    model = selectedItem.modelUsed === "dreamlite2" ? "dreamlite2" : "minit2i";
    width = selectedItem.width;
    height = selectedItem.height;
    steps =
      typeof selectedItem.steps === "number"
        ? selectedItem.steps
        : model === "dreamlite2"
          ? DL2_SCHEDULER.steps
          : MINIT2I_STEPS;
  } else if (running && activeBatch) {
    model = activeBatch.model;
    const resolution = model === "dreamlite2" ? DL2_RESOLUTION : MINIT2I_RESOLUTION;
    width = resolution;
    height = resolution;
    steps = activeBatch.steps;
  } else {
    model = inspectorModel;
    const resolution = model === "dreamlite2" ? DL2_RESOLUTION : MINIT2I_RESOLUTION;
    width = resolution;
    height = resolution;
    steps = model === "dreamlite2" ? DL2_SCHEDULER.steps : MINIT2I_STEPS;
  }

  const maxDim = Math.max(width, height);
  const title =
    model === "dreamlite2"
      ? `GENERATE · DREAMLITE2 ${maxDim}PX`
      : `GENERATE · MINIT2I ${maxDim}PX`;
  const stepLabel =
    model === "dreamlite2"
      ? `${steps} steps CFG-free`
      : `${steps} steps MeanFlow`;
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
  const isDl2 = params.modelUsed === "dreamlite2";
  return {
    prompt: params.prompt,
    steps: params.steps ?? (isDl2 ? DL2_SCHEDULER.steps : MINIT2I_STEPS),
    seed: params.seed,
    width: params.width,
    height: params.height,
    model: isDl2 ? DL2_HF_REPO : MINIT2I_HF_REPO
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

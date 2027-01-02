import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type KeyboardEvent
} from "react";
import { InspectorActions } from "./InspectorActions";
import type { WorkspaceTab } from "../types/document";
import type {
  InferenceEngine,
  InferenceErrorCode,
  InferenceErrorState
} from "../types/inference";
import { getClipboardErrorMessage, writeCanvasToClipboard } from "../utils/clipboard";
import {
  MAX_GENERATE_HISTORY,
  VARIATION_COUNTS,
  appendGenerateHistory,
  computeVariationSeeds,
  getBatchHistoryItems,
  removeGenerateHistoryItem,
  sanitizeVariationCount,
  type GenerateHistoryItem,
  type VariationCount
} from "../utils/generateHistory";
import {
  GENERATE_SEED_MAX,
  applyReuseHistoryItem,
  createInitialSeedState,
  embedGeneratedPngMetadata,
  generateRandomSeed,
  getFocusProgressMode,
  getFocusReturnTooltip,
  getGridModeLabel,
  parseSeedDraft,
  resolveRunSeed,
  resolveSeedStateForRun,
  resolveViewModeOnHistorySelect,
  rollRandomSeed,
  selectCanvasHeaderInfo,
  toggleSeedMode,
  updateSeedInput,
  type GenerateSeedState
} from "../utils/generateState";
import {
  clearGenerateHistory,
  deleteGenerateHistoryItem,
  loadGenerateHistory,
  saveGenerateHistoryItem
} from "../utils/generateHistoryStorage";
import {
  formatCacheSize,
  inspectModelCache,
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  type ModelCacheEntryStatus,
  type ModelKey
} from "../utils/modelCache";
import { isAbortError } from "../worker/requestController";
import { HiddenFileInput } from "./HiddenFileInput";
import type { ModelDownloadOptions, ModelDownloadProgress } from "./ModelCachePopover";
import {
  DEFAULT_GENERATE_MODEL,
  MINIT2I_HF_REPO,
  MINIT2I_PROMPT_LENGTH,
  MINIT2I_STEPS,
  type GenerateModelId
} from "../utils/minit2iConfig";
import {
  DL2_HF_REPO,
  DL2_MAX_PROMPT_TOKENS,
  DL2_SCHEDULER,
  GENERATE_PROMPT_PRESETS,
  GENERATE_STYLE_PRESETS,
  estimatePromptTokens,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/dreamlite2Config";
import { formatPrimaryShortcut } from "../utils/platform";
import {
  isValidPngSignature,
  parseAutomatic1111Parameters,
  readPngTextChunks
} from "../utils/pngMetadata";
import { GENERATE_COPY, RUNTIME_COPY, formatGenerateRuntimeStatus } from "../utils/uiCopy";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";
import { InferenceErrorBanner } from "./InferenceErrorBanner";

export type GenerateHandoffTab = Extract<
  WorkspaceTab,
  "enhance" | "expand" | "cutout" | "edit" | "restore"
>;

export interface GenerateHandoffAction {
  tab: GenerateHandoffTab;
  label: string;
  workspaceLabel: string;
  accent?: boolean;
}

export const GENERATE_HANDOFF_ACTIONS: readonly GenerateHandoffAction[] = [
  { tab: "enhance", label: "Upscale", workspaceLabel: WORKSPACE_TAB_LABELS.enhance, accent: true },
  { tab: "expand", label: "Outpaint", workspaceLabel: WORKSPACE_TAB_LABELS.expand },
  { tab: "cutout", label: "Cutout", workspaceLabel: WORKSPACE_TAB_LABELS.cutout },
  { tab: "edit", label: "Edit", workspaceLabel: WORKSPACE_TAB_LABELS.edit },
  { tab: "restore", label: "Restore", workspaceLabel: WORKSPACE_TAB_LABELS.restore }
];

export type CopyFeedbackState = "idle" | "copying" | "copied";

export interface GenerateHandoffDockProps {
  onHandoff: (targetTab: GenerateHandoffTab) => void;
  onCopy: () => void;
  onDownload: () => void;
  copyState: CopyFeedbackState;
  copyError: string | null;
}

export function GenerateHandoffDock({
  onHandoff,
  onCopy,
  onDownload,
  copyState,
  copyError
}: GenerateHandoffDockProps) {
  return (
    <div className="generate-handoff-wrap">
      <div
        className="generate-handoff-dock"
        role="toolbar"
        aria-label="Post-generation actions"
      >
        {GENERATE_HANDOFF_ACTIONS.map(action => (
          <button
            key={action.tab}
            type="button"
            className={`generate-handoff-btn${action.accent ? " generate-handoff-btn--accent" : ""}`}
            onClick={() => onHandoff(action.tab)}
            title={`Open generated image in ${action.workspaceLabel}`}
          >
            {action.label}
          </button>
        ))}
        <span className="generate-handoff-divider" aria-hidden="true" />
        <button
          type="button"
          className={`generate-handoff-btn copy-action-btn${copyState === "copied" ? " copied" : ""}`}
          onClick={onCopy}
          disabled={copyState === "copying"}
        >
          {copyState === "copied" ? "Copied" : copyState === "copying" ? "Copying…" : "Copy"}
        </button>
        <button
          type="button"
          className="generate-handoff-btn"
          onClick={onDownload}
        >
          Download PNG
        </button>
      </div>
      {copyState === "copied" && !copyError && (
        <div
          className="generate-handoff-feedback is-success"
          role="status"
          aria-live="polite"
        >
          Copied PNG to clipboard.
        </div>
      )}
      {copyError && (
        <div
          className="generate-handoff-feedback is-error"
          role="alert"
        >
          {copyError}
        </div>
      )}
    </div>
  );
}

interface GenerateWorkspaceProps {
  engine: InferenceEngine;
  webGpuSupported?: boolean;
  onEngineChange?: (engine: InferenceEngine) => void;
  onHandoffToWorkspace: (file: File, targetTab: GenerateHandoffTab) => void;
  onModelChange?: (model: GenerateModelId) => void;
  initialHistory?: GenerateHistoryItem[];
  initialVariations?: VariationCount;
  initialShowTechnicalDetails?: boolean;
  initialError?: InferenceErrorState | null;
  initialFallbackNotice?: string | null;
  initialModelLoaded?: boolean;
  refreshToken?: number;
  externalBusy?: boolean;
  onDownloadModel?: (
    key: ModelKey,
    onProgress: (info: ModelDownloadProgress) => void,
    options?: ModelDownloadOptions
  ) => Promise<number | null | void>;
  onCancelDownload?: () => void;
  onModelCacheUpdated?: () => void;
  initialBundleStatus?: ModelCacheEntryStatus | null;
  initialRunning?: boolean;
  initialStatusMessage?: string | null;
  initialProgressPct?: number | null;
  initialActiveVariationIndex?: number;
}

export function resolveGenerateBundleKey(model: GenerateModelId): ModelKey {
  return model === "minit2i" ? "minit2i" : "dreamlite2";
}

const VALID_ERROR_CODES: ReadonlySet<InferenceErrorCode> = new Set([
  "download_timeout",
  "network_error",
  "integrity_mismatch",
  "webgpu_oom",
  "memory_guard",
  "inference_error"
]);

export function buildGenerateInferenceError(input: {
  code?: unknown;
  engine?: unknown;
  model?: unknown;
  message?: unknown;
  fallbackEngine: InferenceEngine;
  fallbackModel: GenerateModelId;
}): InferenceErrorState {
  const code: InferenceErrorCode =
    typeof input.code === "string" && VALID_ERROR_CODES.has(input.code as InferenceErrorCode)
      ? (input.code as InferenceErrorCode)
      : "inference_error";
  const engine: InferenceEngine =
    input.engine === "webgpu" || input.engine === "wasm"
      ? input.engine
      : input.fallbackEngine;
  const model: GenerateModelId =
    input.model === "minit2i" || input.model === "dreamlite2"
      ? input.model
      : input.fallbackModel;
  const rawMessage =
    typeof input.message === "string" && input.message.trim()
      ? input.message
      : "Generation failed.";

  return {
    code,
    operation: "generate",
    modelKey: resolveGenerateBundleKey(model),
    engine,
    rawMessage
  };
}

export async function clearGenerateModelCache(model: GenerateModelId): Promise<void> {
  if (typeof caches === "undefined") return;
  const assets = MODEL_CATALOG[resolveGenerateBundleKey(model)].assets;
  try {
    const cache = await caches.open(MODEL_CACHE_NAME);
    await Promise.all(assets.map(asset => cache.delete(asset.url).catch(() => false)));
  } catch {
    // CacheStorage unavailable; caller still clears in-worker sessions and retries
  }
}

export function createGenerateRecoveryHandlers(deps: {
  getModel: () => GenerateModelId;
  isBusy: () => boolean;
  isMounted: () => boolean;
  setEngine: (engine: InferenceEngine) => void;
  clearError: () => void;
  postClearSessions: () => void;
  startGeneration: (override?: { engine?: InferenceEngine }) => void;
  clearCache?: (model: GenerateModelId) => Promise<void>;
}) {
  let clearing = false;
  return {
    onRetry: () => {
      deps.startGeneration();
    },
    onSwitchToWasmAndRetry: () => {
      deps.setEngine("wasm");
      deps.startGeneration({ engine: "wasm" });
    },
    onClearCacheAndRetry: async () => {
      if (deps.isBusy() || clearing) return;
      clearing = true;
      try {
        await (deps.clearCache ?? clearGenerateModelCache)(deps.getModel());
        if (!deps.isMounted()) return;
        deps.postClearSessions();
        deps.startGeneration();
      } finally {
        clearing = false;
      }
    },
    onDismiss: () => {
      deps.clearError();
    }
  };
}

interface ActiveBatchState {
  id: string;
  requestId: number;
  baseSeed: number;
  steps: number;
  model: GenerateModelId;
  engine: InferenceEngine;
  total: VariationCount;
  prompt: string;
  currentVariationIndex: number;
}

export { GENERATE_SEED_MAX, generateRandomSeed, resolveRunSeed };

export function clampProgressValue(progressPct: number): number {
  if (!Number.isFinite(progressPct)) return 0;
  return Math.max(0, Math.min(100, Math.round(progressPct)));
}

export function shouldTriggerPromptSubmit(
  event: { key: string; ctrlKey: boolean; metaKey: boolean },
  running: boolean
): boolean {
  return !running && event.key === "Enter" && (event.ctrlKey || event.metaKey);
}

export interface GenerateImportBanner {
  tone: "success" | "notice" | "error";
  fileName: string;
  summary?: string;
  skipped?: string;
  message?: string;
}

export type PngParameterImportResult =
  | {
      kind: "imported";
      prompt?: string;
      seed?: number;
      seedLocked?: true;
      steps?: number;
      model?: GenerateModelId;
      importedFields: string[];
      skippedFields: string[];
      banner: GenerateImportBanner;
    }
  | {
      kind: "notice" | "error";
      banner: GenerateImportBanner;
    };

export function resolveModelFromMetadata(
  modelName: string | undefined
): { modelId: GenerateModelId; label: string } | null {
  if (!modelName) return null;
  const normalized = modelName.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === MINIT2I_HF_REPO.toLowerCase()) {
    return { modelId: "minit2i", label: "MiniT2I-B-16-MF" };
  }
  if (normalized === DL2_HF_REPO.toLowerCase()) {
    return { modelId: "dreamlite2", label: "DreamLite2-mobile v2" };
  }
  return null;
}

/**
 * Validates PNG signature bytes, reads `parameters` tEXt metadata, and resolves
 * supported Generate workspace settings without mutating state on invalid files.
 */
export function importPngParametersFromBytes(
  bytes: Uint8Array,
  fileName: string,
  currentModel: GenerateModelId
): PngParameterImportResult {
  const safeName = fileName.trim() || "image.png";
  if (!isValidPngSignature(bytes)) {
    return {
      kind: "error",
      banner: {
        tone: "error",
        fileName: safeName,
        message: "is not a valid PNG file. Current settings were kept unchanged."
      }
    };
  }

  const chunks = readPngTextChunks(bytes);
  const rawParameters = chunks.parameters;
  if (!rawParameters) {
    return {
      kind: "notice",
      banner: {
        tone: "notice",
        fileName: safeName,
        message: "has no generation parameters metadata. Current settings were kept unchanged."
      }
    };
  }

  const parsed = parseAutomatic1111Parameters(rawParameters);
  if (!parsed) {
    return {
      kind: "notice",
      banner: {
        tone: "notice",
        fileName: safeName,
        message: "has unrecognized generation parameters metadata. Current settings were kept unchanged."
      }
    };
  }

  const importedFields: string[] = [];
  const skippedFields: string[] = [];

  let nextPrompt: string | undefined;
  let nextSeed: number | undefined;
  let nextSteps: number | undefined;
  let nextModel: GenerateModelId | undefined;

  if (parsed.prompt !== undefined && parsed.prompt.length > 0) {
    nextPrompt = parsed.prompt;
    importedFields.push("Prompt");
  }

  if (typeof parsed.seed === "number" && Number.isFinite(parsed.seed) && parsed.seed >= 0) {
    nextSeed = Math.floor(parsed.seed);
    importedFields.push(`Seed ${nextSeed} (locked)`);
  }

  const resolvedModel = resolveModelFromMetadata(parsed.model);
  const effectiveModel: GenerateModelId = resolvedModel ? resolvedModel.modelId : currentModel;

  const supportedSteps = effectiveModel === "minit2i" ? MINIT2I_STEPS : DL2_SCHEDULER.steps;
  if (typeof parsed.steps === "number" && Number.isFinite(parsed.steps) && parsed.steps > 0) {
    if (parsed.steps === supportedSteps) {
      nextSteps = supportedSteps;
      importedFields.push(`${supportedSteps} steps`);
    } else {
      skippedFields.push(`steps (${parsed.steps})`);
    }
  }

  if (resolvedModel) {
    nextModel = resolvedModel.modelId;
    importedFields.push(resolvedModel.label);
  } else if (parsed.model) {
    skippedFields.push(`model (${parsed.model})`);
  }

  if (parsed.negativePrompt) {
    skippedFields.push("negative prompt");
  }

  if (importedFields.length === 0) {
    return {
      kind: "notice",
      banner: {
        tone: "notice",
        fileName: safeName,
        message:
          skippedFields.length > 0
            ? `contained no supported parameters (skipped: ${skippedFields.join(", ")}). Current settings were kept unchanged.`
            : "has no supported generation parameters. Current settings were kept unchanged."
      }
    };
  }

  return {
    kind: "imported",
    prompt: nextPrompt,
    seed: nextSeed,
    seedLocked: nextSeed !== undefined ? true : undefined,
    steps: nextSteps,
    model: nextModel,
    importedFields,
    skippedFields,
    banner: {
      tone: "success",
      fileName: safeName,
      summary: importedFields.join(", "),
      skipped: skippedFields.length > 0 ? skippedFields.join(", ") : undefined
    }
  };
}

export function resolveReuseHistoryItem(item: GenerateHistoryItem): {
  prompt: string;
  seed: number;
  seedLocked: true;
  model?: GenerateModelId;
  steps?: number;
} {
  return {
    prompt: item.prompt,
    seed: item.seed,
    seedLocked: true,
    model:
      item.modelUsed === "minit2i" || item.modelUsed === "dreamlite2"
        ? item.modelUsed
        : undefined,
    steps: typeof item.steps === "number" ? item.steps : undefined
  };
}

function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  return Array.from(dataTransfer.types || []).includes("Files");
}

const COPY_CONFIRM_MS = 2500;

function rgbaToPngBlob(
  rgba: Uint8ClampedArray | ArrayBufferLike,
  width: number,
  height: number
): Promise<Blob | null> {
  return new Promise(resolve => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      resolve(null);
      return;
    }
    const clamped =
      rgba instanceof Uint8ClampedArray
        ? new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength)
        : new Uint8ClampedArray(rgba);
    const imgData = new ImageData(new Uint8ClampedArray(clamped), width, height);
    ctx.putImageData(imgData, 0, 0);
    canvas.toBlob(blob => resolve(blob), "image/png");
  });
}

export function GenerateWorkspace({
  engine,
  webGpuSupported = true,
  onEngineChange,
  onHandoffToWorkspace,
  onModelChange,
  initialHistory = [],
  initialVariations = 1,
  initialShowTechnicalDetails = false,
  initialError = null,
  initialFallbackNotice = null,
  initialModelLoaded = false,
  refreshToken = 0,
  externalBusy = false,
  onDownloadModel,
  onCancelDownload,
  onModelCacheUpdated,
  initialBundleStatus,
  initialRunning = false,
  initialStatusMessage = null,
  initialProgressPct = null,
  initialActiveVariationIndex = 0
}: GenerateWorkspaceProps) {
  const initialSelected = initialHistory[0] ?? null;
  const initialBatchItems = initialSelected
    ? getBatchHistoryItems(initialHistory, initialSelected.batchId)
    : [];
  const sanitizedInitialVariations = sanitizeVariationCount(initialVariations);

  const [prompt, setPrompt] = useState<string>(
    initialSelected?.prompt ?? GENERATE_PROMPT_PRESETS[0].prompt
  );
  const [model, setModel] = useState<GenerateModelId>(DEFAULT_GENERATE_MODEL);
  const [seedState, setSeedState] = useState<GenerateSeedState>(() =>
    createInitialSeedState(initialSelected?.seed)
  );
  const seedLocked = seedState.mode === "locked";
  const [variations, setVariations] = useState<VariationCount>(sanitizedInitialVariations);
  const effectiveEngine: InferenceEngine = webGpuSupported ? engine : "wasm";
  const [showTechnicalDetails, setShowTechnicalDetails] = useState<boolean>(
    initialShowTechnicalDetails
  );
  const [running, setRunning] = useState(initialRunning);
  const [statusMessage, setStatusMessage] = useState<string | null>(initialStatusMessage);
  const [progressPct, setProgressPct] = useState<number | null>(initialProgressPct);
  const [inferenceError, setInferenceError] = useState<InferenceErrorState | null>(initialError);
  const [promptError, setPromptError] = useState<string | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(initialFallbackNotice);
  const [bundleStatus, setBundleStatus] = useState<ModelCacheEntryStatus | null>(
    initialBundleStatus ?? null
  );
  const [cacheSupported, setCacheSupported] = useState(true);
  const [bundleChecking, setBundleChecking] = useState(initialBundleStatus === undefined);
  const [bundleDownload, setBundleDownload] = useState<{
    key: ModelKey;
    loaded: number;
    total: number;
    statusText: string;
  } | null>(null);
  const [bundleDownloadError, setBundleDownloadError] = useState<string | null>(null);
  const activeBundleKey = resolveGenerateBundleKey(model);
  const activeBundleKeyRef = useRef<ModelKey>(activeBundleKey);
  activeBundleKeyRef.current = activeBundleKey;
  const onModelCacheUpdatedRef = useRef(onModelCacheUpdated);
  onModelCacheUpdatedRef.current = onModelCacheUpdated;

  const refreshBundleCache = useCallback(async (targetKey?: ModelKey) => {
    const key = targetKey ?? activeBundleKeyRef.current;
    setBundleChecking(true);
    try {
      const inspection = await inspectModelCache();
      if (activeBundleKeyRef.current !== key) return;
      setCacheSupported(inspection.supported);
      const entry = inspection.entries.find(e => e.key === key) ?? null;
      setBundleStatus(entry);
    } finally {
      if (activeBundleKeyRef.current === key) {
        setBundleChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    void refreshBundleCache(activeBundleKey);
  }, [activeBundleKey, refreshToken, refreshBundleCache]);

  const handleDownloadBundle = useCallback(async () => {
    if (!onDownloadModel) return;
    const key = activeBundleKey;
    setBundleDownloadError(null);
    setBundleDownload({
      key,
      loaded: 0,
      total: MODEL_CATALOG[key].maxBytes,
      statusText: "Downloading…"
    });
    try {
      await onDownloadModel(key, info => {
        setBundleDownload(prev => {
          if (!prev || prev.key !== key) return prev;
          return {
            key,
            loaded: info.loaded >= 0 ? info.loaded : prev.loaded,
            total: info.total >= 0 ? info.total : prev.total,
            statusText: info.statusText ?? prev.statusText
          };
        });
      });
    } catch (err) {
      if (!isAbortError(err)) {
        setBundleDownloadError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setBundleDownload(null);
      await refreshBundleCache(key);
      onModelCacheUpdatedRef.current?.();
    }
  }, [activeBundleKey, onDownloadModel, refreshBundleCache]);
  const [history, setHistory] = useState<GenerateHistoryItem[]>(initialHistory);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelected?.id ?? null);
  const [viewMode, setViewMode] = useState<"grid" | "focus">(
    initialBatchItems.length > 1 || (initialRunning && sanitizedInitialVariations > 1)
      ? "grid"
      : "focus"
  );
  const [activeBatch, setActiveBatch] = useState<ActiveBatchState | null>(
    initialRunning && sanitizedInitialVariations > 1
      ? {
          id: "initial-batch",
          requestId: 0,
          baseSeed: initialSelected?.seed ?? 42,
          steps: DEFAULT_GENERATE_MODEL === "minit2i" ? MINIT2I_STEPS : DL2_SCHEDULER.steps,
          model: DEFAULT_GENERATE_MODEL,
          engine: effectiveEngine,
          total: sanitizedInitialVariations,
          prompt: initialSelected?.prompt ?? GENERATE_PROMPT_PRESETS[0].prompt,
          currentVariationIndex: initialActiveVariationIndex
        }
      : null
  );
  const [copyState, setCopyState] = useState<CopyFeedbackState>("idle");
  const [copyError, setCopyError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState<boolean>(false);
  const [importBanner, setImportBanner] = useState<GenerateImportBanner | null>(null);
  const [modelLoaded, setModelLoaded] = useState<boolean>(initialModelLoaded);
  const [confirmingClearHistory, setConfirmingClearHistory] = useState<boolean>(false);
  const [historySavedLocally, setHistorySavedLocally] = useState<boolean>(true);
  const [storageNotice, setStorageNotice] = useState<string | null>(null);
  const [genZoom, setGenZoom] = useState<number>(1);
  const adjustGenZoom = useCallback((delta: number) => {
    setGenZoom(prev => {
      const next = Math.round((prev + delta) * 100) / 100;
      return Math.max(0.5, Math.min(4, next));
    });
  }, []);
  const resetGenZoom = useCallback(() => setGenZoom(1), []);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const userEditedPromptOrSeedRef = useRef<boolean>(false);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const pendingEncodingsRef = useRef<number>(0);
  const doneReceivedRef = useRef<boolean>(false);
  const activeBatchRef = useRef<ActiveBatchState | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const pngInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef<number>(0);

  const revokeUrl = (url: string) => {
    if (objectUrlsRef.current.has(url)) {
      objectUrlsRef.current.delete(url);
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    }
  };

  const clearCopyFeedback = () => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    setCopyState("idle");
    setCopyError(null);
  };

  const isMiniT2i = model === "minit2i";
  const maxPromptTokens = isMiniT2i ? MINIT2I_PROMPT_LENGTH : DL2_MAX_PROMPT_TOKENS;
  const tokenEstimate = useMemo(() => estimatePromptTokens(prompt, maxPromptTokens), [prompt, maxPromptTokens]);
  const submitShortcutLabel = useMemo(() => formatPrimaryShortcut("Enter"), []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
      workerRef.current?.terminate();
      workerRef.current = null;
      for (const url of objectUrlsRef.current) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      }
      objectUrlsRef.current.clear();
    };
  }, []);

  useEffect(() => {
    if (initialHistory.length > 0) return;
    let cancelled = false;

    void loadGenerateHistory().then(result => {
      if (cancelled || !mountedRef.current) return;
      if (!result.ok) {
        setHistorySavedLocally(false);
        return;
      }
      setHistorySavedLocally(true);
      if (result.items.length === 0) return;

      const hydrated: GenerateHistoryItem[] = result.items.map(record => {
        const objectUrl = URL.createObjectURL(record.blob);
        objectUrlsRef.current.add(objectUrl);
        return { ...record, objectUrl };
      });

      setHistory(prev => {
        if (prev.length === 0) {
          return hydrated;
        }
        const seen = new Set(prev.map(item => item.id));
        const merged = [...prev];
        for (const item of hydrated) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          } else {
            revokeUrl(item.objectUrl);
          }
        }
        const kept = merged.slice(0, MAX_GENERATE_HISTORY);
        for (const evicted of merged.slice(MAX_GENERATE_HISTORY)) {
          revokeUrl(evicted.objectUrl);
        }
        return kept;
      });

      const newest = hydrated[0];
      if (newest) {
        setSelectedId(prev => prev ?? newest.id);
        const newestBatch = getBatchHistoryItems(hydrated, newest.batchId);
        if (newestBatch.length > 1) {
          setViewMode("grid");
        }
        if (!userEditedPromptOrSeedRef.current) {
          setPrompt(newest.prompt);
          setSeedState(createInitialSeedState(newest.seed));
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const selectedItem = useMemo(
    () => history.find(item => item.id === selectedId) ?? history[0] ?? null,
    [history, selectedId]
  );

  const activeBatchId =
    running && activeBatch ? activeBatch.id : (selectedItem?.batchId ?? null);

  const batchItems = useMemo(
    () => getBatchHistoryItems(history, activeBatchId),
    [history, activeBatchId]
  );

  const isMultiVariationRun = running && activeBatch !== null && activeBatch.total > 1;
  const canShowGrid = isMultiVariationRun || batchItems.length > 1;
  const effectiveViewMode: "grid" | "focus" = canShowGrid ? viewMode : "focus";

  const finishIfIdle = () => {
    if (doneReceivedRef.current && pendingEncodingsRef.current === 0) {
      setRunning(false);
      setStatusMessage(null);
      setProgressPct(null);
    }
  };

  const ensureWorker = (): Worker => {
    if (!workerRef.current) {
      const worker = new Worker(new URL("../worker/generateWorker.ts", import.meta.url), {
        type: "module"
      });
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "sessionsCleared") {
          setModelLoaded(false);
          return;
        }

        if (msg.type === "promptValidation") {
          return;
        }

        if (msg.requestId !== reqIdRef.current) return;

        if (msg.type === "progress") {
          if (msg.stage === "encoding" || msg.stage === "sampling" || msg.stage === "decoding") {
            setModelLoaded(true);
          }
          setStatusMessage(msg.message ?? "Working...");
          setProgressPct(typeof msg.pct === "number" ? msg.pct : null);
          if (typeof msg.variationIndex === "number") {
            setActiveBatch(prev => {
              if (!prev || prev.requestId !== msg.requestId) return prev;
              if (prev.currentVariationIndex === msg.variationIndex) return prev;
              const next = { ...prev, currentVariationIndex: msg.variationIndex };
              activeBatchRef.current = next;
              return next;
            });
          }
          return;
        }

        if (msg.type === "fallback") {
          setFallbackNotice(
            typeof msg.message === "string" && msg.message.trim()
              ? msg.message
              : "WebGPU initialization failed; switched to CPU (WASM) mode for this run."
          );
          return;
        }

        if (msg.type === "error") {
          pendingEncodingsRef.current = 0;
          doneReceivedRef.current = false;
          setRunning(false);
          setStatusMessage(null);
          setProgressPct(null);
          setInferenceError(
            buildGenerateInferenceError({
              code: msg.code,
              engine: msg.engine,
              model: msg.model,
              message: msg.message,
              fallbackEngine: activeBatchRef.current?.engine ?? effectiveEngine,
              fallbackModel: activeBatchRef.current?.model ?? model
            })
          );
          void refreshBundleCache();
          onModelCacheUpdatedRef.current?.();
          return;
        }

        if (msg.type === "done") {
          setModelLoaded(true);
          doneReceivedRef.current = true;
          finishIfIdle();
          void refreshBundleCache();
          onModelCacheUpdatedRef.current?.();
          return;
        }

        if (msg.type === "result") {
          setModelLoaded(true);
          const {
            requestId,
            modelUsed = "minit2i",
            variationIndex = 0,
            variationTotal = 1,
            seed: resultSeed,
            width,
            height,
            rgba,
            engineUsed,
            vaeEngineUsed,
            ditMs,
            decodeMs,
            elapsedMs,
            batchElapsedMs,
            matchedTokens,
            matchedWholeWords,
            unmatchedWords
          } = msg;

          const batchSnapshot = activeBatchRef.current;
          const batchId = batchSnapshot?.id ?? `batch-${requestId}`;
          const promptSnapshot = batchSnapshot?.prompt ?? prompt.trim();
          const stepsSnapshot = batchSnapshot?.steps ?? DL2_SCHEDULER.steps;
          const recordedSeed =
            typeof resultSeed === "number" && Number.isFinite(resultSeed)
              ? Math.floor(resultSeed)
              : (batchSnapshot?.baseSeed ?? 42) + variationIndex;

          const resolvedModelUsed: GenerateModelId =
            modelUsed === "dreamlite2" ? "dreamlite2" : "minit2i";
          pendingEncodingsRef.current += 1;
          void rgbaToPngBlob(rgba, width, height)
            .then(async rawBlob => {
              if (!rawBlob) return null;
              return embedGeneratedPngMetadata(rawBlob, {
                prompt: promptSnapshot,
                steps: stepsSnapshot,
                seed: recordedSeed,
                width,
                height,
                modelUsed: resolvedModelUsed
              });
            })
            .then(blob => {
              pendingEncodingsRef.current = Math.max(0, pendingEncodingsRef.current - 1);
              if (!mountedRef.current || requestId !== reqIdRef.current) {
                return;
              }
              if (!blob) {
                setInferenceError(
                  buildGenerateInferenceError({
                    code: "inference_error",
                    engine: batchSnapshot?.engine ?? effectiveEngine,
                    model: batchSnapshot?.model ?? model,
                    message: "Failed to encode generated image.",
                    fallbackEngine: effectiveEngine,
                    fallbackModel: model
                  })
                );
                finishIfIdle();
                return;
              }

              const objectUrl = URL.createObjectURL(blob);
              objectUrlsRef.current.add(objectUrl);

              const newItem: GenerateHistoryItem = {
                id: `${batchId}-${variationIndex}-${recordedSeed}`,
                batchId,
                variationIndex,
                variationTotal: sanitizeVariationCount(variationTotal),
                prompt: promptSnapshot,
                seed: recordedSeed,
                steps: stepsSnapshot,
                width,
                height,
                modelUsed: resolvedModelUsed,
                engineUsed,
                vaeEngineUsed: vaeEngineUsed ?? engineUsed,
                ditMs: typeof ditMs === "number" ? ditMs : elapsedMs,
                decodeMs: typeof decodeMs === "number" ? decodeMs : 0,
                elapsedMs,
                batchElapsedMs: typeof batchElapsedMs === "number" ? batchElapsedMs : undefined,
                matchedTokens,
                matchedWholeWords,
                unmatchedWords: Array.isArray(unmatchedWords) ? unmatchedWords : [],
                blob,
                objectUrl,
                createdAt: Date.now()
              };

              setHistory(prev => {
                const { nextHistory, evicted } = appendGenerateHistory(
                  prev,
                  newItem,
                  MAX_GENERATE_HISTORY
                );
                for (const evictedItem of evicted) {
                  revokeUrl(evictedItem.objectUrl);
                }
                return nextHistory;
              });

              void saveGenerateHistoryItem(newItem).then(saveRes => {
                if (!mountedRef.current) return;
                if (saveRes.ok) {
                  setHistorySavedLocally(true);
                  setStorageNotice(null);
                } else {
                  setHistorySavedLocally(false);
                  if (saveRes.reason === "quota") {
                    setStorageNotice(saveRes.message);
                  }
                }
              });

              if (variationIndex === 0) {
                setSelectedId(newItem.id);
              } else {
                setSelectedId(prev => prev ?? newItem.id);
              }

              finishIfIdle();
            });
        }
      };
      worker.onerror = err => {
        pendingEncodingsRef.current = 0;
        doneReceivedRef.current = false;
        setRunning(false);
        setStatusMessage(null);
        setProgressPct(null);
        setInferenceError(
          buildGenerateInferenceError({
            code: "inference_error",
            engine: activeBatchRef.current?.engine ?? effectiveEngine,
            model: activeBatchRef.current?.model ?? model,
            message: err.message || GENERATE_COPY.workerErrorFallback,
            fallbackEngine: effectiveEngine,
            fallbackModel: model
          })
        );
      };
      workerRef.current = worker;
    }
    return workerRef.current;
  };

  const startGeneration = (override?: { engine?: InferenceEngine }) => {
    if (running) return;
    const trimmed = prompt.trim();
    if (!trimmed) {
      setPromptError("Enter a prompt first.");
      return;
    }
    setPromptError(null);
    clearCopyFeedback();
    const runEngine: InferenceEngine = override?.engine ?? effectiveEngine;
    setConfirmingClearHistory(false);
    const { runSeed: baseSeed, nextState: nextSeedState } = resolveSeedStateForRun(seedState);
    setSeedState(nextSeedState);
    const requestId = reqIdRef.current + 1;
    reqIdRef.current = requestId;
    pendingEncodingsRef.current = 0;
    doneReceivedRef.current = false;

    const activeSteps = isMiniT2i ? MINIT2I_STEPS : DL2_SCHEDULER.steps;
    const batch: ActiveBatchState = {
      id: `batch-${Date.now()}-${requestId}`,
      requestId,
      baseSeed,
      steps: activeSteps,
      model,
      engine: runEngine,
      total: variations,
      prompt: trimmed,
      currentVariationIndex: 0
    };
    activeBatchRef.current = batch;
    setActiveBatch(batch);
    setViewMode(variations > 1 ? "grid" : "focus");
    setInferenceError(null);
    setFallbackNotice(null);
    setRunning(true);
    setProgressPct(null);
    setStatusMessage(
      variations > 1
        ? `Starting ${variations} variations...`
        : GENERATE_COPY.progress.preparingModel
    );

    ensureWorker().postMessage({
      type: "generate",
      requestId,
      prompt: trimmed,
      seed: baseSeed,
      steps: activeSteps,
      engine: runEngine,
      model,
      variations
    });
  };

  const handleGenerate = () => {
    startGeneration();
  };

  const recoveryHandlers = createGenerateRecoveryHandlers({
    getModel: () => model,
    isBusy: () => running,
    isMounted: () => mountedRef.current,
    setEngine: nextEngine => onEngineChange?.(nextEngine),
    clearError: () => setInferenceError(null),
    postClearSessions: () => ensureWorker().postMessage({ type: "clearSessions" }),
    startGeneration,
    clearCache: async targetModel => {
      await clearGenerateModelCache(targetModel);
      await refreshBundleCache(resolveGenerateBundleKey(targetModel));
      onModelCacheUpdatedRef.current?.();
    }
  });

  const handlePromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (shouldTriggerPromptSubmit(e, running)) {
      e.preventDefault();
      handleGenerate();
    }
  };

  const handleCancel = () => {
    if (!running) return;
    workerRef.current?.postMessage({ type: "cancel", requestId: reqIdRef.current });
    reqIdRef.current += 1;
    pendingEncodingsRef.current = 0;
    doneReceivedRef.current = false;
    setRunning(false);
    setStatusMessage(null);
    setProgressPct(null);
    const completedInBatch = activeBatch
      ? getBatchHistoryItems(history, activeBatch.id)
      : [];
    if (completedInBatch.length <= 1) {
      setViewMode("focus");
    }
  };

  const handleRandomSeed = () => {
    userEditedPromptOrSeedRef.current = true;
    setSeedState(rollRandomSeed());
  };

  const handleSeedInputChange = (rawValue: string) => {
    userEditedPromptOrSeedRef.current = true;
    setSeedState(updateSeedInput(rawValue));
  };

  const handleToggleStyle = (suffix: string) => {
    userEditedPromptOrSeedRef.current = true;
    setPrompt(prev => toggleStyleInPrompt(prev, suffix));
  };

  const handleReusePromptAndSeed = () => {
    if (!selectedItem || running) return;
    userEditedPromptOrSeedRef.current = true;
    const next = applyReuseHistoryItem(
      {
        prompt,
        seedState,
        model
      },
      selectedItem
    );
    setPrompt(next.prompt);
    setSeedState(next.seedState);
    setModel(next.model);
  };

  const handleImportPngFile = async (file: File | null | undefined) => {
    if (!file || running) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!mountedRef.current) return;
      const result = importPngParametersFromBytes(bytes, file.name || "image.png", model);
      if (result.kind === "imported") {
        if (result.prompt !== undefined || result.seed !== undefined) {
          userEditedPromptOrSeedRef.current = true;
        }
        if (result.prompt !== undefined) {
          setPrompt(result.prompt);
        }
        if (result.seed !== undefined) {
          setSeedState({
            seedInput: String(result.seed),
            mode: "locked"
          });
        }
        if (result.model !== undefined) {
          setModel(result.model);
        }
        setInferenceError(null);
      }
      setImportBanner(result.banner);
    } catch {
      if (!mountedRef.current) return;
      setImportBanner({
        tone: "error",
        fileName: file.name || "image.png",
        message: "could not be read. Current settings were kept unchanged."
      });
    }
  };

  const handleOpenPngPicker = () => {
    if (running) return;
    pngInputRef.current?.click();
  };

  const handlePngFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || running) return;
    void handleImportPngFile(file);
  };

  const handleStageDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (running) return;
    dragDepthRef.current += 1;
    setDragOver(true);
  };

  const handleStageDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = running ? "none" : "copy";
    }
    if (!running && !dragOver) {
      setDragOver(true);
    }
  };

  const handleStageDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setDragOver(false);
    }
  };

  const handleStageDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setDragOver(false);
    if (running) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      void handleImportPngFile(file);
    }
  };

  const handleSelectHistoryItem = (item: GenerateHistoryItem) => {
    clearCopyFeedback();
    setConfirmingClearHistory(false);
    setSelectedId(item.id);
    if (!running) {
      setPrompt(item.prompt);
      setSeedState(prev => ({
        ...prev,
        seedInput: String(
          Number.isFinite(item.seed) && item.seed >= 0 ? Math.floor(item.seed) : 0
        )
      }));
    }
    const nextViewMode = resolveViewModeOnHistorySelect({
      currentViewMode: effectiveViewMode,
      activeBatchId,
      selectedItem: item,
      history
    });
    if (nextViewMode !== viewMode) {
      setViewMode(nextViewMode);
    }
  };

  const handleRemoveHistoryItem = (id: string) => {
    clearCopyFeedback();
    setConfirmingClearHistory(false);
    const { nextHistory, removed, nextSelectedId } = removeGenerateHistoryItem(
      history,
      id,
      selectedId
    );
    if (!removed) return;
    revokeUrl(removed.objectUrl);
    setHistory(nextHistory);
    setSelectedId(nextSelectedId);
    void deleteGenerateHistoryItem(id);
  };

  const handleClearHistory = () => {
    if (running) return;
    clearCopyFeedback();
    setConfirmingClearHistory(false);
    for (const item of history) {
      revokeUrl(item.objectUrl);
    }
    setHistory([]);
    setSelectedId(null);
    setActiveBatch(null);
    activeBatchRef.current = null;
    setViewMode("focus");
    setStorageNotice(null);
    void clearGenerateHistory();
  };

  const handleUnloadModel = () => {
    if (running || !modelLoaded) return;
    workerRef.current?.postMessage({ type: "clearSessions" });
    setModelLoaded(false);
  };

  const handleDownload = () => {
    if (!selectedItem) return;
    const isItemDl2 = selectedItem.modelUsed === "dreamlite2";
    const url = URL.createObjectURL(selectedItem.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${isItemDl2 ? "dreamlite2" : "minit2i"}-${selectedItem.seed}.png`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleHandoff = (targetTab: GenerateHandoffTab) => {
    if (!selectedItem) return;
    const prefix = selectedItem.modelUsed === "dreamlite2" ? "dreamlite2" : "minit2i";
    const file = new File([selectedItem.blob], `${prefix}-${selectedItem.seed}.png`, {
      type: "image/png"
    });
    onHandoffToWorkspace(file, targetTab);
  };

  const handleCopyImage = async () => {
    if (!selectedItem || copyState === "copying") return;
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    setCopyError(null);
    setCopyState("copying");
    try {
      await writeCanvasToClipboard({
        toBlob: cb => cb(selectedItem.blob)
      });
      setCopyState("copied");
      copyResetTimerRef.current = window.setTimeout(() => {
        copyResetTimerRef.current = null;
        setCopyState("idle");
      }, COPY_CONFIRM_MS);
    } catch (err) {
      setCopyState("idle");
      setCopyError(
        getClipboardErrorMessage(
          err,
          "Could not copy image to clipboard. Use Download PNG to save a file."
        )
      );
    }
  };

  const gridSlotCount = isMultiVariationRun && activeBatch ? activeBatch.total : batchItems.length;
  const gridExpectedSeeds =
    isMultiVariationRun && activeBatch
      ? computeVariationSeeds(activeBatch.baseSeed, activeBatch.total)
      : [];
  const headerInfo = useMemo(
    () =>
      selectCanvasHeaderInfo({
        selectedItem,
        running,
        activeBatch,
        inspectorModel: model
      }),
    [selectedItem, running, activeBatch, model]
  );
  const gridLabel = getGridModeLabel(gridSlotCount);
  const focusReturnTooltip = getFocusReturnTooltip(gridSlotCount);
  const focusProgressMode = getFocusProgressMode(running, Boolean(selectedItem));
  const fallbackBaseSeed = parseSeedDraft(seedState.seedInput) ?? 0;

  const hasPreviewContent = Boolean(selectedItem) || running || history.length > 0;
  const runtimeStatusText = useMemo(
    () => formatGenerateRuntimeStatus(effectiveEngine),
    [effectiveEngine]
  );

  const batchSummaryText = useMemo(() => {
    if (!selectedItem) {
      return isMiniT2i
        ? GENERATE_COPY.firstRunDownloadDefault
        : GENERATE_COPY.firstRunDownloadBackup;
    }
    const baseStats = `Active: Seed ${selectedItem.seed} · ${(selectedItem.elapsedMs / 1000).toFixed(1)}s`;
    const warmSuffix = modelLoaded ? " · Model warm in memory" : "";
    if (batchItems.length > 1) {
      return `${batchItems.length} variations · ${baseStats}${warmSuffix}`;
    }
    return `${baseStats}${warmSuffix}`;
  }, [selectedItem, batchItems.length, isMiniT2i, modelLoaded]);

  const technicalRunStats = useMemo(() => {
    if (!selectedItem) return null;
    const baseStats =
      selectedItem.modelUsed === "dreamlite2"
        ? `Seed ${selectedItem.seed} · DiT: ${(selectedItem.ditMs / 1000).toFixed(1)}s (${selectedItem.engineUsed.toUpperCase()}) · Decode: ${(selectedItem.decodeMs / 1000).toFixed(1)}s (${selectedItem.vaeEngineUsed.toUpperCase()}) · Qwen3.5-0.8B · ${selectedItem.matchedTokens} tokens`
        : `Seed ${selectedItem.seed} · Total: ${(selectedItem.elapsedMs / 1000).toFixed(2)}s (${selectedItem.engineUsed.toUpperCase()}) · FLAN-T5-Large · ${selectedItem.matchedTokens} tokens`;
    if (batchItems.length > 1) {
      return `${batchItems.length} variations · ${baseStats}`;
    }
    return baseStats;
  }, [selectedItem, batchItems.length]);

  const clampedProgressPct = progressPct === null ? null : clampProgressValue(progressPct);

  return (
    <div
      className={`studio-body generate-studio-body${hasPreviewContent ? " generate-studio-body--active" : " generate-studio-body--idle"}`}
    >
      <div className="studio-main">
        <div className="canvas-frame">
          <div className="canvas-head">
            <span>{headerInfo.title}</span>
            <div className="head-right">
              <span>{headerInfo.metaText}</span>
              {selectedItem && (
                <div className="zoom-pill gen-zoom-pill" role="group" aria-label="Preview zoom">
                  <button
                    type="button"
                    className="zoom-btn"
                    onClick={() => adjustGenZoom(-0.25)}
                    disabled={genZoom <= 0.5}
                    aria-label="Zoom out"
                    title="Zoom out"
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="zoom-readout"
                    onClick={resetGenZoom}
                    aria-label={`Reset zoom (${Math.round(genZoom * 100)}%)`}
                    title="Reset zoom to fit (100%)"
                  >
                    {Math.round(genZoom * 100)}%
                  </button>
                  <button
                    type="button"
                    className="zoom-btn"
                    onClick={() => adjustGenZoom(0.25)}
                    disabled={genZoom >= 4}
                    aria-label="Zoom in"
                    title="Zoom in"
                  >
                    +
                  </button>
                </div>
              )}
              {canShowGrid && (
                <div
                  className="generate-view-toggle"
                  role="group"
                  aria-label="Canvas view mode"
                >
                  <button
                    type="button"
                    className={`generate-view-btn${effectiveViewMode === "grid" ? " active" : ""}`}
                    aria-pressed={effectiveViewMode === "grid"}
                    onClick={() => setViewMode("grid")}
                  >
                    {gridLabel}
                  </button>
                  <button
                    type="button"
                    className={`generate-view-btn${effectiveViewMode === "focus" ? " active" : ""}`}
                    aria-pressed={effectiveViewMode === "focus"}
                    onClick={() => setViewMode("focus")}
                  >
                    Focus
                  </button>
                </div>
              )}
              <button
                type="button"
                className="generate-import-btn"
                disabled={running}
                onClick={handleOpenPngPicker}
                title="Import generation parameters from a PNG file"
              >
                <svg
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                  <path d="M12 12V3" />
                  <path d="m8 7 4-4 4 4" />
                </svg>
                <span>Import PNG</span>
              </button>
              <HiddenFileInput
                ref={pngInputRef}
                accept=".png,image/png"
                disabled={running}
                onChange={handlePngFileInputChange}
                data-testid="generate-png-input"
              />
              {modelLoaded && (
                <button
                  type="button"
                  className="generate-unload-btn"
                  disabled={running}
                  onClick={handleUnloadModel}
                  title={GENERATE_COPY.unloadModelTitle}
                >
                  Unload Model
                </button>
              )}
            </div>
          </div>

          <div
            className={`canvas-stage generate-stage${dragOver && !running ? " drag-over" : ""}`}
            data-testid="generate-stage"
            onDragEnter={handleStageDragEnter}
            onDragOver={handleStageDragOver}
            onDragLeave={handleStageDragLeave}
            onDrop={handleStageDrop}
          >
            {importBanner && (
              <div
                className={`generate-import-banner${
                  importBanner.tone === "error"
                    ? " is-error"
                    : importBanner.tone === "notice"
                      ? " is-notice"
                      : ""
                }`}
                role={importBanner.tone === "error" ? "alert" : "status"}
                aria-live="polite"
                data-testid="generate-import-banner"
              >
                <span className="generate-import-banner-text">
                  {importBanner.tone === "success" ? (
                    <>
                      Imported parameters from{" "}
                      <span className="generate-import-filename">{importBanner.fileName}</span>
                      {" · "}
                      {importBanner.summary}
                      {importBanner.skipped ? ` · Skipped: ${importBanner.skipped}` : ""}
                    </>
                  ) : (
                    <>
                      <span className="generate-import-filename">{importBanner.fileName}</span>{" "}
                      {importBanner.message}
                    </>
                  )}
                </span>
                <button
                  type="button"
                  className="generate-import-dismiss"
                  aria-label="Dismiss notification"
                  onClick={() => setImportBanner(null)}
                >
                  ×
                </button>
              </div>
            )}

            <div className="generate-stage-body">
            {effectiveViewMode === "grid" && canShowGrid ? (
              <div
                className={`generate-grid${gridSlotCount === 2 ? " generate-grid--two" : ""}`}
                data-testid="generate-variation-grid"
              >
                {Array.from({ length: gridSlotCount }, (_, slotIdx) => {
                  const completedItem = isMultiVariationRun
                    ? batchItems.find(item => item.variationIndex === slotIdx) ?? null
                    : batchItems[slotIdx] ?? null;

                  if (completedItem) {
                    const isSelected = selectedItem?.id === completedItem.id;
                    return (
                      <button
                        key={completedItem.id}
                        type="button"
                        className={`generate-tile${isSelected ? " active" : ""}`}
                        onClick={() => {
                          clearCopyFeedback();
                          setSelectedId(completedItem.id);
                          setViewMode("focus");
                        }}
                        title={`Inspect Seed ${completedItem.seed} full size`}
                      >
                        <img
                          src={completedItem.objectUrl}
                          alt={`${completedItem.prompt}, Seed ${completedItem.seed}`}
                          className="generate-tile-img"
                        />
                        <span className="generate-tile-badge">
                          Seed {completedItem.seed}
                        </span>
                      </button>
                    );
                  }

                  const expectedSeed = gridExpectedSeeds[slotIdx] ?? fallbackBaseSeed + slotIdx;
                  const isCurrentSlot =
                    isMultiVariationRun &&
                    activeBatch !== null &&
                    activeBatch.currentVariationIndex === slotIdx;

                  return (
                    <div
                      key={`pending-${slotIdx}`}
                      className={`generate-tile generate-tile-pending${isCurrentSlot ? " active" : ""}`}
                    >
                      <div className="generate-tile-pending-body">
                        <div
                          className="generate-tile-pending-title"
                          role={isCurrentSlot ? "status" : undefined}
                          aria-live={isCurrentSlot ? "polite" : undefined}
                        >
                          {isCurrentSlot
                            ? (statusMessage ?? `Variation ${slotIdx + 1} of ${gridSlotCount}...`)
                            : `Queued · Variation ${slotIdx + 1}`}
                        </div>
                        {isCurrentSlot && clampedProgressPct !== null && (
                          <div
                            className="generate-progress-bar"
                            role="progressbar"
                            aria-label={`Generation progress for variation ${slotIdx + 1} of ${gridSlotCount}`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={clampedProgressPct}
                          >
                            <div
                              className="generate-progress-fill"
                              style={{ width: `${clampedProgressPct}%` }}
                            />
                          </div>
                        )}
                      </div>
                      <span className="generate-tile-badge">Seed {expectedSeed}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="generate-focus-frame">
                {selectedItem ? (
                  canShowGrid ? (
                    <button
                      type="button"
                      className="generate-focus-toggle-btn"
                      onClick={() => setViewMode("grid")}
                      title={focusReturnTooltip}
                    >
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                        style={genZoom !== 1 ? { transform: `scale(${genZoom})`, transformOrigin: "center center" } : undefined}
                      />
                      <span className="generate-tile-badge">Seed {selectedItem.seed}</span>
                    </button>
                  ) : (
                    <>
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                        style={genZoom !== 1 ? { transform: `scale(${genZoom})`, transformOrigin: "center center" } : undefined}
                      />
                      <span className="generate-tile-badge">Seed {selectedItem.seed}</span>
                    </>
                  )
                ) : (
                  !running && (
                    <div className="generate-empty-state">
                      <div className="generate-empty-icon" aria-hidden="true">
                        <svg
                          width="18"
                          height="18"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                          <circle cx="8.5" cy="8.5" r="1.5" />
                          <polyline points="21 15 16 10 5 21" />
                        </svg>
                      </div>
                      <div className="generate-empty-copy">
                        <div className="generate-empty-title">
                          {GENERATE_COPY.emptyStateTitle}
                        </div>
                        <div>
                          {isMiniT2i
                            ? GENERATE_COPY.emptyStateDescriptionDefault
                            : GENERATE_COPY.emptyStateDescriptionBackup}
                        </div>
                      </div>
                      <div className="generate-empty-drop-hint">
                        <p className="generate-empty-drop-text">
                          Drop a generated PNG anywhere on the canvas to restore prompt, seed, steps, and model
                        </p>
                        <button
                          type="button"
                          className="generate-choose-png-btn"
                          disabled={running}
                          onClick={handleOpenPngPicker}
                        >
                          Choose PNG
                        </button>
                      </div>
                    </div>
                  )
                )}

                {focusProgressMode === "banner" && (
                  <div className="generate-progress-banner">
                    <div
                      className="generate-progress-text"
                      role="status"
                      aria-live="polite"
                    >
                      {statusMessage ?? "Generating..."}
                    </div>
                    {clampedProgressPct !== null && (
                      <div
                        className="generate-progress-bar"
                        role="progressbar"
                        aria-label="Image generation progress"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={clampedProgressPct}
                      >
                        <div
                          className="generate-progress-fill"
                          style={{ width: `${clampedProgressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}

                {focusProgressMode === "overlay" && (
                  <div className="generate-progress-overlay">
                    <div
                      className="generate-progress-text"
                      role="status"
                      aria-live="polite"
                    >
                      {statusMessage ?? "Generating..."}
                    </div>
                    {clampedProgressPct !== null && (
                      <div
                        className="generate-progress-bar"
                        role="progressbar"
                        aria-label="Image generation progress"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={clampedProgressPct}
                      >
                        <div
                          className="generate-progress-fill"
                          style={{ width: `${clampedProgressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {selectedItem && !running && (
              <GenerateHandoffDock
                onHandoff={handleHandoff}
                onCopy={() => {
                  void handleCopyImage();
                }}
                onDownload={() => {
                  handleDownload();
                }}
                copyState={copyState}
                copyError={copyError}
              />
            )}
            </div>

            {dragOver && !running && (
              <div
                className="generate-drop-overlay"
                aria-hidden="true"
                data-testid="generate-drop-overlay"
              >
                <div className="generate-drop-overlay-card">
                  <svg
                    width="20"
                    height="20"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                    <path d="M12 12V3" />
                    <path d="m8 7 4-4 4 4" />
                  </svg>
                  <strong>Drop PNG to restore generation parameters</strong>
                  <span>Reads Automatic1111 parameters locally in your browser</span>
                </div>
              </div>
            )}
          </div>

          {history.length > 0 && (
            <div
              className="generate-history-strip"
              aria-label="Session history"
              data-testid="generate-history-strip"
            >
              <div className="generate-history-head">
                <span className="generate-history-title">
                  SESSION HISTORY ({history.length})
                  {historySavedLocally ? " · SAVED LOCALLY" : ""}
                </span>
                <div className="generate-history-actions">
                  <button
                    type="button"
                    className="generate-history-reuse"
                    disabled={running || !selectedItem}
                    onClick={handleReusePromptAndSeed}
                  >
                    Reuse Prompt &amp; Seed
                  </button>
                  {confirmingClearHistory ? (
                    <div
                      className="generate-history-confirm"
                      role="group"
                      aria-label="Confirm clear history"
                    >
                      <button
                        type="button"
                        className="generate-history-clear-confirm"
                        disabled={running}
                        onClick={handleClearHistory}
                      >
                        Clear all ({history.length})
                      </button>
                      <button
                        type="button"
                        className="generate-history-clear"
                        onClick={() => setConfirmingClearHistory(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="generate-history-clear"
                      disabled={running}
                      onClick={() => setConfirmingClearHistory(true)}
                    >
                      Clear History
                    </button>
                  )}
                </div>
              </div>
              {storageNotice && (
                <div className="generate-oov-warning" role="status">
                  {storageNotice}
                </div>
              )}
              <div className="generate-history-list" role="list">
                {history.map(item => {
                  const isSelected = selectedItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`generate-history-item${isSelected ? " active" : ""}`}
                      role="listitem"
                    >
                      <button
                        type="button"
                        className={`generate-history-thumb${isSelected ? " active" : ""}`}
                        aria-pressed={isSelected}
                        aria-label={`Select Seed ${item.seed}`}
                        title={`Seed ${item.seed} — ${item.prompt}`}
                        onClick={() => handleSelectHistoryItem(item)}
                      >
                        <img
                          src={item.objectUrl}
                          alt={`Seed ${item.seed}`}
                          className="generate-history-thumb-img"
                        />
                      </button>
                      <button
                        type="button"
                        className="generate-history-remove"
                        aria-label={`Remove Seed ${item.seed} from history`}
                        title={`Remove Seed ${item.seed}`}
                        onClick={() => handleRemoveHistoryItem(item.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="canvas-foot">
            <span className="generate-foot-summary">
              <span>{runtimeStatusText}</span>
              <span className="generate-foot-divider" aria-hidden="true">|</span>
              <span>{batchSummaryText}</span>
            </span>
            {selectedItem && selectedItem.unmatchedWords.length > 0 && (
              <span
                className="generate-oov-warning"
                role="status"
                aria-live="polite"
              >
                {GENERATE_COPY.unrecognizedWordsPrefix}{" "}
                {selectedItem.unmatchedWords.slice(0, 6).join(", ")}
              </span>
            )}
          </div>
        </div>
      </div>

      <aside className="inspector" aria-label="Generator settings">
        <div className="insp-scroll">
          <div className="insp-section gen-prompt-section">
            <div className="gen-prompt-header">
              <div className="insp-title">PROMPT</div>
              <span
                className={`gen-token-counter${tokenEstimate.truncated ? " gen-token-counter--warn" : ""}`}
                aria-live="polite"
              >
                {tokenEstimate.count} / {tokenEstimate.maxTokens} tokens
              </span>
            </div>
            <textarea
              aria-label="Generation prompt"
              className="gen-prompt-textarea"
              value={prompt}
              onChange={e => {
                userEditedPromptOrSeedRef.current = true;
                setPrompt(e.target.value);
                if (promptError) setPromptError(null);
              }}
              onKeyDown={handlePromptKeyDown}
              rows={2}
              placeholder="Describe the image to generate..."
              disabled={running}
            />
            {promptError && (
              <div className="gen-prompt-warning" role="alert">
                {promptError}
              </div>
            )}
            {tokenEstimate.truncated && (
              <div className="gen-prompt-warning" role="status">
                Prompt exceeds {tokenEstimate.maxTokens} tokens; trailing tokens will be truncated.
              </div>
            )}
            <div className="tool-pills tool-pills-2">
              {GENERATE_PROMPT_PRESETS.map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  className="subtle small-btn gen-preset-btn"
                  disabled={running}
                  onClick={() => {
                    userEditedPromptOrSeedRef.current = true;
                    setPrompt(preset.prompt);
                  }}
                  title={preset.prompt}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="gen-styles-group">
              <div className="gen-styles-label">STYLES</div>
              <div className="gen-style-chips" role="group" aria-label="Prompt styles">
                {GENERATE_STYLE_PRESETS.map(style => {
                  const active = hasStyleInPrompt(prompt, style.suffix);
                  return (
                    <button
                      key={style.id}
                      type="button"
                      className={`gen-style-chip${active ? " active" : ""}`}
                      aria-pressed={active}
                      disabled={running}
                      onClick={() => handleToggleStyle(style.suffix)}
                    >
                      {style.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="insp-section gen-settings-section">
            <div className="insp-title">GENERATION SETTINGS</div>
            <label className="slider-field">
              <span>Model</span>
              <select
                className="gen-engine-select"
                aria-label="Generation model"
                value={model}
                onChange={e => {
                  const next = e.target.value as GenerateModelId;
                  setModel(next);
                  onModelChange?.(next);
                }}
                disabled={running}
              >
                <option value="minit2i">{GENERATE_COPY.modelDefaultOption}</option>
                <option value="dreamlite2">{GENERATE_COPY.modelBackupOption}</option>
              </select>
            </label>
            <div className="slider-field">
              <span>Variations</span>
              <div
                className="generate-variations-group"
                role="group"
                aria-label="Variations count"
              >
                {VARIATION_COUNTS.map(count => (
                  <button
                    key={count}
                    type="button"
                    className={`generate-variations-btn${variations === count ? " active" : ""}`}
                    aria-pressed={variations === count}
                    disabled={running}
                    onClick={() => setVariations(count)}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>
            <div className="slider-field">
              <label htmlFor="generate-seed-input">Seed</label>
              <div className="gen-seed-row">
                <input
                  id="generate-seed-input"
                  type="number"
                  min={0}
                  value={seedState.seedInput}
                  onChange={e => handleSeedInputChange(e.target.value)}
                  disabled={running}
                  className="gen-seed-input"
                />
                <button
                  type="button"
                  className={`subtle small-btn gen-seed-lock-btn${seedLocked ? " active" : ""}`}
                  aria-pressed={seedLocked}
                  disabled={running}
                  onClick={() => setSeedState(prev => toggleSeedMode(prev))}
                  title={
                    seedLocked
                      ? "Seed locked — click to auto-randomize each run"
                      : "Auto-randomizes each run — click to lock seed"
                  }
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    {seedLocked ? (
                      <>
                        <rect x="5" y="11" width="14" height="10" rx="2" />
                        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                      </>
                    ) : (
                      <>
                        <rect x="5" y="11" width="14" height="10" rx="2" />
                        <path d="M8 11V7a4 4 0 0 1 7.87-1" />
                      </>
                    )}
                  </svg>
                  <span>{seedLocked ? "Locked" : "Auto"}</span>
                </button>
                <button
                  type="button"
                  className="subtle small-btn"
                  disabled={running}
                  onClick={handleRandomSeed}
                >
                  Random
                </button>
              </div>
              <div className="gen-seed-hint">
                {seedLocked
                  ? "Seed locked. Reuses this seed each run."
                  : "Auto-randomizes each run. Lock to reuse seed."}
              </div>
            </div>
            <div className="generate-tech-section">
              <button
                type="button"
                className="models-tech-toggle"
                aria-expanded={showTechnicalDetails}
                onClick={() => setShowTechnicalDetails(v => !v)}
              >
                <svg
                  className={`models-tech-chevron ${showTechnicalDetails ? "open" : ""}`}
                  width="12"
                  height="12"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
                <span>{RUNTIME_COPY.technicalDetailsToggle}</span>
              </button>
              {showTechnicalDetails && (
                <div className="models-tech-panel generate-tech-panel">
                  <div className="generate-tech-note">
                    {isMiniT2i
                      ? "Fixed 4-step MeanFlow · FLAN-T5-Large · guidance 12 · MIT license."
                      : "Fixed 4-step CFG-free · GPTQ Q4 Qwen3.5-0.8B + 0.39B DiT · Non-commercial (CC BY-NC 4.0) · English only."}
                  </div>
                  <div className="models-tech-row">
                    <span>Repository</span>
                    <code>{isMiniT2i ? MINIT2I_HF_REPO : DL2_HF_REPO}</code>
                  </div>
                  <div className="models-tech-row">
                    <span>Engine key</span>
                    <code>{effectiveEngine}</code>
                  </div>
                  <div className="generate-tech-group" data-testid="generate-model-bundle">
                    {(() => {
                      const bundleCatalog = MODEL_CATALOG[activeBundleKey];
                      const matchedStatus =
                        bundleStatus && bundleStatus.key === activeBundleKey ? bundleStatus : null;
                      const bundleAssets = matchedStatus
                        ? matchedStatus.assets
                        : bundleCatalog.assets.map(asset => ({
                            localFile: asset.localFile,
                            url: asset.url,
                            label: asset.label,
                            maxBytes: asset.maxBytes,
                            cached: false,
                            sizeBytes: null
                          }));
                      const isBundleDownloading = bundleDownload?.key === activeBundleKey;
                      const bundleDownloadPct =
                        isBundleDownloading && bundleDownload.total > 0
                          ? Math.min(100, Math.round((bundleDownload.loaded / bundleDownload.total) * 100))
                          : null;
                      const isFullyCached = matchedStatus?.status === "cached";
                      const isPartiallyCached = matchedStatus?.status === "partial";
                      const cachedBytes = matchedStatus?.sizeBytes ?? 0;
                      const totalBundleBytes = bundleCatalog.maxBytes;

                      return (
                        <>
                          <div className="generate-bundle-head">
                            <div className="generate-tech-label">MODEL BUNDLE</div>
                            <span className="generate-bundle-count">
                              {bundleAssets.length} {bundleAssets.length === 1 ? "file" : "files"}
                            </span>
                          </div>
                          <ul className="generate-bundle-files">
                            {bundleAssets.map(asset => (
                              <li className="generate-bundle-file" key={asset.localFile}>
                                <span className="generate-bundle-file-left">
                                  <span
                                    className={`generate-bundle-dot ${asset.cached ? "cached" : "uncached"}`}
                                    title={asset.cached ? "Cached" : "Not cached"}
                                    aria-label={asset.cached ? "Cached" : "Not cached"}
                                  />
                                  <span className="generate-bundle-file-name" title={asset.label}>
                                    {asset.localFile}
                                  </span>
                                </span>
                                <span className="generate-bundle-file-size">
                                  {formatCacheSize(asset.sizeBytes ?? asset.maxBytes)}
                                </span>
                              </li>
                            ))}
                          </ul>
                          {isBundleDownloading ? (
                            <div className="generate-bundle-progress">
                              <div className="generate-bundle-footer">
                                <span className="generate-bundle-status downloading">
                                  {bundleDownloadPct !== null
                                    ? `Downloading… ${bundleDownloadPct}%`
                                    : bundleDownload.statusText}
                                </span>
                                {onCancelDownload && (
                                  <button
                                    type="button"
                                    className="subtle small-btn"
                                    onClick={onCancelDownload}
                                  >
                                    Cancel
                                  </button>
                                )}
                              </div>
                              <div
                                className="models-row-progress-track"
                                role="progressbar"
                                aria-label={`Downloading ${bundleCatalog.displayName}`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={bundleDownloadPct ?? undefined}
                              >
                                <div
                                  className={`models-row-progress-fill ${
                                    bundleDownloadPct === null ? "indeterminate" : ""
                                  }`}
                                  style={
                                    bundleDownloadPct !== null
                                      ? { width: `${bundleDownloadPct}%` }
                                      : undefined
                                  }
                                />
                              </div>
                            </div>
                          ) : (
                            <div className="generate-bundle-footer">
                              <span
                                className={`generate-bundle-status ${
                                  isFullyCached ? "cached" : isPartiallyCached ? "partial" : "uncached"
                                }`}
                              >
                                {!cacheSupported
                                  ? `Cache Storage unavailable · ${formatCacheSize(totalBundleBytes)}`
                                  : bundleChecking && !matchedStatus
                                  ? `Checking local cache…`
                                  : isFullyCached
                                  ? `Cached locally · ${formatCacheSize(
                                      matchedStatus?.sizeBytes ?? totalBundleBytes
                                    )}`
                                  : isPartiallyCached
                                  ? `Partially cached · ${formatCacheSize(cachedBytes)} / ${formatCacheSize(
                                      totalBundleBytes
                                    )}`
                                  : `Not cached locally · 0 B / ${formatCacheSize(totalBundleBytes)}`}
                              </span>
                              {cacheSupported && !isFullyCached && (
                                <button
                                  type="button"
                                  className="subtle small-btn generate-bundle-download-btn"
                                  onClick={() => void handleDownloadBundle()}
                                  disabled={
                                    !onDownloadModel ||
                                    running ||
                                    externalBusy ||
                                    (bundleChecking && !matchedStatus)
                                  }
                                >
                                  {isPartiallyCached ? "Resume bundle" : "Download bundle"}
                                </button>
                              )}
                            </div>
                          )}
                          {bundleDownloadError && (
                            <div className="generate-error-text" role="alert">
                              {bundleDownloadError}
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  {technicalRunStats && (
                    <div className="generate-tech-group">
                      <div className="generate-tech-label">RUN TIMINGS</div>
                      <div className="generate-tech-note">{technicalRunStats}</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {fallbackNotice && (
            <div className="generate-fallback-notice" role="status" aria-live="polite">
              <span>{fallbackNotice}</span>
              <button
                type="button"
                className="generate-fallback-dismiss"
                onClick={() => setFallbackNotice(null)}
                aria-label="Dismiss fallback notice"
                title="Dismiss"
              >
                ×
              </button>
            </div>
          )}

          <div
            role="alert"
            className={inferenceError ? "generate-error-banner-wrap" : "sr-only"}
          >
            {inferenceError && (
              <InferenceErrorBanner
                error={inferenceError}
                busy={running}
                onRetry={recoveryHandlers.onRetry}
                onSwitchToWasmAndRetry={recoveryHandlers.onSwitchToWasmAndRetry}
                onLowerRoiAndRetry={() => {}}
                onClearCacheAndRetry={() => {
                  void recoveryHandlers.onClearCacheAndRetry();
                }}
                onDismiss={recoveryHandlers.onDismiss}
              />
            )}
          </div>
        </div>

        <InspectorActions>
          {running ? (
            <button type="button" className="subtle" onClick={handleCancel}>
              Cancel Generation
            </button>
          ) : (
            <button type="button" className="primary gen-primary-btn" onClick={handleGenerate}>
              <span className="gen-primary-spacer" aria-hidden="true" />
              <span className="gen-primary-label">✦ Generate 512×512</span>
              <span className="gen-shortcut-badge">{submitShortcutLabel}</span>
            </button>
          )}
        </InspectorActions>
      </aside>
    </div>
  );
}

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent
} from "react";
import type { WorkspaceTab } from "../types/document";
import type { InferenceEngine } from "../types/inference";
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
  collectSavedPromptTags,
  createCustomStyle,
  createSavedPrompt,
  deleteCustomStyle,
  deleteSavedPrompt,
  derivePromptTitle,
  exportGeneratePresetsBundle,
  filterSavedPrompts,
  findMatchingSavedPrompt,
  importGeneratePresetsBundle,
  loadGenerateLibrary,
  parseTagsInput,
  saveGenerateLibrary,
  toggleSavedPromptStar,
  updateCustomStyle,
  updateSavedPrompt,
  type CustomStylePreset,
  type GeneratePresetLibrary,
  type SavedPromptPreset
} from "../utils/generatePresets";
import { formatCacheSize } from "../utils/modelCache";
import {
  DEFAULT_GENERATE_MODEL,
  MINIT2I_ASSETS,
  MINIT2I_HF_REPO,
  MINIT2I_PROMPT_LENGTH,
  MINIT2I_STEPS,
  MINIT2I_TOTAL_BYTES,
  type GenerateModelId
} from "../utils/minit2iConfig";
import {
  NITRO_ASSETS,
  NITRO_HF_REPO,
  NITRO_PROMPT_PRESETS,
  NITRO_RESOLUTION,
  NITRO_SCHEDULER,
  NITRO_SEQ_LEN,
  NITRO_STEP_OPTIONS,
  NITRO_STYLE_PRESETS,
  NITRO_TOTAL_BYTES,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/nitroConfig";
import { estimatePromptTokens } from "../utils/nitroLut";
import { formatPrimaryShortcut } from "../utils/platform";
import { embedPngParametersBlob } from "../utils/pngMetadata";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";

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
  defaultEngine: InferenceEngine;
  onHandoffToWorkspace: (file: File, targetTab: GenerateHandoffTab) => void;
  initialHistory?: GenerateHistoryItem[];
  initialVariations?: VariationCount;
  initialLibrary?: GeneratePresetLibrary;
}

interface ActiveBatchState {
  id: string;
  requestId: number;
  baseSeed: number;
  steps: number;
  model: GenerateModelId;
  total: VariationCount;
  prompt: string;
  currentVariationIndex: number;
}

export const NITRO_SEED_MAX = 1_000_000;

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

export function shouldTriggerPromptSubmit(
  event: { key: string; ctrlKey: boolean; metaKey: boolean },
  running: boolean
): boolean {
  return !running && event.key === "Enter" && (event.ctrlKey || event.metaKey);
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
  defaultEngine,
  onHandoffToWorkspace,
  initialHistory = [],
  initialVariations = 1,
  initialLibrary
}: GenerateWorkspaceProps) {
  const initialSelected = initialHistory[0] ?? null;
  const initialBatchItems = initialSelected
    ? getBatchHistoryItems(initialHistory, initialSelected.batchId)
    : [];

  const [prompt, setPrompt] = useState<string>(
    initialSelected?.prompt ?? NITRO_PROMPT_PRESETS[0].prompt
  );
  const [model, setModel] = useState<GenerateModelId>(DEFAULT_GENERATE_MODEL);
  const [steps, setSteps] = useState<number>(NITRO_SCHEDULER.steps);
  const [seed, setSeed] = useState<number>(() => initialSelected?.seed ?? generateRandomSeed());
  const [seedLocked, setSeedLocked] = useState<boolean>(false);
  const [variations, setVariations] = useState<VariationCount>(
    sanitizeVariationCount(initialVariations)
  );
  const [engine, setEngine] = useState<InferenceEngine>(defaultEngine);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<GenerateHistoryItem[]>(initialHistory);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelected?.id ?? null);
  const [viewMode, setViewMode] = useState<"grid" | "focus">(
    initialBatchItems.length > 1 ? "grid" : "focus"
  );
  const [activeBatch, setActiveBatch] = useState<ActiveBatchState | null>(null);
  const [preRunOovWords, setPreRunOovWords] = useState<string[]>([]);
  const [copyState, setCopyState] = useState<CopyFeedbackState>("idle");
  const [copyError, setCopyError] = useState<string | null>(null);

  const [library, setLibrary] = useState<GeneratePresetLibrary>(
    () => initialLibrary ?? loadGenerateLibrary()
  );
  const [presetTab, setPresetTab] = useState<"saved" | "examples">(() =>
    library.prompts.length > 0 ? "saved" : "examples"
  );
  const [libraryQuery, setLibraryQuery] = useState<string>("");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [libraryNotice, setLibraryNotice] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);

  const [promptFormOpen, setPromptFormOpen] = useState<boolean>(false);
  const [editingPromptId, setEditingPromptId] = useState<string | null>(null);
  const [promptFormTitle, setPromptFormTitle] = useState<string>("");
  const [promptFormText, setPromptFormText] = useState<string>("");
  const [promptFormTags, setPromptFormTags] = useState<string>("");
  const [promptFormIncludeSeed, setPromptFormIncludeSeed] = useState<boolean>(false);
  const [promptFormSeed, setPromptFormSeed] = useState<number | undefined>(undefined);

  const [styleFormOpen, setStyleFormOpen] = useState<boolean>(false);
  const [editingStyleId, setEditingStyleId] = useState<string | null>(null);
  const [styleFormLabel, setStyleFormLabel] = useState<string>("");
  const [styleFormSuffix, setStyleFormSuffix] = useState<string>("");

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const validateReqIdRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const pendingEncodingsRef = useRef<number>(0);
  const doneReceivedRef = useRef<boolean>(false);
  const activeBatchRef = useRef<ActiveBatchState | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);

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
  const maxPromptTokens = isMiniT2i ? MINIT2I_PROMPT_LENGTH : NITRO_SEQ_LEN;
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
      const worker = new Worker(new URL("../worker/nitroWorker.ts", import.meta.url), {
        type: "module"
      });
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "promptValidation") {
          if (msg.requestId !== validateReqIdRef.current) return;
          if (msg.available && Array.isArray(msg.unmatchedWords)) {
            setPreRunOovWords(msg.unmatchedWords);
          } else {
            setPreRunOovWords([]);
          }
          return;
        }

        if (msg.requestId !== reqIdRef.current) return;

        if (msg.type === "progress") {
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

        if (msg.type === "error") {
          pendingEncodingsRef.current = 0;
          doneReceivedRef.current = false;
          setRunning(false);
          setStatusMessage(null);
          setProgressPct(null);
          setErrorMsg(msg.message || "Generation failed.");
          return;
        }

        if (msg.type === "done") {
          doneReceivedRef.current = true;
          finishIfIdle();
          return;
        }

        if (msg.type === "result") {
          const {
            requestId,
            modelUsed = "nitro-e",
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
          const stepsSnapshot = batchSnapshot?.steps ?? NITRO_SCHEDULER.steps;
          const recordedSeed =
            typeof resultSeed === "number" && Number.isFinite(resultSeed)
              ? Math.floor(resultSeed)
              : (batchSnapshot?.baseSeed ?? 42) + variationIndex;

          pendingEncodingsRef.current += 1;
          void rgbaToPngBlob(rgba, width, height).then(blob => {
            pendingEncodingsRef.current = Math.max(0, pendingEncodingsRef.current - 1);
            if (!mountedRef.current || requestId !== reqIdRef.current) {
              return;
            }
            if (!blob) {
              setErrorMsg("Failed to encode generated image.");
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
              modelUsed: modelUsed === "minit2i" ? "minit2i" : "nitro-e",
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
        setErrorMsg(err.message || "Nitro-E worker error.");
      };
      workerRef.current = worker;
    }
    return workerRef.current;
  };

  useEffect(() => {
    if (running || typeof Worker === "undefined") return;
    const trimmed = prompt.trim();
    if (!trimmed || isMiniT2i) {
      setPreRunOovWords([]);
      return;
    }
    const timer = window.setTimeout(() => {
      const requestId = validateReqIdRef.current + 1;
      validateReqIdRef.current = requestId;
      ensureWorker().postMessage({
        type: "validatePrompt",
        requestId,
        prompt: trimmed,
        model
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [prompt, running, model, isMiniT2i]);

  const handleGenerate = () => {
    if (running) return;
    const trimmed = prompt.trim();
    if (!trimmed) {
      setErrorMsg("Enter a prompt first.");
      return;
    }
    clearCopyFeedback();
    const baseSeed = resolveRunSeed(seed, seedLocked);
    if (!seedLocked) {
      setSeed(baseSeed);
    }
    const requestId = reqIdRef.current + 1;
    reqIdRef.current = requestId;
    pendingEncodingsRef.current = 0;
    doneReceivedRef.current = false;

    const activeSteps = isMiniT2i ? MINIT2I_STEPS : steps;
    const batch: ActiveBatchState = {
      id: `batch-${Date.now()}-${requestId}`,
      requestId,
      baseSeed,
      steps: activeSteps,
      model,
      total: variations,
      prompt: trimmed,
      currentVariationIndex: 0
    };
    activeBatchRef.current = batch;
    setActiveBatch(batch);
    setViewMode(variations > 1 ? "grid" : "focus");
    setErrorMsg(null);
    setRunning(true);
    setProgressPct(null);
    setStatusMessage(
      variations > 1
        ? `Starting ${variations} variations (Seeds ${baseSeed}–${baseSeed + variations - 1})...`
        : isMiniT2i
          ? "Starting MiniT2I-B-16-MF generator..."
          : "Starting Nitro-E generator..."
    );

    ensureWorker().postMessage({
      type: "generate",
      requestId,
      prompt: trimmed,
      seed: baseSeed,
      steps: activeSteps,
      engine,
      model,
      variations
    });
  };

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
    setSeed(generateRandomSeed());
  };

  const handleSeedInputChange = (rawValue: string) => {
    const parsed = Number(rawValue);
    setSeed(Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0);
    setSeedLocked(true);
  };

  const handleToggleStyle = (suffix: string) => {
    setPrompt(prev => toggleStyleInPrompt(prev, suffix));
  };

  const persistLibrary = (next: GeneratePresetLibrary, successNotice?: string) => {
    setLibrary(next);
    const saved = saveGenerateLibrary(next);
    if (!saved) {
      setLibraryNotice({
        kind: "error",
        text: "Could not save library to browser storage (quota or storage restricted)."
      });
    } else if (successNotice) {
      setLibraryNotice({ kind: "info", text: successNotice });
    } else {
      setLibraryNotice(null);
    }
  };

  const availableTags = useMemo(
    () => collectSavedPromptTags(library.prompts),
    [library.prompts]
  );

  const effectiveActiveTag =
    activeTag && availableTags.includes(activeTag) ? activeTag : null;

  const filteredSavedPrompts = useMemo(
    () => filterSavedPrompts(library.prompts, libraryQuery, effectiveActiveTag),
    [library.prompts, libraryQuery, effectiveActiveTag]
  );

  const handleOpenSavePromptForm = () => {
    if (promptFormOpen && editingPromptId === null) {
      setPromptFormOpen(false);
      return;
    }
    setEditingPromptId(null);
    setPromptFormTitle(derivePromptTitle(prompt));
    setPromptFormText(prompt);
    setPromptFormTags("");
    setPromptFormIncludeSeed(seedLocked);
    setPromptFormSeed(seed);
    setPromptFormOpen(true);
    setLibraryNotice(null);
  };

  const handleOpenEditPromptForm = (item: SavedPromptPreset) => {
    setEditingPromptId(item.id);
    setPromptFormTitle(item.title);
    setPromptFormText(item.prompt);
    setPromptFormTags(item.tags.map(t => `#${t}`).join(", "));
    setPromptFormIncludeSeed(item.seed !== undefined && Boolean(item.seedLocked));
    setPromptFormSeed(item.seed ?? seed);
    setPromptFormOpen(true);
    setLibraryNotice(null);
  };

  const handleClosePromptForm = () => {
    setPromptFormOpen(false);
    setEditingPromptId(null);
  };

  const handleSubmitPromptForm = (e: FormEvent) => {
    e.preventDefault();
    const trimmedPrompt = promptFormText.trim();
    if (!trimmedPrompt) {
      setLibraryNotice({ kind: "error", text: "Prompt text cannot be empty." });
      return;
    }
    const tags = parseTagsInput(promptFormTags);
    const seedValue = promptFormIncludeSeed ? (promptFormSeed ?? seed) : undefined;

    if (editingPromptId) {
      const nextPrompts = updateSavedPrompt(library.prompts, editingPromptId, {
        title: promptFormTitle,
        prompt: trimmedPrompt,
        tags,
        seed: seedValue,
        seedLocked: promptFormIncludeSeed
      });
      persistLibrary({ ...library, prompts: nextPrompts }, "Updated saved prompt.");
      handleClosePromptForm();
      return;
    }

    const created = createSavedPrompt({
      title: promptFormTitle,
      prompt: trimmedPrompt,
      tags,
      seed: seedValue,
      seedLocked: promptFormIncludeSeed
    });
    persistLibrary(
      { ...library, prompts: [created, ...library.prompts] },
      `Saved "${created.title}" to library.`
    );
    setPresetTab("saved");
    handleClosePromptForm();
  };

  const handleApplySavedPrompt = (item: SavedPromptPreset) => {
    setPrompt(item.prompt);
    if (item.seed !== undefined && item.seedLocked) {
      setSeed(item.seed);
      setSeedLocked(true);
    }
  };

  const handleToggleSavedPromptStar = (id: string) => {
    const nextPrompts = toggleSavedPromptStar(library.prompts, id);
    persistLibrary({ ...library, prompts: nextPrompts });
  };

  const handleDeleteSavedPrompt = (id: string) => {
    const nextPrompts = deleteSavedPrompt(library.prompts, id);
    if (editingPromptId === id) {
      handleClosePromptForm();
    }
    persistLibrary({ ...library, prompts: nextPrompts });
  };

  const handlePromoteHistoryItem = (item: GenerateHistoryItem) => {
    const existing = findMatchingSavedPrompt(library.prompts, item.prompt, item.seed);
    if (existing) {
      if (!existing.starred) {
        const nextPrompts = updateSavedPrompt(library.prompts, existing.id, { starred: true });
        persistLibrary({ ...library, prompts: nextPrompts }, `Starred Seed ${item.seed} in library.`);
      } else {
        setLibraryNotice({ kind: "info", text: `Seed ${item.seed} is already saved in library.` });
      }
      setPresetTab("saved");
      return;
    }

    const created = createSavedPrompt({
      title: derivePromptTitle(item.prompt),
      prompt: item.prompt,
      seed: item.seed,
      seedLocked: true,
      starred: true
    });
    persistLibrary(
      { ...library, prompts: [created, ...library.prompts] },
      `Saved Seed ${item.seed} to library.`
    );
    setPresetTab("saved");
  };

  const handleOpenAddStyleForm = () => {
    if (styleFormOpen && editingStyleId === null) {
      setStyleFormOpen(false);
      return;
    }
    setEditingStyleId(null);
    setStyleFormLabel("");
    setStyleFormSuffix("");
    setStyleFormOpen(true);
    setLibraryNotice(null);
  };

  const handleOpenEditStyleForm = (style: CustomStylePreset) => {
    setEditingStyleId(style.id);
    setStyleFormLabel(style.label);
    setStyleFormSuffix(style.suffix);
    setStyleFormOpen(true);
    setLibraryNotice(null);
  };

  const handleCloseStyleForm = () => {
    setStyleFormOpen(false);
    setEditingStyleId(null);
    setStyleFormLabel("");
    setStyleFormSuffix("");
  };

  const handleSubmitStyleForm = (e: FormEvent) => {
    e.preventDefault();
    const cleanLabel = styleFormLabel.trim();
    const cleanSuffix = styleFormSuffix.trim();
    if (!cleanLabel || !cleanSuffix) {
      setLibraryNotice({
        kind: "error",
        text: "Custom style requires both a label and a prompt suffix."
      });
      return;
    }

    if (editingStyleId) {
      const nextStyles = updateCustomStyle(library.styles, editingStyleId, {
        label: cleanLabel,
        suffix: cleanSuffix
      });
      persistLibrary({ ...library, styles: nextStyles }, `Updated style "${cleanLabel}".`);
      handleCloseStyleForm();
      return;
    }

    const created = createCustomStyle(cleanLabel, cleanSuffix);
    persistLibrary(
      { ...library, styles: [...library.styles, created] },
      `Added custom style "${created.label}".`
    );
    handleCloseStyleForm();
  };

  const handleDeleteCustomStyle = (id: string) => {
    const nextStyles = deleteCustomStyle(library.styles, id);
    if (editingStyleId === id) {
      handleCloseStyleForm();
    }
    persistLibrary({ ...library, styles: nextStyles });
  };

  const handleExportLibrary = () => {
    if (library.prompts.length === 0 && library.styles.length === 0) {
      setLibraryNotice({
        kind: "info",
        text: "Nothing to export yet. Save a prompt or custom style first."
      });
      return;
    }
    const bundle = exportGeneratePresetsBundle(library);
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "kroma-prompt-library.json";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setLibraryNotice({
      kind: "info",
      text: `Exported ${library.prompts.length} prompt(s) and ${library.styles.length} style(s).`
    });
  };

  const handleImportLibraryFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const result = importGeneratePresetsBundle(text, library);
      const summaryParts: string[] = [];
      if (result.importedPromptCount > 0) {
        summaryParts.push(`${result.importedPromptCount} prompt(s)`);
      }
      if (result.importedStyleCount > 0) {
        summaryParts.push(`${result.importedStyleCount} style(s)`);
      }
      persistLibrary(result.library, `Imported ${summaryParts.join(" and ")}.`);
      if (result.importedPromptCount > 0) {
        setPresetTab("saved");
      }
    } catch (err) {
      setLibraryNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Could not import prompt library JSON."
      });
    }
  };

  const handleReusePromptAndSeed = () => {
    if (!selectedItem || running) return;
    setPrompt(selectedItem.prompt);
    setSeed(selectedItem.seed);
    setSeedLocked(true);
    if (typeof selectedItem.steps === "number") {
      setSteps(selectedItem.steps);
    }
  };

  const handleSelectHistoryItem = (item: GenerateHistoryItem) => {
    clearCopyFeedback();
    setSelectedId(item.id);
    if (effectiveViewMode === "grid" && item.batchId !== activeBatchId) {
      setViewMode("focus");
    }
  };

  const handleRemoveHistoryItem = (id: string) => {
    clearCopyFeedback();
    const { nextHistory, removed, nextSelectedId } = removeGenerateHistoryItem(
      history,
      id,
      selectedId
    );
    if (!removed) return;
    revokeUrl(removed.objectUrl);
    setHistory(nextHistory);
    setSelectedId(nextSelectedId);
  };

  const handleDownload = async () => {
    if (!selectedItem) return;
    const isItemMiniT2i = selectedItem.modelUsed === "minit2i";
    const exportBlob = await embedPngParametersBlob(selectedItem.blob, {
      prompt: selectedItem.prompt,
      steps: selectedItem.steps ?? (isItemMiniT2i ? MINIT2I_STEPS : NITRO_SCHEDULER.steps),
      seed: selectedItem.seed,
      width: selectedItem.width,
      height: selectedItem.height,
      model: isItemMiniT2i ? MINIT2I_HF_REPO : NITRO_HF_REPO
    });
    const url = URL.createObjectURL(exportBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${isItemMiniT2i ? "minit2i" : "nitro-e"}-${selectedItem.seed}.png`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleHandoff = (targetTab: GenerateHandoffTab) => {
    if (!selectedItem) return;
    const prefix = selectedItem.modelUsed === "minit2i" ? "minit2i" : "nitro-e";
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

  const batchSummaryText = useMemo(() => {
    if (!selectedItem) {
      return isMiniT2i
        ? `First run downloads ${formatCacheSize(MINIT2I_TOTAL_BYTES)} from ${MINIT2I_HF_REPO} (SHA-256 verified)`
        : `First run downloads ${formatCacheSize(NITRO_TOTAL_BYTES)} from ${NITRO_HF_REPO} (SHA-256 verified)`;
    }
    const baseStats =
      selectedItem.modelUsed === "minit2i"
        ? `Active: Seed ${selectedItem.seed} · Total: ${(selectedItem.elapsedMs / 1000).toFixed(2)}s (${selectedItem.engineUsed.toUpperCase()}) · FLAN-T5-Large · ${selectedItem.matchedTokens} tokens`
        : `Active: Seed ${selectedItem.seed} · DiT: ${(selectedItem.ditMs / 1000).toFixed(1)}s (${selectedItem.engineUsed.toUpperCase()}) · Decode: ${(selectedItem.decodeMs / 1000).toFixed(1)}s (${selectedItem.vaeEngineUsed.toUpperCase()}) · ${selectedItem.matchedTokens} LUT tokens (${selectedItem.matchedWholeWords} whole-word)`;
    if (batchItems.length > 1) {
      return `${batchItems.length} variations · ${baseStats}`;
    }
    return baseStats;
  }, [selectedItem, batchItems.length, isMiniT2i]);

  return (
    <div className="studio-body" role="main" aria-label="Text-to-Image Generator">
      <div className="studio-main">
        <div className="canvas-frame">
          <div className="canvas-head">
            <span>{isMiniT2i ? "GENERATE · MINIT2I 512PX" : "GENERATE · NITRO-E 512PX"}</span>
            <div className="head-right">
              <span>
                {NITRO_RESOLUTION} × {NITRO_RESOLUTION} ·{" "}
                {isMiniT2i ? `${MINIT2I_STEPS} steps MeanFlow` : `${steps} steps`} · On-device
              </span>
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
                    {gridSlotCount === 2 ? "1×2 Grid" : "2×2 Grid"}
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
            </div>
          </div>

          <div className="canvas-stage generate-stage">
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

                  const expectedSeed = gridExpectedSeeds[slotIdx] ?? seed + slotIdx;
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
                        <div className="generate-tile-pending-title">
                          {isCurrentSlot
                            ? (statusMessage ?? `Variation ${slotIdx + 1} of ${gridSlotCount}...`)
                            : `Queued · Variation ${slotIdx + 1}`}
                        </div>
                        {isCurrentSlot && progressPct !== null && (
                          <div className="generate-progress-bar">
                            <div
                              className="generate-progress-fill"
                              style={{ width: `${progressPct}%` }}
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
                      title="Click to return to 2x2 Grid"
                    >
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                      />
                      <span className="generate-tile-badge">Seed {selectedItem.seed}</span>
                    </button>
                  ) : (
                    <>
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                      />
                      <span className="generate-tile-badge">Seed {selectedItem.seed}</span>
                    </>
                  )
                ) : (
                  !running && (
                    <div className="generate-empty-state">
                      <div className="generate-empty-title">
                        {isMiniT2i
                          ? "On-device MiniT2I Generator"
                          : "On-device Nitro-E Generator"}
                      </div>
                      <div>
                        {isMiniT2i
                          ? "Generates 512×512 images locally in a single 4-step MeanFlow graph with a real FLAN-T5-Large text encoder (~314 MB, MIT, no VAE)."
                          : "Generates 512×512 images locally using a 4-step DiT (Q4) and compact 10.5 MB BoPTW lookup table instead of the 2.4 GB text encoder."}
                      </div>
                    </div>
                  )
                )}

                {running && (
                  <div className="generate-progress-overlay">
                    <div className="generate-progress-text">
                      {statusMessage ?? "Generating..."}
                    </div>
                    {progressPct !== null && (
                      <div className="generate-progress-bar">
                        <div
                          className="generate-progress-fill"
                          style={{ width: `${progressPct}%` }}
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
                  void handleDownload();
                }}
                copyState={copyState}
                copyError={copyError}
              />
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
                </span>
                <div className="generate-history-actions">
                  <button
                    type="button"
                    className={`generate-history-save${
                      selectedItem &&
                      findMatchingSavedPrompt(library.prompts, selectedItem.prompt, selectedItem.seed)
                        ? " is-saved"
                        : ""
                    }`}
                    disabled={running || !selectedItem}
                    onClick={() => {
                      if (selectedItem) {
                        handlePromoteHistoryItem(selectedItem);
                      }
                    }}
                  >
                    {selectedItem &&
                    findMatchingSavedPrompt(library.prompts, selectedItem.prompt, selectedItem.seed)
                      ? "Saved in Library"
                      : "Save to Library"}
                  </button>
                  <button
                    type="button"
                    className="generate-history-reuse"
                    disabled={running || !selectedItem}
                    onClick={handleReusePromptAndSeed}
                  >
                    Reuse Prompt &amp; Seed
                  </button>
                </div>
              </div>
              <div className="generate-history-list" role="list">
                {history.map(item => {
                  const isSelected = selectedItem?.id === item.id;
                  const isSaved = Boolean(
                    findMatchingSavedPrompt(library.prompts, item.prompt, item.seed)
                  );
                  return (
                    <div
                      key={item.id}
                      className={`generate-history-item${isSelected ? " active" : ""}${isSaved ? " is-saved" : ""}`}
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
                        className={`generate-history-star${isSaved ? " active" : ""}`}
                        aria-pressed={isSaved}
                        aria-label={
                          isSaved
                            ? `Seed ${item.seed} saved to library`
                            : `Save Seed ${item.seed} to library`
                        }
                        title={
                          isSaved
                            ? `Saved in library (Seed ${item.seed})`
                            : `Save Seed ${item.seed} prompt to library`
                        }
                        onClick={() => handlePromoteHistoryItem(item)}
                      >
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 20 20"
                          fill={isSaved ? "currentColor" : "none"}
                          stroke="currentColor"
                          strokeWidth="1.8"
                          aria-hidden="true"
                        >
                          <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                        </svg>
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
            <span>{batchSummaryText}</span>
            {selectedItem && selectedItem.unmatchedWords.length > 0 && (
              <span className="generate-oov-warning">
                Skipped OOV: {selectedItem.unmatchedWords.slice(0, 6).join(", ")}
              </span>
            )}
          </div>
        </div>
      </div>

      <aside className="inspector" aria-label="Generator settings">
        <div className="insp-scroll">
          <div className="insp-section">
            <div className="gen-prompt-header">
              <div className="insp-title">PROMPT</div>
              <div className="gen-prompt-header-right">
                <span
                  className={`gen-token-counter${tokenEstimate.truncated ? " gen-token-counter--warn" : ""}`}
                  aria-live="polite"
                >
                  {tokenEstimate.count} / {tokenEstimate.maxTokens} tokens
                </span>
                <button
                  type="button"
                  className="gen-save-prompt-btn"
                  disabled={running}
                  aria-expanded={promptFormOpen && editingPromptId === null}
                  onClick={handleOpenSavePromptForm}
                >
                  Save Prompt
                </button>
              </div>
            </div>
            <textarea
              aria-label="Generation prompt"
              className="gen-prompt-textarea"
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={handlePromptKeyDown}
              rows={3}
              placeholder="Describe the image to generate..."
              disabled={running}
            />
            {promptFormOpen && (
              <form className="gen-inline-form" onSubmit={handleSubmitPromptForm}>
                <div className="gen-inline-form-title">
                  {editingPromptId ? "Edit Saved Prompt" : "Save Prompt to Library"}
                </div>
                <input
                  type="text"
                  className="gen-inline-input"
                  aria-label="Prompt title"
                  placeholder="Title (e.g. Misty Greenhouse)"
                  value={promptFormTitle}
                  onChange={e => setPromptFormTitle(e.target.value)}
                  maxLength={64}
                />
                {editingPromptId && (
                  <textarea
                    className="gen-inline-textarea"
                    aria-label="Saved prompt text"
                    rows={2}
                    value={promptFormText}
                    onChange={e => setPromptFormText(e.target.value)}
                  />
                )}
                <input
                  type="text"
                  className="gen-inline-input"
                  aria-label="Prompt tags"
                  placeholder="Tags (e.g. #nature, portrait)"
                  value={promptFormTags}
                  onChange={e => setPromptFormTags(e.target.value)}
                />
                <label className="gen-inline-checkbox">
                  <input
                    type="checkbox"
                    checked={promptFormIncludeSeed}
                    onChange={e => setPromptFormIncludeSeed(e.target.checked)}
                  />
                  <span>Lock seed ({promptFormSeed ?? seed}) with this prompt</span>
                </label>
                <div className="gen-inline-actions">
                  <button type="submit" className="primary small-btn">
                    {editingPromptId ? "Update" : "Save"}
                  </button>
                  <button
                    type="button"
                    className="subtle small-btn"
                    onClick={handleClosePromptForm}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
            {tokenEstimate.truncated && (
              <div className="gen-prompt-warning" role="status">
                Prompt exceeds {tokenEstimate.maxTokens} tokens; trailing tokens will be truncated.
              </div>
            )}
            {!isMiniT2i && preRunOovWords.length > 0 && (
              <div className="gen-prompt-warning" role="status">
                Skipped OOV: {preRunOovWords.slice(0, 6).join(", ")}
              </div>
            )}

            <div className="gen-library-panel" data-testid="gen-prompt-library">
              <div className="gen-library-bar">
                <div className="gen-library-tabs" role="tablist" aria-label="Prompt library views">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={presetTab === "saved"}
                    className={`gen-library-tab${presetTab === "saved" ? " active" : ""}`}
                    onClick={() => setPresetTab("saved")}
                  >
                    Saved ({library.prompts.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={presetTab === "examples"}
                    className={`gen-library-tab${presetTab === "examples" ? " active" : ""}`}
                    onClick={() => setPresetTab("examples")}
                  >
                    Examples
                  </button>
                </div>
                <div className="gen-library-io">
                  <button
                    type="button"
                    className="gen-library-io-btn"
                    disabled={running}
                    onClick={() => importInputRef.current?.click()}
                  >
                    Import
                  </button>
                  <button
                    type="button"
                    className="gen-library-io-btn"
                    disabled={running}
                    onClick={handleExportLibrary}
                  >
                    Export
                  </button>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept="application/json,.json"
                    className="sr-only"
                    aria-label="Import prompt library JSON"
                    onChange={e => {
                      void handleImportLibraryFile(e);
                    }}
                  />
                </div>
              </div>

              {libraryNotice && (
                <div
                  className={`gen-library-notice${libraryNotice.kind === "error" ? " is-error" : ""}`}
                  role={libraryNotice.kind === "error" ? "alert" : "status"}
                >
                  <span>{libraryNotice.text}</span>
                  <button
                    type="button"
                    className="gen-library-notice-close"
                    aria-label="Dismiss notice"
                    onClick={() => setLibraryNotice(null)}
                  >
                    ×
                  </button>
                </div>
              )}

              {presetTab === "saved" ? (
                <div className="gen-saved-section">
                  <div className="gen-library-search-wrap">
                    <svg
                      className="gen-library-search-icon"
                      width="13"
                      height="13"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <circle cx="11" cy="11" r="7.5" />
                      <path d="M21 21l-4.35-4.35" />
                    </svg>
                    <input
                      type="search"
                      className="gen-library-search"
                      aria-label="Search saved prompts or tags"
                      placeholder="Search prompts or #tags..."
                      value={libraryQuery}
                      onChange={e => setLibraryQuery(e.target.value)}
                    />
                  </div>
                  {availableTags.length > 0 && (
                    <div
                      className="gen-library-tags"
                      role="group"
                      aria-label="Filter prompts by tag"
                    >
                      <button
                        type="button"
                        className={`gen-tag-pill${effectiveActiveTag === null ? " active" : ""}`}
                        aria-pressed={effectiveActiveTag === null}
                        onClick={() => setActiveTag(null)}
                      >
                        All
                      </button>
                      {availableTags.map(tag => (
                        <button
                          key={tag}
                          type="button"
                          className={`gen-tag-pill${effectiveActiveTag === tag ? " active" : ""}`}
                          aria-pressed={effectiveActiveTag === tag}
                          onClick={() => setActiveTag(prev => (prev === tag ? null : tag))}
                        >
                          #{tag}
                        </button>
                      ))}
                    </div>
                  )}
                  {filteredSavedPrompts.length > 0 ? (
                    <div className="gen-saved-list" role="list" aria-label="Saved prompts">
                      {filteredSavedPrompts.map(item => (
                        <div key={item.id} className="gen-saved-item" role="listitem">
                          <button
                            type="button"
                            className="gen-saved-item-main"
                            disabled={running}
                            onClick={() => handleApplySavedPrompt(item)}
                            title={item.prompt}
                          >
                            <div className="gen-saved-item-top">
                              <span className="gen-saved-item-title">{item.title}</span>
                              {item.tags.slice(0, 2).map(tag => (
                                <span key={tag} className="gen-saved-tag">
                                  #{tag}
                                </span>
                              ))}
                              {item.seed !== undefined && item.seedLocked && (
                                <span className="gen-saved-seed">#{item.seed}</span>
                              )}
                            </div>
                            <span className="gen-saved-item-preview">{item.prompt}</span>
                          </button>
                          <div className="gen-saved-item-actions">
                            <button
                              type="button"
                              className={`gen-saved-action-btn${item.starred ? " is-starred" : ""}`}
                              aria-pressed={item.starred}
                              aria-label={
                                item.starred
                                  ? `Unstar ${item.title}`
                                  : `Star ${item.title}`
                              }
                              title={item.starred ? "Starred" : "Star"}
                              onClick={() => handleToggleSavedPromptStar(item.id)}
                            >
                              <svg
                                width="13"
                                height="13"
                                viewBox="0 0 20 20"
                                fill={item.starred ? "currentColor" : "none"}
                                stroke="currentColor"
                                strokeWidth="1.7"
                                aria-hidden="true"
                              >
                                <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="gen-saved-action-btn"
                              aria-label={`Edit ${item.title}`}
                              title="Edit"
                              onClick={() => handleOpenEditPromptForm(item)}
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
                                <path d="M15.232 5.232l3.536 3.536M9 13l6.586-6.586a2 2 0 112.828 2.828L11.828 15.828a2 2 0 01-1.414.586H8v-2.414a2 2 0 01.586-1.414z" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              className="gen-saved-action-btn is-danger"
                              aria-label={`Delete ${item.title}`}
                              title="Delete"
                              onClick={() => handleDeleteSavedPrompt(item.id)}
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
                                <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3m-7 0h8" />
                              </svg>
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="gen-library-empty">
                      {library.prompts.length === 0
                        ? "No saved prompts yet. Click Save Prompt or star a session result."
                        : "No saved prompts match your filter."}
                    </div>
                  )}
                </div>
              ) : (
                <div className="tool-pills tool-pills-2">
                  {NITRO_PROMPT_PRESETS.map(preset => (
                    <button
                      key={preset.id}
                      type="button"
                      className="subtle small-btn gen-preset-btn"
                      disabled={running}
                      onClick={() => setPrompt(preset.prompt)}
                      title={preset.prompt}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="gen-styles-group">
              <div className="gen-styles-label">STYLES</div>
              <div className="gen-style-chips" role="group" aria-label="Prompt styles">
                {NITRO_STYLE_PRESETS.map(style => {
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
                {library.styles.map(style => {
                  const active = hasStyleInPrompt(prompt, style.suffix);
                  return (
                    <div
                      key={style.id}
                      className={`gen-style-chip-custom${active ? " active" : ""}`}
                    >
                      <button
                        type="button"
                        className="gen-style-chip-custom-toggle"
                        aria-pressed={active}
                        disabled={running}
                        title={`Toggle "${style.suffix}"`}
                        onClick={() => handleToggleStyle(style.suffix)}
                      >
                        {style.label}
                      </button>
                      <button
                        type="button"
                        className="gen-style-chip-custom-edit"
                        disabled={running}
                        aria-label={`Edit style ${style.label}`}
                        title={`Edit ${style.label}`}
                        onClick={() => handleOpenEditStyleForm(style)}
                      >
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M15.232 5.232l3.536 3.536M9 13l6.586-6.586a2 2 0 112.828 2.828L11.828 15.828a2 2 0 01-1.414.586H8v-2.414a2 2 0 01.586-1.414z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="gen-style-chip-custom-remove"
                        disabled={running}
                        aria-label={`Delete style ${style.label}`}
                        title={`Delete ${style.label}`}
                        onClick={() => handleDeleteCustomStyle(style.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="gen-style-add-btn"
                  disabled={running}
                  aria-expanded={styleFormOpen && editingStyleId === null}
                  onClick={handleOpenAddStyleForm}
                >
                  + Custom Style
                </button>
              </div>
              {styleFormOpen && (
                <form className="gen-inline-form" onSubmit={handleSubmitStyleForm}>
                  <div className="gen-inline-form-title">
                    {editingStyleId ? "Edit Custom Style" : "Add Custom Style"}
                  </div>
                  <input
                    type="text"
                    className="gen-inline-input"
                    aria-label="Style label"
                    placeholder="Label (e.g. 35mm Film)"
                    value={styleFormLabel}
                    onChange={e => setStyleFormLabel(e.target.value)}
                    maxLength={32}
                  />
                  <input
                    type="text"
                    className="gen-inline-input"
                    aria-label="Style suffix"
                    placeholder="Prompt suffix (e.g. 35mm film grain, analog)"
                    value={styleFormSuffix}
                    onChange={e => setStyleFormSuffix(e.target.value)}
                    maxLength={120}
                  />
                  <div className="gen-inline-actions">
                    <button type="submit" className="primary small-btn">
                      {editingStyleId ? "Update Style" : "Add Style"}
                    </button>
                    <button
                      type="button"
                      className="subtle small-btn"
                      onClick={handleCloseStyleForm}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>

          <div className="insp-section">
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
                  setPreRunOovWords([]);
                }}
                disabled={running}
              >
                <option value="minit2i">MiniT2I-B-16-MF (Default · ~314 MB)</option>
                <option value="nitro-e">Nitro-E 512px (Backup · ~605 MB)</option>
              </select>
            </label>
            <label className="slider-field">
              <span>Execution Engine</span>
              <select
                className="gen-engine-select"
                value={engine}
                onChange={e => setEngine(e.target.value as InferenceEngine)}
                disabled={running}
              >
                <option value="webgpu">
                  {isMiniT2i ? "WebGPU (recommended)" : "WebGPU (DiT + MP16 decoder)"}
                </option>
                <option value="wasm">WASM (CPU fallback)</option>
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
            {!isMiniT2i && (
              <div className="slider-field">
                <span>Sampling Steps ({steps})</span>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
                  {NITRO_STEP_OPTIONS.map(opt => (
                    <button
                      key={opt}
                      type="button"
                      className={steps === opt ? "primary small-btn" : "subtle small-btn"}
                      aria-pressed={steps === opt}
                      disabled={running}
                      onClick={() => setSteps(opt)}
                    >
                      {opt} steps
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="slider-field">
              <label htmlFor="nitro-seed-input">Seed</label>
              <div className="gen-seed-row">
                <input
                  id="nitro-seed-input"
                  type="number"
                  value={seed}
                  onChange={e => handleSeedInputChange(e.target.value)}
                  disabled={running}
                  className="gen-seed-input"
                />
                <button
                  type="button"
                  className={`subtle small-btn gen-seed-lock-btn${seedLocked ? " active" : ""}`}
                  aria-pressed={seedLocked}
                  disabled={running}
                  onClick={() => setSeedLocked(prev => !prev)}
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
            <div style={{ fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.4 }}>
              {isMiniT2i
                ? "Fixed 4-step MeanFlow · FLAN-T5-Large · guidance 12 · MIT license."
                : "Nitro-E is CFG-distilled (guidance_scale = 0), so negative prompts have no effect."}
            </div>
          </div>

          <div className="insp-section">
            <div className="insp-title">MODEL BUNDLE</div>
            <div className="generate-bundle-list">
              {isMiniT2i ? (
                <>
                  <div>• {MINIT2I_ASSETS.graph.label}</div>
                  <div>• {MINIT2I_ASSETS.weights.label}</div>
                  <div>• {MINIT2I_ASSETS.vocab.label}</div>
                  <div className="generate-bundle-cache">
                    Cached locally: {formatCacheSize(MINIT2I_TOTAL_BYTES)}
                  </div>
                </>
              ) : (
                <>
                  <div>• {NITRO_ASSETS.dit.label}</div>
                  <div>• {NITRO_ASSETS.vae.label}</div>
                  <div>• {NITRO_ASSETS.lutBin.label}</div>
                  <div>• {NITRO_ASSETS.tokenizer.label}</div>
                  <div className="generate-bundle-cache">
                    Cached locally: {formatCacheSize(NITRO_TOTAL_BYTES)}
                  </div>
                </>
              )}
            </div>
          </div>

          {errorMsg && (
            <div className="insp-section generate-error-card">
              <div className="generate-error-text">{errorMsg}</div>
            </div>
          )}
        </div>

        <div className="insp-actions">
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
        </div>
      </aside>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { WorkspaceTab } from "../types/document";
import type { InferenceEngine } from "../types/inference";
import { getClipboardErrorMessage, writeCanvasToClipboard } from "../utils/clipboard";
import {
  GENERATE_UPSCALE_FACTORS,
  MAX_GENERATE_HISTORY,
  VARIATION_COUNTS,
  appendGenerateHistory,
  computeVariationSeeds,
  formatGenerateDownloadFilename,
  formatResolutionBadge,
  getBatchHistoryItems,
  getItemUpscaleFactor,
  getSpanModelKeyForFactor,
  getTargetResolution,
  removeGenerateHistoryItem,
  sanitizeGenerateUpscaleFactor,
  sanitizeVariationCount,
  updateGenerateHistoryItem,
  type GenerateHistoryItem,
  type GenerateUpscaleFactor,
  type SpanModelKey,
  type SpanUpscaleFactor,
  type VariationCount
} from "../utils/generateHistory";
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
  DL2_ASSETS,
  DL2_HF_REPO,
  DL2_LICENSE,
  DL2_MAX_PROMPT_TOKENS,
  DL2_RESOLUTION,
  DL2_SCHEDULER,
  DL2_TOTAL_BYTES,
  GENERATE_PROMPT_PRESETS,
  GENERATE_STYLE_PRESETS,
  estimatePromptTokens,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/dreamlite2Config";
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
  { tab: "expand", label: "Outpaint", workspaceLabel: WORKSPACE_TAB_LABELS.expand },
  { tab: "cutout", label: "Cutout", workspaceLabel: WORKSPACE_TAB_LABELS.cutout },
  { tab: "edit", label: "Edit", workspaceLabel: WORKSPACE_TAB_LABELS.edit },
  { tab: "enhance", label: "Open in Enhance", workspaceLabel: WORKSPACE_TAB_LABELS.enhance },
  { tab: "restore", label: "Restore", workspaceLabel: WORKSPACE_TAB_LABELS.restore }
];

export type CopyFeedbackState = "idle" | "copying" | "copied";

export interface GenerateHandoffDockProps {
  onHandoff: (targetTab: GenerateHandoffTab) => void;
  onUpscale?: (factor: SpanUpscaleFactor) => void;
  currentUpscaleFactor?: GenerateUpscaleFactor;
  upscalingFactor?: SpanUpscaleFactor | null;
  busy?: boolean;
  onCopy: () => void;
  onDownload: () => void;
  copyState: CopyFeedbackState;
  copyError: string | null;
}

export function GenerateHandoffDock({
  onHandoff,
  onUpscale,
  currentUpscaleFactor = 1,
  upscalingFactor = null,
  busy = false,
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
        {([2, 4] as const).map(factor => {
          const isAtOrAbove = currentUpscaleFactor >= factor;
          const isActiveScale = currentUpscaleFactor === factor;
          const isUpscalingThis = upscalingFactor === factor;
          const targetPx = getTargetResolution(DL2_RESOLUTION, factor);
          const className = isActiveScale
            ? "generate-handoff-btn generate-handoff-btn--done"
            : factor === 2 && !isAtOrAbove
              ? "generate-handoff-btn generate-handoff-btn--accent"
              : "generate-handoff-btn";
          return (
            <button
              key={factor}
              type="button"
              className={className}
              aria-pressed={isActiveScale}
              disabled={busy || isAtOrAbove}
              onClick={() => onUpscale?.(factor)}
              title={
                isAtOrAbove
                  ? `Already upscaled to ${targetPx}×${targetPx} or higher`
                  : `Upscale in place to ${targetPx}×${targetPx} (${factor}× SPAN)`
              }
            >
              {isUpscalingThis
                ? `Upscaling ${factor}×…`
                : isActiveScale
                  ? `✓ Upscale ${factor}×`
                  : `Upscale ${factor}×`}
            </button>
          );
        })}
        <span className="generate-handoff-divider" aria-hidden="true" />
        {GENERATE_HANDOFF_ACTIONS.map(action => (
          <button
            key={action.tab}
            type="button"
            className={`generate-handoff-btn${action.accent ? " generate-handoff-btn--accent" : ""}`}
            disabled={busy}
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
          disabled={busy || copyState === "copying"}
        >
          {copyState === "copied" ? "Copied" : copyState === "copying" ? "Copying…" : "Copy"}
        </button>
        <button
          type="button"
          className="generate-handoff-btn"
          disabled={busy}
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
  initialOutputUpscale?: GenerateUpscaleFactor;
  initialRunning?: boolean;
  initialStatusMessage?: string | null;
  initialProgressPct?: number | null;
  initialErrorMsg?: string | null;
  initialActiveVariationIndex?: number;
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
  autoUpscaleFactor: GenerateUpscaleFactor;
}

interface SpanUpscaleResult {
  rgba: ArrayBuffer;
  width: number;
  height: number;
  elapsedMs: number;
}

class SpanUpscaleCancelledError extends Error {
  constructor(message = "Upscaling cancelled.") {
    super(message);
    this.name = "SpanUpscaleCancelledError";
  }
}

export const GENERATE_SEED_MAX = 1_000_000;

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

async function blobToRgba(
  blob: Blob
): Promise<{ rgba: Uint8ClampedArray; width: number; height: number } | null> {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0);
      const imgData = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      return { rgba: imgData.data, width: bitmap.width, height: bitmap.height };
    } finally {
      bitmap.close();
    }
  }
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const width = img.naturalWidth || img.width;
        const height = img.naturalHeight || img.height;
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, width, height);
        resolve({ rgba: imgData.data, width, height });
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    img.src = url;
  });
}

export function GenerateWorkspace({
  defaultEngine,
  onHandoffToWorkspace,
  initialHistory = [],
  initialVariations = 1,
  initialOutputUpscale = 1,
  initialRunning = false,
  initialStatusMessage = null,
  initialProgressPct = null,
  initialErrorMsg = null,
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
  const [seed, setSeed] = useState<number>(() => initialSelected?.seed ?? generateRandomSeed());
  const [seedLocked, setSeedLocked] = useState<boolean>(false);
  const [variations, setVariations] = useState<VariationCount>(sanitizedInitialVariations);
  const [outputUpscale, setOutputUpscale] = useState<GenerateUpscaleFactor>(
    sanitizeGenerateUpscaleFactor(initialOutputUpscale)
  );
  const [engine, setEngine] = useState<InferenceEngine>(defaultEngine);
  const [running, setRunning] = useState(initialRunning);
  const [upscalingFactor, setUpscalingFactor] = useState<SpanUpscaleFactor | null>(null);
  const [upscalingItemId, setUpscalingItemId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(initialStatusMessage);
  const [progressPct, setProgressPct] = useState<number | null>(initialProgressPct);
  const [errorMsg, setErrorMsg] = useState<string | null>(initialErrorMsg);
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
          total: sanitizedInitialVariations,
          prompt: initialSelected?.prompt ?? GENERATE_PROMPT_PRESETS[0].prompt,
          currentVariationIndex: initialActiveVariationIndex,
          autoUpscaleFactor: sanitizeGenerateUpscaleFactor(initialOutputUpscale)
        }
      : null
  );
  const [copyState, setCopyState] = useState<CopyFeedbackState>("idle");
  const [copyError, setCopyError] = useState<string | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const upscaleWorkerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const upscaleReqIdRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const pendingEncodingsRef = useRef<number>(0);
  const doneReceivedRef = useRef<boolean>(false);
  const activeBatchRef = useRef<ActiveBatchState | null>(null);
  const pendingAutoUpscaleRef = useRef<GenerateHistoryItem[]>([]);
  const pendingUpscaleRef = useRef<{
    requestId: number;
    resolve: (res: SpanUpscaleResult) => void;
    reject: (err: Error) => void;
    onProgress?: (message: string, pct: number | null) => void;
    startedAt: number;
  } | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);

  const isBusy = running || upscalingFactor !== null;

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
      if (pendingUpscaleRef.current) {
        const pending = pendingUpscaleRef.current;
        pendingUpscaleRef.current = null;
        pending.reject(new SpanUpscaleCancelledError("Workspace unmounted."));
      }
      workerRef.current?.terminate();
      workerRef.current = null;
      upscaleWorkerRef.current?.terminate();
      upscaleWorkerRef.current = null;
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

  const selectedUpscaleFactor: GenerateUpscaleFactor = selectedItem
    ? getItemUpscaleFactor(selectedItem, DL2_RESOLUTION)
    : 1;

  const activeBatchId =
    running && activeBatch ? activeBatch.id : (selectedItem?.batchId ?? null);

  const batchItems = useMemo(
    () => getBatchHistoryItems(history, activeBatchId),
    [history, activeBatchId]
  );

  const isMultiVariationRun = running && activeBatch !== null && activeBatch.total > 1;
  const canShowGrid = isMultiVariationRun || batchItems.length > 1;
  const effectiveViewMode: "grid" | "focus" = canShowGrid ? viewMode : "focus";

  const ensureUpscaleWorker = (): Worker => {
    if (!upscaleWorkerRef.current) {
      const worker = new Worker(new URL("../worker/inpaintWorker.ts", import.meta.url), {
        type: "module"
      });
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        const pending = pendingUpscaleRef.current;
        if (!pending || msg.requestId !== pending.requestId) return;

        if (msg.type === "status") {
          pending.onProgress?.(msg.message ?? "Preparing SPAN upscaler…", null);
          return;
        }
        if (msg.type === "progress") {
          const pct =
            typeof msg.loaded === "number" &&
            typeof msg.total === "number" &&
            msg.total > 0
              ? Math.min(99, Math.max(1, Math.round((msg.loaded / msg.total) * 100)))
              : null;
          pending.onProgress?.(
            msg.label ? `Downloading ${msg.label}…` : "Downloading SPAN model…",
            pct
          );
          return;
        }
        if (msg.type === "tileProgress") {
          const pct =
            typeof msg.current === "number" &&
            typeof msg.total === "number" &&
            msg.total > 0
              ? Math.min(99, Math.max(1, Math.round((msg.current / msg.total) * 100)))
              : null;
          pending.onProgress?.(msg.message ?? "Upscaling with SPAN…", pct);
          return;
        }
        if (msg.type === "result") {
          pendingUpscaleRef.current = null;
          pending.resolve({
            rgba: msg.rgba,
            width: msg.width,
            height: msg.height,
            elapsedMs: Math.max(1, Date.now() - pending.startedAt)
          });
          return;
        }
        if (msg.type === "cancelled") {
          pendingUpscaleRef.current = null;
          pending.reject(new SpanUpscaleCancelledError("Upscaling cancelled."));
          return;
        }
        if (msg.type === "error") {
          pendingUpscaleRef.current = null;
          pending.reject(new Error(msg.message || "SPAN upscaling failed."));
        }
      };
      worker.onerror = err => {
        const pending = pendingUpscaleRef.current;
        pendingUpscaleRef.current = null;
        upscaleWorkerRef.current?.terminate();
        upscaleWorkerRef.current = null;
        pending?.reject(new Error(err.message || "SPAN upscaling worker error."));
      };
      upscaleWorkerRef.current = worker;
    }
    return upscaleWorkerRef.current;
  };

  const runSpanUpscale = (params: {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    modelKey: SpanModelKey;
    engine: InferenceEngine;
    onProgress?: (message: string, pct: number | null) => void;
  }): Promise<SpanUpscaleResult> => {
    const worker = ensureUpscaleWorker();
    const requestId = upscaleReqIdRef.current + 1;
    upscaleReqIdRef.current = requestId;
    const ortPath = new URL("ort/", window.location.href).href;
    const rgbaCopy = new Uint8ClampedArray(params.rgba).buffer;

    return new Promise<SpanUpscaleResult>((resolve, reject) => {
      pendingUpscaleRef.current = {
        requestId,
        resolve,
        reject,
        onProgress: params.onProgress,
        startedAt: Date.now()
      };
      worker.postMessage(
        {
          type: "enhance",
          requestId,
          ortPath,
          engine: params.engine,
          modelKey: params.modelKey,
          width: params.width,
          height: params.height,
          blendPct: 100,
          imageRgba: rgbaCopy
        },
        [rgbaCopy]
      );
    });
  };

  const upscaleHistoryItemInPlace = async (
    item: GenerateHistoryItem,
    targetFactor: SpanUpscaleFactor,
    options: {
      engine: InferenceEngine;
      prefix?: string;
      isStale: () => boolean;
    }
  ): Promise<void> => {
    const currentFactor = getItemUpscaleFactor(item, DL2_RESOLUTION);
    if (currentFactor >= targetFactor) return;

    const targetPx = getTargetResolution(DL2_RESOLUTION, targetFactor);
    const useBaseBlob = currentFactor === 2 && targetFactor === 4 && item.baseBlob !== undefined;
    const sourceBlob = useBaseBlob ? item.baseBlob! : item.blob;
    const modelKey: SpanModelKey =
      currentFactor === 2 && targetFactor === 4 && !useBaseBlob
        ? "span2x"
        : getSpanModelKeyForFactor(targetFactor);
    const preservedBaseBlob =
      targetFactor === 2 ? (item.baseBlob ?? item.blob) : undefined;
    const prefix = options.prefix ?? "";

    setStatusMessage(`${prefix}Upscaling ${targetFactor}× (${targetPx}×${targetPx})…`);
    setProgressPct(null);

    const decoded = await blobToRgba(sourceBlob);
    if (options.isStale()) return;
    if (!decoded) {
      throw new Error("Could not decode image for SPAN upscaling.");
    }

    const result = await runSpanUpscale({
      rgba: decoded.rgba,
      width: decoded.width,
      height: decoded.height,
      modelKey,
      engine: options.engine,
      onProgress: (message, pct) => {
        if (options.isStale()) return;
        setStatusMessage(prefix ? `${prefix}${message}` : message);
        setProgressPct(pct);
      }
    });
    if (options.isStale()) return;

    const upscaledBlob = await rgbaToPngBlob(result.rgba, result.width, result.height);
    if (options.isStale()) return;
    if (!upscaledBlob) {
      throw new Error("Failed to encode upscaled PNG image.");
    }

    const objectUrl = URL.createObjectURL(upscaledBlob);
    objectUrlsRef.current.add(objectUrl);

    setHistory(prev => {
      const { nextHistory, previous, updated } = updateGenerateHistoryItem(
        prev,
        item.id,
        curr => ({
          ...curr,
          width: result.width,
          height: result.height,
          upscaleFactor: targetFactor,
          upscaleMs: result.elapsedMs,
          blob: upscaledBlob,
          baseBlob: preservedBaseBlob,
          objectUrl
        })
      );
      if (!updated) {
        revokeUrl(objectUrl);
        return prev;
      }
      if (previous && previous.objectUrl !== objectUrl) {
        revokeUrl(previous.objectUrl);
      }
      return nextHistory;
    });
  };

  const runSequentialAutoUpscale = async (
    items: GenerateHistoryItem[],
    targetFactor: SpanUpscaleFactor,
    batchRequestId: number,
    activeEngine: InferenceEngine
  ) => {
    const isStale = () => !mountedRef.current || reqIdRef.current !== batchRequestId;
    setUpscalingFactor(targetFactor);
    try {
      for (let i = 0; i < items.length; i++) {
        if (isStale()) return;
        const item = items[i];
        setUpscalingItemId(item.id);
        const prefix = items.length > 1 ? `Variation ${i + 1} of ${items.length} · ` : "";
        await upscaleHistoryItemInPlace(item, targetFactor, {
          engine: activeEngine,
          prefix,
          isStale
        });
      }
    } catch (err) {
      if (!(err instanceof SpanUpscaleCancelledError) && !isStale()) {
        setErrorMsg(err instanceof Error ? err.message : "Auto-upscale failed.");
      }
    } finally {
      if (!isStale()) {
        setRunning(false);
        setUpscalingFactor(null);
        setUpscalingItemId(null);
        setStatusMessage(null);
        setProgressPct(null);
      }
    }
  };

  const finishIfIdle = () => {
    if (doneReceivedRef.current && pendingEncodingsRef.current === 0) {
      const batch = activeBatchRef.current;
      const queued = pendingAutoUpscaleRef.current;
      if (batch && batch.autoUpscaleFactor > 1 && queued.length > 0) {
        const sorted = [...queued].sort((a, b) => a.variationIndex - b.variationIndex);
        pendingAutoUpscaleRef.current = [];
        void runSequentialAutoUpscale(
          sorted,
          batch.autoUpscaleFactor as SpanUpscaleFactor,
          batch.requestId,
          engine
        );
        return;
      }
      pendingAutoUpscaleRef.current = [];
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

        if (msg.type === "promptValidation") {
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
          pendingAutoUpscaleRef.current = [];
          setRunning(false);
          setUpscalingFactor(null);
          setUpscalingItemId(null);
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
              upscaleFactor: 1,
              modelUsed: modelUsed === "dreamlite2" ? "dreamlite2" : "minit2i",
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

            if (batchSnapshot && batchSnapshot.autoUpscaleFactor > 1) {
              pendingAutoUpscaleRef.current.push(newItem);
            }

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
        pendingAutoUpscaleRef.current = [];
        setRunning(false);
        setUpscalingFactor(null);
        setUpscalingItemId(null);
        setStatusMessage(null);
        setProgressPct(null);
        setErrorMsg(err.message || "Image generator worker error.");
      };
      workerRef.current = worker;
    }
    return workerRef.current;
  };

  const handleGenerate = () => {
    if (isBusy) return;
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
    pendingAutoUpscaleRef.current = [];

    const activeSteps = isMiniT2i ? MINIT2I_STEPS : DL2_SCHEDULER.steps;
    const batch: ActiveBatchState = {
      id: `batch-${Date.now()}-${requestId}`,
      requestId,
      baseSeed,
      steps: activeSteps,
      model,
      total: variations,
      prompt: trimmed,
      currentVariationIndex: 0,
      autoUpscaleFactor: outputUpscale
    };
    activeBatchRef.current = batch;
    setActiveBatch(batch);
    setViewMode(variations > 1 ? "grid" : "focus");
    setErrorMsg(null);
    setRunning(true);
    setUpscalingFactor(null);
    setUpscalingItemId(null);
    setProgressPct(null);
    setStatusMessage(
      variations > 1
        ? `Starting ${variations} variations (Seeds ${baseSeed}–${baseSeed + variations - 1})...`
        : isMiniT2i
          ? "Starting MiniT2I-B-16-MF generator..."
          : "Starting DreamLite2-mobile generator..."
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

  const handleUpscaleInPlace = (targetFactor: SpanUpscaleFactor) => {
    if (isBusy || !selectedItem) return;
    const currentFactor = getItemUpscaleFactor(selectedItem, DL2_RESOLUTION);
    if (currentFactor >= targetFactor) return;

    clearCopyFeedback();
    setErrorMsg(null);
    const runToken = reqIdRef.current + 1;
    reqIdRef.current = runToken;
    const isStale = () => !mountedRef.current || reqIdRef.current !== runToken;

    setUpscalingFactor(targetFactor);
    setUpscalingItemId(selectedItem.id);

    void upscaleHistoryItemInPlace(selectedItem, targetFactor, {
      engine,
      isStale
    })
      .catch(err => {
        if (!(err instanceof SpanUpscaleCancelledError) && !isStale()) {
          setErrorMsg(err instanceof Error ? err.message : "SPAN upscaling failed.");
        }
      })
      .finally(() => {
        if (!isStale()) {
          setUpscalingFactor(null);
          setUpscalingItemId(null);
          setStatusMessage(null);
          setProgressPct(null);
        }
      });
  };

  const handlePromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (shouldTriggerPromptSubmit(e, isBusy)) {
      e.preventDefault();
      handleGenerate();
    }
  };

  const handleCancel = () => {
    if (!isBusy) return;
    if (running) {
      workerRef.current?.postMessage({ type: "cancel", requestId: reqIdRef.current });
    }
    if (pendingUpscaleRef.current) {
      const pending = pendingUpscaleRef.current;
      pendingUpscaleRef.current = null;
      upscaleWorkerRef.current?.postMessage({ type: "cancel", requestId: pending.requestId });
      pending.reject(new SpanUpscaleCancelledError("Upscaling cancelled."));
    }
    reqIdRef.current += 1;
    pendingEncodingsRef.current = 0;
    doneReceivedRef.current = false;
    pendingAutoUpscaleRef.current = [];
    setRunning(false);
    setUpscalingFactor(null);
    setUpscalingItemId(null);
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

  const handleReusePromptAndSeed = () => {
    if (!selectedItem || isBusy) return;
    setPrompt(selectedItem.prompt);
    setSeed(selectedItem.seed);
    setSeedLocked(true);
  };

  const handleSelectHistoryItem = (item: GenerateHistoryItem) => {
    clearCopyFeedback();
    setSelectedId(item.id);
    if (effectiveViewMode === "grid" && item.batchId !== activeBatchId) {
      setViewMode("focus");
    }
  };

  const handleRemoveHistoryItem = (id: string) => {
    if (upscalingItemId === id) return;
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
    const isItemDl2 = selectedItem.modelUsed === "dreamlite2";
    const factor = getItemUpscaleFactor(selectedItem, DL2_RESOLUTION);
    const exportBlob = await embedPngParametersBlob(selectedItem.blob, {
      prompt: selectedItem.prompt,
      steps: selectedItem.steps ?? (isItemDl2 ? DL2_SCHEDULER.steps : MINIT2I_STEPS),
      seed: selectedItem.seed,
      width: selectedItem.width,
      height: selectedItem.height,
      model: isItemDl2 ? DL2_HF_REPO : MINIT2I_HF_REPO
    });
    const url = URL.createObjectURL(exportBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = formatGenerateDownloadFilename(selectedItem.modelUsed, selectedItem.seed, factor);
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleHandoff = (targetTab: GenerateHandoffTab) => {
    if (!selectedItem) return;
    const factor = getItemUpscaleFactor(selectedItem, DL2_RESOLUTION);
    const file = new File(
      [selectedItem.blob],
      formatGenerateDownloadFilename(selectedItem.modelUsed, selectedItem.seed, factor),
      { type: "image/png" }
    );
    onHandoffToWorkspace(file, targetTab);
  };

  const handleCopyImage = async () => {
    if (!selectedItem || copyState === "copying" || isBusy) return;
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

  const targetResolution = getTargetResolution(DL2_RESOLUTION, outputUpscale);
  const headerUpscaleFactor: GenerateUpscaleFactor =
    running
      ? outputUpscale
      : outputUpscale > 1
        ? outputUpscale
        : selectedUpscaleFactor;
  const headerResolution = getTargetResolution(DL2_RESOLUTION, headerUpscaleFactor);

  const batchSummaryText = useMemo(() => {
    if (!selectedItem) {
      return isMiniT2i
        ? `First run downloads ${formatCacheSize(MINIT2I_TOTAL_BYTES)} from ${MINIT2I_HF_REPO} (SHA-256 verified)`
        : `First run downloads ${formatCacheSize(DL2_TOTAL_BYTES)} from ${DL2_HF_REPO} (SHA-256 verified · ${DL2_LICENSE})`;
    }
    const baseStats =
      selectedItem.modelUsed === "dreamlite2"
        ? `Active: Seed ${selectedItem.seed} · DiT: ${(selectedItem.ditMs / 1000).toFixed(1)}s (${selectedItem.engineUsed.toUpperCase()}) · Decode: ${(selectedItem.decodeMs / 1000).toFixed(1)}s (${selectedItem.vaeEngineUsed.toUpperCase()}) · Qwen3.5-0.8B · ${selectedItem.matchedTokens} tokens`
        : `Active: Seed ${selectedItem.seed} · Total: ${(selectedItem.elapsedMs / 1000).toFixed(2)}s (${selectedItem.engineUsed.toUpperCase()}) · FLAN-T5-Large · ${selectedItem.matchedTokens} tokens`;
    const itemFactor = getItemUpscaleFactor(selectedItem, DL2_RESOLUTION);
    const upscaleNote =
      itemFactor > 1
        ? ` · ${itemFactor}× SPAN (${selectedItem.width}×${selectedItem.height})`
        : "";
    if (batchItems.length > 1) {
      return `${batchItems.length} variations · ${baseStats}${upscaleNote}`;
    }
    return `${baseStats}${upscaleNote}`;
  }, [selectedItem, batchItems.length, isMiniT2i]);

  const clampedProgressPct = progressPct === null ? null : clampProgressValue(progressPct);

  return (
    <div className="studio-body">
      <div className="studio-main">
        <div className="canvas-frame">
          <div className="canvas-head">
            <span>
              {isMiniT2i
                ? `GENERATE · MINIT2I ${headerResolution}PX`
                : `GENERATE · DREAMLITE2 ${headerResolution}PX`}
            </span>
            <div className="head-right">
              <span>
                {headerResolution} × {headerResolution} ·{" "}
                {headerUpscaleFactor > 1
                  ? `${headerUpscaleFactor}× SPAN`
                  : isMiniT2i
                    ? `${MINIT2I_STEPS} steps MeanFlow`
                    : `${DL2_SCHEDULER.steps} steps CFG-free`}{" "}
                · On-device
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
                    const tileFactor = getItemUpscaleFactor(completedItem, DL2_RESOLUTION);
                    const tileResBadge = formatResolutionBadge(completedItem.width, completedItem.height);
                    const isUpscalingThisTile = upscalingItemId === completedItem.id;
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
                        title={`Inspect Seed ${completedItem.seed} (${completedItem.width}×${completedItem.height}) full size`}
                      >
                        <img
                          src={completedItem.objectUrl}
                          alt={`${completedItem.prompt}, Seed ${completedItem.seed}`}
                          className="generate-tile-img"
                        />
                        <span className="generate-tile-badge">
                          Seed {completedItem.seed}
                        </span>
                        <span
                          className={`generate-tile-res-badge${tileFactor > 1 ? " generate-tile-res-badge--upscaled" : ""}`}
                        >
                          {tileResBadge}
                        </span>
                        {isUpscalingThisTile && (
                          <div className="generate-progress-overlay">
                            <div
                              className="generate-progress-text"
                              role="status"
                              aria-live="polite"
                            >
                              {statusMessage ?? `Upscaling ${upscalingFactor ?? 2}×…`}
                            </div>
                            {clampedProgressPct !== null && (
                              <div
                                className="generate-progress-bar"
                                role="progressbar"
                                aria-label={`Upscaling progress for variation ${slotIdx + 1}`}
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
                      title="Click to return to 2x2 Grid"
                    >
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                      />
                      <span className="generate-tile-badge">
                        Seed {selectedItem.seed} · {selectedItem.width}×{selectedItem.height}
                      </span>
                      <span
                        className={`generate-tile-res-badge${selectedUpscaleFactor > 1 ? " generate-tile-res-badge--upscaled" : ""}`}
                      >
                        {formatResolutionBadge(selectedItem.width, selectedItem.height)}
                      </span>
                    </button>
                  ) : (
                    <>
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                      />
                      <span className="generate-tile-badge">
                        Seed {selectedItem.seed} · {selectedItem.width}×{selectedItem.height}
                      </span>
                      <span
                        className={`generate-tile-res-badge${selectedUpscaleFactor > 1 ? " generate-tile-res-badge--upscaled" : ""}`}
                      >
                        {formatResolutionBadge(selectedItem.width, selectedItem.height)}
                      </span>
                    </>
                  )
                ) : (
                  !isBusy && (
                    <div className="generate-empty-state">
                      <div className="generate-empty-title">
                        {isMiniT2i
                          ? "On-device MiniT2I Generator"
                          : "On-device DreamLite2-mobile Generator"}
                      </div>
                      <div>
                        {isMiniT2i
                          ? "Generates 512×512 images locally in a single 4-step MeanFlow graph with a real FLAN-T5-Large text encoder (~314 MB, MIT, no VAE)."
                          : "Higher-quality 4-step CFG-free generator using GPTQ 4-bit Qwen3.5-0.8B, 0.39B hybrid DiT, and TAEF2 FP16 decoder (~727 MB, English-only, non-commercial CC BY-NC 4.0)."}
                      </div>
                    </div>
                  )
                )}

                {isBusy && (
                  <div className="generate-progress-overlay">
                    <div
                      className="generate-progress-text"
                      role="status"
                      aria-live="polite"
                    >
                      {statusMessage ?? (upscalingFactor ? `Upscaling ${upscalingFactor}×…` : "Generating...")}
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
            {selectedItem && (
              <GenerateHandoffDock
                onHandoff={handleHandoff}
                onUpscale={handleUpscaleInPlace}
                currentUpscaleFactor={selectedUpscaleFactor}
                upscalingFactor={upscalingFactor}
                busy={isBusy}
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
                <button
                  type="button"
                  className="generate-history-reuse"
                  disabled={isBusy || !selectedItem}
                  onClick={handleReusePromptAndSeed}
                >
                  Reuse Prompt &amp; Seed
                </button>
              </div>
              <div className="generate-history-list" role="list">
                {history.map(item => {
                  const isSelected = selectedItem?.id === item.id;
                  const itemFactor = getItemUpscaleFactor(item, DL2_RESOLUTION);
                  const resBadge = formatResolutionBadge(item.width, item.height);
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
                        aria-label={`Select Seed ${item.seed} (${resBadge})`}
                        title={`Seed ${item.seed} (${item.width}×${item.height}) — ${item.prompt}`}
                        onClick={() => handleSelectHistoryItem(item)}
                      >
                        <img
                          src={item.objectUrl}
                          alt={`Seed ${item.seed}`}
                          className="generate-history-thumb-img"
                        />
                        <span
                          className={`generate-history-res-badge${itemFactor > 1 ? " generate-history-res-badge--upscaled" : ""}`}
                        >
                          {resBadge}
                        </span>
                      </button>
                      <button
                        type="button"
                        className="generate-history-remove"
                        aria-label={`Remove Seed ${item.seed} from history`}
                        title={`Remove Seed ${item.seed}`}
                        disabled={upscalingItemId === item.id}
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
              <span
                className="generate-oov-warning"
                role="status"
                aria-live="polite"
              >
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
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={handlePromptKeyDown}
              rows={3}
              placeholder="Describe the image to generate..."
              disabled={isBusy}
            />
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
                  disabled={isBusy}
                  onClick={() => setPrompt(preset.prompt)}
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
                      disabled={isBusy}
                      onClick={() => handleToggleStyle(style.suffix)}
                    >
                      {style.label}
                    </button>
                  );
                })}
              </div>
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
                }}
                disabled={isBusy}
              >
                <option value="minit2i">MiniT2I-B-16-MF (Default · ~314 MB · MIT)</option>
                <option value="dreamlite2">DreamLite2-mobile (HQ Backup · ~727 MB · NC)</option>
              </select>
            </label>
            <label className="slider-field">
              <span>Execution Engine</span>
              <select
                className="gen-engine-select"
                value={engine}
                onChange={e => setEngine(e.target.value as InferenceEngine)}
                disabled={isBusy}
              >
                <option value="webgpu">
                  {isMiniT2i ? "WebGPU (recommended)" : "WebGPU (Qwen3.5 + DiT + TAEF2)"}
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
                    disabled={isBusy}
                    onClick={() => setVariations(count)}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>
            <div className="slider-field">
              <span>Output Upscale</span>
              <div
                className="generate-variations-group"
                role="group"
                aria-label="Output upscale"
              >
                {GENERATE_UPSCALE_FACTORS.map(factor => {
                  const px = getTargetResolution(DL2_RESOLUTION, factor);
                  const label = factor === 1 ? `Off (${px}px)` : `${factor}× (${px}px)`;
                  return (
                    <button
                      key={factor}
                      type="button"
                      className={`generate-variations-btn generate-upscale-btn${outputUpscale === factor ? " active" : ""}`}
                      aria-pressed={outputUpscale === factor}
                      disabled={isBusy}
                      onClick={() => setOutputUpscale(factor)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="slider-field">
              <label htmlFor="generate-seed-input">Seed</label>
              <div className="gen-seed-row">
                <input
                  id="generate-seed-input"
                  type="number"
                  value={seed}
                  onChange={e => handleSeedInputChange(e.target.value)}
                  disabled={isBusy}
                  className="gen-seed-input"
                />
                <button
                  type="button"
                  className={`subtle small-btn gen-seed-lock-btn${seedLocked ? " active" : ""}`}
                  aria-pressed={seedLocked}
                  disabled={isBusy}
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
                  disabled={isBusy}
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
                : "Fixed 4-step CFG-free · GPTQ Q4 Qwen3.5-0.8B + 0.39B DiT · Non-commercial (CC BY-NC 4.0) · English only."}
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
                  <div>• {DL2_ASSETS.textEncoderWeights.label}</div>
                  <div>• {DL2_ASSETS.transformerWeights.label}</div>
                  <div>• {DL2_ASSETS.vaeDecoder.label}</div>
                  <div>• {DL2_ASSETS.tokenizer.label}</div>
                  <div className="generate-bundle-cache">
                    Cached locally: {formatCacheSize(DL2_TOTAL_BYTES)}
                  </div>
                </>
              )}
            </div>
          </div>

          <div
            role="alert"
            className={errorMsg ? undefined : "sr-only"}
            style={errorMsg ? { flexShrink: 0 } : undefined}
          >
            {errorMsg && (
              <div className="insp-section generate-error-card">
                <div className="generate-error-text">{errorMsg}</div>
              </div>
            )}
          </div>
        </div>

        <div className="insp-actions">
          {isBusy ? (
            <button type="button" className="subtle" onClick={handleCancel}>
              {running ? "Cancel Generation" : "Cancel Upscale"}
            </button>
          ) : (
            <button type="button" className="primary gen-primary-btn" onClick={handleGenerate}>
              <span className="gen-primary-spacer" aria-hidden="true" />
              <span className="gen-primary-label">
                ✦ Generate {targetResolution}×{targetResolution}
              </span>
              <span className="gen-shortcut-badge">{submitShortcutLabel}</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

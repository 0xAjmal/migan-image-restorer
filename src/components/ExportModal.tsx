import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_AVIF_SPEED,
  detectAvifEncoderBackend,
  getCachedAvifEncoderBackend,
  type AvifEncoderBackend,
  type AvifEncodingSpeed
} from "../utils/avifEncoder";
import { getClipboardErrorMessage, writeCanvasToClipboard } from "../utils/clipboard";
import {
  DEFAULT_SPLIT_PCT,
  MAX_SPLIT_PCT,
  MIN_SPLIT_PCT,
  clampSplitPercent,
  composeComparisonCanvas,
  decodeBlobToCanvas,
  releaseCanvas,
  type ComparisonLayout
} from "../utils/comparisonExport";
import { type ResizeMode } from "../utils/imageOps";
import { createExportCache, type ExportCache } from "../utils/exportCache";
import { extensionForFormat } from "../utils/exportImage";
import {
  formatBytes,
  prepareExportBlob,
  type ExportFormat,
  type PrepareExportResult
} from "../utils/exportOps";
import {
  buildPresetVariant,
  buildScaleVariant,
  EXPORT_PRESET_CATEGORY_LABELS,
  EXPORT_PRESETS,
  exportImagePack,
  HD_4K_PACK_PRESET_IDS,
  PRINT_PACK_PRESET_IDS,
  SCALE_MULTIPLIERS,
  SOCIAL_PACK_PRESET_IDS,
  type ExportPackProgress,
  type ExportPackVariant,
  type ExportPresetCategory,
  type ScaleMultiplier
} from "../utils/exportPack";
import {
  DEFAULT_METADATA_POLICY,
  formatMetadataPolicyDescription,
  formatMetadataPolicyStatus,
  type ExtractedMetadata,
  type MetadataPolicy
} from "../utils/imageMetadata";
import {
  areExportPrefsEqual,
  DEFAULT_EXPORT_PREFS,
  loadExportPrefs,
  resetExportPrefs,
  saveExportPrefs,
  type ExportPrefs,
  type ExportTargetKb
} from "../utils/exportPrefs";
import {
  clampDpi,
  computeAspectLockedDimensions,
  DEFAULT_DPI,
  DIMENSION_UNITS,
  DPI_PRESETS,
  evaluatePrintQualityWarning,
  formatDimensionValue,
  formatPhysicalDimensions,
  formatTargetSizeSupportedFormatsList,
  getExportFormatCapabilities,
  getPrintDpiHint,
  isTargetSizeSupported,
  isTransparencySupported,
  MAX_DPI,
  MIN_DPI,
  parseDpiDraft,
  parsePhysicalDimensionDraft,
  physicalToPixels,
  pixelsToPhysical,
  resolveEffectiveBgColor,
  resolveEffectiveBgMode,
  type DimensionUnit,
  type ExportBgMode,
  type PresetSelection
} from "../utils/exportValidation";
import { isAbortError } from "../worker/requestController";
import { MetadataInspector } from "./MetadataInspector";

export type { ExportFormat };

type ExportMode = "single" | "pack";

export type ExportOutputMode = "result" | "compare";

interface ExportModalProps {
  sourceCanvas: HTMLCanvasElement;
  originalBlob?: Blob | null;
  initialCompareActive?: boolean;
  initialCompareLayout?: "slider" | "side";
  initialSplitPct?: number;
  defaultName: string;
  sourceHasTransparency?: boolean;
  metadata?: ExtractedMetadata | null;
  metadataPolicy?: MetadataPolicy;
  onMetadataPolicyChange?: (policy: MetadataPolicy) => void;
  onClose: () => void;
  onSaveProjectArchive?: () => Promise<void>;
}

interface CachedExport {
  key: string;
  sourceCanvas: HTMLCanvasElement;
  result: PrepareExportResult;
}

const PRESET_CATEGORIES: ReadonlyArray<ExportPresetCategory> = ["digital", "print", "id"];

export interface ExportModalResettableState {
  prefs: ExportPrefs;
  avifSpeed: AvifEncodingSpeed;
  selectedPreset: PresetSelection;
  unit: DimensionUnit;
  dpi: number;
  dpiMode: "preset" | "custom";
  hasExplicitDpi: boolean;
  width: number;
  height: number;
  lockAspect: boolean;
  metadataPolicy: MetadataPolicy;
  outputMode: ExportOutputMode;
}

export function createDefaultExportModalState(
  sourceWidth: number,
  sourceHeight: number
): ExportModalResettableState {
  return {
    prefs: { ...DEFAULT_EXPORT_PREFS },
    avifSpeed: DEFAULT_AVIF_SPEED,
    selectedPreset: "0",
    unit: "px",
    dpi: DEFAULT_DPI,
    dpiMode: "preset",
    hasExplicitDpi: false,
    width: sourceWidth,
    height: sourceHeight,
    lockAspect: true,
    metadataPolicy: DEFAULT_METADATA_POLICY,
    outputMode: "result"
  };
}

export function isDefaultExportModalState(
  state: ExportModalResettableState,
  sourceWidth: number,
  sourceHeight: number
): boolean {
  const defaults = createDefaultExportModalState(sourceWidth, sourceHeight);
  return (
    areExportPrefsEqual(state.prefs, defaults.prefs) &&
    state.avifSpeed === defaults.avifSpeed &&
    state.selectedPreset === defaults.selectedPreset &&
    state.unit === defaults.unit &&
    state.dpi === defaults.dpi &&
    state.dpiMode === defaults.dpiMode &&
    state.hasExplicitDpi === defaults.hasExplicitDpi &&
    state.width === defaults.width &&
    state.height === defaults.height &&
    state.lockAspect === defaults.lockAspect &&
    state.metadataPolicy === defaults.metadataPolicy &&
    state.outputMode === defaults.outputMode
  );
}

export const SPLIT_COMMIT_DEBOUNCE_MS = 150;

export function resolveEffectiveSplitPct(
  layout: ComparisonLayout,
  committedSplitPct: number
): number {
  return layout === "split" ? committedSplitPct : DEFAULT_SPLIT_PCT;
}

export interface ComparisonCompositionInputs {
  originalCanvas: HTMLCanvasElement;
  sourceCanvas: HTMLCanvasElement;
  layout: ComparisonLayout;
  splitPct: number;
  showLabels: boolean;
  bgColor: string;
}

export function areComparisonInputsEqual(
  a: ComparisonCompositionInputs | null,
  b: ComparisonCompositionInputs
): boolean {
  return Boolean(
    a &&
      a.originalCanvas === b.originalCanvas &&
      a.sourceCanvas === b.sourceCanvas &&
      a.layout === b.layout &&
      a.splitPct === b.splitPct &&
      a.showLabels === b.showLabels &&
      a.bgColor === b.bgColor
  );
}

export interface ComparisonCanvasSlot {
  canvas: HTMLCanvasElement | null;
  inputs: ComparisonCompositionInputs | null;
}

export function syncComparisonCanvasSlot(
  slot: ComparisonCanvasSlot,
  inputs: ComparisonCompositionInputs,
  exportCache: Pick<ExportCache, "clear"> | null,
  composeFn: typeof composeComparisonCanvas = composeComparisonCanvas
): { canvas: HTMLCanvasElement; composed: boolean } {
  if (slot.canvas && areComparisonInputsEqual(slot.inputs, inputs)) {
    return { canvas: slot.canvas, composed: false };
  }

  const nextCanvas = composeFn(inputs.originalCanvas, inputs.sourceCanvas, {
    layout: inputs.layout,
    splitPct: inputs.splitPct,
    showLabels: inputs.showLabels,
    bgColor: inputs.bgColor
  });

  const prevCanvas = slot.canvas;
  slot.canvas = nextCanvas;
  slot.inputs = inputs;
  exportCache?.clear();
  if (prevCanvas) {
    releaseCanvas(prevCanvas);
  }
  return { canvas: nextCanvas, composed: true };
}

export interface SplitCommitControllerOptions {
  initialSplitPct: number;
  debounceMs?: number;
  onLiveChange: (nextSplitPct: number) => void;
  onCommit: (committedSplitPct: number) => void;
}

export interface SplitCommitController {
  readonly isDragging: boolean;
  readonly liveSplitPct: number;
  readonly committedSplitPct: number;
  handlePointerDown: () => void;
  handleChange: (rawValue: number) => number;
  commitNow: () => number;
  flushForExport: () => { flushed: boolean; splitPct: number };
  cancelPending: (syncCommitted?: boolean) => void;
}

export function createSplitCommitController({
  initialSplitPct,
  debounceMs = SPLIT_COMMIT_DEBOUNCE_MS,
  onLiveChange,
  onCommit
}: SplitCommitControllerOptions): SplitCommitController {
  const initial = clampSplitPercent(initialSplitPct);
  let isDragging = false;
  let liveSplitPct = initial;
  let committedSplitPct = initial;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  function clearTimer() {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  }

  function handlePointerDown() {
    isDragging = true;
    clearTimer();
  }

  function handleChange(rawValue: number): number {
    const next = clampSplitPercent(rawValue);
    liveSplitPct = next;
    onLiveChange(next);
    if (!isDragging) {
      clearTimer();
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (committedSplitPct !== liveSplitPct) {
          committedSplitPct = liveSplitPct;
          onCommit(committedSplitPct);
        }
      }, debounceMs);
    }
    return next;
  }

  function commitNow(): number {
    clearTimer();
    isDragging = false;
    if (committedSplitPct !== liveSplitPct) {
      committedSplitPct = liveSplitPct;
      onCommit(committedSplitPct);
    }
    return committedSplitPct;
  }

  function flushForExport(): { flushed: boolean; splitPct: number } {
    clearTimer();
    isDragging = false;
    if (committedSplitPct !== liveSplitPct) {
      committedSplitPct = liveSplitPct;
      onCommit(committedSplitPct);
      return { flushed: true, splitPct: committedSplitPct };
    }
    return { flushed: false, splitPct: committedSplitPct };
  }

  function cancelPending(syncCommitted = false) {
    clearTimer();
    isDragging = false;
    if (syncCommitted && committedSplitPct !== liveSplitPct) {
      committedSplitPct = liveSplitPct;
      onCommit(committedSplitPct);
    }
  }

  return {
    get isDragging() {
      return isDragging;
    },
    get liveSplitPct() {
      return liveSplitPct;
    },
    get committedSplitPct() {
      return committedSplitPct;
    },
    handlePointerDown,
    handleChange,
    commitNow,
    flushForExport,
    cancelPending
  };
}

function formatLabel(format: ExportFormat): string {
  return getExportFormatCapabilities(format).label;
}

function dpiPresetLabel(value: (typeof DPI_PRESETS)[number]): string {
  if (value === 72) return "72 DPI (Screen)";
  if (value === 150) return "150 DPI (Draft)";
  if (value === 300) return "300 DPI (Print)";
  return "600 DPI (Fine Art)";
}

function sameIdSet(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every(id => setA.has(id));
}

export function ExportModal({
  sourceCanvas,
  originalBlob = null,
  initialCompareActive = false,
  initialCompareLayout = "slider",
  initialSplitPct = 50,
  defaultName,
  sourceHasTransparency = true,
  metadata = null,
  metadataPolicy: controlledMetadataPolicy,
  onMetadataPolicyChange,
  onClose,
  onSaveProjectArchive
}: ExportModalProps) {
  const [exportMode, setExportMode] = useState<ExportMode>("single");
  const canCompare = Boolean(originalBlob);
  const [outputMode, setOutputMode] = useState<ExportOutputMode>("result");
  const [comparisonLayout, setComparisonLayout] = useState<ComparisonLayout>(() =>
    initialCompareActive
      ? initialCompareLayout === "side"
        ? "side-by-side"
        : "split"
      : "side-by-side"
  );
  const [splitPct, setSplitPct] = useState<number>(() => clampSplitPercent(initialSplitPct));
  const [committedSplitPct, setCommittedSplitPct] = useState<number>(() => clampSplitPercent(initialSplitPct));
  const [showLabels, setShowLabels] = useState<boolean>(true);
  const [originalCanvas, setOriginalCanvas] = useState<HTMLCanvasElement | null>(null);
  const [decodingOriginal, setDecodingOriginal] = useState(false);
  const [compareDecodeError, setCompareDecodeError] = useState(false);
  const [comparisonCanvas, setComparisonCanvas] = useState<HTMLCanvasElement | null>(null);
  const [initialPrefs] = useState<ExportPrefs>(() => loadExportPrefs());
  const [format, setFormat] = useState<ExportFormat>(initialPrefs.format);
  const [selectedPreset, setSelectedPreset] = useState<PresetSelection>("0");
  const [unit, setUnit] = useState<DimensionUnit>("px");
  const [dpi, setDpi] = useState<number>(DEFAULT_DPI);
  const [dpiMode, setDpiMode] = useState<"preset" | "custom">("preset");
  const [dpiDraft, setDpiDraft] = useState<string>(String(DEFAULT_DPI));
  const [hasExplicitDpi, setHasExplicitDpi] = useState<boolean>(false);
  const [width, setWidth] = useState(sourceCanvas.width);
  const [height, setHeight] = useState(sourceCanvas.height);
  const [widthDraft, setWidthDraft] = useState(String(sourceCanvas.width));
  const [heightDraft, setHeightDraft] = useState(String(sourceCanvas.height));
  const [lockAspect, setLockAspect] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>(initialPrefs.resizeMode);
  const [quality, setQuality] = useState(initialPrefs.quality);
  const [avifSpeed, setAvifSpeed] = useState<AvifEncodingSpeed>(DEFAULT_AVIF_SPEED);
  const [avifBackend, setAvifBackend] = useState<AvifEncoderBackend | null>(() =>
    getCachedAvifEncoderBackend()
  );
  const [bgMode, setBgMode] = useState<ExportBgMode>(initialPrefs.bgMode);
  const [customBg, setCustomBg] = useState(initialPrefs.customBg);
  const [targetKb, setTargetKb] = useState<ExportTargetKb>(initialPrefs.targetKb);
  const [internalMetadataPolicy, setInternalMetadataPolicy] = useState<MetadataPolicy>(
    controlledMetadataPolicy ?? DEFAULT_METADATA_POLICY
  );
  const metadataPolicy = controlledMetadataPolicy ?? internalMetadataPolicy;
  function handleMetadataPolicyChange(next: MetadataPolicy) {
    setInternalMetadataPolicy(next);
    onMetadataPolicyChange?.(next);
  }
  const [fileName, setFileName] = useState(defaultName.replace(/\.[^.]+$/, "") || "migan-export");
  const [estimate, setEstimate] = useState<string>("Calculating…");
  const [exporting, setExporting] = useState(false);
  const [copying, setCopying] = useState(false);
  const [savingArchive, setSavingArchive] = useState(false);
  const [note, setNote] = useState("");
  const [noteTone, setNoteTone] = useState<"info" | "error">("info");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<PrepareExportResult | null>(null);
  const [previewUpdating, setPreviewUpdating] = useState(true);
  const [previewError, setPreviewError] = useState(false);

  // Multi-size pack state
  const [selectedPresetIds, setSelectedPresetIds] = useState<string[]>(() => [...SOCIAL_PACK_PRESET_IDS]);
  const [selectedScales, setSelectedScales] = useState<ScaleMultiplier[]>([]);
  const [activePreviewVariantId, setActivePreviewVariantId] = useState<string>(
    `preset:${SOCIAL_PACK_PRESET_IDS[0]}`
  );
  const [packProgress, setPackProgress] = useState<ExportPackProgress | null>(null);

  const previewUrlRef = useRef<string | null>(null);
  const lastPersistedPrefsRef = useRef<ExportPrefs>(initialPrefs);
  const cachedExportRef = useRef<CachedExport | null>(null);
  const packAbortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);
  const lastEditedAxisRef = useRef<"width" | "height" | null>(null);
  const decodedOriginalRef = useRef<{ blob: Blob; canvas: HTMLCanvasElement } | null>(null);
  const comparisonCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const comparisonSlotRef = useRef<ComparisonCanvasSlot>({ canvas: null, inputs: null });
  const isDraggingSplitRef = useRef(false);
  const splitDragCleanupRef = useRef<(() => void) | null>(null);
  const splitControllerRef = useRef<SplitCommitController | null>(null);
  if (!splitControllerRef.current) {
    splitControllerRef.current = createSplitCommitController({
      initialSplitPct,
      onLiveChange: setSplitPct,
      onCommit: setCommittedSplitPct
    });
  }

  const isCompareMode = exportMode === "single" && canCompare && outputMode === "compare";
  const effectiveSplitPct = resolveEffectiveSplitPct(comparisonLayout, committedSplitPct);
  const activeSourceCanvas = isCompareMode && comparisonCanvas ? comparisonCanvas : sourceCanvas;
  const comparePending = isCompareMode && !comparisonCanvas;

  const aspect = useMemo(
    () => activeSourceCanvas.width / Math.max(1, activeSourceCanvas.height),
    [activeSourceCanvas]
  );
  const targetSizeSupported = isTargetSizeSupported(format);
  const transparencySupported = isTransparencySupported(format);
  const targetSizeFormatsList = formatTargetSizeSupportedFormatsList();
  const effectiveBgMode = resolveEffectiveBgMode(format, bgMode);
  const effectiveBg = resolveEffectiveBgColor(format, bgMode, customBg);
  const parsedTargetKb = targetSizeSupported && Number(targetKb) > 0 ? Number(targetKb) : 0;

  const packVariants = useMemo<ExportPackVariant[]>(() => {
    const presetIdSet = new Set(selectedPresetIds);
    const scaleSet = new Set(selectedScales);
    const list: ExportPackVariant[] = [];
    for (const preset of EXPORT_PRESETS) {
      if (presetIdSet.has(preset.id)) {
        list.push(buildPresetVariant(preset, sourceCanvas.width, sourceCanvas.height));
      }
    }
    for (const scale of SCALE_MULTIPLIERS) {
      if (scaleSet.has(scale)) {
        list.push(buildScaleVariant(sourceCanvas.width, sourceCanvas.height, scale));
      }
    }
    return list;
  }, [selectedPresetIds, selectedScales, sourceCanvas.width, sourceCanvas.height]);

  const activePackVariant = useMemo<ExportPackVariant | null>(() => {
    if (packVariants.length === 0) return null;
    return packVariants.find(v => v.id === activePreviewVariantId) ?? packVariants[0];
  }, [packVariants, activePreviewVariantId]);

  const previewWidth =
    exportMode === "pack"
      ? activePackVariant?.width ?? sourceCanvas.width
      : width;
  const previewHeight =
    exportMode === "pack"
      ? activePackVariant?.height ?? sourceCanvas.height
      : height;

  const selectedPresetObj =
    selectedPreset !== "custom" ? EXPORT_PRESETS[Number(selectedPreset)] ?? null : null;
  const isPrintOrIdPreset = Boolean(selectedPresetObj && selectedPresetObj.category !== "digital");
  const isIdPreset = selectedPresetObj?.category === "id";
  const isPhysicalWorkflow = unit !== "px" || isPrintOrIdPreset;

  const effectivePreviewDpi =
    exportMode === "pack"
      ? activePackVariant?.dpi
      : isPhysicalWorkflow || hasExplicitDpi
      ? dpi
      : undefined;

  const settingsKey = useMemo(
    () =>
      JSON.stringify([
        isCompareMode ? "compare" : "result",
        isCompareMode ? comparisonLayout : "",
        isCompareMode ? effectiveSplitPct : 0,
        isCompareMode ? showLabels : false,
        previewWidth,
        previewHeight,
        resizeMode,
        effectiveBg,
        format,
        quality,
        format === "image/avif" ? avifSpeed : "",
        parsedTargetKb,
        effectivePreviewDpi ?? null,
        metadataPolicy
      ]),
    [
      isCompareMode,
      comparisonLayout,
      effectiveSplitPct,
      showLabels,
      previewWidth,
      previewHeight,
      resizeMode,
      effectiveBg,
      format,
      quality,
      avifSpeed,
      parsedTargetKb,
      effectivePreviewDpi,
      metadataPolicy
    ]
  );

  const currentPrefs: ExportPrefs = useMemo(
    () => ({ format, quality, bgMode, customBg, resizeMode, targetKb }),
    [format, quality, bgMode, customBg, resizeMode, targetKb]
  );
  const isDefaultState = isDefaultExportModalState(
    {
      prefs: currentPrefs,
      avifSpeed,
      selectedPreset,
      unit,
      dpi,
      dpiMode,
      hasExplicitDpi,
      width,
      height,
      lockAspect,
      metadataPolicy,
      outputMode
    },
    sourceCanvas.width,
    sourceCanvas.height
  );

  useEffect(() => {
    if (areExportPrefsEqual(currentPrefs, lastPersistedPrefsRef.current)) {
      return;
    }
    lastPersistedPrefsRef.current = currentPrefs;
    saveExportPrefs(currentPrefs);
  }, [currentPrefs]);

  const handleClose = useCallback(() => {
    packAbortControllerRef.current?.abort();
    onClose();
  }, [onClose]);

  const detachWindowSplitDragListeners = useCallback(() => {
    if (splitDragCleanupRef.current) {
      splitDragCleanupRef.current();
      splitDragCleanupRef.current = null;
    }
  }, []);

  const commitSplitPct = useCallback(() => {
    detachWindowSplitDragListeners();
    isDraggingSplitRef.current = false;
    splitControllerRef.current?.commitNow();
  }, [detachWindowSplitDragListeners]);

  const handleSplitPointerDown = useCallback(() => {
    isDraggingSplitRef.current = true;
    splitControllerRef.current?.handlePointerDown();
    detachWindowSplitDragListeners();
    if (typeof window !== "undefined") {
      const onWindowPointerEnd = () => {
        commitSplitPct();
      };
      window.addEventListener("pointerup", onWindowPointerEnd);
      window.addEventListener("pointercancel", onWindowPointerEnd);
      splitDragCleanupRef.current = () => {
        window.removeEventListener("pointerup", onWindowPointerEnd);
        window.removeEventListener("pointercancel", onWindowPointerEnd);
      };
    }
  }, [commitSplitPct, detachWindowSplitDragListeners]);

  const handleSplitChange = useCallback((rawValue: number) => {
    splitControllerRef.current?.handleChange(rawValue);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      detachWindowSplitDragListeners();
      isDraggingSplitRef.current = false;
      splitControllerRef.current?.cancelPending(false);
      packAbortControllerRef.current?.abort();
      packAbortControllerRef.current = null;
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      exportCacheRef.current?.clear();
      if (comparisonCanvasRef.current) {
        releaseCanvas(comparisonCanvasRef.current);
        comparisonCanvasRef.current = null;
      }
      comparisonSlotRef.current = { canvas: null, inputs: null };
      if (decodedOriginalRef.current) {
        releaseCanvas(decodedOriginalRef.current.canvas);
        decodedOriginalRef.current = null;
      }
    };
  }, [detachWindowSplitDragListeners]);

  useEffect(() => {
    if (!isCompareMode || comparisonLayout !== "split") {
      detachWindowSplitDragListeners();
      isDraggingSplitRef.current = false;
      splitControllerRef.current?.cancelPending(true);
    }
  }, [isCompareMode, comparisonLayout, detachWindowSplitDragListeners]);

  // Lazily decode originalBlob only when comparison mode is activated.
  useEffect(() => {
    if (!isCompareMode || !originalBlob) {
      setDecodingOriginal(false);
      setCompareDecodeError(false);
      return;
    }
    if (decodedOriginalRef.current && decodedOriginalRef.current.blob === originalBlob) {
      setOriginalCanvas(decodedOriginalRef.current.canvas);
      setDecodingOriginal(false);
      setCompareDecodeError(false);
      return;
    }

    const controller = new AbortController();
    setDecodingOriginal(true);
    setCompareDecodeError(false);

    decodeBlobToCanvas(originalBlob, controller.signal)
      .then(canvas => {
        if (controller.signal.aborted || !isMountedRef.current) {
          releaseCanvas(canvas);
          return;
        }
        if (decodedOriginalRef.current) {
          releaseCanvas(decodedOriginalRef.current.canvas);
        }
        decodedOriginalRef.current = { blob: originalBlob, canvas };
        setOriginalCanvas(canvas);
        setDecodingOriginal(false);
      })
      .catch(err => {
        if (controller.signal.aborted || isAbortError(err) || !isMountedRef.current) return;
        setDecodingOriginal(false);
        setCompareDecodeError(true);
        setNoteTone("error");
        setNote("Could not decode original image for comparison.");
      });

    return () => {
      controller.abort();
    };
  }, [isCompareMode, originalBlob]);

  // Composite comparison canvas whenever committed comparison settings change.
  useEffect(() => {
    if (!isCompareMode || !originalCanvas) {
      if (comparisonCanvasRef.current) {
        exportCacheRef.current?.clear();
        releaseCanvas(comparisonCanvasRef.current);
        comparisonCanvasRef.current = null;
      }
      comparisonSlotRef.current = { canvas: null, inputs: null };
      setComparisonCanvas(null);
      return;
    }

    const { canvas: nextCanvas, composed } = syncComparisonCanvasSlot(
      comparisonSlotRef.current,
      {
        originalCanvas,
        sourceCanvas,
        layout: comparisonLayout,
        splitPct: effectiveSplitPct,
        showLabels,
        bgColor: effectiveBg
      },
      exportCacheRef.current
    );
    comparisonCanvasRef.current = nextCanvas;
    if (composed) {
      setComparisonCanvas(nextCanvas);
    }
  }, [isCompareMode, originalCanvas, sourceCanvas, comparisonLayout, effectiveSplitPct, showLabels, effectiveBg]);

  // Keep "Current working size" preset synchronized when switching between Result only and Before / After layouts.
  useEffect(() => {
    if (selectedPreset === "0" && !comparePending) {
      setWidth(activeSourceCanvas.width);
      setHeight(activeSourceCanvas.height);
      setWidthDraft(formatDimensionValue(pixelsToPhysical(activeSourceCanvas.width, unit, dpi), unit));
      setHeightDraft(formatDimensionValue(pixelsToPhysical(activeSourceCanvas.height, unit, dpi), unit));
    }
  }, [activeSourceCanvas, selectedPreset, comparePending, unit, dpi]);

  function applyPreparedResult(key: string, canvasRef: HTMLCanvasElement, result: PrepareExportResult) {
    const nextUrl = URL.createObjectURL(result.blob);
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = nextUrl;
    cachedExportRef.current = { key, sourceCanvas: canvasRef, result };
    setPreviewUrl(nextUrl);
    setPreviewResult(result);
    setEstimate(formatBytes(result.blob.size));
    setNote(result.note);
    setNoteTone("info");
    setPreviewError(false);
    setPreviewUpdating(false);
  }

  const exportCacheRef = useRef<ExportCache | null>(null);
  if (!exportCacheRef.current) {
    exportCacheRef.current = createExportCache();
  }

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleClose]);

  useEffect(() => {
    const cache = exportCacheRef.current;
    return () => {
      cache?.clear();
    };
  }, []);

  // Lazily probe native AVIF canvas support only when AVIF format is selected.
  useEffect(() => {
    if (format !== "image/avif") return;
    const cached = getCachedAvifEncoderBackend();
    if (cached) {
      setAvifBackend(cached);
      return;
    }
    let cancelled = false;
    detectAvifEncoderBackend().then(backend => {
      if (!cancelled && isMountedRef.current) {
        setAvifBackend(backend);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [format]);

  useEffect(() => {
    if (comparePending) {
      setPreviewUpdating(!compareDecodeError);
      if (compareDecodeError) {
        setPreviewError(true);
        setEstimate("Unavailable");
      }
      return;
    }

    const controller = new AbortController();
    setPreviewUpdating(true);
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      try {
        const result = await prepareExportBlob(
          {
            sourceCanvas: activeSourceCanvas,
            width: previewWidth,
            height: previewHeight,
            resizeMode,
            bgColor: effectiveBg,
            format,
            quality,
            avifSpeed: format === "image/avif" ? avifSpeed : undefined,
            targetKb: parsedTargetKb,
            dpi: effectivePreviewDpi,
            metadata,
            metadataPolicy,
            signal: controller.signal
          },
          { cache: exportCacheRef.current! }
        );
        if (controller.signal.aborted) return;
        applyPreparedResult(settingsKey, activeSourceCanvas, result);
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error)) return;
        cachedExportRef.current = null;
        setEstimate("Unavailable");
        setNote("");
        setNoteTone("info");
        setPreviewError(true);
        setPreviewUpdating(false);
      }
    }, 120);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    activeSourceCanvas,
    comparePending,
    compareDecodeError,
    previewWidth,
    previewHeight,
    resizeMode,
    effectiveBg,
    format,
    quality,
    avifSpeed,
    parsedTargetKb,
    effectivePreviewDpi,
    metadata,
    metadataPolicy,
    settingsKey
  ]);

  function formatDraftForPx(px: number, targetUnit: DimensionUnit, targetDpi: number): string {
    return formatDimensionValue(pixelsToPhysical(px, targetUnit, targetDpi), targetUnit);
  }

  function onWidthDraftChange(val: string) {
    lastEditedAxisRef.current = "width";
    setWidthDraft(val);
    setSelectedPreset("custom");
  }

  function onHeightDraftChange(val: string) {
    lastEditedAxisRef.current = "height";
    setHeightDraft(val);
    setSelectedPreset("custom");
  }

  function commitDimensionDraft(axis: "width" | "height", rawOverride?: string): { width: number; height: number } {
    const raw = rawOverride ?? (axis === "width" ? widthDraft : heightDraft);
    const fallback = axis === "width" ? width : height;
    const parsedPx = parsePhysicalDimensionDraft(raw, fallback, unit, dpi);
    const next = computeAspectLockedDimensions(axis, parsedPx, aspect, lockAspect, width, height);
    setWidth(next.width);
    setHeight(next.height);
    setWidthDraft(formatDraftForPx(next.width, unit, dpi));
    setHeightDraft(formatDraftForPx(next.height, unit, dpi));
    lastEditedAxisRef.current = null;
    return next;
  }

  function commitPendingDimensions(): { width: number; height: number } {
    const expectedWidthDraft = formatDraftForPx(width, unit, dpi);
    const expectedHeightDraft = formatDraftForPx(height, unit, dpi);
    if (lastEditedAxisRef.current === "width" || widthDraft !== expectedWidthDraft) {
      return commitDimensionDraft("width", widthDraft);
    }
    if (lastEditedAxisRef.current === "height" || heightDraft !== expectedHeightDraft) {
      return commitDimensionDraft("height", heightDraft);
    }
    return { width, height };
  }

  function handleUnitChange(nextUnit: DimensionUnit) {
    if (nextUnit === unit) return;
    const current = commitPendingDimensions();
    setUnit(nextUnit);
    setWidthDraft(formatDraftForPx(current.width, nextUnit, dpi));
    setHeightDraft(formatDraftForPx(current.height, nextUnit, dpi));
  }

  function applyDpi(nextDpiValue: number) {
    const clamped = clampDpi(nextDpiValue);
    setDpi(clamped);
    setDpiDraft(String(clamped));
    setHasExplicitDpi(true);

    if (unit !== "px") {
      const parsedPhysW = Number(widthDraft.trim());
      const parsedPhysH = Number(heightDraft.trim());
      const physW =
        Number.isFinite(parsedPhysW) && parsedPhysW > 0
          ? parsedPhysW
          : pixelsToPhysical(width, unit, dpi);
      const physH =
        Number.isFinite(parsedPhysH) && parsedPhysH > 0
          ? parsedPhysH
          : pixelsToPhysical(height, unit, dpi);
      const nextW = physicalToPixels(physW, unit, clamped);
      const nextH = physicalToPixels(physH, unit, clamped);
      setWidth(nextW);
      setHeight(nextH);
      setWidthDraft(formatDraftForPx(nextW, unit, clamped));
      setHeightDraft(formatDraftForPx(nextH, unit, clamped));
      lastEditedAxisRef.current = null;
    }
  }

  function handleDpiSelectChange(value: string) {
    if (value === "custom") {
      setDpiMode("custom");
      setDpiDraft(String(dpi));
      return;
    }
    setDpiMode("preset");
    applyDpi(Number(value));
  }

  function commitDpiDraft() {
    const parsed = parseDpiDraft(dpiDraft, dpi);
    if ((DPI_PRESETS as ReadonlyArray<number>).includes(parsed)) {
      setDpiMode("preset");
    }
    applyDpi(parsed);
  }

  function applyPreset(value: string) {
    if (value === "custom") {
      setSelectedPreset("custom");
      return;
    }
    const idx = Number(value);
    const p = EXPORT_PRESETS[idx];
    if (!p) return;
    lastEditedAxisRef.current = null;
    setSelectedPreset(String(idx));
    if (p.category !== "digital" && p.unit && p.dpi && p.physicalWidth && p.physicalHeight && p.w && p.h) {
      setUnit(p.unit);
      setDpi(p.dpi);
      setDpiMode((DPI_PRESETS as ReadonlyArray<number>).includes(p.dpi) ? "preset" : "custom");
      setDpiDraft(String(p.dpi));
      setHasExplicitDpi(true);
      setLockAspect(false);
      setWidth(p.w);
      setHeight(p.h);
      setWidthDraft(formatDimensionValue(p.physicalWidth, p.unit));
      setHeightDraft(formatDimensionValue(p.physicalHeight, p.unit));
      if (p.recommendedResizeMode) {
        setResizeMode(p.recommendedResizeMode);
      }
      return;
    }
    setUnit("px");
    if (!p.w || !p.h) {
      setLockAspect(true);
      setWidth(activeSourceCanvas.width);
      setHeight(activeSourceCanvas.height);
      setWidthDraft(String(activeSourceCanvas.width));
      setHeightDraft(String(activeSourceCanvas.height));
    } else {
      setLockAspect(false);
      setWidth(p.w);
      setHeight(p.h);
      setWidthDraft(String(p.w));
      setHeightDraft(String(p.h));
    }
  }

  function togglePresetSelection(presetId: string) {
    setSelectedPresetIds(prev => {
      const exists = prev.includes(presetId);
      if (exists) {
        return prev.filter(id => id !== presetId);
      }
      setActivePreviewVariantId(`preset:${presetId}`);
      return [...prev, presetId];
    });
  }

  function handlePresetRowClick(presetId: string) {
    if (selectedPresetIds.includes(presetId)) {
      setActivePreviewVariantId(`preset:${presetId}`);
    } else {
      setSelectedPresetIds(prev => (prev.includes(presetId) ? prev : [...prev, presetId]));
      setActivePreviewVariantId(`preset:${presetId}`);
    }
  }

  function applyBundle(presetIds: ReadonlyArray<string>) {
    setSelectedPresetIds([...presetIds]);
    setSelectedScales([]);
    if (presetIds.length > 0) {
      setActivePreviewVariantId(`preset:${presetIds[0]}`);
    }
  }

  function handleClearPack() {
    setSelectedPresetIds([]);
    setSelectedScales([]);
  }

  function toggleScaleMultiplier(scale: ScaleMultiplier) {
    setSelectedScales(prev => {
      if (prev.includes(scale)) {
        return prev.filter(item => item !== scale);
      }
      setActivePreviewVariantId(`scale:${scale}x`);
      return [...prev, scale];
    });
  }

  function handleCancelPack() {
    packAbortControllerRef.current?.abort();
  }

  function handleFormatChange(nextFormat: ExportFormat) {
    setFormat(nextFormat);
    if (!isTargetSizeSupported(nextFormat) && targetKb !== "") {
      setTargetKb("");
    }
  }

  function handleResetDefaults() {
    const persistedDefaults = resetExportPrefs();
    const defaults = createDefaultExportModalState(sourceCanvas.width, sourceCanvas.height);
    lastPersistedPrefsRef.current = persistedDefaults;
    lastEditedAxisRef.current = null;
    setFormat(persistedDefaults.format);
    setResizeMode(persistedDefaults.resizeMode);
    setQuality(persistedDefaults.quality);
    setBgMode(persistedDefaults.bgMode);
    setCustomBg(persistedDefaults.customBg);
    setTargetKb(persistedDefaults.targetKb);
    setAvifSpeed(defaults.avifSpeed);
    setSelectedPreset(defaults.selectedPreset);
    setUnit(defaults.unit);
    setDpi(defaults.dpi);
    setDpiMode(defaults.dpiMode);
    setDpiDraft(String(defaults.dpi));
    setHasExplicitDpi(defaults.hasExplicitDpi);
    setWidth(defaults.width);
    setHeight(defaults.height);
    setWidthDraft(String(defaults.width));
    setHeightDraft(String(defaults.height));
    setLockAspect(defaults.lockAspect);
    handleMetadataPolicyChange(defaults.metadataPolicy);
    setOutputMode(defaults.outputMode);
  }

  async function handlePackExport() {
    if (packVariants.length === 0) return;

    const controller = new AbortController();
    packAbortControllerRef.current = controller;
    setExporting(true);
    setPackProgress({
      phase: "rendering",
      current: 1,
      completed: 0,
      total: packVariants.length,
      variantLabel: packVariants[0].label
    });
    setNote("");
    setNoteTone("info");

    try {
      const result = await exportImagePack({
        sourceCanvas,
        variants: packVariants,
        baseName: fileName.trim() || "migan-export",
        resizeMode,
        bgColor: effectiveBg,
        format,
        quality,
        avifSpeed: format === "image/avif" ? avifSpeed : undefined,
        targetKb: parsedTargetKb,
        metadata,
        metadataPolicy,
        signal: controller.signal,
        onProgress: progress => {
          if (isMountedRef.current && !controller.signal.aborted) {
            setPackProgress(progress);
          }
        }
      });

      if (controller.signal.aborted) return;

      const url = URL.createObjectURL(result.zipBlob);
      try {
        const a = document.createElement("a");
        a.href = url;
        a.download = result.archiveName;
        a.click();
      } finally {
        URL.revokeObjectURL(url);
      }

      if (isMountedRef.current) {
        setNoteTone("info");
        setNote(result.summaryNote);
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        if (isMountedRef.current) {
          setNoteTone("info");
          setNote("Pack export canceled.");
        }
      } else if (isMountedRef.current) {
        setNoteTone("error");
        setNote("Could not export ZIP pack. Try a different format or fewer sizes.");
      }
    } finally {
      if (packAbortControllerRef.current === controller) {
        packAbortControllerRef.current = null;
      }
      if (isMountedRef.current) {
        setExporting(false);
        setPackProgress(null);
      }
    }
  }

  function resolveLatestComparisonCanvas(): HTMLCanvasElement {
    detachWindowSplitDragListeners();
    isDraggingSplitRef.current = false;
    const flushResult = splitControllerRef.current?.flushForExport();
    const latestSplitPct = flushResult ? flushResult.splitPct : splitPct;
    if (
      !isCompareMode ||
      comparisonLayout !== "split" ||
      !originalCanvas ||
      (!flushResult?.flushed && latestSplitPct === committedSplitPct)
    ) {
      return activeSourceCanvas;
    }

    const { canvas: nextCanvas, composed } = syncComparisonCanvasSlot(
      comparisonSlotRef.current,
      {
        originalCanvas,
        sourceCanvas,
        layout: comparisonLayout,
        splitPct: latestSplitPct,
        showLabels,
        bgColor: effectiveBg
      },
      exportCacheRef.current
    );
    comparisonCanvasRef.current = nextCanvas;
    if (composed) {
      setComparisonCanvas(nextCanvas);
    }
    return nextCanvas;
  }

  async function handleExport() {
    if (exportMode === "pack") {
      await handlePackExport();
      return;
    }
    if (comparePending) return;
    const exportSourceCanvas = resolveLatestComparisonCanvas();
    const { width: exportWidth, height: exportHeight } = commitPendingDimensions();
    const exportSplitPct = resolveEffectiveSplitPct(
      comparisonLayout,
      splitControllerRef.current?.liveSplitPct ?? splitPct
    );
    const exportKey = JSON.stringify([
      isCompareMode ? "compare" : "result",
      isCompareMode ? comparisonLayout : "",
      isCompareMode ? exportSplitPct : 0,
      isCompareMode ? showLabels : false,
      exportWidth,
      exportHeight,
      resizeMode,
      effectiveBg,
      format,
      quality,
      format === "image/avif" ? avifSpeed : "",
      parsedTargetKb,
      effectivePreviewDpi ?? null,
      metadataPolicy
    ]);
    setExporting(true);
    try {
      const cached = cachedExportRef.current;
      let result: PrepareExportResult;
      if (cached && cached.key === exportKey && cached.sourceCanvas === exportSourceCanvas) {
        result = cached.result;
      } else {
        result = await prepareExportBlob(
          {
            sourceCanvas: exportSourceCanvas,
            width: exportWidth,
            height: exportHeight,
            resizeMode,
            bgColor: effectiveBg,
            format,
            quality,
            avifSpeed: format === "image/avif" ? avifSpeed : undefined,
            targetKb: parsedTargetKb,
            dpi: effectivePreviewDpi,
            metadata,
            metadataPolicy
          },
          { cache: exportCacheRef.current! }
        );
        if (isMountedRef.current) {
          applyPreparedResult(exportKey, exportSourceCanvas, result);
        }
      }

      const ext = extensionForFormat(format);
      const url = URL.createObjectURL(result.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.trim() || "migan-export"}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      if (isMountedRef.current) {
        setNoteTone("error");
        setNote("Could not export image file. Try a different format or smaller dimensions.");
      }
    } finally {
      if (isMountedRef.current) {
        setExporting(false);
      }
    }
  }

  async function handleCopyPng() {
    if (exportMode !== "pack" && comparePending) return;
    const copySourceCanvas =
      exportMode === "pack" ? activeSourceCanvas : resolveLatestComparisonCanvas();
    const { width: exportWidth, height: exportHeight } =
      exportMode === "pack"
        ? { width: previewWidth, height: previewHeight }
        : commitPendingDimensions();
    setCopying(true);
    setNote("");
    setNoteTone("info");
    try {
      const outCanvas = exportCacheRef.current!.getPreparedCanvas({
        sourceCanvas: copySourceCanvas,
        width: exportWidth,
        height: exportHeight,
        resizeMode,
        effectiveBg
      });
      await writeCanvasToClipboard(outCanvas);
      if (isMountedRef.current) {
        setNoteTone("info");
        setNote(`Copied ${outCanvas.width} × ${outCanvas.height} PNG to clipboard.`);
      }
    } catch (error) {
      if (isMountedRef.current) {
        setNoteTone("error");
        setNote(getClipboardErrorMessage(error, "Could not copy PNG to clipboard."));
      }
    } finally {
      if (isMountedRef.current) {
        setCopying(false);
      }
    }
  }

  async function handleSaveArchive() {
    if (!onSaveProjectArchive) return;
    setSavingArchive(true);
    setNote("");
    try {
      await onSaveProjectArchive();
      if (isMountedRef.current) {
        setNote("Saved portable .kroma project archive.");
      }
    } catch {
      if (isMountedRef.current) {
        setNote("Could not save .kroma project archive.");
      }
    } finally {
      if (isMountedRef.current) {
        setSavingArchive(false);
      }
    }
  }

  const outWidth = previewResult?.width ?? previewWidth;
  const outHeight = previewResult?.height ?? previewHeight;
  const captionQuality =
    previewResult && previewResult.effectiveQuality !== null
      ? ` ${previewResult.effectiveQuality}%`
      : "";
  const previewVariantPrefix =
    exportMode === "pack" && activePackVariant ? ` · ${activePackVariant.label}` : "";
  const physicalReadout = formatPhysicalDimensions(outWidth, outHeight, unit, dpi);
  const packVariantDpi = exportMode === "pack" ? activePackVariant?.dpi : undefined;
  const previewPhysicalSegment =
    exportMode === "single"
      ? ` · ${physicalReadout} @ ${dpi} DPI`
      : packVariantDpi
      ? ` · ${formatPhysicalDimensions(outWidth, outHeight, "in", packVariantDpi)} @ ${packVariantDpi} DPI`
      : "";

  const printQualityWarning = useMemo(() => {
    if (exportMode !== "single" || !isPhysicalWorkflow) return null;
    return evaluatePrintQualityWarning({
      sourceWidth: activeSourceCanvas.width,
      sourceHeight: activeSourceCanvas.height,
      targetWidthPx: width,
      targetHeightPx: height,
      targetDpi: dpi,
      unit,
      resizeMode,
      isIdPreset
    });
  }, [
    exportMode,
    isPhysicalWorkflow,
    activeSourceCanvas.width,
    activeSourceCanvas.height,
    width,
    height,
    dpi,
    unit,
    resizeMode,
    isIdPreset
  ]);

  const printDpiHint =
    (exportMode === "single"
      ? isPhysicalWorkflow
      : packVariants.some(variant => variant.dpi !== undefined))
      ? getPrintDpiHint(format)
      : null;

  const packCount = packVariants.length;
  const isSocialPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, SOCIAL_PACK_PRESET_IDS);
  const isHd4kPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, HD_4K_PACK_PRESET_IDS);
  const isPrintPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, PRINT_PACK_PRESET_IDS);

  const primaryButtonLabel =
    exportMode === "pack"
      ? exporting
        ? packProgress?.phase === "packaging"
          ? "Packaging ZIP…"
          : `Exporting ${packProgress?.current ?? 1} of ${packProgress?.total ?? packCount}…`
        : "↓ Download pack (.zip)"
      : exporting
      ? "Exporting…"
      : "↓ Download file";

  return (
    <div className="modal-backdrop" onClick={handleClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="export-modal-title">
        <div className="modal-head">
          <strong id="export-modal-title">Export Image</strong>
          <div className="modal-head-actions">
            <button
              type="button"
              className="subtle small-btn"
              onClick={handleResetDefaults}
              disabled={exporting || isDefaultState}
            >
              Reset defaults
            </button>
            <button type="button" className="subtle small-btn" onClick={handleClose} aria-label="Close export modal">✕</button>
          </div>
        </div>

        <div className="modal-body">
          <div className="modal-preview">
            <div className="preview-stage">
              {previewUrl && !decodingOriginal ? (
                <img
                  src={previewUrl}
                  alt={`Live export preview (${outWidth} × ${outHeight} px)`}
                  className={`preview-img${previewUpdating ? " updating" : ""}`}
                />
              ) : (
                <div className="preview-empty">
                  {previewError
                    ? "Preview unavailable"
                    : decodingOriginal
                    ? "Decoding original…"
                    : "Rendering preview…"}
                </div>
              )}
            </div>
            <div className="preview-caption">
              {previewError
                ? "Preview unavailable"
                : decodingOriginal
                ? "Decoding original image for comparison…"
                : previewResult
                ? `Live preview${previewVariantPrefix} · ${outWidth} × ${outHeight} px${previewPhysicalSegment} · ${formatLabel(format)}${captionQuality} · ${formatBytes(previewResult.blob.size)}${previewUpdating ? " · Updating…" : ""}`
                : "Generating live preview…"}
            </div>
            <MetadataInspector
              metadata={metadata}
              policy={metadataPolicy}
              dpi={exportMode === "pack" ? packVariantDpi : dpi}
              format={format}
              collapsible
              defaultOpen
            />
          </div>

          <div className="modal-grid">
            <div className="seg-toggle export-mode-toggle" role="group" aria-label="Export mode">
              <button
                type="button"
                className={exportMode === "single" ? "active" : undefined}
                aria-pressed={exportMode === "single"}
                disabled={exporting}
                onClick={() => setExportMode("single")}
              >
                Single file
              </button>
              <button
                type="button"
                className={exportMode === "pack" ? "active" : undefined}
                aria-pressed={exportMode === "pack"}
                disabled={exporting}
                onClick={() => setExportMode("pack")}
              >
                Multi-size pack
              </button>
            </div>

            {exportMode === "single" && canCompare && (
              <div className="export-compare-section">
                <div className="export-mode-row">
                  <div className="export-mode-group">
                    <span className="export-mode-label">Output mode</span>
                    <div className="seg-toggle export-mode-toggle" role="group" aria-label="Export output mode">
                      <button
                        type="button"
                        className={outputMode === "result" ? "active" : ""}
                        aria-pressed={outputMode === "result"}
                        onClick={() => setOutputMode("result")}
                      >
                        Result only
                      </button>
                      <button
                        type="button"
                        className={outputMode === "compare" ? "active" : ""}
                        aria-pressed={outputMode === "compare"}
                        onClick={() => setOutputMode("compare")}
                      >
                        Before / After
                      </button>
                    </div>
                  </div>
                  {isCompareMode && (
                    <label className="check-pill export-labels-toggle">
                      <input
                        type="checkbox"
                        checked={showLabels}
                        onChange={e => setShowLabels(e.target.checked)}
                      />
                      Show BEFORE / AFTER labels
                    </label>
                  )}
                </div>

                {isCompareMode && (
                  <div className="export-layout-row">
                    <span className="export-mode-label">Layout</span>
                    <div className="export-layout-btns" role="group" aria-label="Comparison layout">
                      <button
                        type="button"
                        className={`export-layout-btn${comparisonLayout === "side-by-side" ? " active" : ""}`}
                        aria-pressed={comparisonLayout === "side-by-side"}
                        onClick={() => setComparisonLayout("side-by-side")}
                      >
                        Side-by-side
                      </button>
                      <button
                        type="button"
                        className={`export-layout-btn${comparisonLayout === "stacked" ? " active" : ""}`}
                        aria-pressed={comparisonLayout === "stacked"}
                        onClick={() => setComparisonLayout("stacked")}
                      >
                        Stacked
                      </button>
                      <button
                        type="button"
                        className={`export-layout-btn${comparisonLayout === "split" ? " active" : ""}`}
                        aria-pressed={comparisonLayout === "split"}
                        onClick={() => setComparisonLayout("split")}
                      >
                        Split divider
                      </button>
                    </div>
                  </div>
                )}

                {isCompareMode && comparisonLayout === "split" && (
                  <label className="field full">
                    Divider position ({splitPct}%)
                    <input
                      type="range"
                      min={MIN_SPLIT_PCT}
                      max={MAX_SPLIT_PCT}
                      value={splitPct}
                      onPointerDown={handleSplitPointerDown}
                      onChange={e => handleSplitChange(Number(e.target.value))}
                      onPointerUp={commitSplitPct}
                      onPointerCancel={commitSplitPct}
                      onBlur={commitSplitPct}
                    />
                  </label>
                )}
              </div>
            )}

            {exportMode === "pack" ? (
              <div className="pack-controls">
                <div className="pack-toolbar">
                  <div className="pack-chip-group" role="group" aria-label="Quick preset bundles">
                    <button
                      type="button"
                      className={`pack-chip${isSocialPackActive ? " active" : ""}`}
                      disabled={exporting}
                      onClick={() => applyBundle(SOCIAL_PACK_PRESET_IDS)}
                    >
                      Social pack
                    </button>
                    <button
                      type="button"
                      className={`pack-chip${isHd4kPackActive ? " active" : ""}`}
                      disabled={exporting}
                      onClick={() => applyBundle(HD_4K_PACK_PRESET_IDS)}
                    >
                      HD + 4K
                    </button>
                    <button
                      type="button"
                      className={`pack-chip${isPrintPackActive ? " active" : ""}`}
                      disabled={exporting}
                      onClick={() => applyBundle(PRINT_PACK_PRESET_IDS)}
                    >
                      Print pack
                    </button>
                    <button
                      type="button"
                      className="pack-chip"
                      disabled={exporting || packCount === 0}
                      onClick={handleClearPack}
                    >
                      Clear
                    </button>
                  </div>
                  <div className="pack-chip-group" role="group" aria-label="Scale multipliers">
                    {SCALE_MULTIPLIERS.map(scale => {
                      const variant = buildScaleVariant(sourceCanvas.width, sourceCanvas.height, scale);
                      const checked = selectedScales.includes(scale);
                      const isActivePreview = activePackVariant?.id === variant.id;
                      return (
                        <button
                          key={scale}
                          type="button"
                          className={`pack-chip pack-scale-chip${checked ? " active" : ""}${isActivePreview ? " previewing" : ""}`}
                          aria-pressed={checked}
                          title={`${scale}x (${variant.width} × ${variant.height} px)`}
                          disabled={exporting}
                          onClick={() => toggleScaleMultiplier(scale)}
                        >
                          {scale}x
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="pack-checklist" role="group" aria-label="Built-in size presets">
                  {PRESET_CATEGORIES.map(category => {
                    const groupPresets = EXPORT_PRESETS.filter(p => p.category === category);
                    if (groupPresets.length === 0) return null;
                    return (
                      <div key={category}>
                        <div className="pack-group-header">{EXPORT_PRESET_CATEGORY_LABELS[category]}</div>
                        {groupPresets.map(preset => {
                          const checked = selectedPresetIds.includes(preset.id);
                          const variantId = `preset:${preset.id}`;
                          const isPreview = activePackVariant?.id === variantId;
                          const displayLabel =
                            preset.w && preset.h
                              ? preset.label
                              : `${preset.label} (${sourceCanvas.width} × ${sourceCanvas.height})`;
                          return (
                            <div
                              key={preset.id}
                              className={`pack-row${checked ? " checked" : ""}${isPreview ? " active-preview" : ""}`}
                            >
                              <input
                                type="checkbox"
                                className="pack-row-checkbox"
                                checked={checked}
                                disabled={exporting}
                                aria-label={displayLabel}
                                onChange={() => togglePresetSelection(preset.id)}
                              />
                              <button
                                type="button"
                                className="pack-row-btn"
                                disabled={exporting}
                                aria-current={isPreview ? "true" : undefined}
                                onClick={() => handlePresetRowClick(preset.id)}
                              >
                                <span className="pack-row-label">{displayLabel}</span>
                                <span className={`pack-row-badge${isPreview ? " preview" : ""}`}>
                                  {isPreview ? "PREVIEW" : preset.aspectLabel}
                                </span>
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                <label className="field">Preset
                  <select value={selectedPreset} onChange={e => applyPreset(e.target.value)}>
                    {PRESET_CATEGORIES.map(category => (
                      <optgroup key={category} label={EXPORT_PRESET_CATEGORY_LABELS[category]}>
                        {EXPORT_PRESETS.map((p, i) =>
                          p.category === category ? (
                            <option key={p.id} value={String(i)}>{p.label}</option>
                          ) : null
                        )}
                      </optgroup>
                    ))}
                    <option value="custom">Custom</option>
                  </select>
                </label>

                <label className="field">Format
                  <select value={format} onChange={e => handleFormatChange(e.target.value as ExportFormat)}>
                    <option value="image/png">PNG (Lossless · Alpha)</option>
                    <option value="image/jpeg">JPEG (Smallest photos)</option>
                    <option value="image/webp">WebP (Modern · Alpha)</option>
                    <option value="image/avif">AVIF (Smallest · Alpha)</option>
                  </select>
                  {printDpiHint && (
                    <span className="field-hint">
                      {printDpiHint}
                    </span>
                  )}
                </label>

                <div className="modal-dims-block">
                  <div className="modal-dims-header">
                    <span className="modal-dims-title">Dimensions</span>
                    <div className="unit-toggle" role="group" aria-label="Dimension units">
                      {DIMENSION_UNITS.map(u => (
                        <button
                          key={u}
                          type="button"
                          className={unit === u ? "active" : undefined}
                          aria-pressed={unit === u}
                          disabled={exporting}
                          onClick={() => handleUnitChange(u)}
                        >
                          {u}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="modal-dims-row">
                    <label className="field">Width ({unit})
                      <input
                        type="number"
                        min={unit === "px" ? 1 : 0.01}
                        max={unit === "px" ? 8192 : undefined}
                        step={unit === "px" ? 1 : unit === "mm" ? 0.5 : 0.01}
                        value={widthDraft}
                        onChange={e => onWidthDraftChange(e.target.value)}
                        onBlur={() => commitDimensionDraft("width")}
                        onKeyDown={e => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitDimensionDraft("width");
                          }
                        }}
                      />
                    </label>

                    <label className="field">Height ({unit})
                      <input
                        type="number"
                        min={unit === "px" ? 1 : 0.01}
                        max={unit === "px" ? 8192 : undefined}
                        step={unit === "px" ? 1 : unit === "mm" ? 0.5 : 0.01}
                        value={heightDraft}
                        onChange={e => onHeightDraftChange(e.target.value)}
                        onBlur={() => commitDimensionDraft("height")}
                        onKeyDown={e => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitDimensionDraft("height");
                          }
                        }}
                      />
                    </label>
                  </div>
                  <label className="check-pill modal-dims-lock">
                    <input type="checkbox" checked={lockAspect} onChange={e => setLockAspect(e.target.checked)} />
                    Lock aspect ratio
                  </label>
                </div>

                <label className="field">Resolution (DPI)
                  <select
                    aria-label="Resolution (DPI)"
                    value={
                      dpiMode === "custom" || !(DPI_PRESETS as ReadonlyArray<number>).includes(dpi)
                        ? "custom"
                        : String(dpi)
                    }
                    disabled={exporting}
                    onChange={e => handleDpiSelectChange(e.target.value)}
                  >
                    {DPI_PRESETS.map(presetDpi => (
                      <option key={presetDpi} value={String(presetDpi)}>
                        {dpiPresetLabel(presetDpi)}
                      </option>
                    ))}
                    <option value="custom">Custom DPI…</option>
                  </select>
                  {(dpiMode === "custom" || !(DPI_PRESETS as ReadonlyArray<number>).includes(dpi)) && (
                    <input
                      type="number"
                      className="dpi-custom-input"
                      aria-label="Custom DPI"
                      min={MIN_DPI}
                      max={MAX_DPI}
                      step={1}
                      value={dpiDraft}
                      disabled={exporting}
                      onChange={e => setDpiDraft(e.target.value)}
                      onBlur={commitDpiDraft}
                      onKeyDown={e => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitDpiDraft();
                        }
                      }}
                    />
                  )}
                </label>
              </>
            )}

            {exportMode === "pack" && (
              <label className="field">Format
                <select value={format} disabled={exporting} onChange={e => handleFormatChange(e.target.value as ExportFormat)}>
                  <option value="image/png">PNG (Lossless · Alpha)</option>
                  <option value="image/jpeg">JPEG (Smallest photos)</option>
                  <option value="image/webp">WebP (Modern · Alpha)</option>
                  <option value="image/avif">AVIF (Smallest · Alpha)</option>
                </select>
                {printDpiHint && (
                  <span className="field-hint">
                    {printDpiHint}
                  </span>
                )}
              </label>
            )}

            <label className="field">Resize mode
              <select value={resizeMode} disabled={exporting} onChange={e => setResizeMode(e.target.value as ResizeMode)}>
                <option value="fit">Fit (preserve aspect)</option>
                <option value="fill">Fill (cover & crop)</option>
                <option value="stretch">Stretch</option>
              </select>
            </label>

            {printQualityWarning && (
              <div className="print-quality-warning" role="alert">
                <svg
                  className="print-quality-warning-icon"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  aria-hidden="true"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"
                  />
                </svg>
                <span>{printQualityWarning.message}</span>
              </div>
            )}

            {format !== "image/png" && (
              <label className="field full">Quality ({quality}%)
                <input type="range" min={10} max={100} value={quality} disabled={exporting} onChange={e => setQuality(Number(e.target.value))} />
              </label>
            )}

            {format === "image/avif" && (
              <div className="avif-encoder-panel">
                {avifBackend === "wasm" && (
                  <div className="avif-speed-row">
                    <span className="avif-speed-label">Encoding speed</span>
                    <div
                      className="seg-toggle seg-toggle-3 avif-speed-toggle"
                      role="group"
                      aria-label="Encoding speed"
                    >
                      {(["fast", "balanced", "smallest"] as const).map(speedOption => (
                        <button
                          key={speedOption}
                          type="button"
                          className={avifSpeed === speedOption ? "active" : undefined}
                          aria-pressed={avifSpeed === speedOption}
                          disabled={exporting}
                          onClick={() => setAvifSpeed(speedOption)}
                        >
                          {speedOption === "fast"
                            ? "Fast"
                            : speedOption === "balanced"
                            ? "Balanced"
                            : "Smallest"}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <span className="field-hint">
                  {avifBackend === "wasm"
                    ? "On-device WASM encoder · runs in background worker"
                    : avifBackend === "native"
                    ? "Native browser encoder"
                    : "Detecting AVIF encoder…"}
                </span>
              </div>
            )}

            <label className={`field${!targetSizeSupported ? " field-disabled" : ""}`}>Target file size (KB, optional)
              <select
                value={targetSizeSupported ? targetKb : ""}
                disabled={!targetSizeSupported || exporting}
                onChange={e => setTargetKb(e.target.value as ExportTargetKb)}
              >
                <option value="">No limit</option>
                <option value="500">Under 500 KB</option>
                <option value="1024">Under 1 MB</option>
                <option value="2048">Under 2 MB</option>
              </select>
              {!targetSizeSupported && (
                <span className="field-hint">
                  Lossless PNG does not support size limits. Switch to {targetSizeFormatsList}.
                </span>
              )}
            </label>

            <label className="field">Background / Alpha
              <select value={effectiveBgMode} disabled={exporting} onChange={e => setBgMode(e.target.value as ExportBgMode)}>
                <option value="transparent" disabled={!transparencySupported}>
                  {sourceHasTransparency ? "Preserve transparency" : "Keep rendered backdrop"}
                </option>
                <option value="white">White</option>
                <option value="black">Black</option>
                <option value="custom">Custom color</option>
              </select>
              {!transparencySupported && (
                <span className="field-hint">
                  JPEG does not support transparency. Transparent areas use a solid fill.
                </span>
              )}
            </label>

            {effectiveBgMode === "custom" && (
              <label className="field">Custom color
                <input type="color" value={customBg} disabled={exporting} onChange={e => setCustomBg(e.target.value)} />
              </label>
            )}

            <label className="field full">Metadata policy
              <select
                aria-label="Metadata policy"
                value={metadataPolicy}
                disabled={exporting}
                onChange={e => handleMetadataPolicyChange(e.target.value as MetadataPolicy)}
              >
                <option value="strip_gps">Strip GPS / Preserve Safe</option>
                <option value="preserve_all">Preserve All Metadata</option>
                <option value="strip_all">Strip All Metadata</option>
              </select>
              <span className="field-hint">
                {formatMetadataPolicyDescription(metadataPolicy, format)}
              </span>
            </label>

            <label className="field full">Filename
              <input type="text" value={fileName} disabled={exporting} onChange={e => setFileName(e.target.value)} />
            </label>
          </div>
        </div>

        <div className="modal-foot">
          <div className={note ? `export-feedback ${noteTone === "error" ? "error" : ""}` : "sr-only"}>
            {note && <span className="export-feedback-dot" aria-hidden="true" />}
            <span
              role="status"
              aria-live="polite"
              aria-atomic="true"
              className={note && noteTone !== "error" ? undefined : "sr-only"}
            >
              {note && noteTone !== "error" ? note : ""}
            </span>
            <span
              role="alert"
              aria-live="assertive"
              aria-atomic="true"
              className={note && noteTone === "error" ? undefined : "sr-only"}
            >
              {note && noteTone === "error" ? note : ""}
            </span>
          </div>
          <div className="modal-foot-row">
            <div className="est-meta">
              {exportMode === "pack" ? (
                exporting && packProgress ? (
                  <span>
                    <b>
                      {packProgress.phase === "packaging"
                        ? "Packaging ZIP archive…"
                        : `Exporting ${packProgress.current} of ${packProgress.total}…`}
                    </b>
                    {packProgress.phase === "rendering" && packProgress.variantLabel
                      ? ` · ${packProgress.variantLabel}`
                      : ""}
                  </span>
                ) : (
                  <span>
                    <b>Pack: {packCount} {packCount === 1 ? "size" : "sizes"}</b>
                    {packCount > 0 ? " · ZIP archive" : " · Select at least 1 size"}
                  </span>
                )
              ) : (
                <span>
                  Output: <b>{outWidth} × {outHeight} px</b> ({physicalReadout} @ {dpi} DPI) · Est. size: <b>{estimate}</b>
                </span>
              )}
              <small>{formatMetadataPolicyStatus(metadata, metadataPolicy, format)}</small>
            </div>
            <div className="row-inputs">
              {exportMode === "pack" && exporting ? (
                <button type="button" className="subtle" onClick={handleCancelPack}>
                  Cancel
                </button>
              ) : (
                <>
                  {onSaveProjectArchive && (
                    <button
                      type="button"
                      className="subtle"
                      onClick={handleSaveArchive}
                      disabled={exporting || copying || savingArchive}
                    >
                      {savingArchive ? "Saving…" : "Save project (.kroma)"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="subtle"
                    onClick={handleCopyPng}
                    disabled={exporting || copying || savingArchive}
                  >
                    {copying ? "Copying…" : "Copy PNG"}
                  </button>
                </>
              )}
              <button
                type="button"
                className="primary"
                onClick={handleExport}
                disabled={exporting || copying || savingArchive || (exportMode === "pack" && packCount === 0) || (exportMode === "single" && comparePending)}
              >
                {primaryButtonLabel}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SrOnly } from "./SrOnly";
import { type BatchPreset } from "../utils/batchPresets";
import {
  BATCH_MAX_ENHANCEMENT_STEPS,
  computeCumulativeUpscaleFactor,
  computeRecipeHash,
  createBatchEnhanceStep,
  isBatchItemOutdated,
  isDefaultAdjustments,
  normalizeHexColor,
  prepareWatermarkLogoDataUrl,
  resolveEffectiveNamingTemplate,
  type BatchBgMode,
  type BatchEnhanceMode,
  type BatchEnhanceStep,
  type BatchQueueItem,
  type BatchRecipe,
  type BatchRotateDeg,
  type BatchWatermarkKind,
  type BatchWatermarkLayout,
  type BatchWatermarkPosition
} from "../utils/batchRunner";
import {
  buildTemplatedOutputPath,
  MAX_NAMING_TEMPLATE_LENGTH
} from "../utils/zipPackager";
import {
  computeBatchFilterCounts,
  isBatchItemIncluded,
  matchesBatchStatusFilter,
  type BatchStatusFilter
} from "../utils/batchSelection";
import {
  DEFAULT_AVIF_SPEED,
  detectAvifEncoderBackend,
  getCachedAvifEncoderBackend,
  type AvifEncoderBackend
} from "../utils/avifEncoder";
import {
  encodeCanvas,
  extensionForFormat,
  formatBytes,
  type ExportFormat
} from "../utils/exportImage";
import {
  clampSplitPercent,
  composeComparisonCanvas,
  decodeBlobToCanvas,
  releaseCanvas
} from "../utils/comparisonExport";
import {
  countAuthoredMetadataTags,
  formatMetadataPolicyDescription,
  formatMetadataPolicyShortLabel,
  type MetadataPolicy,
  type UserMetadataOverrides
} from "../utils/imageMetadata";
import {
  loadAttributionPresets,
  subscribeAttributionPresets,
  type AttributionPreset
} from "../utils/attributionPresets";
import {
  isTargetSizeSupported,
  isTransparencySupported,
  normalizeExportOptionsForFormat,
  parseDimensionDraft
} from "../utils/exportValidation";
import { findMatchingPresetId, sanitizeAdjustments, type ColorPreset } from "../utils/colorPresets";
import { isNativeRasterFile, isSupportedImageFile } from "../utils/fileImport";
import { renderImagePreviewUrl } from "../utils/imageDecoder";
import {
  BATCH_CUTOUT_SUMMARY,
  ENHANCE_MODE_ORDER,
  getEnhanceModeLabel
} from "../utils/uiCopy";
import {
  DEFAULT_ADJUSTMENTS,
  getDefaultAdjustmentValue,
  isDefaultCurves,
  isDefaultHsl,
  isDefaultLevels,
  isDefaultLut,
  type AdjustmentValues,
  type NumericAdjustmentKey,
  type ResizeMode
} from "../utils/imageOps";
import { type Lut3DMetadata } from "../utils/lutStorage";

export interface BatchConfirmKeyEventLike {
  key: string;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function handleBatchClearConfirmKeyDown(
  e: BatchConfirmKeyEventLike,
  options: {
    confirmingClear: boolean;
    previewOpen: boolean;
    onCancelClear: () => void;
  }
): boolean {
  if (!options.confirmingClear || options.previewOpen) return false;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    options.onCancelClear();
    return true;
  }
  return false;
}

interface BatchWorkspaceProps {
  items: BatchQueueItem[];
  recipe: BatchRecipe;
  presets: BatchPreset[];
  activePresetId: string;
  colorPresets: ColorPreset[];
  lutLibrary: Lut3DMetadata[];
  engine: "webgpu" | "wasm";
  running: boolean;
  busy?: boolean;
  zipping: boolean;
  progressPct: number | null;
  etaLabel: string | null;
  onAddFiles: (files: FileList | File[]) => void;
  onToggleItemIncluded?: (id: string) => void;
  onSetItemsIncluded?: (ids: string[], included: boolean) => void;
  onRemoveSelected?: (ids: string[]) => void;
  onRemoveItem: (id: string) => void;
  onRetryItem: (id: string) => void;
  onRetryFailed: () => void;
  onOpenInStudio: (id: string) => void;
  onPreviewItem: (id: string) => Promise<boolean>;
  onClearQueue: () => void;
  onRecipeChange: (recipe: BatchRecipe) => void;
  onSelectPreset: (presetId: string) => void;
  onSavePreset: (name: string) => void;
  onDeletePreset: (presetId: string) => void;
  onExportRecipeBundle: () => Promise<void>;
  onImportRecipeBundle: (file: File) => Promise<void>;
  onImportLutFile: (file: File, options?: { targetId?: string }) => Promise<void>;
  onDownloadItem: (id: string) => void;
  onRunBatch: () => void;
  onCancelBatch: () => void;
  onDownloadZip: () => void;
  onOpenFilePicker: () => void;
  initialShowExportControls?: boolean;
}

function summarizeAdjustments(adj: AdjustmentValues): string {
  if (isDefaultAdjustments(adj)) return "Default (no adjustments)";
  const parts: string[] = [];
  if (adj.shadows !== 0) parts.push(`Shadows ${adj.shadows > 0 ? `+${adj.shadows}` : adj.shadows}`);
  if (adj.highlights !== 0) parts.push(`Highlights ${adj.highlights > 0 ? `+${adj.highlights}` : adj.highlights}`);
  if (adj.whites !== 0) parts.push(`Whites ${adj.whites > 0 ? `+${adj.whites}` : adj.whites}`);
  if (adj.blacks !== 0) parts.push(`Blacks ${adj.blacks > 0 ? `+${adj.blacks}` : adj.blacks}`);
  if (adj.vibrance !== 0) parts.push(`Vibrance ${adj.vibrance > 0 ? `+${adj.vibrance}` : adj.vibrance}`);
  if (adj.clarity !== 0) parts.push(`Clarity ${adj.clarity > 0 ? `+${adj.clarity}` : adj.clarity}`);
  if (adj.dehaze !== 0) parts.push(`Dehaze ${adj.dehaze > 0 ? `+${adj.dehaze}` : adj.dehaze}`);
  if (adj.brightness !== 0) parts.push(`Brightness ${adj.brightness > 0 ? `+${adj.brightness}` : adj.brightness}`);
  if (adj.contrast !== 0) parts.push(`Contrast ${adj.contrast > 0 ? `+${adj.contrast}` : adj.contrast}`);
  if (adj.saturation !== 0) parts.push(`Saturation ${adj.saturation > 0 ? `+${adj.saturation}` : adj.saturation}`);
  if (adj.exposure !== 0) parts.push(`Exposure ${adj.exposure > 0 ? `+${adj.exposure}` : adj.exposure}`);
  if (adj.temperature !== 0) parts.push(`Warmth ${adj.temperature > 0 ? `+${adj.temperature}` : adj.temperature}`);
  if (adj.tint !== 0) parts.push(`Tint ${adj.tint > 0 ? `+${adj.tint}` : adj.tint}`);
  if (adj.grayscale) parts.push("Grayscale");
  if (adj.vignette > 0) parts.push(`Vignette ${adj.vignette}%`);
  if (adj.blur > 0) parts.push(`Blur ${adj.blur}px`);
  if (adj.pixelate > 1) parts.push(`Pixelate ${adj.pixelate}px`);
  if (!isDefaultLevels(adj.levels)) parts.push("Levels");
  if (!isDefaultCurves(adj.curves)) parts.push("Curves");
  if (!isDefaultHsl(adj.hsl)) parts.push("HSL");
  if (!isDefaultLut(adj.lut) && adj.lut) parts.push(`LUT: ${adj.lut.name} (${adj.lut.intensity}%)`);
  return parts.join(" · ");
}

function formatLabel(format: ExportFormat, quality: number): string {
  if (format === "image/png") return "PNG (Lossless)";
  if (format === "image/jpeg") return `JPEG (${quality}%)`;
  if (format === "image/avif") return `AVIF (${quality}%)`;
  return `WebP (${quality}%)`;
}

function bgModeLabel(bgMode: BatchBgMode): string {
  if (bgMode === "white") return "White";
  if (bgMode === "black") return "Black";
  if (bgMode === "custom") return "Custom";
  return "Transparent";
}


const NAMING_TOKEN_CHIPS: readonly { label: string; token: string }[] = [
  { label: "+ Name", token: "{name}" },
  { label: "+ Seq", token: "{seq}" },
  { label: "+ Date", token: "{date}" },
  { label: "+ Preset", token: "{preset}" },
  { label: "+ W×H", token: "{w}x{h}" },
  { label: "+ Format", token: "{format}" }
];

const ENHANCE_ADD_ORDER: BatchEnhanceMode[] = [
  "colorize",
  "denoise",
  "face_restore",
  "span2x",
  "sharpen",
  "span4x",
  "sharpen_grain"
];

export function BatchWorkspace({
  items,
  recipe,
  presets,
  activePresetId,
  colorPresets,
  lutLibrary,
  engine,
  running,
  busy = false,
  zipping,
  progressPct,
  etaLabel,
  onAddFiles,
  onToggleItemIncluded = () => {},
  onSetItemsIncluded = () => {},
  onRemoveSelected = () => {},
  onRemoveItem,
  onRetryItem,
  onRetryFailed,
  onOpenInStudio,
  onPreviewItem,
  onClearQueue,
  onRecipeChange,
  onSelectPreset,
  onSavePreset,
  onDeletePreset,
  onExportRecipeBundle,
  onImportRecipeBundle,
  onImportLutFile,
  onDownloadItem,
  onRunBatch,
  onCancelBatch,
  onDownloadZip,
  onOpenFilePicker,
  initialShowExportControls = false
}: BatchWorkspaceProps) {
  const [dragOver, setDragOver] = useState(false);
  const [showColorSliders, setShowColorSliders] = useState(false);
  const [showTransformControls, setShowTransformControls] = useState(false);
  const [showWatermarkControls, setShowWatermarkControls] = useState(false);
  const [showExportControls, setShowExportControls] = useState(initialShowExportControls);
  const namingTemplateInputRef = useRef<HTMLInputElement | null>(null);
  const [expandedStepId, setExpandedStepId] = useState<string | null>(
    recipe.enhancement.steps[0]?.id ?? null
  );
  const [logoUploadError, setLogoUploadError] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const recipeBundleInputRef = useRef<HTMLInputElement | null>(null);
  const batchLutInputRef = useRef<HTMLInputElement | null>(null);
  const batchLutReattachInputRef = useRef<HTMLInputElement | null>(null);
  const [recipeBundleError, setRecipeBundleError] = useState<string | null>(null);
  const [batchLutError, setBatchLutError] = useState<string | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [statusFilter, setStatusFilter] = useState<BatchStatusFilter>("all");
  const masterCheckboxRef = useRef<HTMLInputElement | null>(null);
  const clearQueueBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelClearBtnRef = useRef<HTMLButtonElement | null>(null);
  const restoreClearFocusRef = useRef(false);
  const [widthDraft, setWidthDraft] = useState(String(recipe.transform.width));
  const [heightDraft, setHeightDraft] = useState(String(recipe.transform.height));
  const [avifBackend, setAvifBackend] = useState<AvifEncoderBackend | null>(() =>
    getCachedAvifEncoderBackend()
  );

  useEffect(() => {
    if (recipe.export.format !== "image/avif") return;
    const cached = getCachedAvifEncoderBackend();
    if (cached) {
      setAvifBackend(cached);
      return;
    }
    let cancelled = false;
    detectAvifEncoderBackend().then(backend => {
      if (!cancelled) {
        setAvifBackend(backend);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [recipe.export.format]);

  useEffect(() => {
    setWidthDraft(String(recipe.transform.width));
  }, [recipe.transform.width]);

  useEffect(() => {
    setHeightDraft(String(recipe.transform.height));
  }, [recipe.transform.height]);

  function commitWidthDraft() {
    const nextW = parseDimensionDraft(widthDraft, recipe.transform.width);
    setWidthDraft(String(nextW));
    if (nextW !== recipe.transform.width) {
      updateRecipe("transform", { width: nextW });
    }
  }

  function commitHeightDraft() {
    const nextH = parseDimensionDraft(heightDraft, recipe.transform.height);
    setHeightDraft(String(nextH));
    if (nextH !== recipe.transform.height) {
      updateRecipe("transform", { height: nextH });
    }
  }

  const targetSizeSupported = isTargetSizeSupported(recipe.export.format);
  const transparencySupported = isTransparencySupported(recipe.export.format);
  const [attributionPresets, setAttributionPresets] = useState<AttributionPreset[]>(() =>
    loadAttributionPresets()
  );
  const [batchKeywordsDraft, setBatchKeywordsDraft] = useState(() =>
    (recipe.export.attributionOverrides?.keywords ?? []).join(", ")
  );

  useEffect(() => {
    return subscribeAttributionPresets(() => {
      setAttributionPresets(loadAttributionPresets());
    });
  }, []);

  useEffect(() => {
    const joined = (recipe.export.attributionOverrides?.keywords ?? []).join(", ");
    const parsedDraft = batchKeywordsDraft
      .split(",")
      .map(s => s.trim())
      .filter(Boolean);
    const currentKw = recipe.export.attributionOverrides?.keywords ?? [];
    if (
      parsedDraft.length !== currentKw.length ||
      parsedDraft.some((val, idx) => val !== currentKw[idx])
    ) {
      setBatchKeywordsDraft(joined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipe.export.attributionOverrides?.keywords]);

  const batchAuthoredCount = countAuthoredMetadataTags(recipe.export.attributionOverrides);

  function updateBatchAttributionField(patch: Partial<UserMetadataOverrides>) {
    const nextOverrides: UserMetadataOverrides = {
      ...(recipe.export.attributionOverrides ?? {}),
      ...patch
    };
    const hasAny = countAuthoredMetadataTags(nextOverrides) > 0;
    updateRecipe("export", {
      attributionPresetId: undefined,
      attributionOverrides: hasAny ? nextOverrides : undefined
    });
  }

  function handleSelectBatchAttributionPreset(presetId: string) {
    if (!presetId) {
      updateRecipe("export", {
        attributionPresetId: undefined,
        attributionOverrides: undefined
      });
      setBatchKeywordsDraft("");
      return;
    }
    const preset = attributionPresets.find(p => p.id === presetId);
    if (!preset) return;
    const tags: UserMetadataOverrides = {
      ...(preset.tags.creator ? { creator: preset.tags.creator } : {}),
      ...(preset.tags.copyright ? { copyright: preset.tags.copyright } : {}),
      ...(preset.tags.caption ? { caption: preset.tags.caption } : {}),
      ...(preset.tags.dateTaken ? { dateTaken: preset.tags.dateTaken } : {}),
      ...(preset.tags.keywords && preset.tags.keywords.length > 0
        ? { keywords: [...preset.tags.keywords] }
        : {})
    };
    setBatchKeywordsDraft((tags.keywords ?? []).join(", "));
    updateRecipe("export", {
      attributionPresetId: preset.id,
      attributionOverrides: countAuthoredMetadataTags(tags) > 0 ? tags : undefined
    });
  }
  const activePresetName = useMemo(
    () => presets.find(p => p.id === activePresetId)?.name,
    [presets, activePresetId]
  );
  const liveZipPreviewPath = useMemo(() => {
    const firstItem = items[0];
    const scale = computeCumulativeUpscaleFactor(recipe);
    let previewWidth = 1080;
    let previewHeight = 1080;
    if (firstItem) {
      if (firstItem.outputWidth && firstItem.outputHeight) {
        previewWidth = firstItem.outputWidth;
        previewHeight = firstItem.outputHeight;
      } else if (recipe.transform.enabled && recipe.transform.resizeEnabled) {
        previewWidth = recipe.transform.width;
        previewHeight = recipe.transform.height;
      } else if (firstItem.width > 0 && firstItem.height > 0) {
        previewWidth = Math.round(firstItem.width * scale);
        previewHeight = Math.round(firstItem.height * scale);
      }
    } else if (recipe.transform.enabled && recipe.transform.resizeEnabled) {
      previewWidth = recipe.transform.width;
      previewHeight = recipe.transform.height;
    }
    return buildTemplatedOutputPath({
      originalName: firstItem?.name ?? "product-shot.jpg",
      template: resolveEffectiveNamingTemplate(recipe.export),
      format: recipe.export.format,
      queueIndex: 0,
      sequenceStart: recipe.export.sequenceStart,
      sequencePad: recipe.export.sequencePad,
      presetName: activePresetName,
      width: previewWidth,
      height: previewHeight
    });
  }, [items, recipe, activePresetName]);

  function insertNamingToken(token: string) {
    if (running) return;
    const current = resolveEffectiveNamingTemplate(recipe.export);
    const input = namingTemplateInputRef.current;
    let next = current;
    let nextCaret = current.length + token.length;
    if (
      input &&
      typeof input.selectionStart === "number" &&
      typeof input.selectionEnd === "number"
    ) {
      const start = input.selectionStart;
      const end = input.selectionEnd;
      next = `${current.slice(0, start)}${token}${current.slice(end)}`;
      nextCaret = Math.min(MAX_NAMING_TEMPLATE_LENGTH, start + token.length);
    } else {
      next = `${current}${token}`;
      nextCaret = Math.min(MAX_NAMING_TEMPLATE_LENGTH, next.length);
    }
    const clamped = next.slice(0, MAX_NAMING_TEMPLATE_LENGTH);
    updateRecipe("export", { namingTemplate: clamped });
    if (input) {
      requestAnimationFrame(() => {
        input.focus();
        input.setSelectionRange(nextCaret, nextCaret);
      });
    }
  }

  const cancelClearConfirmation = useCallback(() => {
    restoreClearFocusRef.current = true;
    setConfirmingClear(false);
  }, []);

  useEffect(() => {
    if (confirmingClear) {
      restoreClearFocusRef.current = false;
      cancelClearBtnRef.current?.focus();
      return;
    }
    if (restoreClearFocusRef.current) {
      restoreClearFocusRef.current = false;
      clearQueueBtnRef.current?.focus();
    }
  }, [confirmingClear]);

  useEffect(() => {
    if (running || items.length === 0) {
      restoreClearFocusRef.current = false;
      setConfirmingClear(false);
    }
  }, [running, items.length]);

  const currentRecipeHash = useMemo(() => computeRecipeHash(recipe), [recipe]);

  // Preset save UI state
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [confirmingDeletePreset, setConfirmingDeletePreset] = useState(false);

  useEffect(() => {
    if (!confirmingDeletePreset) return;
    const timer = setTimeout(() => setConfirmingDeletePreset(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmingDeletePreset]);

  useEffect(() => {
    if (!confirmingDeletePreset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setConfirmingDeletePreset(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirmingDeletePreset]);

  // Custom hex draft input so users can type partial hex codes smoothly
  const [customHexDraft, setCustomHexDraft] = useState(recipe.export.customBg.toUpperCase());
  useEffect(() => {
    setCustomHexDraft(recipe.export.customBg.toUpperCase());
  }, [recipe.export.customBg]);

  // Before/After preview modal state
  const [previewItemId, setPreviewItemId] = useState<string | null>(null);
  const [previewBeforeUrl, setPreviewBeforeUrl] = useState<string | null>(null);
  const [previewSplit, setPreviewSplit] = useState(50);
  const [exportingComparison, setExportingComparison] = useState(false);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const draggingSplitRef = useRef(false);

  const previewItem =
    previewItemId
      ? items.find(i => i.id === previewItemId && i.status === "done" && Boolean(i.outputBlob)) ?? null
      : null;

  async function handlePreviewClick(item: BatchQueueItem) {
    if (running) return;
    const isDoneAndFresh =
      item.status === "done" &&
      Boolean(item.outputBlob) &&
      !isBatchItemOutdated(item, currentRecipeHash);
    if (isDoneAndFresh) {
      setPreviewItemId(item.id);
      return;
    }
    const ok = await onPreviewItem(item.id);
    if (ok) {
      setPreviewItemId(item.id);
    }
  }

  useEffect(() => {
    setComparisonError(null);
    if (!previewItem || !isSupportedImageFile(previewItem.file)) {
      setPreviewBeforeUrl(null);
      return;
    }
    setPreviewSplit(50);

    if (isNativeRasterFile(previewItem.file)) {
      const url = URL.createObjectURL(previewItem.file);
      setPreviewBeforeUrl(url);
      return () => {
        URL.revokeObjectURL(url);
      };
    }

    const controller = new AbortController();
    let activeUrl: string | null = null;
    setPreviewBeforeUrl(null);

    void renderImagePreviewUrl(previewItem.file, {
      signal: controller.signal,
      maxDim: 1600
    })
      .then(url => {
        if (controller.signal.aborted) {
          URL.revokeObjectURL(url);
          return;
        }
        activeUrl = url;
        setPreviewBeforeUrl(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setPreviewBeforeUrl(null);
        }
      });

    return () => {
      controller.abort();
      if (activeUrl) {
        URL.revokeObjectURL(activeUrl);
      }
    };
  }, [previewItem]);

  async function handleDownloadComparison(item: BatchQueueItem) {
    if (!item.outputBlob || exportingComparison) return;
    setExportingComparison(true);
    setComparisonError(null);
    let beforeCanvas: HTMLCanvasElement | null = null;
    let afterCanvas: HTMLCanvasElement | null = null;
    let composedCanvas: HTMLCanvasElement | null = null;
    try {
      [beforeCanvas, afterCanvas] = await Promise.all([
        decodeBlobToCanvas(item.file),
        decodeBlobToCanvas(item.outputBlob)
      ]);
      const exportSettings = recipe.export;
      const bgColor =
        exportSettings.format === "image/jpeg" && exportSettings.bgMode === "transparent"
          ? "#ffffff"
          : exportSettings.bgMode === "transparent"
          ? "transparent"
          : exportSettings.bgMode === "white"
          ? "#ffffff"
          : exportSettings.bgMode === "black"
          ? "#000000"
          : exportSettings.customBg;
      composedCanvas = composeComparisonCanvas(beforeCanvas, afterCanvas, {
        layout: "split",
        splitPct: clampSplitPercent(previewSplit),
        showLabels: true,
        beforeLabel: "BEFORE",
        afterLabel: "AFTER",
        bgColor
      });
      const quality =
        exportSettings.format === "image/png"
          ? undefined
          : Math.max(10, Math.min(100, Math.round(exportSettings.quality))) / 100;
      const blob = await encodeCanvas(
        composedCanvas,
        exportSettings.format,
        quality,
        exportSettings.format === "image/avif"
          ? { avifSpeed: exportSettings.avifSpeed }
          : undefined
      );
      const ext = extensionForFormat(exportSettings.format);
      const baseName = (item.outputName || item.name).replace(/\.[^.]+$/, "") || "batch-item";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${baseName}-comparison.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      setComparisonError("Could not export comparison image.");
    } finally {
      releaseCanvas(composedCanvas);
      releaseCanvas(beforeCanvas);
      releaseCanvas(afterCanvas);
      setExportingComparison(false);
    }
  }

  useEffect(() => {
    if (!confirmingClear) return;
    const onKeyDown = (e: KeyboardEvent) => {
      handleBatchClearConfirmKeyDown(e, {
        confirmingClear,
        previewOpen: Boolean(previewItem),
        onCancelClear: cancelClearConfirmation
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [confirmingClear, previewItem, cancelClearConfirmation]);

  useEffect(() => {
    if (!previewItem) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setPreviewItemId(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [previewItem]);

  function updateSplitFromClientX(clientX: number) {
    const el = splitContainerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(4, Math.min(96, ((clientX - rect.left) / rect.width) * 100));
    setPreviewSplit(pct);
  }

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (!draggingSplitRef.current) return;
      updateSplitFromClientX(e.clientX);
    };
    const onPointerUp = () => {
      draggingSplitRef.current = false;
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
    };
  }, []);
  const filterCounts = useMemo(() => computeBatchFilterCounts(items), [items]);
  const visibleItems = useMemo(
    () => items.filter(item => matchesBatchStatusFilter(item, statusFilter)),
    [items, statusFilter]
  );
  const visibleIncludedCount = visibleItems.filter(isBatchItemIncluded).length;
  const allVisibleIncluded = visibleItems.length > 0 && visibleIncludedCount === visibleItems.length;
  const someVisibleIncluded =
    visibleIncludedCount > 0 && visibleIncludedCount < visibleItems.length;
  const visibleSelectedIds = visibleItems.filter(isBatchItemIncluded).map(item => item.id);

  useEffect(() => {
    if (masterCheckboxRef.current) {
      masterCheckboxRef.current.indeterminate = someVisibleIncluded;
    }
  }, [someVisibleIncluded]);

  const includedItems = items.filter(isBatchItemIncluded);
  const includedCount = includedItems.length;
  const completedCount = filterCounts.done;
  const outdatedCount = items.filter(i => isBatchItemOutdated(i, currentRecipeHash)).length;
  const includedCompletedCount = includedItems.filter(
    i => i.status === "done" && Boolean(i.outputBlob)
  ).length;
  const includedOutdatedCount = includedItems.filter(i =>
    isBatchItemOutdated(i, currentRecipeHash)
  ).length;
  const failedCount = filterCounts.failed;
  const includedPendingCount = includedItems.filter(
    i => i.status !== "done" || isBatchItemOutdated(i, currentRecipeHash)
  ).length;
  const runCount = includedPendingCount > 0 ? includedPendingCount : includedCount;
  const allReadyForZip =
    includedCount > 0 &&
    includedCompletedCount === includedCount &&
    includedOutdatedCount === 0 &&
    !running;
  const actionsDisabled = running || busy;

  const builtInPresets = presets.filter(p => p.builtIn);
  const userPresets = presets.filter(p => !p.builtIn);
  const activePreset = presets.find(p => p.id === activePresetId);
  const canDeleteActivePreset = Boolean(activePreset && !activePreset.builtIn);

  useEffect(() => {
    setConfirmingDeletePreset(false);
  }, [running, activePresetId, canDeleteActivePreset, savingPreset]);

  function updateRecipe<K extends keyof BatchRecipe>(key: K, patch: Partial<BatchRecipe[K]>) {
    onRecipeChange({
      ...recipe,
      [key]: { ...recipe[key], ...patch }
    });
  }

  function updateAdj(patch: Partial<AdjustmentValues>) {
    onRecipeChange({
      ...recipe,
      color: {
        ...recipe.color,
        enabled: true,
        adjustments: { ...recipe.color.adjustments, ...patch }
      }
    });
  }

  function resetBatchAdj(key: NumericAdjustmentKey) {
    if (running) return;
    const defaultVal = getDefaultAdjustmentValue(key);
    if (recipe.color.adjustments[key] === defaultVal) return;
    updateAdj({ [key]: defaultVal });
  }

  function updateTransform(patch: Partial<BatchRecipe["transform"]>) {
    onRecipeChange({
      ...recipe,
      transform: {
        ...recipe.transform,
        enabled: true,
        ...patch
      }
    });
  }

  function updateEnhancementSteps(nextSteps: BatchEnhanceStep[], enabled = recipe.enhancement.enabled) {
    updateRecipe("enhancement", { enabled, steps: nextSteps });
  }

  function addEnhancementStep() {
    if (recipe.enhancement.steps.length >= BATCH_MAX_ENHANCEMENT_STEPS) return;
    const usedModes = new Set(recipe.enhancement.steps.map(s => s.mode));
    const nextMode = ENHANCE_ADD_ORDER.find(m => !usedModes.has(m)) ?? "span2x";
    const step = createBatchEnhanceStep(nextMode);
    updateEnhancementSteps([...recipe.enhancement.steps, step], true);
    setExpandedStepId(step.id);
  }

  function updateEnhancementStep(stepId: string, patch: Partial<BatchEnhanceStep>) {
    updateEnhancementSteps(
      recipe.enhancement.steps.map(step => (step.id === stepId ? { ...step, ...patch } : step))
    );
  }

  function moveEnhancementStep(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= recipe.enhancement.steps.length) return;
    const next = [...recipe.enhancement.steps];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    updateEnhancementSteps(next);
  }

  function removeEnhancementStep(stepId: string) {
    const next = recipe.enhancement.steps.filter(step => step.id !== stepId);
    updateEnhancementSteps(next);
    if (expandedStepId === stepId) {
      setExpandedStepId(next[0]?.id ?? null);
    }
  }

  async function handleLogoFileSelected(file: File | null) {
    if (!file) return;
    setLogoUploadError(null);
    try {
      const prepared = await prepareWatermarkLogoDataUrl(file);
      updateRecipe("watermark", {
        enabled: true,
        kind: "logo",
        logoDataUrl: prepared.dataUrl,
        logoName: prepared.name
      });
    } catch (err) {
      setLogoUploadError(err instanceof Error ? err.message : "Could not load logo image.");
    }
  }

  function commitCustomHex(raw: string) {
    const withHash = raw.trim().startsWith("#") ? raw.trim() : `#${raw.trim()}`;
    const normalized = normalizeHexColor(withHash, recipe.export.customBg);
    setCustomHexDraft(normalized.toUpperCase());
    if (normalized !== recipe.export.customBg) {
      updateRecipe("export", { customBg: normalized });
    }
  }

  function submitSavePreset() {
    const trimmed = presetNameInput.trim();
    if (!trimmed) return;
    onSavePreset(trimmed);
    setPresetNameInput("");
    setSavingPreset(false);
  }

  const transformSummary = (() => {
    const parts: string[] = [];
    if (recipe.transform.resizeEnabled) {
      const modeLabel =
        recipe.transform.mode === "fit" ? "Fit" : recipe.transform.mode === "fill" ? "Fill" : "Stretch";
      parts.push(`${recipe.transform.width} × ${recipe.transform.height} (${modeLabel})`);
    }
    if (recipe.transform.rotateDeg !== 0) parts.push(`Rotate ${recipe.transform.rotateDeg}°`);
    if (recipe.transform.flipH) parts.push("Flip H");
    if (recipe.transform.flipV) parts.push("Flip V");
    return parts.length > 0 ? parts.join(" · ") : "Original dimensions";
  })();

  return (
    <div className="studio-body batch-body">
      {/* Left: Batch Queue Stage */}
      <section
        className={`batch-stage ${dragOver ? "drag-over" : ""}`}
        aria-label="Batch image queue"
        onDragOver={e => {
          e.preventDefault();
          if (!running) setDragOver(true);
        }}
        onDragLeave={e => {
          if (e.currentTarget === e.target) setDragOver(false);
        }}
        onDrop={e => {
          e.preventDefault();
          setDragOver(false);
          if (running) return;
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onAddFiles(e.dataTransfer.files);
          }
        }}
      >
        <div className="batch-stage-head">
          <span>
            BATCH QUEUE · {items.length} {items.length === 1 ? "ITEM" : "ITEMS"}
          </span>
          <div className="batch-head-actions">
            {failedCount > 0 && (
              <button
                type="button"
                className="subtle batch-retry-failed-btn"
                onClick={onRetryFailed}
                disabled={actionsDisabled}
              >
                Retry failed ({failedCount})
              </button>
            )}
            {confirmingClear ? (
              <div className="batch-confirm-group">
                <button
                  type="button"
                  className="batch-confirm-btn"
                  onClick={() => {
                    restoreClearFocusRef.current = false;
                    setConfirmingClear(false);
                    onClearQueue();
                  }}
                  disabled={running}
                >
                  Confirm clear
                </button>
                <button
                  ref={cancelClearBtnRef}
                  type="button"
                  className="batch-text-btn"
                  onClick={cancelClearConfirmation}
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                ref={clearQueueBtnRef}
                type="button"
                className="batch-text-btn"
                onClick={() => setConfirmingClear(true)}
                disabled={running || items.length === 0}
              >
                Clear queue
              </button>
            )}
          </div>
        </div>

        {items.length > 0 && (
          <div className="batch-filter-bar" data-purpose="queue-filter-bar">
            <div className="batch-filter-bar-left">
              <label className="batch-select-all">
                <input
                  ref={masterCheckboxRef}
                  type="checkbox"
                  className={`batch-checkbox${someVisibleIncluded ? " indeterminate" : ""}`}
                  checked={allVisibleIncluded}
                  disabled={running || visibleItems.length === 0}
                  onChange={() => {
                    if (running || visibleItems.length === 0) return;
                    onSetItemsIncluded(
                      visibleItems.map(item => item.id),
                      !allVisibleIncluded
                    );
                  }}
                />
                <span>
                  {includedCount} of {items.length} selected
                </span>
              </label>

              <div
                className="batch-filter-pills"
                role="group"
                aria-label="Filter queue by status"
              >
                {(
                  [
                    { key: "all", label: "All", count: filterCounts.all },
                    { key: "queued", label: "Queued", count: filterCounts.queued },
                    { key: "done", label: "Done", count: filterCounts.done },
                    { key: "failed", label: "Failed", count: filterCounts.failed },
                    { key: "skipped", label: "Skipped", count: filterCounts.skipped }
                  ] as const
                ).map(pill => (
                  <button
                    key={pill.key}
                    type="button"
                    className={`batch-filter-pill${statusFilter === pill.key ? " active" : ""}`}
                    aria-pressed={statusFilter === pill.key}
                    onClick={() => setStatusFilter(pill.key)}
                  >
                    {pill.label} {pill.count}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              className="batch-text-btn batch-remove-selected-btn"
              onClick={() => onRemoveSelected(visibleSelectedIds)}
              disabled={running || visibleSelectedIds.length === 0}
            >
              Remove selected
            </button>
          </div>
        )}

        {includedOutdatedCount > 0 && (
          <div className="batch-notice-bar" role="status">
            <span className="batch-notice-dot" aria-hidden="true" />
            <span>
              Recipe changed. {includedOutdatedCount} selected completed{" "}
              {includedOutdatedCount === 1 ? "image is" : "images are"} outdated. Re-run selected items to export a consistent ZIP.
            </span>
          </div>
        )}

        <div className="batch-queue-list">
          {items.length === 0 ? (
            <div
              className="batch-empty"
              onClick={onOpenFilePicker}
              role="button"
              tabIndex={0}
              onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") onOpenFilePicker();
              }}
            >
              <div className="upload-icon">↥</div>
              <strong>Drop multiple images here</strong>
              <span>or click + Add images above · PNG, JPG, WEBP, BMP, RAW, TIFF, SVG</span>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="batch-filter-empty" role="status">
              <span>No {statusFilter} items in the queue.</span>
              <button
                type="button"
                className="subtle batch-filter-reset-btn"
                onClick={() => setStatusFilter("all")}
              >
                Show all items
              </button>
            </div>
          ) : (
            visibleItems.map(item => {
              const isIncluded = isBatchItemIncluded(item);
              const isProcessing = item.status === "processing";
              const isDone = item.status === "done" && Boolean(item.outputBlob);
              const isOutdated = isBatchItemOutdated(item, currentRecipeHash);
              const isQueued = item.status === "queued";
              const isError = item.status === "error";
              const isCancelled = item.status === "cancelled";
              const canPreview = isDone || isQueued;
              const displayThumb = isDone && item.outputThumbnailUrl ? item.outputThumbnailUrl : item.thumbnailUrl;

              return (
                <div
                  key={item.id}
                  className={`batch-row ${isProcessing ? "active" : ""} ${isError ? "error" : ""} ${!isIncluded ? "skipped" : ""}`}
                >
                  <div className="batch-row-left">
                    <input
                      type="checkbox"
                      className="batch-checkbox batch-row-checkbox"
                      checked={isIncluded}
                      disabled={running}
                      aria-label={`Include ${item.name}`}
                      onChange={() => onToggleItemIncluded(item.id)}
                    />
                    {displayThumb ? (
                      <button
                        type="button"
                        className={`batch-thumb-btn ${canPreview && !running ? "clickable" : ""}`}
                        onClick={() => {
                          if (canPreview && !running) void handlePreviewClick(item);
                        }}
                        disabled={!canPreview || running}
                        aria-label={canPreview ? `Preview ${item.name}` : `${item.name} thumbnail`}
                        title={canPreview ? `Preview ${item.name}` : undefined}
                      >
                        <img
                          src={displayThumb}
                          alt={`${item.name} ${isDone ? "output " : ""}thumbnail`}
                          className="batch-thumb batch-checker"
                        />
                      </button>
                    ) : (
                      <div className="batch-thumb batch-thumb-placeholder">IMG</div>
                    )}
                    <div className="batch-row-meta">
                      <div className="batch-row-name" title={item.name}>
                        {item.name}
                      </div>
                      <div className="batch-row-dims">
                        {isDone && item.outputWidth && item.outputHeight
                          ? `${item.outputWidth} × ${item.outputHeight}`
                          : item.width > 0 && item.height > 0
                          ? `${item.width} × ${item.height}`
                          : "Unknown size"}
                        {" · "}
                        {formatBytes(isDone && item.outputSize ? item.outputSize : item.fileSize)}
                      </div>
                      {isError && item.error && (
                        <div className="batch-row-error-msg" role="alert">
                          {item.error}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="batch-row-right">
                    {isDone && (
                      <>
                        {!isIncluded ? (
                          <span className="batch-status-pill skipped">Skipped</span>
                        ) : isOutdated ? (
                          <span className="batch-status outdated">Outdated</span>
                        ) : (
                          <span className="batch-status-pill done">Done</span>
                        )}
                        <button
                          type="button"
                          className="subtle batch-preview-btn"
                          onClick={() => {
                            void handlePreviewClick(item);
                          }}
                          disabled={running}
                          aria-label={`Preview ${item.name}`}
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          className="subtle batch-icon-btn"
                          onClick={() => onDownloadItem(item.id)}
                          aria-label={`Download ${item.outputName || item.name}`}
                          title={`Download ${item.outputName || item.name}`}
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
                          </svg>
                        </button>
                      </>
                    )}

                    {isProcessing && (
                      <div className="batch-progress-wrap">
                        <span className="batch-status processing">
                          {item.stageLabel || `Processing · ${item.progress}%`}
                        </span>
                        <div className="batch-progress-track">
                          <div
                            className="batch-progress-fill"
                            style={{ width: `${Math.max(4, Math.min(100, item.progress))}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {isQueued && (
                      <>
                        {!isIncluded ? (
                          <span className="batch-status-pill skipped">Skipped</span>
                        ) : (
                          <span className="batch-status queued">Queued</span>
                        )}
                        <button
                          type="button"
                          className="subtle batch-preview-btn queued-preview"
                          onClick={() => {
                            void handlePreviewClick(item);
                          }}
                          disabled={running}
                          aria-label={`Preview ${item.name}`}
                        >
                          Preview
                        </button>
                      </>
                    )}

                    {isCancelled && (
                      !isIncluded ? (
                        <span className="batch-status-pill skipped">Skipped</span>
                      ) : (
                        <span className="batch-status cancelled">Cancelled</span>
                      )
                    )}

                    {isError && (
                      <span className="batch-status error">
                        <span className="batch-dot error" />
                        Failed
                      </span>
                    )}

                    {(isError || isCancelled) && (
                      <button
                        type="button"
                        className="subtle batch-retry-btn"
                        onClick={() => onRetryItem(item.id)}
                        disabled={actionsDisabled}
                        title={`Retry ${item.name}`}
                      >
                        Retry
                      </button>
                    )}

                    {!isProcessing && (
                      <button
                        type="button"
                        className="subtle batch-studio-btn"
                        onClick={() => onOpenInStudio(item.id)}
                        disabled={actionsDisabled}
                        title={`Open ${item.name} in Studio`}
                      >
                        Open in Studio<SrOnly>: {item.name}</SrOnly>
                      </button>
                    )}

                    <button
                      type="button"
                      className="batch-remove-btn"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => onRemoveItem(item.id)}
                      disabled={isProcessing}
                      title={isProcessing ? "Cancel batch to remove active item" : `Remove ${item.name}`}
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Floating Before / After Preview Modal centered over the batch queue */}
        {previewItem && previewItem.outputThumbnailUrl && (
          <div
            className="batch-preview-backdrop"
            role="presentation"
            onClick={() => setPreviewItemId(null)}
          >
            <div
              className="batch-preview-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="batch-preview-title"
              onClick={e => e.stopPropagation()}
            >
              <div className="batch-preview-head">
                <div className="batch-preview-title-wrap">
                  <strong id="batch-preview-title">{previewItem.name}</strong>
                  <span className="batch-preview-dims">
                    {previewItem.outputWidth ?? previewItem.width} × {previewItem.outputHeight ?? previewItem.height}
                  </span>
                </div>
                <span className="batch-preview-tag">BEFORE / AFTER</span>
              </div>

              <div
                ref={splitContainerRef}
                className="batch-split-stage batch-checker"
                onPointerDown={e => {
                  draggingSplitRef.current = true;
                  updateSplitFromClientX(e.clientX);
                }}
                role="slider"
                tabIndex={0}
                aria-label="Before and after comparison divider"
                aria-valuemin={4}
                aria-valuemax={96}
                aria-valuenow={Math.round(previewSplit)}
                onKeyDown={e => {
                  if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    setPreviewSplit(s => Math.max(4, s - 4));
                  } else if (e.key === "ArrowRight") {
                    e.preventDefault();
                    setPreviewSplit(s => Math.min(96, s + 4));
                  }
                }}
              >
                {/* After layer (processed output on checkerboard) */}
                <img
                  src={previewItem.outputThumbnailUrl}
                  alt={`Processed output of ${previewItem.name}`}
                  className="batch-split-img"
                  draggable={false}
                />
                <span className="batch-split-badge after">
                  {recipe.cutout.enabled ? "Cutout" : "After"}
                </span>

                {/* Before layer (original image clipped to left side) */}
                {previewBeforeUrl && (
                  <div
                    className="batch-split-before"
                    style={{ clipPath: `inset(0 ${100 - previewSplit}% 0 0)` }}
                  >
                    <img
                      src={previewBeforeUrl}
                      alt={`Original ${previewItem.name}`}
                      className="batch-split-img"
                      draggable={false}
                    />
                    <span className="batch-split-badge before">Original</span>
                  </div>
                )}

                {/* Vertical split handle */}
                <div className="batch-split-handle" style={{ left: `${previewSplit}%` }}>
                  <div className="batch-split-knob" aria-hidden="true">↔</div>
                </div>
              </div>

              <div className="batch-preview-foot">
                {comparisonError && (
                  <span className="batch-preview-error" role="alert">
                    {comparisonError}
                  </span>
                )}
                <button
                  type="button"
                  className="subtle batch-preview-action"
                  disabled={!previewItem.outputBlob || exportingComparison}
                  onClick={() => void handleDownloadComparison(previewItem)}
                >
                  {exportingComparison ? "Exporting…" : "Download comparison"}
                </button>
                <button
                  type="button"
                  className="subtle batch-preview-action"
                  onClick={() => {
                    const targetId = previewItem.id;
                    setPreviewItemId(null);
                    onOpenInStudio(targetId);
                  }}
                  disabled={actionsDisabled}
                >
                  Open in Studio
                </button>
                <button
                  type="button"
                  className="primary batch-preview-action"
                  disabled={exportingComparison}
                  onClick={() => onDownloadItem(previewItem.id)}
                >
                  Download file
                </button>
                <button
                  type="button"
                  className="subtle batch-preview-action"
                  onClick={() => setPreviewItemId(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="batch-stage-foot">
          <span className="batch-stage-engine">
            <span className={`batch-dot ${running ? "done" : ""}`} aria-hidden="true" />
            Processing locally · {engine === "webgpu" ? "GPU" : "CPU"}
          </span>
          {running && progressPct !== null && (
            <div
              className="batch-foot-progress"
              role="progressbar"
              aria-label="Overall batch progress"
              aria-valuenow={progressPct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div className="batch-progress-track">
                <div
                  className="batch-progress-fill"
                  style={{ width: `${Math.max(4, Math.min(100, progressPct))}%` }}
                />
              </div>
              <span className="batch-foot-telemetry">
                {progressPct}%{etaLabel ? ` · ${etaLabel}` : ""}
              </span>
            </div>
          )}
          <span className="batch-stage-count">
            {completedCount} of {items.length} completed
            {outdatedCount > 0 ? ` · ${outdatedCount} outdated` : ""}
            {failedCount > 0 ? ` · ${failedCount} failed` : ""}
          </span>
        </div>
      </section>

      {/* Right: Batch Recipe Inspector */}
      <aside className="inspector batch-inspector" aria-label="Batch recipe settings">
        <div className="batch-recipe-scroll">
          <div className="batch-recipe-heading">BATCH RECIPE</div>

          {/* Preset Bar */}
          <div className="batch-preset-bar">
            <select
              aria-label="Batch recipe preset"
              className="batch-preset-select"
              value={activePresetId}
              disabled={running}
              onChange={e => {
                if (e.target.value) onSelectPreset(e.target.value);
              }}
            >
              <option value="">Custom recipe</option>
              <optgroup label="Starter presets">
                {builtInPresets.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
              {userPresets.length > 0 && (
                <optgroup label="Saved presets">
                  {userPresets.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <button
              type="button"
              className="subtle batch-preset-btn"
              disabled={running}
              onClick={() => {
                setPresetNameInput(activePreset && !activePreset.builtIn ? activePreset.name : "");
                setSavingPreset(v => !v);
              }}
            >
              Save
            </button>
            {canDeleteActivePreset && (
              confirmingDeletePreset ? (
                <div className="batch-confirm-group">
                  <button
                    type="button"
                    className="batch-confirm-btn"
                    disabled={running}
                    onClick={() => {
                      setConfirmingDeletePreset(false);
                      onDeletePreset(activePresetId);
                    }}
                  >
                    Confirm delete
                  </button>
                  <button
                    type="button"
                    className="batch-text-btn"
                    onClick={() => setConfirmingDeletePreset(false)}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="batch-remove-btn"
                  disabled={running}
                  aria-label={`Delete preset ${activePreset?.name ?? ""}`}
                  title="Delete saved preset"
                  onClick={() => setConfirmingDeletePreset(true)}
                >
                  ×
                </button>
              )
            )}
          </div>

          <div className="batch-preset-transfer-row">
            <input
              ref={recipeBundleInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              aria-label="Import batch recipe JSON bundle"
              onChange={e => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file) return;
                setRecipeBundleError(null);
                void onImportRecipeBundle(file).catch(err => {
                  setRecipeBundleError(
                    err instanceof Error ? err.message : "Failed to import batch recipe bundle."
                  );
                });
              }}
            />
            <button
              type="button"
              className="subtle small-btn"
              disabled={running}
              onClick={() => recipeBundleInputRef.current?.click()}
              title="Import a batch recipe and any embedded 3D LUTs from a JSON bundle"
            >
              Import Recipe
            </button>
            <button
              type="button"
              className="subtle small-btn"
              disabled={running}
              onClick={() => {
                setRecipeBundleError(null);
                void onExportRecipeBundle();
              }}
              title="Export the current batch recipe and referenced 3D LUT as a portable JSON bundle"
            >
              Export Recipe
            </button>
          </div>

          {recipeBundleError && (
            <div className="lut-error-banner" role="alert">
              {recipeBundleError}
            </div>
          )}

          {savingPreset && (
            <form
              className="batch-preset-save-row"
              onSubmit={e => {
                e.preventDefault();
                submitSavePreset();
              }}
            >
              <input
                type="text"
                aria-label="New preset name"
                placeholder="Preset name…"
                value={presetNameInput}
                maxLength={60}
                autoFocus
                onChange={e => setPresetNameInput(e.target.value)}
              />
              <button
                type="submit"
                className="primary small-btn"
                disabled={!presetNameInput.trim()}
              >
                Save
              </button>
              <button
                type="button"
                className="subtle small-btn"
                onClick={() => setSavingPreset(false)}
              >
                Cancel
              </button>
            </form>
          )}

          {/* Card 1: Background Cutout */}
          <div className={`insp-section batch-card ${!recipe.cutout.enabled ? "batch-card-off" : ""}`}>
            <div className="batch-card-head">
              <span className="insp-title">Background Cutout</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.cutout.enabled}
                aria-label="Toggle Background Cutout"
                className={`batch-switch ${recipe.cutout.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("cutout", { enabled: !recipe.cutout.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            {recipe.cutout.enabled ? (
              <div className="insp-sub">
                <label className="slider-field">
                  <span>
                    Edge Threshold <b>{(recipe.cutout.threshold / 100).toFixed(2)}</b>
                  </span>
                  <input
                    type="range"
                    aria-label="Cutout edge threshold"
                    min={0}
                    max={100}
                    value={recipe.cutout.threshold}
                    disabled={running}
                    onChange={e => updateRecipe("cutout", { threshold: Number(e.target.value) })}
                  />
                </label>
                <label className="slider-field">
                  <span>
                    Feather <b>{recipe.cutout.feather.toFixed(1)} px</b>
                  </span>
                  <input
                    type="range"
                    aria-label="Cutout feather radius"
                    min={0}
                    max={10}
                    step={0.5}
                    value={recipe.cutout.feather}
                    disabled={running}
                    onChange={e => updateRecipe("cutout", { feather: Number(e.target.value) })}
                  />
                </label>
                <label className="slider-field">
                  <span>
                    Shift edge{" "}
                    <b>
                      {(recipe.cutout.shiftEdge ?? 0) > 0
                        ? `+${recipe.cutout.shiftEdge ?? 0}px`
                        : `${recipe.cutout.shiftEdge ?? 0}px`}
                    </b>
                  </span>
                  <input
                    type="range"
                    aria-label="Cutout shift edge"
                    min={-10}
                    max={10}
                    step={1}
                    value={recipe.cutout.shiftEdge ?? 0}
                    disabled={running}
                    onChange={e => updateRecipe("cutout", { shiftEdge: Number(e.target.value) })}
                  />
                </label>
                <label className="slider-field">
                  <span>
                    Decontaminate colors <b>{recipe.cutout.decontaminate ?? 0}%</b>
                  </span>
                  <input
                    type="range"
                    aria-label="Cutout decontaminate colors"
                    min={0}
                    max={100}
                    step={1}
                    value={recipe.cutout.decontaminate ?? 0}
                    disabled={running}
                    onChange={e => updateRecipe("cutout", { decontaminate: Number(e.target.value) })}
                  />
                </label>

                {(() => {
                  const outline = recipe.cutout.outline ?? { enabled: false, width: 10, color: "#ffffff", opacity: 100 };
                  const trim = recipe.cutout.trimToSubject ?? { enabled: false, padding: 24 };
                  return (
                    <>
                      <div className="batch-sub-divider" />
                      <div className="batch-card-head">
                        <span className="batch-sub-label">Sticker Outline</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={outline.enabled}
                          aria-label="Toggle Batch Sticker Outline"
                          className={`batch-switch ${outline.enabled ? "on" : ""}`}
                          onClick={() =>
                            updateRecipe("cutout", {
                              outline: { ...outline, enabled: !outline.enabled }
                            })
                          }
                          disabled={running}
                        >
                          <span className="batch-switch-knob" />
                        </button>
                      </div>
                      {outline.enabled && (
                        <div className="cutout-mode-panel">
                          <label className="slider-field">
                            <span>
                              Width <b>{outline.width} px</b>
                            </span>
                            <input
                              type="range"
                              aria-label="Batch sticker outline width"
                              min={1}
                              max={64}
                              value={outline.width}
                              disabled={running}
                              onChange={e =>
                                updateRecipe("cutout", {
                                  outline: { ...outline, width: Number(e.target.value) }
                                })
                              }
                            />
                          </label>
                          <div className="cutout-solid-presets">
                            <button
                              type="button"
                              className={`tool-btn ${outline.color.toLowerCase() === "#ffffff" ? "active" : ""}`}
                              onClick={() =>
                                updateRecipe("cutout", {
                                  outline: { ...outline, color: "#ffffff" }
                                })
                              }
                              disabled={running}
                            >
                              White
                            </button>
                            <button
                              type="button"
                              className={`tool-btn ${outline.color.toLowerCase() === "#000000" ? "active" : ""}`}
                              onClick={() =>
                                updateRecipe("cutout", {
                                  outline: { ...outline, color: "#000000" }
                                })
                              }
                              disabled={running}
                            >
                              Black
                            </button>
                            <label className="cutout-swatch-field" title="Custom outline color">
                              <span>Color</span>
                              <span className="cutout-swatch-val">
                                <code>{outline.color.toUpperCase()}</code>
                                <input
                                  type="color"
                                  aria-label="Batch sticker outline color"
                                  value={outline.color}
                                  disabled={running}
                                  onChange={e =>
                                    updateRecipe("cutout", {
                                      outline: { ...outline, color: e.target.value }
                                    })
                                  }
                                />
                              </span>
                            </label>
                          </div>
                          <label className="slider-field">
                            <span>
                              Opacity <b>{outline.opacity}%</b>
                            </span>
                            <input
                              type="range"
                              aria-label="Batch sticker outline opacity"
                              min={0}
                              max={100}
                              value={outline.opacity}
                              disabled={running}
                              onChange={e =>
                                updateRecipe("cutout", {
                                  outline: { ...outline, opacity: Number(e.target.value) }
                                })
                              }
                            />
                          </label>
                        </div>
                      )}

                      <div className="batch-sub-divider" />
                      <div className="batch-card-head">
                        <span className="batch-sub-label">Trim to Subject</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={trim.enabled}
                          aria-label="Toggle Batch Trim to Subject"
                          className={`batch-switch ${trim.enabled ? "on" : ""}`}
                          onClick={() =>
                            updateRecipe("cutout", {
                              trimToSubject: { ...trim, enabled: !trim.enabled }
                            })
                          }
                          disabled={running}
                        >
                          <span className="batch-switch-knob" />
                        </button>
                      </div>
                      {trim.enabled && (
                        <div className="cutout-mode-panel">
                          <label className="slider-field">
                            <span>
                              Padding <b>{trim.padding} px</b>
                            </span>
                            <input
                              type="range"
                              aria-label="Batch trim padding"
                              min={0}
                              max={128}
                              value={trim.padding}
                              disabled={running}
                              onChange={e =>
                                updateRecipe("cutout", {
                                  trimToSubject: { ...trim, padding: Number(e.target.value) }
                                })
                              }
                            />
                          </label>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            ) : (
              <p className="batch-card-summary">{BATCH_CUTOUT_SUMMARY}</p>
            )}
          </div>

          {/* Card 2: Enhancement */}
          <div className={`insp-section batch-card ${!recipe.enhancement.enabled ? "batch-card-off" : ""}`}>
            <div className="batch-card-head">
              <span className="insp-title">Enhancement</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.enhancement.enabled}
                aria-label="Toggle Enhancement"
                className={`batch-switch ${recipe.enhancement.enabled ? "on" : ""}`}
                onClick={() => {
                  const nextEnabled = !recipe.enhancement.enabled;
                  if (nextEnabled && recipe.enhancement.steps.length === 0) {
                    const step = createBatchEnhanceStep("span2x");
                    updateEnhancementSteps([step], true);
                    setExpandedStepId(step.id);
                  } else {
                    updateRecipe("enhancement", { enabled: nextEnabled });
                  }
                }}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            {!recipe.enhancement.enabled ? (
              <p className="batch-card-summary">Off · skipped on run</p>
            ) : (
              <div className="batch-step-list">
                {recipe.enhancement.steps.map((step, index) => {
                  const isExpanded = expandedStepId === step.id;
                  return (
                    <div
                      key={step.id}
                      className={`batch-step-item ${isExpanded ? "expanded" : ""} ${!step.enabled ? "disabled" : ""}`}
                    >
                      <div className="batch-step-row">
                        <input
                          type="checkbox"
                          className="batch-step-check"
                          aria-label={`Enable step ${index + 1}`}
                          checked={step.enabled}
                          disabled={running}
                          onChange={e => updateEnhancementStep(step.id, { enabled: e.target.checked })}
                        />
                        <button
                          type="button"
                          className="batch-step-title-btn"
                          aria-expanded={isExpanded}
                          disabled={running}
                          onClick={() => setExpandedStepId(isExpanded ? null : step.id)}
                        >
                          <span className="batch-step-label">
                            {index + 1}. {getEnhanceModeLabel(step.mode)}
                          </span>
                        </button>
                        <div className="batch-step-actions">
                          <button
                            type="button"
                            className="batch-step-icon-btn"
                            aria-label={`Move step ${index + 1} up`}
                            title="Move up"
                            disabled={running || index === 0}
                            onClick={() => moveEnhancementStep(index, -1)}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M5 15l7-7 7 7" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className="batch-step-icon-btn"
                            aria-label={`Move step ${index + 1} down`}
                            title="Move down"
                            disabled={running || index === recipe.enhancement.steps.length - 1}
                            onClick={() => moveEnhancementStep(index, 1)}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M19 9l-7 7-7-7" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            className="batch-step-icon-btn danger"
                            aria-label={`Remove step ${index + 1}`}
                            title="Remove step"
                            disabled={running}
                            onClick={() => removeEnhancementStep(step.id)}
                          >
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <path d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      </div>
                      {isExpanded && (
                        <div className="batch-step-body">
                          <select
                            aria-label={`Enhancement model for step ${index + 1}`}
                            className="full-select"
                            value={step.mode}
                            disabled={running}
                            onChange={e =>
                              updateEnhancementStep(step.id, { mode: e.target.value as BatchEnhanceMode })
                            }
                          >
                            {ENHANCE_MODE_ORDER.map(mode => (
                              <option key={mode} value={mode}>
                                {getEnhanceModeLabel(mode)}
                              </option>
                            ))}
                          </select>
                          {(step.mode === "colorize" || step.mode === "denoise" || step.mode === "face_restore") && (
                            <div className="insp-sub">
                              {step.mode === "colorize" && (
                                <label className="slider-field">
                                  <span>
                                    Saturation <b>{step.saturationAmount}%</b>
                                  </span>
                                  <input
                                    type="range"
                                    aria-label={`Step ${index + 1} saturation`}
                                    min={0}
                                    max={150}
                                    value={step.saturationAmount}
                                    disabled={running}
                                    onChange={e =>
                                      updateEnhancementStep(step.id, { saturationAmount: Number(e.target.value) })
                                    }
                                  />
                                </label>
                              )}
                              {step.mode === "face_restore" && (
                                <label className="slider-field">
                                  <span>
                                    Fidelity <b>{step.fidelityAmount}%</b>
                                  </span>
                                  <input
                                    type="range"
                                    aria-label={`Step ${index + 1} fidelity`}
                                    min={0}
                                    max={100}
                                    value={step.fidelityAmount}
                                    disabled={running}
                                    onChange={e =>
                                      updateEnhancementStep(step.id, { fidelityAmount: Number(e.target.value) })
                                    }
                                  />
                                </label>
                              )}
                              <label className="slider-field">
                                <span>
                                  Blend <b>{step.blendAmount}%</b>
                                </span>
                                <input
                                  type="range"
                                  aria-label={`Step ${index + 1} blend`}
                                  min={0}
                                  max={100}
                                  value={step.blendAmount}
                                  disabled={running}
                                  onChange={e =>
                                    updateEnhancementStep(step.id, { blendAmount: Number(e.target.value) })
                                  }
                                />
                              </label>
                            </div>
                          )}
                          {(step.mode === "sharpen" || step.mode === "sharpen_grain") && (
                            <div className="insp-sub">
                              <label className="slider-field">
                                <span>
                                  Strength <b>{step.detailAmount}%</b>
                                </span>
                                <input
                                  type="range"
                                  aria-label={`Step ${index + 1} strength`}
                                  min={0}
                                  max={100}
                                  value={step.detailAmount}
                                  disabled={running}
                                  onChange={e =>
                                    updateEnhancementStep(step.id, { detailAmount: Number(e.target.value) })
                                  }
                                />
                              </label>
                              {step.mode === "sharpen_grain" && (
                                <label className="slider-field">
                                  <span>
                                    Grain <b>{step.grainAmount}%</b>
                                  </span>
                                  <input
                                    type="range"
                                    aria-label={`Step ${index + 1} grain`}
                                    min={0}
                                    max={100}
                                    value={step.grainAmount}
                                    disabled={running}
                                    onChange={e =>
                                      updateEnhancementStep(step.id, { grainAmount: Number(e.target.value) })
                                    }
                                  />
                                </label>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  className="batch-add-step-btn"
                  disabled={running || recipe.enhancement.steps.length >= BATCH_MAX_ENHANCEMENT_STEPS}
                  onClick={addEnhancementStep}
                >
                  {recipe.enhancement.steps.length >= BATCH_MAX_ENHANCEMENT_STEPS
                    ? `Maximum ${BATCH_MAX_ENHANCEMENT_STEPS} steps reached`
                    : "+ Add enhancement step"}
                </button>
              </div>
            )}
          </div>

          {/* Card 3: Color & Tone */}
          <div className={`insp-section batch-card ${!recipe.color.enabled ? "batch-card-off" : ""}`}>
            <div className="batch-card-head">
              <span className="insp-title">Color &amp; Tone</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.color.enabled}
                aria-label="Toggle Color & Tone"
                className={`batch-switch ${recipe.color.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("color", { enabled: !recipe.color.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            <p className="batch-card-summary">
              {recipe.color.enabled ? summarizeAdjustments(recipe.color.adjustments) : "Off · skipped on run"}
            </p>
            <div className="preset-bar">
              <select
                aria-label="Batch color preset"
                className="full-select"
                value={findMatchingPresetId(recipe.color.adjustments, colorPresets)}
                disabled={running}
                onChange={e => {
                  const id = e.target.value;
                  if (!id) {
                    updateRecipe("color", { adjustments: { ...DEFAULT_ADJUSTMENTS } });
                    return;
                  }
                  const preset = colorPresets.find(p => p.id === id);
                  if (preset) {
                    updateRecipe("color", {
                      enabled: true,
                      adjustments: sanitizeAdjustments(preset.adjustments)
                    });
                  }
                }}
              >
                <option value="">
                  {isDefaultAdjustments(recipe.color.adjustments) ? "Preset: Default" : "Preset: Custom"}
                </option>
                <optgroup label="Built-in Presets">
                  {colorPresets.filter(p => p.builtIn).map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </optgroup>
                {colorPresets.some(p => !p.builtIn) && (
                  <optgroup label="Saved Presets">
                    {colorPresets.filter(p => !p.builtIn).map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
            {(() => {
              const activeBatchLut = recipe.color.adjustments.lut;
              const matchedBatchLut = activeBatchLut
                ? lutLibrary.find(item => item.id === activeBatchLut.id) ?? null
                : null;
              const missingBatchLut = Boolean(activeBatchLut?.id && !matchedBatchLut);
              return (
                <div className="batch-lut-box">
                  <input
                    ref={batchLutInputRef}
                    type="file"
                    accept=".cube"
                    className="sr-only"
                    aria-label="Import .cube 3D LUT for batch color"
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      setBatchLutError(null);
                      void onImportLutFile(file).catch(err => {
                        setBatchLutError(
                          err instanceof Error ? err.message : "Failed to import .cube LUT."
                        );
                      });
                    }}
                  />
                  <input
                    ref={batchLutReattachInputRef}
                    type="file"
                    accept=".cube"
                    className="sr-only"
                    aria-label="Re-attach missing .cube LUT for batch color"
                    onChange={e => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file || !activeBatchLut?.id) return;
                      setBatchLutError(null);
                      void onImportLutFile(file, { targetId: activeBatchLut.id }).catch(err => {
                        setBatchLutError(
                          err instanceof Error ? err.message : "Failed to re-attach .cube LUT."
                        );
                      });
                    }}
                  />
                  <div className="lut-select-row">
                    <select
                      aria-label="Batch 3D LUT"
                      className="full-select"
                      value={matchedBatchLut ? matchedBatchLut.id : ""}
                      disabled={running}
                      onChange={e => {
                        const nextId = e.target.value;
                        setBatchLutError(null);
                        if (!nextId) {
                          const nextAdj = { ...recipe.color.adjustments };
                          delete nextAdj.lut;
                          updateRecipe("color", { adjustments: nextAdj });
                          return;
                        }
                        const chosen = lutLibrary.find(item => item.id === nextId);
                        if (chosen) {
                          updateRecipe("color", {
                            enabled: true,
                            adjustments: {
                              ...recipe.color.adjustments,
                              lut: {
                                id: chosen.id,
                                name: chosen.name,
                                contentHash: chosen.contentHash,
                                intensity: activeBatchLut ? activeBatchLut.intensity : 100
                              }
                            }
                          });
                        }
                      }}
                    >
                      <option value="">3D LUT: None</option>
                      {lutLibrary.map(item => (
                        <option key={item.id} value={item.id}>
                          3D LUT: {item.name} ({item.size}³)
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="subtle small-btn"
                      disabled={running}
                      onClick={() => batchLutInputRef.current?.click()}
                      title="Import a .cube 3D LUT into your library and apply to this batch recipe"
                    >
                      .cube
                    </button>
                  </div>
                  {missingBatchLut && activeBatchLut && (
                    <div className="lut-warning-badge" role="status">
                      <span>Missing LUT: {activeBatchLut.name}</span>
                      <button
                        type="button"
                        className="link-btn"
                        disabled={running}
                        onClick={() => batchLutReattachInputRef.current?.click()}
                      >
                        Re-attach .cube
                      </button>
                    </div>
                  )}
                  {batchLutError && (
                    <div className="lut-error-banner" role="alert">
                      {batchLutError}
                    </div>
                  )}
                  {activeBatchLut && (
                    <label className="slider-field">
                      <span>
                        LUT Intensity <b>{activeBatchLut.intensity}%</b>
                      </span>
                      <input
                        type="range"
                        aria-label="Batch LUT Intensity"
                        min={0}
                        max={100}
                        value={activeBatchLut.intensity}
                        disabled={running}
                        onChange={e =>
                          updateRecipe("color", {
                            enabled: true,
                            adjustments: {
                              ...recipe.color.adjustments,
                              lut: {
                                ...activeBatchLut,
                                intensity: Number(e.target.value)
                              }
                            }
                          })
                        }
                      />
                    </label>
                  )}
                </div>
              );
            })()}
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowColorSliders(v => !v)}
              disabled={running}
            >
              {showColorSliders ? "▾ Hide color controls" : "▸ Edit color & tone"}
            </button>
            {showColorSliders && (
              <div className="insp-sub">
                <div className="row-inputs">
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={recipe.color.adjustments.grayscale}
                      disabled={running}
                      onChange={e => updateAdj({ grayscale: e.target.checked })}
                    />
                    Grayscale
                  </label>
                  <button
                    type="button"
                    className="subtle small-btn"
                    disabled={running}
                    onClick={() => updateRecipe("color", { adjustments: { ...DEFAULT_ADJUSTMENTS } })}
                  >
                    Reset
                  </button>
                </div>
                <div className="tone-group-label">Tone Recovery</div>
                <div className="adj-sliders">
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("shadows")}>
                    Shadows <b>{recipe.color.adjustments.shadows}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.shadows} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ shadows: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("shadows"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("highlights")}>
                    Highlights <b>{recipe.color.adjustments.highlights}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.highlights} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ highlights: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("highlights"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("whites")}>
                    Whites <b>{recipe.color.adjustments.whites}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.whites} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ whites: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("whites"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("blacks")}>
                    Blacks <b>{recipe.color.adjustments.blacks}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.blacks} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ blacks: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("blacks"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("vibrance")}>
                    Vibrance <b>{recipe.color.adjustments.vibrance}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.vibrance} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ vibrance: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("vibrance"); }} />
                  </label>
                </div>
                <div className="tone-group-label">Presence</div>
                <div className="adj-sliders">
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("clarity")}>
                    Clarity <b>{recipe.color.adjustments.clarity}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.clarity} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ clarity: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("clarity"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("dehaze")}>
                    Dehaze <b>{recipe.color.adjustments.dehaze}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.dehaze} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ dehaze: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("dehaze"); }} />
                  </label>
                </div>
                <div className="adj-sliders">
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("brightness")}>
                    Brightness <b>{recipe.color.adjustments.brightness}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.brightness} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ brightness: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("brightness"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("contrast")}>
                    Contrast <b>{recipe.color.adjustments.contrast}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.contrast} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ contrast: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("contrast"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("saturation")}>
                    Saturation <b>{recipe.color.adjustments.saturation}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.saturation} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ saturation: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("saturation"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("exposure")}>
                    Exposure <b>{recipe.color.adjustments.exposure}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.exposure} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ exposure: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("exposure"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("temperature")}>
                    Warmth <b>{recipe.color.adjustments.temperature}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.temperature} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ temperature: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("temperature"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("tint")}>
                    Tint <b>{recipe.color.adjustments.tint}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.tint} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ tint: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("tint"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("vignette")}>
                    Vignette <b>{recipe.color.adjustments.vignette}%</b>
                    <input type="range" min={0} max={100} value={recipe.color.adjustments.vignette} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ vignette: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("vignette"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("blur")}>
                    Blur <b>{recipe.color.adjustments.blur}px</b>
                    <input type="range" min={0} max={20} value={recipe.color.adjustments.blur} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ blur: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("blur"); }} />
                  </label>
                  <label title="Double-click to reset" onDoubleClick={() => resetBatchAdj("pixelate")}>
                    Pixelate <b>{recipe.color.adjustments.pixelate}px</b>
                    <input type="range" min={1} max={40} value={recipe.color.adjustments.pixelate} disabled={running} title="Double-click to reset" onChange={e => updateAdj({ pixelate: Number(e.target.value) })} onDoubleClick={e => { e.stopPropagation(); resetBatchAdj("pixelate"); }} />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Card 4: Resize & Rotate */}
          <div className={`insp-section batch-card ${!recipe.transform.enabled ? "batch-card-off" : ""}`}>
            <div className="batch-card-head">
              <span className="insp-title">Resize &amp; Rotate</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.transform.enabled}
                aria-label="Toggle Resize & Rotate"
                className={`batch-switch ${recipe.transform.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("transform", { enabled: !recipe.transform.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            <p className="batch-card-summary">
              {recipe.transform.enabled ? transformSummary : "Off · skipped on run"}
            </p>
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowTransformControls(v => !v)}
              disabled={running}
            >
              {showTransformControls ? "▾ Hide resize & rotate" : "▸ Edit dimensions & rotation"}
            </button>
            {showTransformControls && (
              <div className="insp-sub">
                <label className="check-pill">
                  <input
                    type="checkbox"
                    checked={recipe.transform.resizeEnabled}
                    disabled={running}
                    onChange={e => updateTransform({ resizeEnabled: e.target.checked })}
                  />
                  Resize output
                </label>
                {recipe.transform.resizeEnabled && (
                  <>
                    <div className="row-inputs">
                      <input
                        type="number"
                        aria-label="Resize width"
                        min={1}
                        max={8192}
                        value={widthDraft}
                        disabled={running}
                        onChange={e => setWidthDraft(e.target.value)}
                        onBlur={commitWidthDraft}
                        onKeyDown={e => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitWidthDraft();
                          }
                        }}
                      />
                      <span>×</span>
                      <input
                        type="number"
                        aria-label="Resize height"
                        min={1}
                        max={8192}
                        value={heightDraft}
                        disabled={running}
                        onChange={e => setHeightDraft(e.target.value)}
                        onBlur={commitHeightDraft}
                        onKeyDown={e => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            commitHeightDraft();
                          }
                        }}
                      />
                    </div>
                    <select
                      aria-label="Resize mode"
                      className="full-select"
                      value={recipe.transform.mode}
                      disabled={running}
                      onChange={e => updateTransform({ mode: e.target.value as ResizeMode })}
                    >
                      <option value="fit">Fit (preserve aspect)</option>
                      <option value="fill">Fill (cover &amp; crop)</option>
                      <option value="stretch">Stretch</option>
                    </select>
                  </>
                )}
                <div className="row-inputs">
                  <select
                    aria-label="Rotation angle"
                    value={recipe.transform.rotateDeg}
                    disabled={running}
                    onChange={e => updateTransform({ rotateDeg: Number(e.target.value) as BatchRotateDeg })}
                  >
                    <option value={0}>Rotate 0°</option>
                    <option value={90}>Rotate 90°</option>
                    <option value={180}>Rotate 180°</option>
                    <option value={270}>Rotate 270°</option>
                  </select>
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={recipe.transform.flipH}
                      disabled={running}
                      onChange={e => updateTransform({ flipH: e.target.checked })}
                    />
                    Flip H
                  </label>
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={recipe.transform.flipV}
                      disabled={running}
                      onChange={e => updateTransform({ flipV: e.target.checked })}
                    />
                    Flip V
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Card 5: Watermark */}
          <div className={`insp-section batch-card ${!recipe.watermark.enabled ? "batch-card-off" : ""}`}>
            <div className="batch-card-head">
              <span className="insp-title">Watermark</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.watermark.enabled}
                aria-label="Toggle Watermark"
                className={`batch-switch ${recipe.watermark.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("watermark", { enabled: !recipe.watermark.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            {!recipe.watermark.enabled ? (
              <p className="batch-card-summary">Off · skipped on run</p>
            ) : (
              <>
                <div className="batch-segmented" role="group" aria-label="Watermark type">
                  {(["text", "logo"] as BatchWatermarkKind[]).map(kind => (
                    <button
                      key={kind}
                      type="button"
                      className={`batch-seg-btn ${recipe.watermark.kind === kind ? "active" : ""}`}
                      aria-pressed={recipe.watermark.kind === kind}
                      disabled={running}
                      onClick={() => updateRecipe("watermark", { kind })}
                    >
                      {kind === "text" ? "Text" : "Logo"}
                    </button>
                  ))}
                </div>

                {recipe.watermark.kind === "text" ? (
                  <input
                    type="text"
                    aria-label="Watermark text"
                    className="batch-wm-input"
                    value={recipe.watermark.text}
                    placeholder="Watermark text…"
                    maxLength={120}
                    disabled={running}
                    onChange={e => updateRecipe("watermark", { text: e.target.value })}
                  />
                ) : (
                  <div className="batch-logo-picker">
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/webp"
                      aria-label="Upload watermark logo"
                      className="sr-only"
                      disabled={running}
                      onChange={e => {
                        const file = e.target.files?.[0] ?? null;
                        e.target.value = "";
                        void handleLogoFileSelected(file);
                      }}
                    />
                    {recipe.watermark.logoDataUrl ? (
                      <div className="batch-logo-chip">
                        <div className="batch-logo-chip-left">
                          <img
                            src={recipe.watermark.logoDataUrl}
                            alt={`${recipe.watermark.logoName || "Logo"} preview`}
                            className="batch-logo-thumb batch-checker"
                          />
                          <span className="batch-logo-name" title={recipe.watermark.logoName || "logo.png"}>
                            {recipe.watermark.logoName || "logo.png"}
                          </span>
                        </div>
                        <div className="batch-logo-chip-actions">
                          <button
                            type="button"
                            className="batch-logo-replace-btn"
                            disabled={running}
                            onClick={() => logoInputRef.current?.click()}
                          >
                            Replace
                          </button>
                          <button
                            type="button"
                            className="batch-step-icon-btn danger"
                            aria-label="Clear watermark logo"
                            title="Clear logo"
                            disabled={running}
                            onClick={() => {
                              setLogoUploadError(null);
                              updateRecipe("watermark", { logoDataUrl: "", logoName: "" });
                            }}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="batch-add-step-btn"
                        disabled={running}
                        onClick={() => logoInputRef.current?.click()}
                      >
                        + Upload PNG or WebP logo
                      </button>
                    )}
                    {logoUploadError && (
                      <div className="batch-row-error-msg" role="alert">
                        {logoUploadError}
                      </div>
                    )}
                  </div>
                )}

                <div className="batch-segmented" role="group" aria-label="Watermark layout">
                  {(["single", "tiled"] as BatchWatermarkLayout[]).map(layout => (
                    <button
                      key={layout}
                      type="button"
                      className={`batch-seg-btn ${recipe.watermark.layout === layout ? "active" : ""}`}
                      aria-pressed={recipe.watermark.layout === layout}
                      disabled={running}
                      onClick={() => updateRecipe("watermark", { layout })}
                    >
                      {layout === "single" ? "Single" : "Tiled"}
                    </button>
                  ))}
                </div>

                {recipe.watermark.kind === "logo" && (
                  <div className="insp-sub">
                    <label className="slider-field">
                      <span>
                        Scale <b>{recipe.watermark.logoScale}%</b>
                      </span>
                      <input
                        type="range"
                        aria-label="Watermark logo scale"
                        min={5}
                        max={100}
                        value={recipe.watermark.logoScale}
                        disabled={running}
                        onChange={e => updateRecipe("watermark", { logoScale: Number(e.target.value) })}
                      />
                    </label>
                    <label className="slider-field">
                      <span>
                        Opacity <b>{recipe.watermark.opacity}%</b>
                      </span>
                      <input
                        type="range"
                        aria-label="Watermark opacity"
                        min={5}
                        max={100}
                        value={recipe.watermark.opacity}
                        disabled={running}
                        onChange={e => updateRecipe("watermark", { opacity: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                )}

                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setShowWatermarkControls(v => !v)}
                  disabled={running}
                >
                  {showWatermarkControls
                    ? "▾ Hide watermark options"
                    : recipe.watermark.layout === "tiled"
                    ? "▸ Tile spacing, angle & style"
                    : "▸ Position, size & style"}
                </button>
                {showWatermarkControls && (
                  <div className="insp-sub">
                    {recipe.watermark.layout === "single" ? (
                      <label className="field">
                        Position
                        <select
                          aria-label="Watermark position"
                          value={recipe.watermark.position}
                          disabled={running}
                          onChange={e =>
                            updateRecipe("watermark", { position: e.target.value as BatchWatermarkPosition })
                          }
                        >
                          <option value="bottom-right">Bottom Right</option>
                          <option value="bottom-left">Bottom Left</option>
                          <option value="bottom-center">Bottom Center</option>
                          <option value="top-right">Top Right</option>
                          <option value="top-left">Top Left</option>
                          <option value="top-center">Top Center</option>
                          <option value="center">Center</option>
                        </select>
                      </label>
                    ) : (
                      <>
                        <label className="slider-field">
                          <span>
                            Tile Spacing <b>{recipe.watermark.tileSpacing}%</b>
                          </span>
                          <input
                            type="range"
                            aria-label="Watermark tile spacing"
                            min={50}
                            max={300}
                            value={recipe.watermark.tileSpacing}
                            disabled={running}
                            onChange={e => updateRecipe("watermark", { tileSpacing: Number(e.target.value) })}
                          />
                        </label>
                        <label className="slider-field">
                          <span>
                            Tile Angle <b>{recipe.watermark.tileAngle}°</b>
                          </span>
                          <input
                            type="range"
                            aria-label="Watermark tile angle"
                            min={-45}
                            max={45}
                            value={recipe.watermark.tileAngle}
                            disabled={running}
                            onChange={e => updateRecipe("watermark", { tileAngle: Number(e.target.value) })}
                          />
                        </label>
                      </>
                    )}
                    {recipe.watermark.kind === "text" && (
                      <>
                        <label className="slider-field">
                          <span>
                            Font Size <b>{recipe.watermark.fontSize}</b>
                          </span>
                          <input
                            type="range"
                            aria-label="Watermark font size"
                            min={12}
                            max={120}
                            value={recipe.watermark.fontSize}
                            disabled={running}
                            onChange={e => updateRecipe("watermark", { fontSize: Number(e.target.value) })}
                          />
                        </label>
                        <label className="slider-field">
                          <span>
                            Opacity <b>{recipe.watermark.opacity}%</b>
                          </span>
                          <input
                            type="range"
                            aria-label="Watermark opacity"
                            min={5}
                            max={100}
                            value={recipe.watermark.opacity}
                            disabled={running}
                            onChange={e => updateRecipe("watermark", { opacity: Number(e.target.value) })}
                          />
                        </label>
                        <div className="batch-wm-colors">
                          <label className="batch-color-chip">
                            <span>Fill</span>
                            <input
                              type="color"
                              aria-label="Watermark fill color"
                              value={normalizeHexColor(recipe.watermark.color, "#ffffff")}
                              disabled={running}
                              onChange={e => updateRecipe("watermark", { color: e.target.value })}
                            />
                          </label>
                          <label className="batch-color-chip">
                            <span>Stroke</span>
                            <input
                              type="color"
                              aria-label="Watermark stroke color"
                              value={
                                recipe.watermark.strokeColor === "none"
                                  ? "#000000"
                                  : normalizeHexColor(recipe.watermark.strokeColor, "#000000")
                              }
                              disabled={running || recipe.watermark.strokeColor === "none"}
                              onChange={e => updateRecipe("watermark", { strokeColor: e.target.value })}
                            />
                          </label>
                          <label className="check-pill">
                            <input
                              type="checkbox"
                              checked={recipe.watermark.strokeColor !== "none"}
                              disabled={running}
                              onChange={e =>
                                updateRecipe("watermark", {
                                  strokeColor: e.target.checked ? "#000000" : "none"
                                })
                              }
                            />
                            Outline
                          </label>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Card 6: Export Settings */}
          <div className="insp-section batch-card">
            <div className="batch-card-head">
              <span className="insp-title">Export Settings</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowExportControls(v => !v)}
                disabled={running}
              >
                {showExportControls ? "Done" : "Edit"}
              </button>
            </div>
            <div className="batch-kv-list">
              <div className="batch-kv">
                <span>Background / Alpha</span>
                {recipe.export.bgMode === "custom" ? (
                  <div className="batch-hex-inline">
                    <span>Custom</span>
                    <input
                      type="color"
                      aria-label="Custom background swatch"
                      className="batch-swatch-input"
                      value={normalizeHexColor(recipe.export.customBg, "#f4f4f5")}
                      disabled={running}
                      onChange={e => updateRecipe("export", { customBg: e.target.value })}
                    />
                    <input
                      type="text"
                      aria-label="Custom background hex"
                      className="batch-hex-text"
                      value={customHexDraft}
                      maxLength={7}
                      disabled={running}
                      onChange={e => {
                        setCustomHexDraft(e.target.value);
                        if (/^#[0-9a-fA-F]{6}$/.test(e.target.value.trim())) {
                          updateRecipe("export", { customBg: e.target.value.trim().toLowerCase() });
                        }
                      }}
                      onBlur={() => commitCustomHex(customHexDraft)}
                    />
                  </div>
                ) : (
                  <b>{bgModeLabel(recipe.export.bgMode)}</b>
                )}
              </div>
              <div className="batch-kv">
                <span>Format</span>
                <b>{formatLabel(recipe.export.format, recipe.export.quality)}</b>
              </div>
              <div className="batch-kv">
                <span>Dimensions</span>
                <b>
                  {recipe.transform.enabled && recipe.transform.resizeEnabled
                    ? `${recipe.transform.width} × ${recipe.transform.height}`
                    : "Source"}
                </b>
              </div>
              <div className="batch-kv batch-kv-output">
                <span>Output</span>
                <b
                  className="accent batch-kv-truncate"
                  title={resolveEffectiveNamingTemplate(recipe.export) || "{name}"}
                >
                  {resolveEffectiveNamingTemplate(recipe.export) || "{name}"}
                </b>
              </div>
              <div className="batch-kv">
                <span>Metadata</span>
                <b>{formatMetadataPolicyShortLabel(recipe.export.metadataPolicy)}</b>
              </div>
              {targetSizeSupported && recipe.export.targetKb && (
                <div className="batch-kv">
                  <span>Target size</span>
                  <b>Under {recipe.export.targetKb} KB</b>
                </div>
              )}
            </div>

            {showExportControls && (
              <div className="insp-sub">
                <label className="field">
                  Format
                  <select
                    aria-label="Export format"
                    value={recipe.export.format}
                    disabled={running}
                    onChange={e => {
                      const nextFormat = e.target.value as ExportFormat;
                      const normalized = normalizeExportOptionsForFormat(nextFormat, {
                        targetKb: recipe.export.targetKb,
                        bgMode: recipe.export.bgMode
                      });
                      updateRecipe("export", {
                        format: nextFormat,
                        targetKb: normalized.targetKb,
                        bgMode: normalized.bgMode
                      });
                    }}
                  >
                    <option value="image/webp">WebP (Modern · Alpha)</option>
                    <option value="image/avif">AVIF (Smallest · Alpha)</option>
                    <option value="image/jpeg">JPEG (Smallest photos)</option>
                    <option value="image/png">PNG (Lossless · Alpha)</option>
                  </select>
                </label>

                {recipe.export.format !== "image/png" && (
                  <label className="slider-field">
                    <span>
                      Quality <b>{recipe.export.quality}%</b>
                    </span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={recipe.export.quality}
                      disabled={running}
                      onChange={e => updateRecipe("export", { quality: Number(e.target.value) })}
                    />
                  </label>
                )}

                {recipe.export.format === "image/avif" && (
                  <div className="avif-encoder-panel">
                    {avifBackend === "wasm" && (
                      <div className="avif-speed-row">
                        <span className="avif-speed-label">Encoding speed</span>
                        <div
                          className="seg-toggle seg-toggle-3 avif-speed-toggle"
                          role="group"
                          aria-label="Batch AVIF encoding speed"
                        >
                          {(["fast", "balanced", "smallest"] as const).map(speedOption => {
                            const activeSpeed = recipe.export.avifSpeed ?? DEFAULT_AVIF_SPEED;
                            return (
                              <button
                                key={speedOption}
                                type="button"
                                className={activeSpeed === speedOption ? "active" : undefined}
                                aria-pressed={activeSpeed === speedOption}
                                disabled={running}
                                onClick={() => updateRecipe("export", { avifSpeed: speedOption })}
                              >
                                {speedOption === "fast"
                                  ? "Fast"
                                  : speedOption === "balanced"
                                  ? "Balanced"
                                  : "Smallest"}
                              </button>
                            );
                          })}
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

                <label className={`field${!targetSizeSupported ? " field-disabled" : ""}`}>
                  Target file size
                  <select
                    aria-label="Target file size"
                    value={targetSizeSupported ? recipe.export.targetKb : ""}
                    disabled={running || !targetSizeSupported}
                    onChange={e => updateRecipe("export", { targetKb: e.target.value })}
                  >
                    <option value="">No limit</option>
                    <option value="500">Under 500 KB</option>
                    <option value="1024">Under 1 MB</option>
                    <option value="2048">Under 2 MB</option>
                  </select>
                  {!targetSizeSupported && (
                    <span className="field-hint">
                      Lossless PNG does not support size limits. Switch to JPEG or WebP.
                    </span>
                  )}
                </label>

                <label className="field">
                  Background / Alpha
                  <select
                    aria-label="Background fill"
                    value={recipe.export.bgMode}
                    disabled={running}
                    onChange={e => updateRecipe("export", { bgMode: e.target.value as BatchBgMode })}
                  >
                    <option value="transparent" disabled={!transparencySupported}>
                      Preserve transparency
                    </option>
                    <option value="white">White (#FFFFFF)</option>
                    <option value="black">Black (#000000)</option>
                    <option value="custom">Custom hex color</option>
                  </select>
                  {!transparencySupported && (
                    <span className="field-hint">
                      JPEG does not support transparency. Transparent areas use a solid fill.
                    </span>
                  )}
                </label>

                {recipe.export.bgMode === "custom" && (
                  <div className="row-inputs">
                    <input
                      type="color"
                      aria-label="Custom backdrop color picker"
                      className="batch-swatch-input"
                      value={normalizeHexColor(recipe.export.customBg, "#f4f4f5")}
                      disabled={running}
                      onChange={e => updateRecipe("export", { customBg: e.target.value })}
                    />
                    <input
                      type="text"
                      aria-label="Custom backdrop hex input"
                      value={customHexDraft}
                      maxLength={7}
                      disabled={running}
                      placeholder="#F4F4F5"
                      onChange={e => {
                        setCustomHexDraft(e.target.value);
                        if (/^#[0-9a-fA-F]{6}$/.test(e.target.value.trim())) {
                          updateRecipe("export", { customBg: e.target.value.trim().toLowerCase() });
                        }
                      }}
                      onBlur={() => commitCustomHex(customHexDraft)}
                    />
                  </div>
                )}

                <label className="field">
                  Metadata policy
                  <select
                    aria-label="Batch metadata policy"
                    value={recipe.export.metadataPolicy}
                    disabled={running}
                    onChange={e =>
                      updateRecipe("export", {
                        metadataPolicy: e.target.value as MetadataPolicy
                      })
                    }
                  >
                    <option value="strip_gps">Strip GPS / Preserve Safe</option>
                    <option value="preserve_all">Preserve All Metadata</option>
                    <option value="strip_all">Strip All Metadata</option>
                  </select>
                  <span className="field-hint">
                    {formatMetadataPolicyDescription(
                      recipe.export.metadataPolicy,
                      recipe.export.format
                    )}
                  </span>
                  {recipe.export.metadataPolicy === "strip_all" &&
                    batchAuthoredCount > 0 &&
                    recipe.export.format !== "image/avif" && (
                      <div className="metadata-strip-warning" role="status">
                        <span>
                          {recipe.export.stampAuthoredOnStripAll
                            ? `Source metadata will be stripped; ${batchAuthoredCount} attribution ${batchAuthoredCount === 1 ? "tag" : "tags"} will be stamped on every output.`
                            : `Strip All suppresses ${batchAuthoredCount} attribution ${batchAuthoredCount === 1 ? "tag" : "tags"} along with source metadata.`}
                        </span>
                        <label className="metadata-strip-optin">
                          <input
                            type="checkbox"
                            checked={Boolean(recipe.export.stampAuthoredOnStripAll)}
                            disabled={running}
                            onChange={e =>
                              updateRecipe("export", {
                                stampAuthoredOnStripAll: e.target.checked
                              })
                            }
                          />
                          <span>Stamp authored tags only (strip all source metadata)</span>
                        </label>
                      </div>
                    )}
                </label>

                <div className="batch-attribution-box">
                  <div className="batch-attribution-head">
                    <span className="batch-attribution-title">Attribution preset &amp; tags</span>
                    {batchAuthoredCount > 0 && (
                      <span className="batch-attribution-badge">
                        {batchAuthoredCount} {batchAuthoredCount === 1 ? "tag" : "tags"}
                      </span>
                    )}
                  </div>
                  <div className="metadata-preset-bar">
                    <select
                      aria-label="Batch attribution preset"
                      className="metadata-preset-select"
                      value={recipe.export.attributionPresetId ?? ""}
                      disabled={running}
                      onChange={e => handleSelectBatchAttributionPreset(e.target.value)}
                    >
                      <option value="">
                        {attributionPresets.length > 0
                          ? "None (keep per-image metadata)"
                          : "No saved attribution presets"}
                      </option>
                      {attributionPresets.map(preset => (
                        <option key={preset.id} value={preset.id}>
                          {preset.name} (Preset)
                        </option>
                      ))}
                    </select>
                    {batchAuthoredCount > 0 && (
                      <button
                        type="button"
                        className="subtle small-btn metadata-preset-btn"
                        disabled={running}
                        onClick={() => handleSelectBatchAttributionPreset("")}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  <div className="metadata-edit-fields">
                    <div className="metadata-edit-row">
                      <label className="metadata-inspector-label" htmlFor="batch-attr-creator">
                        Creator
                      </label>
                      <input
                        id="batch-attr-creator"
                        type="text"
                        className="metadata-edit-input"
                        placeholder="Studio or photographer"
                        maxLength={256}
                        disabled={running}
                        value={recipe.export.attributionOverrides?.creator ?? ""}
                        onChange={e => updateBatchAttributionField({ creator: e.target.value })}
                      />
                    </div>
                    <div className="metadata-edit-row">
                      <label className="metadata-inspector-label" htmlFor="batch-attr-copyright">
                        Copyright
                      </label>
                      <input
                        id="batch-attr-copyright"
                        type="text"
                        className="metadata-edit-input"
                        placeholder="© 2026 Studio Name"
                        maxLength={256}
                        disabled={running}
                        value={recipe.export.attributionOverrides?.copyright ?? ""}
                        onChange={e => updateBatchAttributionField({ copyright: e.target.value })}
                      />
                    </div>
                    <div className="metadata-edit-row">
                      <label className="metadata-inspector-label" htmlFor="batch-attr-date">
                        Date Taken
                      </label>
                      <input
                        id="batch-attr-date"
                        type="text"
                        className="metadata-edit-input mono"
                        placeholder="YYYY-MM-DD HH:MM"
                        maxLength={64}
                        disabled={running}
                        value={recipe.export.attributionOverrides?.dateTaken ?? ""}
                        onChange={e => updateBatchAttributionField({ dateTaken: e.target.value })}
                      />
                    </div>
                    <div className="metadata-edit-row">
                      <label className="metadata-inspector-label" htmlFor="batch-attr-caption">
                        Caption
                      </label>
                      <input
                        id="batch-attr-caption"
                        type="text"
                        className="metadata-edit-input"
                        placeholder="Batch description or caption"
                        maxLength={1024}
                        disabled={running}
                        value={recipe.export.attributionOverrides?.caption ?? ""}
                        onChange={e => updateBatchAttributionField({ caption: e.target.value })}
                      />
                    </div>
                    <div className="metadata-edit-row">
                      <label className="metadata-inspector-label" htmlFor="batch-attr-keywords">
                        Keywords
                      </label>
                      <input
                        id="batch-attr-keywords"
                        type="text"
                        className="metadata-edit-input"
                        placeholder="catalog, studio, restored"
                        maxLength={512}
                        disabled={running}
                        value={batchKeywordsDraft}
                        onChange={e => {
                          const raw = e.target.value;
                          setBatchKeywordsDraft(raw);
                          const kw = raw
                            .split(",")
                            .map(s => s.trim())
                            .filter(Boolean);
                          updateBatchAttributionField({ keywords: kw });
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="batch-naming-builder">
                  <label className="field">
                    Naming template
                    <input
                      ref={namingTemplateInputRef}
                      type="text"
                      className="batch-naming-input"
                      aria-label="Naming template"
                      maxLength={MAX_NAMING_TEMPLATE_LENGTH}
                      value={resolveEffectiveNamingTemplate(recipe.export)}
                      disabled={running}
                      placeholder="{name}-restored"
                      onChange={e =>
                        updateRecipe("export", {
                          namingTemplate: e.target.value.slice(0, MAX_NAMING_TEMPLATE_LENGTH)
                        })
                      }
                    />
                  </label>

                  <div className="batch-token-chips" role="group" aria-label="Insert naming tokens">
                    {NAMING_TOKEN_CHIPS.map(chip => (
                      <button
                        key={chip.token}
                        type="button"
                        className="batch-token-chip"
                        disabled={running}
                        onClick={() => insertNamingToken(chip.token)}
                      >
                        {chip.label}
                      </button>
                    ))}
                  </div>
                  <span className="field-hint">
                    Use <code>/</code> to create ZIP subfolders
                  </span>

                  <div className="batch-seq-grid">
                    <label className="field">
                      Start at
                      <input
                        type="number"
                        aria-label="Sequence start"
                        min={0}
                        max={999999}
                        step={1}
                        value={recipe.export.sequenceStart}
                        disabled={running}
                        onChange={e => {
                          const parsed = Number.parseInt(e.target.value, 10);
                          const nextStart = Number.isFinite(parsed)
                            ? Math.max(0, Math.min(999999, parsed))
                            : 0;
                          updateRecipe("export", { sequenceStart: nextStart });
                        }}
                      />
                    </label>
                    <label className="field">
                      Padding
                      <select
                        aria-label="Sequence padding"
                        value={recipe.export.sequencePad}
                        disabled={running}
                        onChange={e => {
                          const parsed = Number.parseInt(e.target.value, 10);
                          const nextPad = Number.isFinite(parsed)
                            ? Math.max(1, Math.min(6, parsed))
                            : 3;
                          updateRecipe("export", { sequencePad: nextPad });
                        }}
                      >
                        <option value={1}>1 (1 digit)</option>
                        <option value={2}>01 (2 digits)</option>
                        <option value={3}>001 (3 digits)</option>
                        <option value={4}>0001 (4 digits)</option>
                        <option value={5}>00001 (5 digits)</option>
                        <option value={6}>000001 (6 digits)</option>
                      </select>
                    </label>
                  </div>

                  <div className="batch-zip-preview" aria-live="polite">
                    <span className="batch-zip-preview-label">Live ZIP path preview</span>
                    <code className="batch-zip-preview-path">{liveZipPreviewPath}</code>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Bottom Batch Actions */}
        <div className="insp-actions batch-actions">
          {running ? (
            <button type="button" className="subtle full-btn batch-cancel-btn" onClick={onCancelBatch}>
              ✕ Cancel
            </button>
          ) : (
            <button
              type="button"
              className={`${allReadyForZip ? "subtle" : "primary"} full-btn`}
              onClick={onRunBatch}
              disabled={includedCount === 0}
            >
              {includedCount === 0
                ? "Run selected (0)"
                : includedPendingCount === 0
                ? `Re-run selected (${includedCount})`
                : `Run selected (${runCount})`}
            </button>
          )}
          <button
            type="button"
            className={`${allReadyForZip ? "primary" : "subtle"} full-btn`}
            onClick={onDownloadZip}
            disabled={includedCompletedCount === 0 || includedOutdatedCount > 0 || zipping || running}
          >
            {zipping
              ? "Building ZIP…"
              : includedOutdatedCount > 0
              ? "Download ZIP (re-run outdated first)"
              : `Download ZIP (${includedCompletedCount} selected)`}
          </button>
        </div>
      </aside>
    </div>
  );
}

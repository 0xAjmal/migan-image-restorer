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
  MAX_SPLIT_PCT,
  MIN_SPLIT_PCT,
  clampSplitPercent,
  composeComparisonCanvas,
  decodeBlobToCanvas,
  releaseCanvas,
  renderSplitComparisonFrame,
  type ComparisonLayout
} from "../utils/comparisonExport";
import {
  ANIMATED_DURATIONS,
  ANIMATED_FRAME_RATES,
  ANIMATED_HOLD_OPTIONS,
  DEFAULT_GIF_FPS,
  DEFAULT_VIDEO_FPS,
  computeAnimatedDimensions,
  computeRevealSplitPct,
  exportAnimatedReveal,
  formatTimecode,
  getDefaultAnimatedFormat,
  probeAnimatedFormatCapabilities,
  type AnimatedDurationSec,
  type AnimatedFrameRate,
  type AnimatedHoldSec,
  type AnimatedResolutionPreset,
  type AnimatedRevealFormat,
  type AnimatedRevealProgress,
  type SweepDirection
} from "../utils/animatedRevealExport";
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
  isDefaultExportPrefs,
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
  isTargetSizeSupported,
  isTransparencySupported,
  MAX_DPI,
  MIN_DPI,
  normalizeExportOptionsForFormat,
  parseDpiDraft,
  parsePhysicalDimensionDraft,
  physicalToPixels,
  pixelsToPhysical,
  type DimensionUnit,
  type ExportBgMode,
  type PresetSelection
} from "../utils/exportValidation";
import { isAbortError } from "../worker/requestController";
import { MetadataInspector } from "./MetadataInspector";

export type { ExportFormat };

type ExportMode = "single" | "pack" | "animated";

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

function formatLabel(format: ExportFormat): string {
  if (format === "image/jpeg") return "JPEG";
  if (format === "image/webp") return "WebP";
  if (format === "image/avif") return "AVIF";
  return "PNG";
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

  // Animated reveal state
  const animatedCapabilities = useMemo(() => probeAnimatedFormatCapabilities(), []);
  const [animatedFormat, setAnimatedFormat] = useState<AnimatedRevealFormat>(() =>
    getDefaultAnimatedFormat(animatedCapabilities)
  );
  const [sweepDirection, setSweepDirection] = useState<SweepDirection>("left-to-right");
  const [animatedDuration, setAnimatedDuration] = useState<AnimatedDurationSec>(3);
  const [animatedHold, setAnimatedHold] = useState<AnimatedHoldSec>(0.5);
  const [animatedResolution, setAnimatedResolution] = useState<AnimatedResolutionPreset>(() =>
    getDefaultAnimatedFormat(animatedCapabilities) === "image/gif" ? "720p" : "1080p"
  );
  const [animatedFps, setAnimatedFps] = useState<AnimatedFrameRate>(() =>
    getDefaultAnimatedFormat(animatedCapabilities) === "image/gif" ? DEFAULT_GIF_FPS : DEFAULT_VIDEO_FPS
  );
  const [revealFileName, setRevealFileName] = useState(
    () => `${defaultName.replace(/\.[^.]+$/, "") || "migan-export"}-reveal`
  );
  const [revealPlaying, setRevealPlaying] = useState(true);
  const [revealProgress, setRevealProgress] = useState(0.5);
  const [animatedProgress, setAnimatedProgress] = useState<AnimatedRevealProgress | null>(null);

  const previewUrlRef = useRef<string | null>(null);
  const lastPersistedPrefsRef = useRef<ExportPrefs>(initialPrefs);
  const cachedExportRef = useRef<CachedExport | null>(null);
  const packAbortControllerRef = useRef<AbortController | null>(null);
  const animatedAbortControllerRef = useRef<AbortController | null>(null);
  const revealCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const isMountedRef = useRef(true);
  const lastEditedAxisRef = useRef<"width" | "height" | null>(null);
  const decodedOriginalRef = useRef<{ blob: Blob; canvas: HTMLCanvasElement } | null>(null);
  const comparisonCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const isCompareMode = exportMode === "single" && canCompare && outputMode === "compare";
  const isAnimatedMode = exportMode === "animated" && canCompare;
  const needsOriginalDecode = isCompareMode || isAnimatedMode;
  const activeSourceCanvas = isCompareMode && comparisonCanvas ? comparisonCanvas : sourceCanvas;
  const comparePending = isCompareMode && !comparisonCanvas;
  const animatedPending = isAnimatedMode && !originalCanvas;

  const animatedDims = useMemo(
    () =>
      computeAnimatedDimensions(
        sourceCanvas.width,
        sourceCanvas.height,
        animatedResolution,
        animatedFormat
      ),
    [sourceCanvas.width, sourceCanvas.height, animatedResolution, animatedFormat]
  );

  const previewCanvasDims = useMemo(() => {
    const maxPreviewSide = 720;
    const longest = Math.max(animatedDims.width, animatedDims.height);
    const scale = longest > maxPreviewSide ? maxPreviewSide / longest : 1;
    return {
      width: Math.max(2, Math.round(animatedDims.width * scale)),
      height: Math.max(2, Math.round(animatedDims.height * scale))
    };
  }, [animatedDims.width, animatedDims.height]);

  const aspect = useMemo(
    () => activeSourceCanvas.width / Math.max(1, activeSourceCanvas.height),
    [activeSourceCanvas]
  );
  const targetSizeSupported = isTargetSizeSupported(format);
  const transparencySupported = isTransparencySupported(format);
  const effectiveBg =
    format === "image/jpeg" && bgMode === "transparent"
      ? "#ffffff"
      : bgMode === "transparent"
      ? "transparent"
      : bgMode === "white"
      ? "#ffffff"
      : bgMode === "black"
      ? "#000000"
      : customBg;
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
        isCompareMode ? splitPct : 0,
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
      splitPct,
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
  const isDefaultPrefs = isDefaultExportPrefs(currentPrefs);

  useEffect(() => {
    if (areExportPrefsEqual(currentPrefs, lastPersistedPrefsRef.current)) {
      return;
    }
    lastPersistedPrefsRef.current = currentPrefs;
    saveExportPrefs(currentPrefs);
  }, [currentPrefs]);

  const handleClose = useCallback(() => {
    packAbortControllerRef.current?.abort();
    animatedAbortControllerRef.current?.abort();
    onClose();
  }, [onClose]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      packAbortControllerRef.current?.abort();
      packAbortControllerRef.current = null;
      animatedAbortControllerRef.current?.abort();
      animatedAbortControllerRef.current = null;
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
      exportCacheRef.current?.clear();
      if (comparisonCanvasRef.current) {
        releaseCanvas(comparisonCanvasRef.current);
        comparisonCanvasRef.current = null;
      }
      if (decodedOriginalRef.current) {
        releaseCanvas(decodedOriginalRef.current.canvas);
        decodedOriginalRef.current = null;
      }
    };
  }, []);

  // Lazily decode originalBlob only when comparison or animated reveal mode is activated.
  useEffect(() => {
    if (!needsOriginalDecode || !originalBlob) {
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
  }, [needsOriginalDecode, originalBlob]);

  // Composite comparison canvas whenever comparison settings change.
  useEffect(() => {
    if (!isCompareMode || !originalCanvas) {
      if (comparisonCanvasRef.current) {
        exportCacheRef.current?.clear();
        releaseCanvas(comparisonCanvasRef.current);
        comparisonCanvasRef.current = null;
      }
      setComparisonCanvas(null);
      return;
    }

    const nextCanvas = composeComparisonCanvas(originalCanvas, sourceCanvas, {
      layout: comparisonLayout,
      splitPct,
      showLabels,
      bgColor: effectiveBg
    });

    const prevCanvas = comparisonCanvasRef.current;
    comparisonCanvasRef.current = nextCanvas;
    exportCacheRef.current?.clear();
    if (prevCanvas) {
      releaseCanvas(prevCanvas);
    }
    setComparisonCanvas(nextCanvas);
  }, [isCompareMode, originalCanvas, sourceCanvas, comparisonLayout, splitPct, showLabels, effectiveBg]);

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
    if (isAnimatedMode) return;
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
    isAnimatedMode,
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

  // Drive live animated reveal playback loop
  useEffect(() => {
    if (!isAnimatedMode || !originalCanvas || !revealPlaying || exporting) {
      return;
    }
    let rafId = 0;
    let lastTime = performance.now();
    const durationMs = animatedDuration * 1000;

    const tick = (now: number) => {
      const dt = Math.max(0, Math.min(100, now - lastTime));
      lastTime = now;
      setRevealProgress(prev => {
        const next = prev + dt / durationMs;
        return next >= 1 ? next - Math.floor(next) : next;
      });
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [isAnimatedMode, originalCanvas, revealPlaying, exporting, animatedDuration]);

  // Render current animated reveal preview frame onto the live canvas
  useEffect(() => {
    if (!isAnimatedMode || !originalCanvas) return;
    const canvas = revealCanvasRef.current;
    if (!canvas) return;
    if (canvas.width !== previewCanvasDims.width || canvas.height !== previewCanvasDims.height) {
      canvas.width = previewCanvasDims.width;
      canvas.height = previewCanvasDims.height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const splitPctNow = computeRevealSplitPct(
      revealProgress,
      sweepDirection,
      animatedDuration,
      animatedHold
    );
    renderSplitComparisonFrame(
      ctx,
      originalCanvas,
      sourceCanvas,
      previewCanvasDims.width,
      previewCanvasDims.height,
      {
        splitPct: splitPctNow,
        showLabels,
        bgColor: "#0f1419"
      }
    );
  }, [
    isAnimatedMode,
    originalCanvas,
    sourceCanvas,
    previewCanvasDims.width,
    previewCanvasDims.height,
    revealProgress,
    sweepDirection,
    animatedDuration,
    animatedHold,
    showLabels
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

  function handleCancelAnimated() {
    animatedAbortControllerRef.current?.abort();
  }

  function handleAnimatedFormatChange(nextFormat: AnimatedRevealFormat) {
    setAnimatedFormat(nextFormat);
    if (nextFormat === "image/gif") {
      if (animatedResolution === "original" || animatedResolution === "1080p") {
        setAnimatedResolution("720p");
      }
      setAnimatedFps(DEFAULT_GIF_FPS);
    } else if (animatedFormat === "image/gif" && animatedFps === DEFAULT_GIF_FPS) {
      setAnimatedFps(DEFAULT_VIDEO_FPS);
    }
  }

  function handleFormatChange(nextFormat: ExportFormat) {
    const normalized = normalizeExportOptionsForFormat(nextFormat, { targetKb, bgMode });
    setFormat(nextFormat);
    if (normalized.targetKb !== targetKb) {
      setTargetKb(normalized.targetKb as ExportTargetKb);
    }
    if (normalized.bgMode !== bgMode) {
      setBgMode(normalized.bgMode);
    }
  }

  function handleResetDefaults() {
    const defaults = resetExportPrefs();
    lastPersistedPrefsRef.current = defaults;
    setFormat(defaults.format);
    setResizeMode(defaults.resizeMode);
    setQuality(defaults.quality);
    setAvifSpeed(DEFAULT_AVIF_SPEED);
    setBgMode(defaults.bgMode);
    setCustomBg(defaults.customBg);
    setTargetKb(defaults.targetKb);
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

  async function handleAnimatedExport() {
    if (!originalCanvas) return;

    const controller = new AbortController();
    animatedAbortControllerRef.current = controller;
    setRevealPlaying(false);
    setExporting(true);
    setAnimatedProgress({
      phase: animatedFormat === "image/gif" ? "encoding" : "capturing",
      currentFrame: 0,
      totalFrames: Math.max(2, Math.round(animatedDuration * animatedFps)),
      progress: 0
    });
    setNote("");
    setNoteTone("info");

    try {
      const result = await exportAnimatedReveal({
        beforeCanvas: originalCanvas,
        afterCanvas: sourceCanvas,
        options: {
          format: animatedFormat,
          direction: sweepDirection,
          durationSec: animatedDuration,
          holdEndSec: animatedHold,
          resolution: animatedResolution,
          fps: animatedFps,
          showLabels,
          bgColor: "#0f1419"
        },
        capabilities: animatedCapabilities,
        signal: controller.signal,
        onProgress: progress => {
          if (isMountedRef.current && !controller.signal.aborted) {
            setAnimatedProgress(progress);
          }
        }
      });

      if (controller.signal.aborted) return;

      const url = URL.createObjectURL(result.blob);
      try {
        const a = document.createElement("a");
        a.href = url;
        a.download = `${revealFileName.trim() || "migan-export-reveal"}.${result.extension}`;
        a.click();
      } finally {
        URL.revokeObjectURL(url);
      }

      if (isMountedRef.current) {
        setNoteTone("info");
        setNote(
          `Exported ${result.width} × ${result.height} ${result.extension.toUpperCase()} (${formatBytes(result.blob.size)}).`
        );
      }
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        if (isMountedRef.current) {
          setNoteTone("info");
          setNote("Animated reveal export canceled.");
        }
      } else if (isMountedRef.current) {
        setNoteTone("error");
        setNote(
          error instanceof Error
            ? error.message
            : "Could not export animated reveal. Try Animated GIF or a lower resolution."
        );
      }
    } finally {
      if (animatedAbortControllerRef.current === controller) {
        animatedAbortControllerRef.current = null;
      }
      if (isMountedRef.current) {
        setExporting(false);
        setAnimatedProgress(null);
      }
    }
  }

  async function handleExport() {
    if (exportMode === "animated") {
      await handleAnimatedExport();
      return;
    }
    if (exportMode === "pack") {
      await handlePackExport();
      return;
    }
    if (comparePending) return;
    const { width: exportWidth, height: exportHeight } = commitPendingDimensions();
    const exportKey = JSON.stringify([
      isCompareMode ? "compare" : "result",
      isCompareMode ? comparisonLayout : "",
      isCompareMode ? splitPct : 0,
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
      if (cached && cached.key === exportKey && cached.sourceCanvas === activeSourceCanvas) {
        result = cached.result;
      } else {
        result = await prepareExportBlob(
          {
            sourceCanvas: activeSourceCanvas,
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
          applyPreparedResult(exportKey, activeSourceCanvas, result);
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
    const { width: exportWidth, height: exportHeight } =
      exportMode === "pack"
        ? { width: previewWidth, height: previewHeight }
        : commitPendingDimensions();
    setCopying(true);
    setNote("");
    setNoteTone("info");
    try {
      const pngBg =
        bgMode === "transparent"
          ? "transparent"
          : bgMode === "white"
          ? "#ffffff"
          : bgMode === "black"
          ? "#000000"
          : customBg;
      const outCanvas = exportCacheRef.current!.getPreparedCanvas({
        sourceCanvas: activeSourceCanvas,
        width: exportWidth,
        height: exportHeight,
        resizeMode,
        effectiveBg: pngBg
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

  const showWebpPrintHint =
    format === "image/webp" &&
    (exportMode === "single"
      ? isPhysicalWorkflow
      : packVariants.some(variant => variant.dpi !== undefined));

  const packCount = packVariants.length;
  const isSocialPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, SOCIAL_PACK_PRESET_IDS);
  const isHd4kPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, HD_4K_PACK_PRESET_IDS);
  const isPrintPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, PRINT_PACK_PRESET_IDS);

  const activeAnimatedSupport =
    animatedFormat === "video/webm"
      ? animatedCapabilities.webm
      : animatedFormat === "video/mp4"
      ? animatedCapabilities.mp4
      : animatedCapabilities.gif;

  const animatedFooterFormatLabel =
    animatedFormat === "video/webm"
      ? "WebM Video"
      : animatedFormat === "video/mp4"
      ? "MP4 Video"
      : "Animated GIF";

  const animatedPct = animatedProgress ? Math.round(animatedProgress.progress * 100) : 0;

  const primaryButtonLabel =
    exportMode === "animated"
      ? exporting
        ? animatedProgress?.phase === "finalizing"
          ? "Finalizing…"
          : animatedFormat === "image/gif"
          ? `Encoding… ${animatedPct}%`
          : `Recording… ${animatedPct}%`
        : animatedFormat === "image/gif"
        ? "↓ Download GIF"
        : "↓ Download video"
      : exportMode === "pack"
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
              disabled={exporting || isDefaultPrefs}
            >
              Reset defaults
            </button>
            <button type="button" className="subtle small-btn" onClick={handleClose} aria-label="Close export modal">✕</button>
          </div>
        </div>

        <div className="modal-body">
          <div className="modal-preview">
            {isAnimatedMode ? (
              <>
                <div className="preview-stage">
                  {originalCanvas && !decodingOriginal && !compareDecodeError ? (
                    <canvas
                      ref={revealCanvasRef}
                      className="preview-img reveal-preview-canvas"
                      aria-label={`Animated reveal preview (${animatedDims.width} × ${animatedDims.height} px)`}
                    />
                  ) : (
                    <div className="preview-empty">
                      {compareDecodeError
                        ? "Preview unavailable"
                        : "Decoding original…"}
                    </div>
                  )}
                </div>

                <div className="reveal-playback-bar">
                  <button
                    type="button"
                    className="reveal-play-btn"
                    disabled={exporting || animatedPending || compareDecodeError}
                    aria-label={revealPlaying ? "Pause preview" : "Play preview"}
                    onClick={() => setRevealPlaying(prev => !prev)}
                  >
                    {revealPlaying ? (
                      <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
                        <rect x="3" y="2.5" width="3.5" height="11" rx="1" />
                        <rect x="9.5" y="2.5" width="3.5" height="11" rx="1" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 16 16" width="12" height="12" fill="currentColor" aria-hidden="true">
                        <path d="M4 2.5l9.5 5.5L4 13.5V2.5z" />
                      </svg>
                    )}
                  </button>
                  <input
                    type="range"
                    className="reveal-scrubber"
                    aria-label="Reveal timeline position"
                    min={0}
                    max={1000}
                    value={Math.round(revealProgress * 1000)}
                    disabled={exporting || animatedPending || compareDecodeError}
                    onChange={e => {
                      setRevealPlaying(false);
                      setRevealProgress(Number(e.target.value) / 1000);
                    }}
                  />
                  <span className="reveal-timecode">
                    {formatTimecode(revealProgress * animatedDuration)} / {formatTimecode(animatedDuration)}
                  </span>
                </div>

                <div className="preview-caption">
                  {compareDecodeError
                    ? "Preview unavailable"
                    : decodingOriginal
                    ? "Decoding original image for animated reveal…"
                    : `Live reveal preview · ${animatedDims.width} × ${animatedDims.height} px · ${animatedFps} fps · ${activeAnimatedSupport.shortLabel}`}
                </div>
              </>
            ) : (
              <>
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
              </>
            )}
          </div>

          <div className="modal-grid">
            <div
              className={`seg-toggle${canCompare ? " seg-toggle-3" : ""} export-mode-toggle`}
              role="group"
              aria-label="Export mode"
            >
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
              {canCompare && (
                <button
                  type="button"
                  className={exportMode === "animated" ? "active" : undefined}
                  aria-pressed={exportMode === "animated"}
                  disabled={exporting}
                  onClick={() => setExportMode("animated")}
                >
                  Animated reveal
                </button>
              )}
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
                      onChange={e => setSplitPct(clampSplitPercent(Number(e.target.value)))}
                    />
                  </label>
                )}
              </div>
            )}

            {isAnimatedMode ? (
              <>
                <div className="field full">
                  <span>Format</span>
                  <div className="seg-toggle seg-toggle-3" role="group" aria-label="Animated format">
                    <button
                      type="button"
                      className={animatedFormat === "video/webm" ? "active" : undefined}
                      aria-pressed={animatedFormat === "video/webm"}
                      disabled={exporting || !animatedCapabilities.webm.supported}
                      title={
                        animatedCapabilities.webm.supported
                          ? animatedCapabilities.webm.label
                          : "WebM video recording is not supported in this browser"
                      }
                      onClick={() => handleAnimatedFormatChange("video/webm")}
                    >
                      {animatedCapabilities.webm.label}
                    </button>
                    <button
                      type="button"
                      className={animatedFormat === "video/mp4" ? "active" : undefined}
                      aria-pressed={animatedFormat === "video/mp4"}
                      disabled={exporting || !animatedCapabilities.mp4.supported}
                      title={
                        animatedCapabilities.mp4.supported
                          ? animatedCapabilities.mp4.label
                          : "MP4 video recording is not supported in this browser"
                      }
                      onClick={() => handleAnimatedFormatChange("video/mp4")}
                    >
                      {animatedCapabilities.mp4.label}
                    </button>
                    <button
                      type="button"
                      className={animatedFormat === "image/gif" ? "active" : undefined}
                      aria-pressed={animatedFormat === "image/gif"}
                      disabled={exporting}
                      onClick={() => handleAnimatedFormatChange("image/gif")}
                    >
                      {animatedCapabilities.gif.label}
                    </button>
                  </div>
                  {animatedCapabilities.videoUnavailableReason && (
                    <span className="field-hint reveal-unavailable-note" role="note">
                      {animatedCapabilities.videoUnavailableReason}
                    </span>
                  )}
                  {!animatedCapabilities.videoUnavailableReason && animatedFormat === "image/gif" && (
                    <span className="field-hint">
                      Animated GIF runs locally in a background worker and is capped at 720px for fast encoding.
                    </span>
                  )}
                </div>

                <div className="field full">
                  <span>Sweep direction</span>
                  <div className="seg-toggle seg-toggle-3" role="group" aria-label="Sweep direction">
                    <button
                      type="button"
                      className={sweepDirection === "left-to-right" ? "active" : undefined}
                      aria-pressed={sweepDirection === "left-to-right"}
                      disabled={exporting}
                      onClick={() => setSweepDirection("left-to-right")}
                    >
                      Left to right
                    </button>
                    <button
                      type="button"
                      className={sweepDirection === "right-to-left" ? "active" : undefined}
                      aria-pressed={sweepDirection === "right-to-left"}
                      disabled={exporting}
                      onClick={() => setSweepDirection("right-to-left")}
                    >
                      Right to left
                    </button>
                    <button
                      type="button"
                      className={sweepDirection === "back-and-forth" ? "active" : undefined}
                      aria-pressed={sweepDirection === "back-and-forth"}
                      disabled={exporting}
                      onClick={() => setSweepDirection("back-and-forth")}
                    >
                      Back and forth
                    </button>
                  </div>
                </div>

                <label className="field">Duration
                  <select
                    aria-label="Duration"
                    value={String(animatedDuration)}
                    disabled={exporting}
                    onChange={e => setAnimatedDuration(Number(e.target.value) as AnimatedDurationSec)}
                  >
                    {ANIMATED_DURATIONS.map(sec => (
                      <option key={sec} value={String(sec)}>
                        {sec} seconds
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">Hold ends
                  <select
                    aria-label="Hold ends"
                    value={String(animatedHold)}
                    disabled={exporting}
                    onChange={e => setAnimatedHold(Number(e.target.value) as AnimatedHoldSec)}
                  >
                    {ANIMATED_HOLD_OPTIONS.map(sec => (
                      <option key={sec} value={String(sec)}>
                        {sec === 0 ? "No hold (0s)" : sec === 1 ? "1 second" : `${sec} seconds`}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">Resolution
                  <select
                    aria-label="Resolution"
                    value={animatedResolution}
                    disabled={exporting}
                    onChange={e => setAnimatedResolution(e.target.value as AnimatedResolutionPreset)}
                  >
                    {animatedFormat !== "image/gif" && (
                      <>
                        <option value="original">Original (max 1920px)</option>
                        <option value="1080p">1080p (HD)</option>
                      </>
                    )}
                    <option value="720p">
                      {animatedFormat === "image/gif" ? "720p (Max GIF)" : "720p"}
                    </option>
                    <option value="480p">480p (Compact)</option>
                  </select>
                </label>

                <label className="field">Frame rate
                  <select
                    aria-label="Frame rate"
                    value={String(animatedFps)}
                    disabled={exporting}
                    onChange={e => setAnimatedFps(Number(e.target.value) as AnimatedFrameRate)}
                  >
                    {ANIMATED_FRAME_RATES.map(fps => (
                      <option key={fps} value={String(fps)}>
                        {fps} fps{animatedFormat === "image/gif" && fps === DEFAULT_GIF_FPS ? " (Recommended)" : ""}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="check-pill reveal-labels-toggle">
                  <input
                    type="checkbox"
                    checked={showLabels}
                    disabled={exporting}
                    onChange={e => setShowLabels(e.target.checked)}
                  />
                  Show BEFORE / AFTER labels
                </label>

                <label className="field full">Filename
                  <input
                    type="text"
                    value={revealFileName}
                    disabled={exporting}
                    onChange={e => setRevealFileName(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <>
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
                  {showWebpPrintHint && (
                    <span className="field-hint">
                      WebP has no native DPI header and relies on optional EXIF metadata. Use JPEG or PNG for print labs.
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
                {showWebpPrintHint && (
                  <span className="field-hint">
                    WebP has no native DPI header and relies on optional EXIF metadata. Use JPEG or PNG for print labs.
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
                  Lossless PNG does not support size limits. Switch to JPEG or WebP.
                </span>
              )}
            </label>

            <label className="field">Background / Alpha
              <select value={bgMode} disabled={exporting} onChange={e => setBgMode(e.target.value as ExportBgMode)}>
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

            {bgMode === "custom" && (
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
              </>
            )}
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
              {isAnimatedMode ? (
                exporting && animatedProgress ? (
                  <div className="reveal-export-progress">
                    <span>
                      <b>
                        {animatedProgress.phase === "finalizing"
                          ? `Finalizing ${activeAnimatedSupport.shortLabel}…`
                          : animatedFormat === "image/gif"
                          ? `Encoding GIF… ${animatedPct}%`
                          : `Recording ${activeAnimatedSupport.shortLabel}… ${animatedPct}%`}
                      </b>
                      {animatedProgress.totalFrames > 0
                        ? ` · Frame ${animatedProgress.currentFrame} of ${animatedProgress.totalFrames}`
                        : ""}
                    </span>
                    <div className="progress-track reveal-progress-track" role="progressbar" aria-valuenow={animatedPct} aria-valuemin={0} aria-valuemax={100}>
                      <div className="progress-fill" style={{ width: `${animatedPct}%` }} />
                    </div>
                  </div>
                ) : (
                  <span>
                    Output: <b>{animatedDims.width} × {animatedDims.height} px</b> · {animatedDuration.toFixed(1)}s @ {animatedFps} fps · {animatedFooterFormatLabel}
                  </span>
                )
              ) : exportMode === "pack" ? (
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
              {!isAnimatedMode && (
                <small>{formatMetadataPolicyStatus(metadata, metadataPolicy, format)}</small>
              )}
            </div>
            <div className="row-inputs">
              {(exportMode === "pack" || isAnimatedMode) && exporting ? (
                <button
                  type="button"
                  className="subtle"
                  onClick={isAnimatedMode ? handleCancelAnimated : handleCancelPack}
                >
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
                  {!isAnimatedMode && (
                    <button
                      type="button"
                      className="subtle"
                      onClick={handleCopyPng}
                      disabled={exporting || copying || savingArchive}
                    >
                      {copying ? "Copying…" : "Copy PNG"}
                    </button>
                  )}
                </>
              )}
              <button
                type="button"
                className="primary"
                onClick={handleExport}
                disabled={
                  exporting ||
                  copying ||
                  savingArchive ||
                  (exportMode === "pack" && packCount === 0) ||
                  (exportMode === "single" && comparePending) ||
                  (isAnimatedMode && (animatedPending || compareDecodeError))
                }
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

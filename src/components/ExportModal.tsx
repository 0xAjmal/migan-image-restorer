import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getClipboardErrorMessage, writeCanvasToClipboard } from "../utils/clipboard";
import { type ResizeMode } from "../utils/imageOps";
import { createExportCache, type ExportCache } from "../utils/exportCache";
import {
  formatBytes,
  prepareExportBlob,
  type ExportFormat,
  type PrepareExportResult
} from "../utils/exportOps";
import {
  buildPresetVariant,
  buildScaleVariant,
  EXPORT_PRESETS,
  exportImagePack,
  HD_4K_PACK_PRESET_IDS,
  SCALE_MULTIPLIERS,
  SOCIAL_PACK_PRESET_IDS,
  type ExportPackProgress,
  type ExportPackVariant,
  type ScaleMultiplier
} from "../utils/exportPack";
import {
  computeAspectLockedDimensions,
  isTargetSizeSupported,
  isTransparencySupported,
  normalizeExportOptionsForFormat,
  parseDimensionDraft,
  type ExportBgMode,
  type PresetSelection
} from "../utils/exportValidation";
import { isAbortError } from "../worker/requestController";

export type { ExportFormat };

type ExportMode = "single" | "pack";

interface ExportModalProps {
  sourceCanvas: HTMLCanvasElement;
  defaultName: string;
  sourceHasTransparency?: boolean;
  onClose: () => void;
  onSaveProjectArchive?: () => Promise<void>;
}

interface CachedExport {
  key: string;
  sourceCanvas: HTMLCanvasElement;
  result: PrepareExportResult;
}

function formatLabel(format: ExportFormat): string {
  if (format === "image/jpeg") return "JPEG";
  if (format === "image/webp") return "WebP";
  return "PNG";
}

function sameIdSet(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every(id => setA.has(id));
}

export function ExportModal({
  sourceCanvas,
  defaultName,
  sourceHasTransparency = true,
  onClose,
  onSaveProjectArchive
}: ExportModalProps) {
  const [exportMode, setExportMode] = useState<ExportMode>("single");
  const [format, setFormat] = useState<ExportFormat>("image/png");
  const [selectedPreset, setSelectedPreset] = useState<PresetSelection>("0");
  const [width, setWidth] = useState(sourceCanvas.width);
  const [height, setHeight] = useState(sourceCanvas.height);
  const [widthDraft, setWidthDraft] = useState(String(sourceCanvas.width));
  const [heightDraft, setHeightDraft] = useState(String(sourceCanvas.height));
  const [lockAspect, setLockAspect] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("fit");
  const [quality, setQuality] = useState(92);
  const [bgMode, setBgMode] = useState<ExportBgMode>("transparent");
  const [customBg, setCustomBg] = useState("#ffffff");
  const [targetKb, setTargetKb] = useState<string>("");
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
  const cachedExportRef = useRef<CachedExport | null>(null);
  const packAbortControllerRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);
  const lastEditedAxisRef = useRef<"width" | "height" | null>(null);

  const aspect = useMemo(() => sourceCanvas.width / Math.max(1, sourceCanvas.height), [sourceCanvas]);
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

  const settingsKey = useMemo(
    () =>
      JSON.stringify([
        previewWidth,
        previewHeight,
        resizeMode,
        effectiveBg,
        format,
        quality,
        parsedTargetKb
      ]),
    [previewWidth, previewHeight, resizeMode, effectiveBg, format, quality, parsedTargetKb]
  );

  const handleClose = useCallback(() => {
    packAbortControllerRef.current?.abort();
    onClose();
  }, [onClose]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      packAbortControllerRef.current?.abort();
      packAbortControllerRef.current = null;
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  function applyPreparedResult(key: string, result: PrepareExportResult) {
    const nextUrl = URL.createObjectURL(result.blob);
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
    }
    previewUrlRef.current = nextUrl;
    cachedExportRef.current = { key, sourceCanvas, result };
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

  useEffect(() => {
    const controller = new AbortController();
    setPreviewUpdating(true);
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      try {
        const result = await prepareExportBlob(
          {
            sourceCanvas,
            width: previewWidth,
            height: previewHeight,
            resizeMode,
            bgColor: effectiveBg,
            format,
            quality,
            targetKb: parsedTargetKb,
            signal: controller.signal
          },
          { cache: exportCacheRef.current! }
        );
        if (controller.signal.aborted) return;
        applyPreparedResult(settingsKey, result);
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
    sourceCanvas,
    previewWidth,
    previewHeight,
    resizeMode,
    effectiveBg,
    format,
    quality,
    parsedTargetKb,
    settingsKey
  ]);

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
    const parsed = parseDimensionDraft(raw, fallback);
    const next = computeAspectLockedDimensions(axis, parsed, aspect, lockAspect, width, height);
    setWidth(next.width);
    setHeight(next.height);
    setWidthDraft(String(next.width));
    setHeightDraft(String(next.height));
    lastEditedAxisRef.current = null;
    return next;
  }

  function commitPendingDimensions(): { width: number; height: number } {
    if (lastEditedAxisRef.current === "width" || widthDraft !== String(width)) {
      return commitDimensionDraft("width", widthDraft);
    }
    if (lastEditedAxisRef.current === "height" || heightDraft !== String(height)) {
      return commitDimensionDraft("height", heightDraft);
    }
    return { width, height };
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
    if (!p.w || !p.h) {
      setLockAspect(true);
      setWidth(sourceCanvas.width);
      setHeight(sourceCanvas.height);
      setWidthDraft(String(sourceCanvas.width));
      setHeightDraft(String(sourceCanvas.height));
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
    const normalized = normalizeExportOptionsForFormat(nextFormat, { targetKb, bgMode });
    setFormat(nextFormat);
    if (normalized.targetKb !== targetKb) {
      setTargetKb(normalized.targetKb);
    }
    if (normalized.bgMode !== bgMode) {
      setBgMode(normalized.bgMode);
    }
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
        targetKb: parsedTargetKb,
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

  async function handleExport() {
    if (exportMode === "pack") {
      await handlePackExport();
      return;
    }

    const { width: exportWidth, height: exportHeight } = commitPendingDimensions();
    const exportKey = JSON.stringify([
      exportWidth,
      exportHeight,
      resizeMode,
      effectiveBg,
      format,
      quality,
      parsedTargetKb
    ]);
    setExporting(true);
    try {
      const cached = cachedExportRef.current;
      let result: PrepareExportResult;
      if (cached && cached.key === exportKey && cached.sourceCanvas === sourceCanvas) {
        result = cached.result;
      } else {
        result = await prepareExportBlob(
          {
            sourceCanvas,
            width: exportWidth,
            height: exportHeight,
            resizeMode,
            bgColor: effectiveBg,
            format,
            quality,
            targetKb: parsedTargetKb
          },
          { cache: exportCacheRef.current! }
        );
        if (isMountedRef.current) {
          applyPreparedResult(exportKey, result);
        }
      }

      const ext = format === "image/jpeg" ? "jpg" : format === "image/webp" ? "webp" : "png";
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
        sourceCanvas,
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

  const packCount = packVariants.length;
  const isSocialPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, SOCIAL_PACK_PRESET_IDS);
  const isHd4kPackActive =
    selectedScales.length === 0 && sameIdSet(selectedPresetIds, HD_4K_PACK_PRESET_IDS);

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
          <button className="subtle small-btn" onClick={handleClose} aria-label="Close export modal">✕</button>
        </div>

        <div className="modal-body">
          <div className="modal-preview">
            <div className="preview-stage">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={`Live export preview (${outWidth} × ${outHeight} px)`}
                  className={`preview-img${previewUpdating ? " updating" : ""}`}
                />
              ) : (
                <div className="preview-empty">
                  {previewError ? "Preview unavailable" : "Rendering preview…"}
                </div>
              )}
            </div>
            <div className="preview-caption">
              {previewError
                ? "Preview unavailable"
                : previewResult
                ? `Live preview${previewVariantPrefix} · ${outWidth} × ${outHeight} px · ${formatLabel(format)}${captionQuality} · ${formatBytes(previewResult.blob.size)}${previewUpdating ? " · Updating…" : ""}`
                : "Generating live preview…"}
            </div>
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
                  {EXPORT_PRESETS.map(preset => {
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
              </div>
            ) : (
              <>
                <label className="field">Preset
                  <select value={selectedPreset} onChange={e => applyPreset(e.target.value)}>
                    {EXPORT_PRESETS.map((p, i) => <option key={p.id} value={String(i)}>{p.label}</option>)}
                    <option value="custom">Custom</option>
                  </select>
                </label>

                <label className="field">Format
                  <select value={format} onChange={e => handleFormatChange(e.target.value as ExportFormat)}>
                    <option value="image/png">PNG (Lossless · Alpha)</option>
                    <option value="image/jpeg">JPEG (Smallest photos)</option>
                    <option value="image/webp">WebP (Modern · Alpha)</option>
                  </select>
                </label>

                <div className="modal-dims-row">
                  <label className="field">Width (px)
                    <input
                      type="number"
                      min={1}
                      max={8192}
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

                  <label className="field">Height (px)
                    <input
                      type="number"
                      min={1}
                      max={8192}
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

                <label className="check-pill">
                  <input type="checkbox" checked={lockAspect} onChange={e => setLockAspect(e.target.checked)} />
                  Lock aspect ratio
                </label>
              </>
            )}

            {exportMode === "pack" && (
              <label className="field">Format
                <select value={format} disabled={exporting} onChange={e => handleFormatChange(e.target.value as ExportFormat)}>
                  <option value="image/png">PNG (Lossless · Alpha)</option>
                  <option value="image/jpeg">JPEG (Smallest photos)</option>
                  <option value="image/webp">WebP (Modern · Alpha)</option>
                </select>
              </label>
            )}

            <label className="field">Resize mode
              <select value={resizeMode} disabled={exporting} onChange={e => setResizeMode(e.target.value as ResizeMode)}>
                <option value="fit">Fit (preserve aspect)</option>
                <option value="fill">Fill (cover & crop)</option>
                <option value="stretch">Stretch</option>
              </select>
            </label>

            {format !== "image/png" && (
              <label className="field full">Quality ({quality}%)
                <input type="range" min={10} max={100} value={quality} disabled={exporting} onChange={e => setQuality(Number(e.target.value))} />
              </label>
            )}

            <label className={`field${!targetSizeSupported ? " field-disabled" : ""}`}>Target file size (KB, optional)
              <select
                value={targetSizeSupported ? targetKb : ""}
                disabled={!targetSizeSupported || exporting}
                onChange={e => setTargetKb(e.target.value)}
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
                <span>Output: <b>{outWidth} × {outHeight} px</b> · Est. size: <b>{estimate}</b></span>
              )}
              <small>Canvas export strips EXIF/ICC metadata.</small>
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
                disabled={exporting || copying || savingArchive || (exportMode === "pack" && packCount === 0)}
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

import { useEffect, useMemo, useRef, useState } from "react";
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
  DEFAULT_METADATA_POLICY,
  formatMetadataPolicyDescription,
  formatMetadataPolicyStatus,
  type ExtractedMetadata,
  type MetadataPolicy
} from "../utils/imageMetadata";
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
import { MetadataInspector } from "./MetadataInspector";

export type { ExportFormat };

interface ExportPreset {
  label: string;
  w?: number;
  h?: number;
}

const PRESETS: ExportPreset[] = [
  { label: "Current working size" },
  { label: "Instagram Post (1080 × 1080)", w: 1080, h: 1080 },
  { label: "Instagram Portrait (1080 × 1350)", w: 1080, h: 1350 },
  { label: "Instagram Story (1080 × 1920)", w: 1080, h: 1920 },
  { label: "YouTube Thumbnail (1280 × 720)", w: 1280, h: 720 },
  { label: "X / Twitter Post (1600 × 900)", w: 1600, h: 900 },
  { label: "Full HD (1920 × 1080)", w: 1920, h: 1080 },
  { label: "4K UHD (3840 × 2160)", w: 3840, h: 2160 }
];

interface ExportModalProps {
  sourceCanvas: HTMLCanvasElement;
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

function formatLabel(format: ExportFormat): string {
  if (format === "image/jpeg") return "JPEG";
  if (format === "image/webp") return "WebP";
  return "PNG";
}

export function ExportModal({
  sourceCanvas,
  defaultName,
  sourceHasTransparency = true,
  metadata = null,
  metadataPolicy: controlledMetadataPolicy,
  onMetadataPolicyChange,
  onClose,
  onSaveProjectArchive
}: ExportModalProps) {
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

  const previewUrlRef = useRef<string | null>(null);
  const cachedExportRef = useRef<CachedExport | null>(null);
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

  const settingsKey = useMemo(
    () =>
      JSON.stringify([
        width,
        height,
        resizeMode,
        effectiveBg,
        format,
        quality,
        parsedTargetKb,
        metadataPolicy
      ]),
    [width, height, resizeMode, effectiveBg, format, quality, parsedTargetKb, metadataPolicy]
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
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
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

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
            width,
            height,
            resizeMode,
            bgColor: effectiveBg,
            format,
            quality,
            targetKb: parsedTargetKb,
            metadata,
            metadataPolicy,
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
    width,
    height,
    resizeMode,
    effectiveBg,
    format,
    quality,
    parsedTargetKb,
    metadata,
    metadataPolicy,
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
    const p = PRESETS[idx];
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

  async function handleExport() {
    const { width: exportWidth, height: exportHeight } = commitPendingDimensions();
    const exportKey = JSON.stringify([
      exportWidth,
      exportHeight,
      resizeMode,
      effectiveBg,
      format,
      quality,
      parsedTargetKb,
      metadataPolicy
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
            targetKb: parsedTargetKb,
            metadata,
            metadataPolicy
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
    const { width: exportWidth, height: exportHeight } = commitPendingDimensions();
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

  const outWidth = previewResult?.width ?? width;
  const outHeight = previewResult?.height ?? height;
  const captionQuality =
    previewResult && previewResult.effectiveQuality !== null
      ? ` ${previewResult.effectiveQuality}%`
      : "";

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-labelledby="export-modal-title">
        <div className="modal-head">
          <strong id="export-modal-title">Export Image</strong>
          <button className="subtle small-btn" onClick={onClose} aria-label="Close export modal">✕</button>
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
                ? `Live preview · ${outWidth} × ${outHeight} px · ${formatLabel(format)}${captionQuality} · ${formatBytes(previewResult.blob.size)}${previewUpdating ? " · Updating…" : ""}`
                : "Generating live preview…"}
            </div>
            <MetadataInspector
              metadata={metadata}
              policy={metadataPolicy}
              collapsible
              defaultOpen
            />
          </div>

          <div className="modal-grid">
            <label className="field">Preset
              <select value={selectedPreset} onChange={e => applyPreset(e.target.value)}>
                {PRESETS.map((p, i) => <option key={p.label} value={String(i)}>{p.label}</option>)}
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

            <label className="field">Resize mode
              <select value={resizeMode} onChange={e => setResizeMode(e.target.value as ResizeMode)}>
                <option value="fit">Fit (preserve aspect)</option>
                <option value="fill">Fill (cover & crop)</option>
                <option value="stretch">Stretch</option>
              </select>
            </label>

            {format !== "image/png" && (
              <label className="field full">Quality ({quality}%)
                <input type="range" min={10} max={100} value={quality} onChange={e => setQuality(Number(e.target.value))} />
              </label>
            )}

            <label className={`field${!targetSizeSupported ? " field-disabled" : ""}`}>Target file size (KB, optional)
              <select
                value={targetSizeSupported ? targetKb : ""}
                disabled={!targetSizeSupported}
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
              <select value={bgMode} onChange={e => setBgMode(e.target.value as ExportBgMode)}>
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
                <input type="color" value={customBg} onChange={e => setCustomBg(e.target.value)} />
              </label>
            )}

            <label className="field full">Metadata policy
              <select
                aria-label="Metadata policy"
                value={metadataPolicy}
                onChange={e => handleMetadataPolicyChange(e.target.value as MetadataPolicy)}
              >
                <option value="strip_gps">Strip GPS / Preserve Safe</option>
                <option value="preserve_all">Preserve All Metadata</option>
                <option value="strip_all">Strip All Metadata</option>
              </select>
              <span className="field-hint">
                {formatMetadataPolicyDescription(metadataPolicy)}
              </span>
            </label>

            <label className="field full">Filename
              <input type="text" value={fileName} onChange={e => setFileName(e.target.value)} />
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
              <span>Output: <b>{outWidth} × {outHeight} px</b> · Est. size: <b>{estimate}</b></span>
              <small>{formatMetadataPolicyStatus(metadata, metadataPolicy, format)}</small>
            </div>
            <div className="row-inputs">
              {onSaveProjectArchive && (
                <button
                  className="subtle"
                  onClick={handleSaveArchive}
                  disabled={exporting || copying || savingArchive}
                >
                  {savingArchive ? "Saving…" : "Save project (.kroma)"}
                </button>
              )}
              <button className="subtle" onClick={handleCopyPng} disabled={exporting || copying || savingArchive}>
                {copying ? "Copying…" : "Copy PNG"}
              </button>
              <button className="primary" onClick={handleExport} disabled={exporting || copying || savingArchive}>
                {exporting ? "Exporting…" : "↓ Download file"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

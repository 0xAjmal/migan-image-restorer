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
  onClose: () => void;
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

export function ExportModal({ sourceCanvas, defaultName, onClose }: ExportModalProps) {
  const [format, setFormat] = useState<ExportFormat>("image/png");
  const [width, setWidth] = useState(sourceCanvas.width);
  const [height, setHeight] = useState(sourceCanvas.height);
  const [lockAspect, setLockAspect] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("fit");
  const [quality, setQuality] = useState(92);
  const [bgMode, setBgMode] = useState<"transparent" | "white" | "black" | "custom">("transparent");
  const [customBg, setCustomBg] = useState("#ffffff");
  const [targetKb, setTargetKb] = useState<string>("");
  const [fileName, setFileName] = useState(defaultName.replace(/\.[^.]+$/, "") || "migan-export");
  const [estimate, setEstimate] = useState<string>("Calculating…");
  const [exporting, setExporting] = useState(false);
  const [copying, setCopying] = useState(false);
  const [note, setNote] = useState("");
  const [noteTone, setNoteTone] = useState<"info" | "error">("info");
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<PrepareExportResult | null>(null);
  const [previewUpdating, setPreviewUpdating] = useState(true);
  const [previewError, setPreviewError] = useState(false);

  const previewUrlRef = useRef<string | null>(null);
  const cachedExportRef = useRef<CachedExport | null>(null);
  const isMountedRef = useRef(true);

  const aspect = useMemo(() => sourceCanvas.width / Math.max(1, sourceCanvas.height), [sourceCanvas]);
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
  const parsedTargetKb = Number(targetKb) > 0 ? Number(targetKb) : 0;

  const settingsKey = useMemo(
    () => JSON.stringify([width, height, resizeMode, effectiveBg, format, quality, parsedTargetKb]),
    [width, height, resizeMode, effectiveBg, format, quality, parsedTargetKb]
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
    let cancelled = false;
    setPreviewUpdating(true);
    const timer = setTimeout(async () => {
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
            targetKb: parsedTargetKb
          },
          { cache: exportCacheRef.current! }
        );
        if (cancelled) return;
        applyPreparedResult(settingsKey, result);
      } catch {
        if (!cancelled) {
          cachedExportRef.current = null;
          setEstimate("Unavailable");
          setNote("");
          setNoteTone("info");
          setPreviewError(true);
          setPreviewUpdating(false);
        }
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sourceCanvas, width, height, resizeMode, effectiveBg, format, quality, parsedTargetKb, settingsKey]);

  function onWidthChange(val: number) {
    const w = Math.max(1, Math.min(8192, val || 1));
    setWidth(w);
    if (lockAspect) setHeight(Math.max(1, Math.round(w / aspect)));
  }

  function onHeightChange(val: number) {
    const h = Math.max(1, Math.min(8192, val || 1));
    setHeight(h);
    if (lockAspect) setWidth(Math.max(1, Math.round(h * aspect)));
  }

  function applyPreset(idx: number) {
    const p = PRESETS[idx];
    if (!p.w || !p.h) {
      setWidth(sourceCanvas.width);
      setHeight(sourceCanvas.height);
    } else {
      setLockAspect(false);
      setWidth(p.w);
      setHeight(p.h);
    }
  }

  async function handleExport() {
    setExporting(true);
    try {
      const cached = cachedExportRef.current;
      let result: PrepareExportResult;
      if (cached && cached.key === settingsKey && cached.sourceCanvas === sourceCanvas) {
        result = cached.result;
      } else {
        result = await prepareExportBlob(
          {
            sourceCanvas,
            width,
            height,
            resizeMode,
            bgColor: effectiveBg,
            format,
            quality,
            targetKb: parsedTargetKb
          },
          { cache: exportCacheRef.current! }
        );
        if (isMountedRef.current) {
          applyPreparedResult(settingsKey, result);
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
        width,
        height,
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
          </div>

          <div className="modal-grid">
            <label className="field">Preset
              <select onChange={e => applyPreset(Number(e.target.value))}>
                {PRESETS.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
              </select>
            </label>

            <label className="field">Format
              <select value={format} onChange={e => setFormat(e.target.value as ExportFormat)}>
                <option value="image/png">PNG (Lossless · Alpha)</option>
                <option value="image/jpeg">JPEG (Smallest photos)</option>
                <option value="image/webp">WebP (Modern · Alpha)</option>
              </select>
            </label>

            <label className="field">Width (px)
              <input type="number" min={1} max={8192} value={width} onChange={e => onWidthChange(Number(e.target.value))} />
            </label>

            <label className="field">Height (px)
              <input type="number" min={1} max={8192} value={height} onChange={e => onHeightChange(Number(e.target.value))} />
            </label>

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

            <label className="field">Target file size (KB, optional)
              <select value={targetKb} onChange={e => setTargetKb(e.target.value)}>
                <option value="">No limit</option>
                <option value="500">Under 500 KB</option>
                <option value="1024">Under 1 MB</option>
                <option value="2048">Under 2 MB</option>
              </select>
            </label>

            <label className="field">Background / Alpha
              <select value={bgMode} onChange={e => setBgMode(e.target.value as typeof bgMode)}>
                <option value="transparent">Preserve transparency</option>
                <option value="white">White</option>
                <option value="black">Black</option>
                <option value="custom">Custom color</option>
              </select>
            </label>

            {bgMode === "custom" && (
              <label className="field">Custom color
                <input type="color" value={customBg} onChange={e => setCustomBg(e.target.value)} />
              </label>
            )}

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
              <small>Canvas export strips EXIF/ICC metadata.</small>
            </div>
            <div className="row-inputs">
              <button className="subtle" onClick={handleCopyPng} disabled={exporting || copying}>
                {copying ? "Copying…" : "Copy PNG"}
              </button>
              <button className="primary" onClick={handleExport} disabled={exporting || copying}>
                {exporting ? "Exporting…" : "↓ Download file"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

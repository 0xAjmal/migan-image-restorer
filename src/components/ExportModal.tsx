import { useEffect, useMemo, useState } from "react";
import { type ResizeMode, resizeCanvas } from "../utils/imageOps";

export type ExportFormat = "image/png" | "image/jpeg" | "image/webp";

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
  { label: "4K UHD (3840 × 2160)", w: 3840, h: 2160 },
];

interface ExportModalProps {
  sourceCanvas: HTMLCanvasElement;
  defaultName: string;
  onClose: () => void;
}

function encodeCanvas(
  canvas: HTMLCanvasElement,
  format: ExportFormat,
  quality?: number,
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("Canvas export failed")),
      format,
      quality,
    );
  });
}

function formatBytes(bytes: number): string {
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function ExportModal({
  sourceCanvas,
  defaultName,
  onClose,
}: ExportModalProps) {
  const [format, setFormat] = useState<ExportFormat>("image/png");
  const [width, setWidth] = useState(sourceCanvas.width);
  const [height, setHeight] = useState(sourceCanvas.height);
  const [lockAspect, setLockAspect] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("fit");
  const [quality, setQuality] = useState(92);
  const [bgMode, setBgMode] = useState<
    "transparent" | "white" | "black" | "custom"
  >("transparent");
  const [customBg, setCustomBg] = useState("#ffffff");
  const [targetKb, setTargetKb] = useState<string>("");
  const [fileName, setFileName] = useState(
    defaultName.replace(/\.[^.]+$/, "") || "migan-export",
  );
  const [estimate, setEstimate] = useState<string>("Calculating…");
  const [exporting, setExporting] = useState(false);
  const [note, setNote] = useState("");

  const aspect = useMemo(
    () => sourceCanvas.width / Math.max(1, sourceCanvas.height),
    [sourceCanvas],
  );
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

  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const prepared = resizeCanvas(
          sourceCanvas,
          width,
          height,
          resizeMode,
          effectiveBg,
        );
        const blob = await encodeCanvas(
          prepared,
          format,
          format === "image/png" ? undefined : quality / 100,
        );
        if (!cancelled) setEstimate(formatBytes(blob.size));
      } catch {
        if (!cancelled) setEstimate("Unavailable");
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sourceCanvas, width, height, resizeMode, effectiveBg, format, quality]);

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
    setNote("");
    try {
      const targetBytes = Number(targetKb) > 0 ? Number(targetKb) * 1024 : 0;
      let outCanvas = resizeCanvas(
        sourceCanvas,
        width,
        height,
        resizeMode,
        effectiveBg,
      );
      let blob = await encodeCanvas(
        outCanvas,
        format,
        format === "image/png" ? undefined : quality / 100,
      );

      if (targetBytes > 0 && blob.size > targetBytes) {
        if (format === "image/png") {
          setNote(
            `PNG is ${formatBytes(blob.size)} (lossless PNG cannot target file size; switch to JPEG or WebP for automatic size fitting).`,
          );
        } else {
          // Binary search quality first
          let lo = 10;
          let hi = quality;
          let bestBlob: Blob | null = null;
          while (lo <= hi) {
            const mid = Math.floor((lo + hi) / 2);
            const attempt = await encodeCanvas(outCanvas, format, mid / 100);
            if (attempt.size <= targetBytes) {
              bestBlob = attempt;
              lo = mid + 1;
            } else {
              hi = mid - 1;
            }
          }
          // If even quality 10% exceeds targetBytes, progressively downscale dimensions
          if (!bestBlob) {
            let scale = 0.85;
            while (scale >= 0.25) {
              const scaled = resizeCanvas(
                sourceCanvas,
                width * scale,
                height * scale,
                resizeMode,
                effectiveBg,
              );
              const attempt = await encodeCanvas(scaled, format, 0.55);
              if (attempt.size <= targetBytes) {
                outCanvas = scaled;
                bestBlob = attempt;
                break;
              }
              scale *= 0.8;
            }
          }
          if (bestBlob) {
            blob = bestBlob;
            setNote(
              `Fitted to ${formatBytes(blob.size)} (${outCanvas.width} × ${outCanvas.height}).`,
            );
          } else {
            setNote(
              `Smallest possible output (${formatBytes(blob.size)}) still exceeds ${targetKb} KB.`,
            );
          }
        }
      }

      const ext =
        format === "image/jpeg"
          ? "jpg"
          : format === "image/webp"
            ? "webp"
            : "png";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.trim() || "migan-export"}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Export Image"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <div className="modal-card">
        <div className="modal-head">
          <strong>Export Image</strong>
          <button type="button" className="subtle small-btn" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="modal-grid">
          <label className="field">
            Preset
            <select onChange={(e) => applyPreset(Number(e.target.value))}>
              {PRESETS.map((p, i) => (
                <option key={p.label} value={i}>
                  {p.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field">
            Format
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as ExportFormat)}
            >
              <option value="image/png">PNG (Lossless · Alpha)</option>
              <option value="image/jpeg">JPEG (Smallest photos)</option>
              <option value="image/webp">WebP (Modern · Alpha)</option>
            </select>
          </label>

          <label className="field">
            Width (px)
            <input
              type="number"
              min={1}
              max={8192}
              value={width}
              onChange={(e) => onWidthChange(Number(e.target.value))}
            />
          </label>

          <label className="field">
            Height (px)
            <input
              type="number"
              min={1}
              max={8192}
              value={height}
              onChange={(e) => onHeightChange(Number(e.target.value))}
            />
          </label>

          <label className="check-pill">
            <input
              type="checkbox"
              checked={lockAspect}
              onChange={(e) => setLockAspect(e.target.checked)}
            />
            Lock aspect ratio
          </label>

          <label className="field">
            Resize mode
            <select
              value={resizeMode}
              onChange={(e) => setResizeMode(e.target.value as ResizeMode)}
            >
              <option value="fit">Fit (preserve aspect)</option>
              <option value="fill">Fill (cover & crop)</option>
              <option value="stretch">Stretch</option>
            </select>
          </label>

          {format !== "image/png" && (
            <label className="field">
              Quality ({quality}%)
              <input
                type="range"
                min={10}
                max={100}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
              />
            </label>
          )}

          <label className="field">
            Target file size (KB, optional)
            <select
              value={targetKb}
              onChange={(e) => setTargetKb(e.target.value)}
            >
              <option value="">No limit</option>
              <option value="500">Under 500 KB</option>
              <option value="1024">Under 1 MB</option>
              <option value="2048">Under 2 MB</option>
            </select>
          </label>

          <label className="field">
            Background / Alpha
            <select
              value={bgMode}
              onChange={(e) => setBgMode(e.target.value as typeof bgMode)}
            >
              <option value="transparent">Preserve transparency</option>
              <option value="white">White</option>
              <option value="black">Black</option>
              <option value="custom">Custom color</option>
            </select>
          </label>

          {bgMode === "custom" && (
            <label className="field">
              Custom color
              <input
                type="color"
                value={customBg}
                onChange={(e) => setCustomBg(e.target.value)}
              />
            </label>
          )}

          <label className="field full">
            Filename
            <input
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
            />
          </label>
        </div>

        <div className="modal-foot">
          <div className="est-meta">
            <span>
              Output:{" "}
              <b>
                {width} × {height} px
              </b>{" "}
              · Est. size: <b>{estimate}</b>
            </span>
            <small>
              Canvas export strips EXIF/ICC metadata.{note ? ` ${note}` : ""}
            </small>
          </div>
          <button
            type="button"
            className="primary"
            onClick={handleExport}
            disabled={exporting}
          >
            {exporting ? "Exporting…" : "↓ Download file"}
          </button>
        </div>
      </div>
    </div>
  );
}

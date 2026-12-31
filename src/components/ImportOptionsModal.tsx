import { useEffect, useId, useMemo, useRef, useState } from "react";
import { MAX_SOURCE_PIXELS } from "../types/document";
import { getCameraRawLabel, type ImageImportKind } from "../utils/fileImport";
import {
  createImportSession,
  resolveSvgTargetDimensions,
  type ImageImportOptions,
  type ImportInspectionResult,
  type ImportSession,
  type PreviewFrameResult,
  type RawColorSpace,
  type RawWhiteBalanceMode,
  type SvgBackgroundMode
} from "../utils/imageDecoder";
import { isAbortError } from "../worker/requestController";

export interface ImportOptionsModalProps {
  file: File;
  kind: Exclude<ImageImportKind, "native">;
  onCancel: () => void;
  onConfirm: (options: ImageImportOptions) => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const WB_OPTIONS: ReadonlyArray<{ value: RawWhiteBalanceMode; label: string }> = [
  { value: "camera", label: "As Shot" },
  { value: "auto", label: "Auto" },
  { value: "daylight", label: "Daylight" }
];

const SVG_SCALE_PRESETS: ReadonlyArray<number> = [1, 2, 4];

const SVG_BG_OPTIONS: ReadonlyArray<{ value: SvgBackgroundMode; label: string }> = [
  { value: "transparent", label: "Transparent" },
  { value: "white", label: "White" },
  { value: "black", label: "Black" },
  { value: "custom", label: "Custom" }
];

function formatEv(ev: number): string {
  const sign = ev > 0 ? "+" : "";
  return `${sign}${ev.toFixed(2)} EV`;
}

export function ImportOptionsModal({
  file,
  kind,
  onCancel,
  onConfirm
}: ImportOptionsModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const openBtnRef = useRef<HTMLButtonElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [session, setSession] = useState<ImportSession | null>(null);
  const [inspection, setInspection] = useState<ImportInspectionResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [hasPreview, setHasPreview] = useState<boolean>(false);
  const [previewLoading, setPreviewLoading] = useState<boolean>(true);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // RAW options
  const [whiteBalance, setWhiteBalance] = useState<RawWhiteBalanceMode>("camera");
  const [exposureEv, setExposureEv] = useState<number>(0);
  const [colorSpace, setColorSpace] = useState<RawColorSpace>("srgb");
  const [halfSize, setHalfSize] = useState<boolean>(false);

  // TIFF options
  const [pageIndex, setPageIndex] = useState<number>(0);

  // SVG options
  const [svgScale, setSvgScale] = useState<number>(2);
  const [svgWidthDraft, setSvgWidthDraft] = useState<string>("");
  const [svgHeightDraft, setSvgHeightDraft] = useState<string>("");
  const [svgLockAspect, setSvgLockAspect] = useState<boolean>(true);
  const [svgBackground, setSvgBackground] = useState<SvgBackgroundMode>("transparent");
  const [svgCustomBg, setSvgCustomBg] = useState<string>("#ffffff");

  // Focus restoration & Escape / focus trap
  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openBtnRef.current?.focus();
    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }
      if (e.key === "Tab") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onCancel]);

  // Open one persistent import session per file and release it on unmount / file change
  useEffect(() => {
    const nextSession = createImportSession(file, kind);
    setSession(nextSession);
    setHasPreview(false);
    return () => {
      nextSession.close();
      const canvas = previewCanvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [file, kind]);

  // Step 1: Inspect file metadata / pages / SVG viewBox via the active session
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setInspection(null);
    setInspectError(null);
    setPageIndex(0);

    session
      .inspect(controller.signal)
      .then(info => {
        if (controller.signal.aborted) return;
        setInspection(info);
        if (info.kind === "svg") {
          const defaultScale = Math.max(info.width, info.height) <= 1024 ? 2 : 1;
          setSvgScale(defaultScale);
          const resolved = resolveSvgTargetDimensions(
            info.width,
            info.height,
            { scale: defaultScale },
            MAX_SOURCE_PIXELS
          );
          setSvgWidthDraft(String(resolved.width));
          setSvgHeightDraft(String(resolved.height));
        }
      })
      .catch(err => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setInspectError(err instanceof Error ? err.message : `Could not inspect "${file.name}".`);
      });

    return () => controller.abort();
  }, [session, file]);

  const parsedSvgWidth = useMemo(() => {
    const n = Number(svgWidthDraft);
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined;
  }, [svgWidthDraft]);

  const parsedSvgHeight = useMemo(() => {
    const n = Number(svgHeightDraft);
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined;
  }, [svgHeightDraft]);

  // Step 2: Render live local preview directly to canvas when options change
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    setPreviewLoading(true);
    setPreviewError(null);

    const drawPreviewFrame = (frame: PreviewFrameResult) => {
      try {
        const canvas = previewCanvasRef.current;
        if (!canvas) return;
        canvas.width = frame.width;
        canvas.height = frame.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("Could not initialize preview canvas context.");
        }
        if (frame.rgba) {
          const imageData = ctx.createImageData(frame.width, frame.height);
          imageData.data.set(frame.rgba);
          ctx.putImageData(imageData, 0, 0);
        } else if (frame.canvas) {
          ctx.clearRect(0, 0, frame.width, frame.height);
          ctx.drawImage(frame.canvas, 0, 0, frame.width, frame.height);
        }
        setHasPreview(true);
        setPreviewLoading(false);
      } finally {
        if (frame.canvas) {
          frame.canvas.width = 0;
          frame.canvas.height = 0;
        }
      }
    };

    const delayMs = kind === "raw" ? 160 : 40;
    const timer = window.setTimeout(() => {
      session
        .renderPreview(
          {
            maxDim: 960,
            raw:
              kind === "raw"
                ? { whiteBalance, exposureEv, colorSpace, halfSize: true }
                : undefined,
            tiff: kind === "tiff" ? { pageIndex } : undefined,
            svg:
              kind === "svg"
                ? {
                    width: parsedSvgWidth,
                    height: parsedSvgHeight,
                    scale: svgScale,
                    background: svgBackground,
                    customBg: svgCustomBg
                  }
                : undefined
          },
          controller.signal
        )
        .then(frame => {
          if (controller.signal.aborted) {
            if (frame.canvas) {
              frame.canvas.width = 0;
              frame.canvas.height = 0;
            }
            return;
          }
          drawPreviewFrame(frame);
        })
        .catch(err => {
          if (controller.signal.aborted || isAbortError(err)) return;
          setPreviewLoading(false);
          setPreviewError(err instanceof Error ? err.message : "Could not render preview.");
        });
    }, delayMs);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    session,
    kind,
    whiteBalance,
    exposureEv,
    colorSpace,
    pageIndex,
    parsedSvgWidth,
    parsedSvgHeight,
    svgScale,
    svgBackground,
    svgCustomBg
  ]);

  function handleSelectSvgScale(scale: number) {
    setSvgScale(scale);
    if (!inspection) return;
    const resolved = resolveSvgTargetDimensions(
      inspection.width,
      inspection.height,
      { scale },
      MAX_SOURCE_PIXELS
    );
    setSvgWidthDraft(String(resolved.width));
    setSvgHeightDraft(String(resolved.height));
  }

  function handleSvgWidthChange(val: string) {
    setSvgWidthDraft(val);
    const num = Number(val);
    if (svgLockAspect && inspection && inspection.width > 0 && Number.isFinite(num) && num >= 1) {
      const nextH = Math.max(1, Math.round((num * inspection.height) / inspection.width));
      setSvgHeightDraft(String(nextH));
    }
  }

  function handleSvgHeightChange(val: string) {
    setSvgHeightDraft(val);
    const num = Number(val);
    if (svgLockAspect && inspection && inspection.height > 0 && Number.isFinite(num) && num >= 1) {
      const nextW = Math.max(1, Math.round((num * inspection.width) / inspection.height));
      setSvgWidthDraft(String(nextW));
    }
  }

  function handleConfirm() {
    if (kind === "raw") {
      onConfirm({
        raw: {
          whiteBalance,
          exposureEv,
          colorSpace,
          halfSize
        }
      });
      return;
    }
    if (kind === "tiff") {
      onConfirm({
        tiff: { pageIndex }
      });
      return;
    }
    onConfirm({
      svg: {
        width: parsedSvgWidth,
        height: parsedSvgHeight,
        scale: svgScale,
        background: svgBackground,
        customBg: svgCustomBg
      }
    });
  }

  const title =
    kind === "raw"
      ? "Import Camera RAW"
      : kind === "tiff"
        ? "Import TIFF Image"
        : "Import SVG Vector";

  const activeTiffPage =
    kind === "tiff" && inspection?.pages ? inspection.pages[pageIndex] ?? inspection.pages[0] : null;

  const subtitle = useMemo(() => {
    const parts: string[] = [file.name];
    if (kind === "raw") {
      parts.push(getCameraRawLabel(file));
      if (inspection?.width && inspection?.height) {
        parts.push(`${inspection.width} × ${inspection.height}`);
      }
      parts.push(`${inspection?.bitDepth ?? 14}-bit`);
    } else if (kind === "tiff") {
      parts.push("TIFF");
      if (activeTiffPage?.width && activeTiffPage?.height) {
        parts.push(`${activeTiffPage.width} × ${activeTiffPage.height}`);
      }
      if (inspection?.pageCount && inspection.pageCount > 1) {
        parts.push(`${inspection.pageCount} pages`);
      } else if (activeTiffPage?.bitsPerSample) {
        parts.push(`${activeTiffPage.bitsPerSample}-bit`);
      }
    } else {
      parts.push("SVG");
      if (inspection?.width && inspection?.height) {
        parts.push(`viewBox ${inspection.width} × ${inspection.height}`);
      }
    }
    return parts.join(" · ");
  }, [file, kind, inspection, activeTiffPage]);

  const halfW = inspection?.width ? Math.max(1, Math.floor(inspection.width / 2)) : 0;
  const halfH = inspection?.height ? Math.max(1, Math.floor(inspection.height / 2)) : 0;

  const statusCaption =
    kind === "svg"
      ? inspection?.strippedSvgCount
        ? `Sanitized locally · ${inspection.strippedSvgCount} unsafe ${inspection.strippedSvgCount === 1 ? "item" : "items"} stripped`
        : "Sanitized & rasterized locally · Scripts stripped"
      : "Decoded locally in Web Worker · EXIF & ICC preserved";

  const hasFatalError = Boolean(inspectError);

  return (
    <div
      className="modal-backdrop"
      onClick={e => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card import-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-head import-modal-head">
          <div className="import-modal-title-group">
            <strong id={titleId}>{title}</strong>
            <span className="import-modal-subtitle">{subtitle}</span>
          </div>
          <button
            type="button"
            className="subtle small-btn"
            aria-label="Close modal"
            onClick={onCancel}
          >
            ✕
          </button>
        </div>

        <div className="import-modal-body">
          <div className="import-modal-preview-col">
            <div className="import-modal-preview-frame">
              <canvas
                ref={previewCanvasRef}
                role="img"
                aria-label={`${file.name} import preview`}
                className={`import-modal-preview-img${previewLoading ? " loading" : ""}`}
                hidden={!hasPreview}
                style={hasPreview ? undefined : { display: "none" }}
              />
              {!hasPreview && (
                <div className="import-modal-preview-placeholder">
                  {previewError || inspectError ? (
                    <span className="import-modal-error-text">{previewError || inspectError}</span>
                  ) : (
                    <span>Decoding preview locally…</span>
                  )}
                </div>
              )}
              {previewLoading && hasPreview && (
                <div className="import-modal-preview-badge" role="status">
                  Updating…
                </div>
              )}
            </div>
            <div className="import-modal-caption">
              <span className="import-modal-caption-dot" aria-hidden="true" />
              <span>{statusCaption}</span>
            </div>
          </div>

          <div className="import-modal-controls-col">
            {kind === "raw" && (
              <>
                <div className="import-field">
                  <span className="import-field-label">White Balance</span>
                  <div className="import-segmented" role="group" aria-label="White Balance">
                    {WB_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`import-seg-btn${whiteBalance === opt.value ? " active" : ""}`}
                        aria-pressed={whiteBalance === opt.value}
                        onClick={() => setWhiteBalance(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="import-field">
                  <div className="import-field-row">
                    <label className="import-field-label" htmlFor="import-raw-exposure">
                      Exposure
                    </label>
                    <span className="import-field-mono">{formatEv(exposureEv)}</span>
                  </div>
                  <input
                    id="import-raw-exposure"
                    type="range"
                    min={-2}
                    max={2}
                    step={0.05}
                    value={exposureEv}
                    onChange={e => setExposureEv(Number(e.target.value))}
                  />
                </div>

                <div className="import-field">
                  <label className="import-field-label" htmlFor="import-raw-colorspace">
                    Color Space
                  </label>
                  <select
                    id="import-raw-colorspace"
                    className="import-select"
                    value={colorSpace}
                    onChange={e => setColorSpace(e.target.value as RawColorSpace)}
                  >
                    <option value="srgb">sRGB</option>
                    <option value="display-p3">Display P3</option>
                    <option value="adobe-rgb">Adobe RGB (1998)</option>
                  </select>
                </div>

                <label className="import-checkbox-row">
                  <input
                    type="checkbox"
                    checked={halfSize}
                    onChange={e => setHalfSize(e.target.checked)}
                  />
                  <span>
                    Half-size fast decode
                    {halfW > 0 && halfH > 0 ? ` (${halfW} × ${halfH})` : ""}
                  </span>
                </label>
              </>
            )}

            {kind === "tiff" && (
              <>
                <div className="import-field">
                  <label className="import-field-label" htmlFor="import-tiff-page">
                    TIFF Page
                  </label>
                  {inspection?.pages && inspection.pages.length > 1 ? (
                    <select
                      id="import-tiff-page"
                      className="import-select"
                      value={pageIndex}
                      onChange={e => setPageIndex(Number(e.target.value))}
                    >
                      {inspection.pages.map(p => (
                        <option key={p.index} value={p.index}>
                          Page {p.index + 1} of {inspection.pages!.length} — {p.width} × {p.height}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="import-info-box">
                      Single-page TIFF
                      {activeTiffPage
                        ? ` · ${activeTiffPage.width} × ${activeTiffPage.height}`
                        : ""}
                    </div>
                  )}
                </div>

                {activeTiffPage && (
                  <div className="import-info-grid">
                    <div className="import-info-item">
                      <span>Bit Depth</span>
                      <strong>{activeTiffPage.bitsPerSample}-bit</strong>
                    </div>
                    <div className="import-info-item">
                      <span>Compression</span>
                      <strong>{activeTiffPage.compression}</strong>
                    </div>
                  </div>
                )}
              </>
            )}

            {kind === "svg" && (
              <>
                <div className="import-field">
                  <span className="import-field-label">Scale Preset</span>
                  <div className="import-segmented" role="group" aria-label="SVG scale preset">
                    {SVG_SCALE_PRESETS.map(scale => (
                      <button
                        key={scale}
                        type="button"
                        className={`import-seg-btn${svgScale === scale ? " active" : ""}`}
                        aria-pressed={svgScale === scale}
                        onClick={() => handleSelectSvgScale(scale)}
                      >
                        {scale}x
                      </button>
                    ))}
                  </div>
                </div>

                <div className="import-field">
                  <div className="import-field-row">
                    <span className="import-field-label">Target Dimensions (px)</span>
                    <label className="import-inline-check">
                      <input
                        type="checkbox"
                        checked={svgLockAspect}
                        onChange={e => setSvgLockAspect(e.target.checked)}
                      />
                      <span>Lock aspect</span>
                    </label>
                  </div>
                  <div className="import-dims-grid">
                    <input
                      type="number"
                      aria-label="Target width in pixels"
                      className="import-number-input"
                      min={1}
                      max={16000}
                      value={svgWidthDraft}
                      onChange={e => handleSvgWidthChange(e.target.value)}
                    />
                    <span className="import-dims-sep" aria-hidden="true">
                      ×
                    </span>
                    <input
                      type="number"
                      aria-label="Target height in pixels"
                      className="import-number-input"
                      min={1}
                      max={16000}
                      value={svgHeightDraft}
                      onChange={e => handleSvgHeightChange(e.target.value)}
                    />
                  </div>
                </div>

                <div className="import-field">
                  <label className="import-field-label" htmlFor="import-svg-bg">
                    Background Fill
                  </label>
                  <div className="import-bg-row">
                    <select
                      id="import-svg-bg"
                      className="import-select"
                      value={svgBackground}
                      onChange={e => setSvgBackground(e.target.value as SvgBackgroundMode)}
                    >
                      {SVG_BG_OPTIONS.map(opt => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    {svgBackground === "custom" && (
                      <input
                        type="color"
                        aria-label="Custom SVG background color"
                        className="import-color-input"
                        value={svgCustomBg}
                        onChange={e => setSvgCustomBg(e.target.value)}
                      />
                    )}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>

        <div className="modal-foot import-modal-foot">
          <button type="button" className="subtle" onClick={onCancel}>
            Cancel
          </button>
          <button
            ref={openBtnRef}
            type="button"
            className="primary"
            disabled={hasFatalError}
            onClick={handleConfirm}
          >
            Open Image
          </button>
        </div>
      </div>
    </div>
  );
}

export default ImportOptionsModal;

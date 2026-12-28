import { useEffect, useId, useMemo, useRef, useState } from "react";
import { MAX_SOURCE_PIXELS } from "../types/document";
import {
  getCameraRawLabel,
  resolveImageFormatLabel,
  type ImageImportKind
} from "../utils/fileImport";
import {
  inspectImageForImport,
  renderImagePreviewUrl,
  resolveSvgTargetDimensions,
  type HeicColorSpace,
  type HeicHdrToneMapMode,
  type ImageImportOptions,
  type ImportInspectionResult,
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

const HEIC_TONE_MAP_OPTIONS: ReadonlyArray<{ value: HeicHdrToneMapMode; label: string }> = [
  { value: "auto-sdr", label: "Auto SDR" },
  { value: "preserve-highlights", label: "Preserve Highlights" }
];

function rgbaBufferToDataUrl(rgbaBuffer: ArrayBuffer, width: number, height: number): string | null {
  if (typeof document === "undefined" || width <= 0 || height <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    canvas.width = 0;
    canvas.height = 0;
    return null;
  }
  const imageData = ctx.createImageData(width, height);
  imageData.data.set(new Uint8ClampedArray(rgbaBuffer));
  ctx.putImageData(imageData, 0, 0);
  const url = canvas.toDataURL("image/jpeg", 0.78);
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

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

  const [inspection, setInspection] = useState<ImportInspectionResult | null>(null);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState<boolean>(true);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // RAW options
  const [whiteBalance, setWhiteBalance] = useState<RawWhiteBalanceMode>("camera");
  const [exposureEv, setExposureEv] = useState<number>(0);
  const [colorSpace, setColorSpace] = useState<RawColorSpace>("srgb");
  const [halfSize, setHalfSize] = useState<boolean>(false);

  // TIFF options
  const [pageIndex, setPageIndex] = useState<number>(0);

  // HEIC / HEIF options
  const [heicFrameIndex, setHeicFrameIndex] = useState<number>(0);
  const [heicToneMap, setHeicToneMap] = useState<HeicHdrToneMapMode>("auto-sdr");
  const [heicColorSpace, setHeicColorSpace] = useState<HeicColorSpace>("display-p3");
  const [heicThumbUrls, setHeicThumbUrls] = useState<Record<number, string>>({});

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

  // Step 1: Inspect file metadata / pages / SVG viewBox
  useEffect(() => {
    const controller = new AbortController();
    setInspection(null);
    setInspectError(null);
    setPageIndex(0);
    setHeicFrameIndex(0);
    setHeicToneMap("auto-sdr");
    setHeicThumbUrls({});

    inspectImageForImport(file, controller.signal)
      .then(info => {
        if (controller.signal.aborted) return;
        setInspection(info);
        if (info.kind === "heic") {
          setHeicFrameIndex(info.primaryFrameIndex ?? 0);
          if (info.colorSpace) {
            setHeicColorSpace(info.colorSpace);
          }
          if (info.frames && info.frames.length > 1) {
            const thumbs: Record<number, string> = {};
            for (const frame of info.frames) {
              if (frame.thumbnailRgba && frame.thumbnailWidth && frame.thumbnailHeight) {
                const url = rgbaBufferToDataUrl(
                  frame.thumbnailRgba,
                  frame.thumbnailWidth,
                  frame.thumbnailHeight
                );
                if (url) {
                  thumbs[frame.index] = url;
                }
              }
            }
            setHeicThumbUrls(thumbs);
          }
        }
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
  }, [file]);

  const parsedSvgWidth = useMemo(() => {
    const n = Number(svgWidthDraft);
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined;
  }, [svgWidthDraft]);

  const parsedSvgHeight = useMemo(() => {
    const n = Number(svgHeightDraft);
    return Number.isFinite(n) && n >= 1 ? Math.round(n) : undefined;
  }, [svgHeightDraft]);

  // Step 2: Render live local preview when options change (debounced slightly for RAW slider)
  useEffect(() => {
    const controller = new AbortController();
    let activeUrl: string | null = null;
    setPreviewLoading(true);
    setPreviewError(null);

    const delayMs = kind === "raw" ? 160 : 40;
    const timer = window.setTimeout(() => {
      renderImagePreviewUrl(file, {
        signal: controller.signal,
        maxDim: 960,
        raw:
          kind === "raw"
            ? { whiteBalance, exposureEv, colorSpace, halfSize: true }
            : undefined,
        tiff: kind === "tiff" ? { pageIndex } : undefined,
        heic:
          kind === "heic"
            ? {
                imageIndex: heicFrameIndex,
                hdrToneMap: heicToneMap,
                colorSpace: heicColorSpace
              }
            : undefined,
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
      })
        .then(url => {
          if (controller.signal.aborted) {
            URL.revokeObjectURL(url);
            return;
          }
          activeUrl = url;
          setPreviewUrl(prev => {
            if (prev) URL.revokeObjectURL(prev);
            return url;
          });
          setPreviewLoading(false);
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
      if (activeUrl) {
        URL.revokeObjectURL(activeUrl);
      }
    };
  }, [
    file,
    kind,
    whiteBalance,
    exposureEv,
    colorSpace,
    pageIndex,
    heicFrameIndex,
    heicToneMap,
    heicColorSpace,
    parsedSvgWidth,
    parsedSvgHeight,
    svgScale,
    svgBackground,
    svgCustomBg
  ]);

  // Revoke final previewUrl on unmount
  useEffect(() => {
    return () => {
      setPreviewUrl(prev => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
  }, []);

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
    if (kind === "heic") {
      onConfirm({
        heic: {
          imageIndex: heicFrameIndex,
          hdrToneMap: heicToneMap,
          colorSpace: heicColorSpace
        }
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
        : kind === "heic"
          ? "Import HEIC / HEIF Image"
          : "Import SVG Vector";

  const activeTiffPage =
    kind === "tiff" && inspection?.pages ? inspection.pages[pageIndex] ?? inspection.pages[0] : null;

  const activeHeicFrame =
    kind === "heic" && inspection?.frames
      ? inspection.frames[heicFrameIndex] ?? inspection.frames[0]
      : null;

  const heicFormatLabel = kind === "heic" ? resolveImageFormatLabel(file) : "HEIC";

  const heicUsingNative =
    kind === "heic" &&
    inspection?.decoderBackend === "native" &&
    heicFrameIndex === 0 &&
    heicToneMap === "auto-sdr";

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
    } else if (kind === "heic") {
      parts.push(heicFormatLabel);
      const w = activeHeicFrame?.width ?? inspection?.width;
      const h = activeHeicFrame?.height ?? inspection?.height;
      if (w && h) {
        parts.push(`${w} × ${h}`);
      }
      if (inspection?.frameCount && inspection.frameCount > 1) {
        parts.push(`${inspection.frameCount} frames`);
      }
      parts.push(`${activeHeicFrame?.bitDepth ?? inspection?.bitDepth ?? 8}-bit`);
    } else {
      parts.push("SVG");
      if (inspection?.width && inspection?.height) {
        parts.push(`viewBox ${inspection.width} × ${inspection.height}`);
      }
    }
    return parts.join(" · ");
  }, [file, kind, inspection, activeTiffPage, activeHeicFrame, heicFormatLabel]);

  const halfW = inspection?.width ? Math.max(1, Math.floor(inspection.width / 2)) : 0;
  const halfH = inspection?.height ? Math.max(1, Math.floor(inspection.height / 2)) : 0;

  const statusCaption =
    kind === "svg"
      ? inspection?.strippedSvgCount
        ? `Sanitized locally · ${inspection.strippedSvgCount} unsafe ${inspection.strippedSvgCount === 1 ? "item" : "items"} stripped`
        : "Sanitized & rasterized locally · Scripts stripped"
      : heicUsingNative
        ? "Decoded natively in browser · EXIF & ICC preserved"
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
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt={`${file.name} import preview`}
                  className={`import-modal-preview-img${previewLoading ? " loading" : ""}`}
                />
              ) : (
                <div className="import-modal-preview-placeholder">
                  {previewError || inspectError ? (
                    <span className="import-modal-error-text">{previewError || inspectError}</span>
                  ) : (
                    <span>Decoding preview locally…</span>
                  )}
                </div>
              )}
              {previewLoading && previewUrl && (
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

            {kind === "heic" && (
              <>
                <div className="import-field">
                  <label className="import-field-label" htmlFor="import-heic-frame">
                    Image Frame
                  </label>
                  {inspection?.frames && inspection.frames.length > 1 ? (
                    <>
                      <select
                        id="import-heic-frame"
                        className="import-select"
                        value={heicFrameIndex}
                        onChange={e => setHeicFrameIndex(Number(e.target.value))}
                      >
                        {inspection.frames.map(frame => (
                          <option key={frame.index} value={frame.index}>
                            Frame {frame.index + 1} of {inspection.frames!.length}
                            {frame.isPrimary ? " (Primary)" : ""} — {frame.width} × {frame.height}
                          </option>
                        ))}
                      </select>
                      <div
                        className="import-heic-thumbs"
                        role="group"
                        aria-label="HEIC frame thumbnails"
                      >
                        {inspection.frames.slice(0, 6).map(frame => {
                          const thumbUrl = heicThumbUrls[frame.index];
                          const isSelected = heicFrameIndex === frame.index;
                          return (
                            <button
                              key={frame.index}
                              type="button"
                              className={`import-heic-thumb-btn${isSelected ? " active" : ""}`}
                              aria-pressed={isSelected}
                              onClick={() => setHeicFrameIndex(frame.index)}
                            >
                              {thumbUrl ? (
                                <img
                                  src={thumbUrl}
                                  alt={`Frame ${frame.index + 1} thumbnail`}
                                  className="import-heic-thumb-img"
                                />
                              ) : (
                                <span className="import-heic-thumb-fallback">
                                  {frame.width}×{frame.height}
                                </span>
                              )}
                              <span className="import-heic-thumb-label">
                                Frame {frame.index + 1}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="import-info-box">
                      Single-frame {heicFormatLabel}
                      {activeHeicFrame
                        ? ` · ${activeHeicFrame.width} × ${activeHeicFrame.height}`
                        : inspection?.width && inspection?.height
                          ? ` · ${inspection.width} × ${inspection.height}`
                          : ""}
                    </div>
                  )}
                </div>

                <div className="import-field">
                  <span className="import-field-label">HDR Tone Mapping</span>
                  <div
                    className="import-segmented import-segmented-2"
                    role="group"
                    aria-label="HDR Tone Mapping"
                  >
                    {HEIC_TONE_MAP_OPTIONS.map(opt => (
                      <button
                        key={opt.value}
                        type="button"
                        className={`import-seg-btn${heicToneMap === opt.value ? " active" : ""}`}
                        aria-pressed={heicToneMap === opt.value}
                        onClick={() => setHeicToneMap(opt.value)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="import-field">
                  <label className="import-field-label" htmlFor="import-heic-colorspace">
                    Color Space
                  </label>
                  <select
                    id="import-heic-colorspace"
                    className="import-select"
                    value={heicColorSpace}
                    onChange={e => setHeicColorSpace(e.target.value as HeicColorSpace)}
                  >
                    <option value="display-p3">Display P3</option>
                    <option value="srgb">sRGB IEC61966-2.1</option>
                    <option value="rec2020">Rec. 2020</option>
                  </select>
                </div>

                <div className="import-info-grid">
                  <div className="import-info-item">
                    <span>Bit Depth</span>
                    <strong>{activeHeicFrame?.bitDepth ?? inspection?.bitDepth ?? 8}-bit</strong>
                  </div>
                  <div className="import-info-item">
                    <span>Decoder</span>
                    <strong>{heicUsingNative ? "Native Fast Path" : "Web Worker (WASM)"}</strong>
                  </div>
                </div>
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

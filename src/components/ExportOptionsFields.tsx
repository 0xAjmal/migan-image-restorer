import { useEffect, useState, type ReactNode } from "react";
import {
  DEFAULT_AVIF_SPEED,
  detectAvifEncoderBackend,
  getCachedAvifEncoderBackend,
  type AvifEncoderBackend,
  type AvifEncodingSpeed
} from "../utils/avifEncoder";
import type { ExportFormat } from "../utils/exportImage";
import type { ExportTargetKb } from "../utils/exportPrefs";
import {
  formatTargetSizeSupportedFormatsList,
  getPrintDpiHint,
  isTargetSizeSupported,
  isTransparencySupported,
  resolveEffectiveBgMode,
  type ExportBgMode
} from "../utils/exportValidation";
import { formatMetadataPolicyDescription, type MetadataPolicy } from "../utils/imageMetadata";

export interface ExportOptionItem<T extends string> {
  readonly value: T;
  readonly label: string;
}

export const EXPORT_FORMAT_OPTIONS: ReadonlyArray<ExportOptionItem<ExportFormat>> = [
  { value: "image/png", label: "PNG (Lossless · Alpha)" },
  { value: "image/jpeg", label: "JPEG (Smallest photos)" },
  { value: "image/webp", label: "WebP (Modern · Alpha)" },
  { value: "image/avif", label: "AVIF (Smallest · Alpha)" }
];

export const AVIF_SPEED_OPTIONS: ReadonlyArray<ExportOptionItem<AvifEncodingSpeed>> = [
  { value: "fast", label: "Fast" },
  { value: "balanced", label: "Balanced" },
  { value: "smallest", label: "Smallest" }
];

export const EXPORT_TARGET_SIZE_OPTIONS: ReadonlyArray<ExportOptionItem<ExportTargetKb>> = [
  { value: "", label: "No limit" },
  { value: "500", label: "Under 500 KB" },
  { value: "1024", label: "Under 1 MB" },
  { value: "2048", label: "Under 2 MB" }
];

export const METADATA_POLICY_OPTIONS: ReadonlyArray<ExportOptionItem<MetadataPolicy>> = [
  { value: "strip_gps", label: "Strip GPS / Preserve Safe" },
  { value: "preserve_all", label: "Preserve All Metadata" },
  { value: "strip_all", label: "Strip All Metadata" }
];

/**
 * Lazily probes native AVIF canvas support when AVIF format is selected,
 * cancelling state updates if the format changes or the component unmounts.
 */
export function useAvifEncoderBackend(format: ExportFormat): AvifEncoderBackend | null {
  const [avifBackend, setAvifBackend] = useState<AvifEncoderBackend | null>(() =>
    getCachedAvifEncoderBackend()
  );

  useEffect(() => {
    if (format !== "image/avif") return;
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
  }, [format]);

  return avifBackend;
}

export interface ExportFormatFieldProps {
  format: ExportFormat;
  onChange: (format: ExportFormat) => void;
  disabled?: boolean;
  printDpiHint?: string | null;
  showWebpPrintHint?: boolean;
  ariaLabel?: string;
}

export function ExportFormatField({
  format,
  onChange,
  disabled = false,
  printDpiHint,
  showWebpPrintHint = false,
  ariaLabel
}: ExportFormatFieldProps) {
  const resolvedPrintDpiHint =
    printDpiHint !== undefined
      ? printDpiHint
      : showWebpPrintHint
      ? getPrintDpiHint(format)
      : null;

  return (
    <label className="field">
      Format
      <select
        aria-label={ariaLabel}
        value={format}
        disabled={disabled}
        onChange={e => onChange(e.target.value as ExportFormat)}
      >
        {EXPORT_FORMAT_OPTIONS.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {resolvedPrintDpiHint && (
        <span className="field-hint">
          {resolvedPrintDpiHint}
        </span>
      )}
    </label>
  );
}

export interface ExportBgOptionLabels {
  white?: string;
  black?: string;
  custom?: string;
}

export interface ExportOptionsFieldsProps {
  format: ExportFormat;
  quality: number;
  onQualityChange: (quality: number) => void;
  avifSpeed?: AvifEncodingSpeed;
  onAvifSpeedChange: (speed: AvifEncodingSpeed) => void;
  avifBackend?: AvifEncoderBackend | null;
  targetKb: string;
  onTargetKbChange: (targetKb: ExportTargetKb) => void;
  bgMode: ExportBgMode;
  onBgModeChange: (bgMode: ExportBgMode) => void;
  customBg?: string;
  onCustomBgChange?: (color: string) => void;
  renderCustomColor?: () => ReactNode;
  metadataPolicy: MetadataPolicy;
  onMetadataPolicyChange: (policy: MetadataPolicy) => void;
  disabled?: boolean;
  sourceHasTransparency?: boolean;
  qualityVariant?: "field" | "slider";
  avifSpeedAriaLabel?: string;
  targetSizeLabel?: string;
  targetSizeAriaLabel?: string;
  bgModeAriaLabel?: string;
  bgOptionLabels?: ExportBgOptionLabels;
  metadataFieldClassName?: string;
  metadataAriaLabel?: string;
}

export function ExportOptionsFields({
  format,
  quality,
  onQualityChange,
  avifSpeed,
  onAvifSpeedChange,
  avifBackend,
  targetKb,
  onTargetKbChange,
  bgMode,
  onBgModeChange,
  customBg = "#ffffff",
  onCustomBgChange,
  renderCustomColor,
  metadataPolicy,
  onMetadataPolicyChange,
  disabled = false,
  sourceHasTransparency = true,
  qualityVariant = "field",
  avifSpeedAriaLabel = "Encoding speed",
  targetSizeLabel = "Target file size (KB, optional)",
  targetSizeAriaLabel,
  bgModeAriaLabel,
  bgOptionLabels,
  metadataFieldClassName = "field full",
  metadataAriaLabel = "Metadata policy"
}: ExportOptionsFieldsProps) {
  const detectedAvifBackend = useAvifEncoderBackend(format);
  const resolvedAvifBackend = avifBackend !== undefined ? avifBackend : detectedAvifBackend;
  const activeAvifSpeed = avifSpeed ?? DEFAULT_AVIF_SPEED;
  const targetSizeSupported = isTargetSizeSupported(format);
  const transparencySupported = isTransparencySupported(format);
  const targetSizeFormatsList = formatTargetSizeSupportedFormatsList();
  const effectiveBgMode = resolveEffectiveBgMode(format, bgMode);

  return (
    <>
      {format !== "image/png" &&
        (qualityVariant === "slider" ? (
          <label className="slider-field">
            <span>
              Quality <b>{quality}%</b>
            </span>
            <input
              type="range"
              min={10}
              max={100}
              value={quality}
              disabled={disabled}
              onChange={e => onQualityChange(Number(e.target.value))}
            />
          </label>
        ) : (
          <label className="field full">
            Quality ({quality}%)
            <input
              type="range"
              min={10}
              max={100}
              value={quality}
              disabled={disabled}
              onChange={e => onQualityChange(Number(e.target.value))}
            />
          </label>
        ))}

      {format === "image/avif" && (
        <div className="avif-encoder-panel">
          {resolvedAvifBackend === "wasm" && (
            <div className="avif-speed-row">
              <span className="avif-speed-label">Encoding speed</span>
              <div
                className="seg-toggle seg-toggle-3 avif-speed-toggle"
                role="group"
                aria-label={avifSpeedAriaLabel}
              >
                {AVIF_SPEED_OPTIONS.map(speedOption => (
                  <button
                    key={speedOption.value}
                    type="button"
                    className={activeAvifSpeed === speedOption.value ? "active" : undefined}
                    aria-pressed={activeAvifSpeed === speedOption.value}
                    disabled={disabled}
                    onClick={() => onAvifSpeedChange(speedOption.value)}
                  >
                    {speedOption.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <span className="field-hint">
            {resolvedAvifBackend === "wasm"
              ? "On-device WASM encoder · runs in background worker"
              : resolvedAvifBackend === "native"
              ? "Native browser encoder"
              : "Detecting AVIF encoder…"}
          </span>
        </div>
      )}

      <label className={`field${!targetSizeSupported ? " field-disabled" : ""}`}>
        {targetSizeLabel}
        <select
          aria-label={targetSizeAriaLabel}
          value={targetSizeSupported ? targetKb : ""}
          disabled={!targetSizeSupported || disabled}
          onChange={e => onTargetKbChange(e.target.value as ExportTargetKb)}
        >
          {EXPORT_TARGET_SIZE_OPTIONS.map(option => (
            <option key={option.value || "none"} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {!targetSizeSupported && (
          <span className="field-hint">
            Lossless PNG does not support size limits. Switch to {targetSizeFormatsList}.
          </span>
        )}
      </label>

      <label className="field">
        Background / Alpha
        <select
          aria-label={bgModeAriaLabel}
          value={effectiveBgMode}
          disabled={disabled}
          onChange={e => onBgModeChange(e.target.value as ExportBgMode)}
        >
          <option value="transparent" disabled={!transparencySupported}>
            {sourceHasTransparency ? "Preserve transparency" : "Keep rendered backdrop"}
          </option>
          <option value="white">{bgOptionLabels?.white ?? "White"}</option>
          <option value="black">{bgOptionLabels?.black ?? "Black"}</option>
          <option value="custom">{bgOptionLabels?.custom ?? "Custom color"}</option>
        </select>
        {!transparencySupported && (
          <span className="field-hint">
            JPEG does not support transparency. Transparent areas use a solid fill.
          </span>
        )}
      </label>

      {effectiveBgMode === "custom" &&
        (renderCustomColor ? (
          renderCustomColor()
        ) : (
          <label className="field">
            Custom color
            <input
              type="color"
              value={customBg}
              disabled={disabled}
              onChange={e => onCustomBgChange?.(e.target.value)}
            />
          </label>
        ))}

      <label className={metadataFieldClassName}>
        Metadata policy
        <select
          aria-label={metadataAriaLabel}
          value={metadataPolicy}
          disabled={disabled}
          onChange={e => onMetadataPolicyChange(e.target.value as MetadataPolicy)}
        >
          {METADATA_POLICY_OPTIONS.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <span className="field-hint">
          {formatMetadataPolicyDescription(metadataPolicy, format)}
        </span>
      </label>
    </>
  );
}

import type { ExportFormat } from "./exportImage";
import type { ResizeMode } from "./imageOps";

export const MIN_DIMENSION = 1;
export const MAX_DIMENSION = 8192;

export type DimensionUnit = "px" | "in" | "cm" | "mm";
export type PhysicalUnit = Exclude<DimensionUnit, "px">;

export const DIMENSION_UNITS: ReadonlyArray<DimensionUnit> = ["px", "in", "cm", "mm"];
export const DPI_PRESETS = [72, 150, 300, 600] as const;
export const MIN_DPI = 36;
export const MAX_DPI = 1200;
export const DEFAULT_DPI = 72;
export const PRINT_QUALITY_MIN_DPI = 150;
export const ID_QUALITY_MIN_DPI = 300;
export const CM_PER_INCH = 2.54;
export const MM_PER_INCH = 25.4;

export type ExportBgMode = "transparent" | "white" | "black" | "custom";
export type PresetSelection = "custom" | string;

export interface ExportPresetDimensions {
  w?: number;
  h?: number;
}

export function clampDpi(value: number, min = MIN_DPI, max = MAX_DPI): number {
  if (!Number.isFinite(value)) return DEFAULT_DPI;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function parseDpiDraft(
  draft: string,
  fallback: number,
  min = MIN_DPI,
  max = MAX_DPI
): number {
  const safeFallback = clampDpi(fallback, min, max);
  const trimmed = draft.trim();
  if (!trimmed) return safeFallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return safeFallback;
  return clampDpi(parsed, min, max);
}

export function physicalToInches(value: number, unit: PhysicalUnit): number {
  if (unit === "cm") return value / CM_PER_INCH;
  if (unit === "mm") return value / MM_PER_INCH;
  return value;
}

export function inchesToPhysical(inches: number, unit: PhysicalUnit): number {
  if (unit === "cm") return inches * CM_PER_INCH;
  if (unit === "mm") return inches * MM_PER_INCH;
  return inches;
}

export function physicalToPixels(
  value: number,
  unit: DimensionUnit,
  dpi: number,
  min = MIN_DIMENSION,
  max = MAX_DIMENSION
): number {
  if (!Number.isFinite(value)) return min;
  if (unit === "px") return clampDimension(value, min, max);
  const safeDpi = clampDpi(dpi);
  return clampDimension(Math.round(physicalToInches(value, unit) * safeDpi), min, max);
}

export function pixelsToPhysical(pixels: number, unit: DimensionUnit, dpi: number): number {
  if (unit === "px") return Math.round(pixels);
  const safeDpi = clampDpi(dpi);
  return inchesToPhysical(pixels / safeDpi, unit);
}

export function formatDimensionValue(value: number, unit: DimensionUnit): string {
  if (!Number.isFinite(value)) return unit === "px" ? "1" : "0.00";
  if (unit === "px") return String(Math.round(value));
  if (unit === "mm") return value.toFixed(1);
  return value.toFixed(2);
}

export function formatPhysicalDimensions(
  widthPx: number,
  heightPx: number,
  unit: DimensionUnit,
  dpi: number
): string {
  const displayUnit: PhysicalUnit = unit === "px" ? "in" : unit;
  const wPhys = pixelsToPhysical(widthPx, displayUnit, dpi);
  const hPhys = pixelsToPhysical(heightPx, displayUnit, dpi);
  return `${formatDimensionValue(wPhys, displayUnit)} × ${formatDimensionValue(hPhys, displayUnit)} ${displayUnit}`;
}

export function parsePhysicalDimensionDraft(
  draft: string,
  fallbackPx: number,
  unit: DimensionUnit,
  dpi: number,
  min = MIN_DIMENSION,
  max = MAX_DIMENSION
): number {
  if (unit === "px") {
    return parseDimensionDraft(draft, fallbackPx, min, max);
  }
  const safeFallback = clampDimension(fallbackPx, min, max);
  const trimmed = draft.trim();
  if (!trimmed) return safeFallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return safeFallback;
  return physicalToPixels(parsed, unit, dpi, min, max);
}

export interface PrintQualityWarning {
  effectiveDpi: number;
  recommendedDpi: number;
  thresholdDpi: number;
  sizeLabel: string;
  message: string;
}

export function computeEffectivePrintDpi(
  sourceWidth: number,
  sourceHeight: number,
  targetWidthPx: number,
  targetHeightPx: number,
  targetDpi: number,
  resizeMode: ResizeMode
): number {
  const safeDpi = clampDpi(targetDpi);
  const targetWidthIn = Math.max(1, targetWidthPx) / safeDpi;
  const targetHeightIn = Math.max(1, targetHeightPx) / safeDpi;
  const dpiX = Math.max(1, sourceWidth) / targetWidthIn;
  const dpiY = Math.max(1, sourceHeight) / targetHeightIn;
  const effective = resizeMode === "fit" ? Math.max(dpiX, dpiY) : Math.min(dpiX, dpiY);
  return Math.max(1, Math.floor(effective));
}

export function evaluatePrintQualityWarning(options: {
  sourceWidth: number;
  sourceHeight: number;
  targetWidthPx: number;
  targetHeightPx: number;
  targetDpi: number;
  unit: DimensionUnit;
  resizeMode: ResizeMode;
  isIdPreset: boolean;
  sizeLabel?: string;
}): PrintQualityWarning | null {
  const effectiveDpi = computeEffectivePrintDpi(
    options.sourceWidth,
    options.sourceHeight,
    options.targetWidthPx,
    options.targetHeightPx,
    options.targetDpi,
    options.resizeMode
  );
  const thresholdDpi = options.isIdPreset ? ID_QUALITY_MIN_DPI : PRINT_QUALITY_MIN_DPI;
  if (effectiveDpi >= thresholdDpi) {
    return null;
  }
  const recommendedDpi = 300;
  const sizeLabel =
    options.sizeLabel ??
    formatPhysicalDimensions(
      options.targetWidthPx,
      options.targetHeightPx,
      options.unit,
      options.targetDpi
    );
  return {
    effectiveDpi,
    recommendedDpi,
    thresholdDpi,
    sizeLabel,
    message: `Low print sharpness: source is ${effectiveDpi} DPI at ${sizeLabel} (recommended ${recommendedDpi} DPI).`
  };
}

export function clampDimension(
  value: number,
  min = MIN_DIMENSION,
  max = MAX_DIMENSION
): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function parseDimensionDraft(
  draft: string,
  fallback: number,
  min = MIN_DIMENSION,
  max = MAX_DIMENSION
): number {
  const safeFallback = clampDimension(fallback, min, max);
  const trimmed = draft.trim();
  if (!trimmed) return safeFallback;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return safeFallback;
  return clampDimension(parsed, min, max);
}

export function computeAspectLockedDimensions(
  changedAxis: "width" | "height",
  nextValue: number,
  aspectRatio: number,
  lockAspect: boolean,
  currentWidth: number,
  currentHeight: number,
  min = MIN_DIMENSION,
  max = MAX_DIMENSION
): { width: number; height: number } {
  const safeAspect = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  if (changedAxis === "width") {
    const width = clampDimension(nextValue, min, max);
    const height = lockAspect
      ? clampDimension(Math.round(width / safeAspect), min, max)
      : clampDimension(currentHeight, min, max);
    return { width, height };
  }
  const height = clampDimension(nextValue, min, max);
  const width = lockAspect
    ? clampDimension(Math.round(height * safeAspect), min, max)
    : clampDimension(currentWidth, min, max);
  return { width, height };
}

export function matchPresetSelection(
  width: number,
  height: number,
  sourceWidth: number,
  sourceHeight: number,
  presets: ReadonlyArray<ExportPresetDimensions>
): PresetSelection {
  if (width === sourceWidth && height === sourceHeight && presets.length > 0 && !presets[0].w && !presets[0].h) {
    return "0";
  }
  for (let i = 0; i < presets.length; i++) {
    const preset = presets[i];
    if (preset.w === width && preset.h === height) {
      return String(i);
    }
  }
  return "custom";
}

export type PrintDpiHeaderBehavior = "jfif" | "phys" | "exif_optional" | "none";

export interface ExportFormatCapabilities {
  readonly label: string;
  readonly supportsTransparency: boolean;
  readonly supportsTargetSize: boolean;
  readonly supportsEmbeddedMetadata: boolean;
  readonly printDpiHeader: PrintDpiHeaderBehavior;
}

export const EXPORT_FORMATS: ReadonlyArray<ExportFormat> = Object.freeze([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif"
]);

export const EXPORT_FORMAT_CAPABILITIES: Readonly<Record<ExportFormat, ExportFormatCapabilities>> = Object.freeze({
  "image/png": Object.freeze({
    label: "PNG",
    supportsTransparency: true,
    supportsTargetSize: false,
    supportsEmbeddedMetadata: true,
    printDpiHeader: "phys"
  }),
  "image/jpeg": Object.freeze({
    label: "JPEG",
    supportsTransparency: false,
    supportsTargetSize: true,
    supportsEmbeddedMetadata: true,
    printDpiHeader: "jfif"
  }),
  "image/webp": Object.freeze({
    label: "WebP",
    supportsTransparency: true,
    supportsTargetSize: true,
    supportsEmbeddedMetadata: true,
    printDpiHeader: "exif_optional"
  }),
  "image/avif": Object.freeze({
    label: "AVIF",
    supportsTransparency: true,
    supportsTargetSize: true,
    supportsEmbeddedMetadata: false,
    printDpiHeader: "none"
  })
});

export function getExportFormatCapabilities(format: ExportFormat): ExportFormatCapabilities {
  return EXPORT_FORMAT_CAPABILITIES[format];
}

export function isTargetSizeSupported(format: ExportFormat): boolean {
  return EXPORT_FORMAT_CAPABILITIES[format].supportsTargetSize;
}

export function isTransparencySupported(format: ExportFormat): boolean {
  return EXPORT_FORMAT_CAPABILITIES[format].supportsTransparency;
}

export function isEmbeddedMetadataSupported(format: ExportFormat): boolean {
  return EXPORT_FORMAT_CAPABILITIES[format].supportsEmbeddedMetadata;
}

export function getTargetSizeSupportedFormats(): ExportFormat[] {
  return EXPORT_FORMATS.filter(isTargetSizeSupported);
}

export function formatTargetSizeSupportedFormatsList(): string {
  const labels = getTargetSizeSupportedFormats().map(fmt => EXPORT_FORMAT_CAPABILITIES[fmt].label);
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  if (labels.length === 2) return `${labels[0]} or ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, or ${labels[labels.length - 1]}`;
}

export function getPrintDpiHint(format: ExportFormat): string | null {
  const capabilities = EXPORT_FORMAT_CAPABILITIES[format];
  if (capabilities.printDpiHeader === "exif_optional") {
    return `${capabilities.label} has no native DPI header and relies on optional EXIF metadata. Use JPEG or PNG for print labs.`;
  }
  if (capabilities.printDpiHeader === "none") {
    return `${capabilities.label} has no embedded DPI header. Use JPEG or PNG for print labs.`;
  }
  return null;
}

export function resolveEffectiveBgMode<T extends ExportBgMode>(
  format: ExportFormat,
  bgMode: T
): T {
  return !isTransparencySupported(format) && bgMode === "transparent"
    ? ("white" as T)
    : bgMode;
}

export function resolveEffectiveBgColor(
  format: ExportFormat,
  bgMode: ExportBgMode,
  customBg: string
): string {
  const effectiveMode = resolveEffectiveBgMode(format, bgMode);
  if (effectiveMode === "transparent") return "transparent";
  if (effectiveMode === "white") return "#ffffff";
  if (effectiveMode === "black") return "#000000";
  return customBg;
}

export function normalizeExportOptionsForFormat<T extends ExportBgMode>(
  format: ExportFormat,
  options: { targetKb: string; bgMode: T }
): { targetKb: string; bgMode: T } {
  const targetKb = isTargetSizeSupported(format) ? options.targetKb : "";
  const bgMode = resolveEffectiveBgMode(format, options.bgMode);
  return { targetKb, bgMode };
}

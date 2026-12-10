import type { ExportFormat } from "./exportImage";

export const MIN_DIMENSION = 1;
export const MAX_DIMENSION = 8192;

export type ExportBgMode = "transparent" | "white" | "black" | "custom";
export type PresetSelection = "custom" | string;

export interface ExportPresetDimensions {
  w?: number;
  h?: number;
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

export function isTargetSizeSupported(format: ExportFormat): boolean {
  return format !== "image/png";
}

export function isTransparencySupported(format: ExportFormat): boolean {
  return format !== "image/jpeg";
}

export function normalizeExportOptionsForFormat<T extends ExportBgMode>(
  format: ExportFormat,
  options: { targetKb: string; bgMode: T }
): { targetKb: string; bgMode: T } {
  const targetKb = isTargetSizeSupported(format) ? options.targetKb : "";
  const bgMode: T =
    !isTransparencySupported(format) && options.bgMode === "transparent"
      ? ("white" as T)
      : options.bgMode;
  return { targetKb, bgMode };
}

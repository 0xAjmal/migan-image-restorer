import type { ExportFormat } from "./exportImage";
import { normalizeExportOptionsForFormat, type ExportBgMode } from "./exportValidation";
import type { ResizeMode } from "./imageOps";

export const EXPORT_PREFS_STORAGE_KEY = "kroma:export:prefs:v1";

export type ExportTargetKb = "" | "500" | "1024" | "2048";

export interface ExportPrefs {
  format: ExportFormat;
  quality: number;
  bgMode: ExportBgMode;
  customBg: string;
  resizeMode: ResizeMode;
  targetKb: ExportTargetKb;
}

export const DEFAULT_EXPORT_PREFS: Readonly<ExportPrefs> = Object.freeze({
  format: "image/png",
  quality: 92,
  bgMode: "transparent",
  customBg: "#ffffff",
  resizeMode: "fit",
  targetKb: ""
});

const VALID_EXPORT_FORMATS = new Set<ExportFormat>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "application/pdf"
]);
const VALID_RESIZE_MODES = new Set<ResizeMode>(["fit", "fill", "stretch"]);
const VALID_BG_MODES = new Set<ExportBgMode>(["transparent", "white", "black", "custom"]);
const VALID_TARGET_KBS = new Set<ExportTargetKb>(["", "500", "1024", "2048"]);
const HEX_COLOR_6_RE = /^#[0-9a-fA-F]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeQuality(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_EXPORT_PREFS.quality;
  }
  return Math.max(10, Math.min(100, Math.round(value)));
}

function sanitizeCustomBg(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_EXPORT_PREFS.customBg;
  const trimmed = value.trim();
  return HEX_COLOR_6_RE.test(trimmed) ? trimmed.toLowerCase() : DEFAULT_EXPORT_PREFS.customBg;
}

export function areExportPrefsEqual(a: ExportPrefs, b: ExportPrefs): boolean {
  return (
    a.format === b.format &&
    a.quality === b.quality &&
    a.bgMode === b.bgMode &&
    a.customBg === b.customBg &&
    a.resizeMode === b.resizeMode &&
    a.targetKb === b.targetKb
  );
}

export function isDefaultExportPrefs(prefs: ExportPrefs): boolean {
  return areExportPrefsEqual(prefs, DEFAULT_EXPORT_PREFS);
}

export function sanitizeExportPrefs(raw: unknown): ExportPrefs {
  const root = isRecord(raw) ? raw : {};

  const format: ExportFormat = VALID_EXPORT_FORMATS.has(root.format as ExportFormat)
    ? (root.format as ExportFormat)
    : DEFAULT_EXPORT_PREFS.format;

  const resizeMode: ResizeMode = VALID_RESIZE_MODES.has(root.resizeMode as ResizeMode)
    ? (root.resizeMode as ResizeMode)
    : DEFAULT_EXPORT_PREFS.resizeMode;

  const rawBgMode: ExportBgMode = VALID_BG_MODES.has(root.bgMode as ExportBgMode)
    ? (root.bgMode as ExportBgMode)
    : DEFAULT_EXPORT_PREFS.bgMode;

  const rawTargetKb: ExportTargetKb = VALID_TARGET_KBS.has(root.targetKb as ExportTargetKb)
    ? (root.targetKb as ExportTargetKb)
    : DEFAULT_EXPORT_PREFS.targetKb;

  const normalized = normalizeExportOptionsForFormat(format, {
    targetKb: rawTargetKb,
    bgMode: rawBgMode
  });

  const targetKb: ExportTargetKb = VALID_TARGET_KBS.has(normalized.targetKb as ExportTargetKb)
    ? (normalized.targetKb as ExportTargetKb)
    : DEFAULT_EXPORT_PREFS.targetKb;

  return {
    format,
    quality: sanitizeQuality(root.quality),
    bgMode: normalized.bgMode,
    customBg: sanitizeCustomBg(root.customBg),
    resizeMode,
    targetKb
  };
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors (private mode / restricted environments)
  }
  return null;
}

export function loadExportPrefs(storage: Storage | null = getDefaultStorage()): ExportPrefs {
  if (!storage) return { ...DEFAULT_EXPORT_PREFS };
  try {
    const raw = storage.getItem(EXPORT_PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EXPORT_PREFS };
    const parsed: unknown = JSON.parse(raw);
    return sanitizeExportPrefs(parsed);
  } catch {
    return { ...DEFAULT_EXPORT_PREFS };
  }
}

export function saveExportPrefs(
  prefs: ExportPrefs,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(EXPORT_PREFS_STORAGE_KEY, JSON.stringify(sanitizeExportPrefs(prefs)));
  } catch {
    // Ignore quota / private browsing storage failures
  }
}

export function resetExportPrefs(storage: Storage | null = getDefaultStorage()): ExportPrefs {
  if (storage) {
    try {
      storage.removeItem(EXPORT_PREFS_STORAGE_KEY);
    } catch {
      // Ignore storage removal errors
    }
  }
  return { ...DEFAULT_EXPORT_PREFS };
}

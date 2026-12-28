import {
  BATCH_MAX_ENHANCEMENT_STEPS,
  BATCH_WATERMARK_LOGO_MAX_BYTES,
  DEFAULT_BATCH_RECIPE,
  normalizeHexColor,
  type BatchBgMode,
  type BatchEnhanceMode,
  type BatchEnhanceStep,
  type BatchRecipe,
  type BatchRotateDeg,
  type BatchWatermarkKind,
  type BatchWatermarkLayout,
  type BatchWatermarkPosition
} from "./batchRunner";
import {
  encodeEmbeddedLutPayloads,
  ingestEmbeddedLutPayloads,
  MAX_PRESET_BUNDLE_BYTES,
  sanitizeAdjustments
} from "./colorPresets";
import { DEFAULT_CUTOUT_OUTLINE, DEFAULT_CUTOUT_TRIM } from "./cutout";
import { type AvifEncodingSpeed } from "./avifEncoder";
import { type ExportFormat } from "./exportImage";
import {
  DEFAULT_METADATA_POLICY,
  hasAuthoredMetadataOverrides,
  normalizeMetadataOverrides,
  type MetadataPolicy,
  type UserMetadataOverrides
} from "./imageMetadata";
import { DEFAULT_ADJUSTMENTS, type ResizeMode } from "./imageOps";
import { type EmbeddedLutPayload } from "./lut3d";
import { ensureLutHydrated, type LutStorageOptions } from "./lutStorage";
import { MAX_NAMING_TEMPLATE_LENGTH } from "./zipPackager";

export const ACTIVE_RECIPE_STORAGE_KEY = "kroma:batch:active-recipe:v1";
export const USER_PRESETS_STORAGE_KEY = "kroma:batch:user-presets:v1";

export interface BatchPreset {
  id: string;
  name: string;
  builtIn?: boolean;
  recipe: BatchRecipe;
}

export const BUILTIN_BATCH_PRESETS: BatchPreset[] = [
  {
    id: "builtin-ecommerce-cutout",
    name: "E-commerce Cutout",
    builtIn: true,
    recipe: {
      ...DEFAULT_BATCH_RECIPE,
      cutout: {
        enabled: true,
        threshold: 50,
        feather: 1.5,
        outline: { ...DEFAULT_CUTOUT_OUTLINE },
        trimToSubject: { ...DEFAULT_CUTOUT_TRIM }
      },
      color: { enabled: false, adjustments: { ...DEFAULT_ADJUSTMENTS } },
      enhancement: {
        enabled: false,
        steps: DEFAULT_BATCH_RECIPE.enhancement.steps.map(s => ({ ...s }))
      },
      transform: { ...DEFAULT_BATCH_RECIPE.transform, enabled: false },
      watermark: { ...DEFAULT_BATCH_RECIPE.watermark, enabled: false },
      export: {
        format: "image/webp",
        quality: 90,
        targetKb: "",
        suffix: "-cutout",
        namingTemplate: "{name}-cutout",
        sequenceStart: 1,
        sequencePad: 3,
        bgMode: "custom",
        customBg: "#f4f4f5",
        metadataPolicy: DEFAULT_METADATA_POLICY
      }
    }
  },
  {
    id: "builtin-social-watermark",
    name: "Social Watermark",
    builtIn: true,
    recipe: {
      ...DEFAULT_BATCH_RECIPE,
      cutout: { ...DEFAULT_BATCH_RECIPE.cutout, enabled: false },
      color: { enabled: false, adjustments: { ...DEFAULT_ADJUSTMENTS } },
      enhancement: {
        enabled: false,
        steps: DEFAULT_BATCH_RECIPE.enhancement.steps.map(s => ({ ...s }))
      },
      transform: {
        ...DEFAULT_BATCH_RECIPE.transform,
        enabled: true,
        resizeEnabled: true,
        width: 1080,
        height: 1080,
        mode: "fit"
      },
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        text: "KROMA STUDIO",
        position: "bottom-right",
        fontSize: 32,
        opacity: 70
      },
      export: {
        format: "image/webp",
        quality: 88,
        targetKb: "",
        suffix: "-social",
        namingTemplate: "{name}-social",
        sequenceStart: 1,
        sequencePad: 3,
        bgMode: "transparent",
        customBg: "#ffffff",
        metadataPolicy: DEFAULT_METADATA_POLICY
      }
    }
  },
  {
    id: "builtin-webp-optimize",
    name: "WebP Optimize",
    builtIn: true,
    recipe: {
      ...DEFAULT_BATCH_RECIPE,
      cutout: { ...DEFAULT_BATCH_RECIPE.cutout, enabled: false },
      color: { enabled: false, adjustments: { ...DEFAULT_ADJUSTMENTS } },
      enhancement: {
        enabled: false,
        steps: DEFAULT_BATCH_RECIPE.enhancement.steps.map(s => ({ ...s }))
      },
      transform: { ...DEFAULT_BATCH_RECIPE.transform, enabled: false },
      watermark: { ...DEFAULT_BATCH_RECIPE.watermark, enabled: false },
      export: {
        format: "image/webp",
        quality: 85,
        targetKb: "500",
        suffix: "-web",
        namingTemplate: "{name}-web",
        sequenceStart: 1,
        sequencePad: 3,
        bgMode: "transparent",
        customBg: "#ffffff",
        metadataPolicy: DEFAULT_METADATA_POLICY
      }
    }
  }
];

const VALID_ENHANCE_MODES = new Set<BatchEnhanceMode>([
  "span2x",
  "span4x",
  "sharpen",
  "sharpen_grain",
  "denoise",
  "face_restore",
  "colorize"
]);
const VALID_RESIZE_MODES = new Set<ResizeMode>(["fit", "fill", "stretch"]);
const VALID_ROTATE_DEGS = new Set<BatchRotateDeg>([0, 90, 180, 270]);
export const VALID_EXPORT_FORMATS = new Set<ExportFormat>([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif"
]);
const VALID_AVIF_SPEEDS = new Set<AvifEncodingSpeed>(["fast", "balanced", "smallest"]);
const VALID_BG_MODES = new Set<BatchBgMode>(["transparent", "white", "black", "custom"]);
const VALID_METADATA_POLICIES = new Set<MetadataPolicy>(["strip_gps", "preserve_all", "strip_all"]);
const VALID_WATERMARK_KINDS = new Set<BatchWatermarkKind>(["text", "logo"]);
const VALID_WATERMARK_LAYOUTS = new Set<BatchWatermarkLayout>(["single", "tiled"]);
const VALID_WATERMARK_POSITIONS = new Set<BatchWatermarkPosition>([
  "top-left",
  "top-center",
  "top-right",
  "center",
  "bottom-left",
  "bottom-center",
  "bottom-right"
]);
const VALID_LOGO_DATA_URL_PREFIX = /^data:image\/(png|webp);base64,[a-zA-Z0-9+/=]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function asBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function asString(value: unknown, fallback: string, maxLen = 120): string {
  return typeof value === "string" ? value.slice(0, maxLen) : fallback;
}

function sanitizeEnhanceSteps(enhRaw: Record<string, unknown>): BatchEnhanceStep[] {
  const defaultStep = DEFAULT_BATCH_RECIPE.enhancement.steps[0];
  if (Array.isArray(enhRaw.steps)) {
    const result: BatchEnhanceStep[] = [];
    const seenIds = new Set<string>();
    for (let i = 0; i < enhRaw.steps.length && result.length < BATCH_MAX_ENHANCEMENT_STEPS; i++) {
      const entry = enhRaw.steps[i];
      if (!isRecord(entry)) continue;
      const mode = VALID_ENHANCE_MODES.has(entry.mode as BatchEnhanceMode)
        ? (entry.mode as BatchEnhanceMode)
        : defaultStep.mode;
      let id = asString(entry.id, "", 64).trim() || `step-${result.length + 1}`;
      if (seenIds.has(id)) {
        id = `step-${result.length + 1}-${i}`;
      }
      seenIds.add(id);
      result.push({
        id,
        mode,
        enabled: asBool(entry.enabled, true),
        detailAmount: clampNumber(entry.detailAmount, 0, 100, defaultStep.detailAmount),
        grainAmount: clampNumber(entry.grainAmount, 0, 100, defaultStep.grainAmount),
        blendAmount: clampNumber(entry.blendAmount, 0, 100, defaultStep.blendAmount),
        fidelityAmount: clampNumber(entry.fidelityAmount, 0, 100, defaultStep.fidelityAmount),
        saturationAmount: clampNumber(entry.saturationAmount, 0, 150, defaultStep.saturationAmount)
      });
    }
    return result;
  }

  // Migrate legacy single-mode enhancement config (or missing enhancement) into a 1-step list
  const legacyMode = VALID_ENHANCE_MODES.has(enhRaw.mode as BatchEnhanceMode)
    ? (enhRaw.mode as BatchEnhanceMode)
    : defaultStep.mode;
  return [
    {
      id: "step-1",
      mode: legacyMode,
      enabled: true,
      detailAmount: clampNumber(enhRaw.detailAmount, 0, 100, defaultStep.detailAmount),
      grainAmount: clampNumber(enhRaw.grainAmount, 0, 100, defaultStep.grainAmount),
      blendAmount: clampNumber(enhRaw.blendAmount, 0, 100, defaultStep.blendAmount),
      fidelityAmount: clampNumber(enhRaw.fidelityAmount, 0, 100, defaultStep.fidelityAmount),
      saturationAmount: clampNumber(enhRaw.saturationAmount, 0, 150, defaultStep.saturationAmount)
    }
  ];
}

let lastValidatedLogoDataUrl: string | null = null;

function sanitizeLogoDataUrl(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return "";
  if (value === lastValidatedLogoDataUrl) return value;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > BATCH_WATERMARK_LOGO_MAX_BYTES) return "";
  if (trimmed === lastValidatedLogoDataUrl) return trimmed;
  if (!VALID_LOGO_DATA_URL_PREFIX.test(trimmed)) return "";
  lastValidatedLogoDataUrl = trimmed;
  return trimmed;
}
/**
 * Validates and normalizes an untrusted JSON object against DEFAULT_BATCH_RECIPE.
 */
export function sanitizeBatchRecipe(raw: unknown): BatchRecipe {
  const root = isRecord(raw) ? raw : {};
  const cutoutRaw = isRecord(root.cutout) ? root.cutout : {};
  const enhRaw = isRecord(root.enhancement) ? root.enhancement : {};
  const colorRaw = isRecord(root.color) ? root.color : {};
  const transRaw = isRecord(root.transform) ? root.transform : {};
  const wmRaw = isRecord(root.watermark) ? root.watermark : {};
  const expRaw = isRecord(root.export) ? root.export : {};

  const enhanceSteps = sanitizeEnhanceSteps(enhRaw);

  const resizeMode = VALID_RESIZE_MODES.has(transRaw.mode as ResizeMode)
    ? (transRaw.mode as ResizeMode)
    : DEFAULT_BATCH_RECIPE.transform.mode;

  const rotateDeg = VALID_ROTATE_DEGS.has(transRaw.rotateDeg as BatchRotateDeg)
    ? (transRaw.rotateDeg as BatchRotateDeg)
    : DEFAULT_BATCH_RECIPE.transform.rotateDeg;

  const wmKind = VALID_WATERMARK_KINDS.has(wmRaw.kind as BatchWatermarkKind)
    ? (wmRaw.kind as BatchWatermarkKind)
    : DEFAULT_BATCH_RECIPE.watermark.kind;

  const wmLayout = VALID_WATERMARK_LAYOUTS.has(wmRaw.layout as BatchWatermarkLayout)
    ? (wmRaw.layout as BatchWatermarkLayout)
    : DEFAULT_BATCH_RECIPE.watermark.layout;

  const wmPos = VALID_WATERMARK_POSITIONS.has(wmRaw.position as BatchWatermarkPosition)
    ? (wmRaw.position as BatchWatermarkPosition)
    : DEFAULT_BATCH_RECIPE.watermark.position;

  const logoDataUrl = sanitizeLogoDataUrl(wmRaw.logoDataUrl);
  const logoName = logoDataUrl ? asString(wmRaw.logoName, "logo.png", 120) : "";

  const exportFormat = VALID_EXPORT_FORMATS.has(expRaw.format as ExportFormat)
    ? (expRaw.format as ExportFormat)
    : DEFAULT_BATCH_RECIPE.export.format;

  const bgMode = VALID_BG_MODES.has(expRaw.bgMode as BatchBgMode)
    ? (expRaw.bgMode as BatchBgMode)
    : DEFAULT_BATCH_RECIPE.export.bgMode;

  const metadataPolicy = VALID_METADATA_POLICIES.has(expRaw.metadataPolicy as MetadataPolicy)
    ? (expRaw.metadataPolicy as MetadataPolicy)
    : DEFAULT_BATCH_RECIPE.export.metadataPolicy;

  const rawStroke = asString(wmRaw.strokeColor, DEFAULT_BATCH_RECIPE.watermark.strokeColor, 16);
  const strokeColor =
    rawStroke === "none"
      ? "none"
      : normalizeHexColor(rawStroke, DEFAULT_BATCH_RECIPE.watermark.strokeColor);

  const rawTargetKb = asString(expRaw.targetKb, DEFAULT_BATCH_RECIPE.export.targetKb, 10).trim();
  const targetKb = rawTargetKb === "" || /^\d+$/.test(rawTargetKb) ? rawTargetKb : "";

  const cutoutOutlineRaw = isRecord(cutoutRaw.outline) ? cutoutRaw.outline : {};
  const cutoutTrimRaw = isRecord(cutoutRaw.trimToSubject) ? cutoutRaw.trimToSubject : {};

  return {
    cutout: {
      enabled: asBool(cutoutRaw.enabled, DEFAULT_BATCH_RECIPE.cutout.enabled),
      threshold: clampNumber(cutoutRaw.threshold, 0, 100, DEFAULT_BATCH_RECIPE.cutout.threshold),
      feather: clampNumber(cutoutRaw.feather, 0, 20, DEFAULT_BATCH_RECIPE.cutout.feather),
      outline: {
        enabled: asBool(cutoutOutlineRaw.enabled, DEFAULT_CUTOUT_OUTLINE.enabled),
        width: Math.round(clampNumber(cutoutOutlineRaw.width, 0, 64, DEFAULT_CUTOUT_OUTLINE.width)),
        color: normalizeHexColor(
          asString(cutoutOutlineRaw.color, DEFAULT_CUTOUT_OUTLINE.color, 16),
          DEFAULT_CUTOUT_OUTLINE.color
        ),
        opacity: Math.round(clampNumber(cutoutOutlineRaw.opacity, 0, 100, DEFAULT_CUTOUT_OUTLINE.opacity))
      },
      trimToSubject: {
        enabled: asBool(cutoutTrimRaw.enabled, DEFAULT_CUTOUT_TRIM.enabled),
        padding: Math.round(clampNumber(cutoutTrimRaw.padding, 0, 256, DEFAULT_CUTOUT_TRIM.padding))
      },
      ...(cutoutRaw.shiftEdge !== undefined
        ? { shiftEdge: clampNumber(cutoutRaw.shiftEdge, -10, 10, 0) }
        : {}),
      ...(cutoutRaw.decontaminate !== undefined
        ? { decontaminate: clampNumber(cutoutRaw.decontaminate, 0, 100, 0) }
        : {})
    },
    enhancement: {
      enabled: asBool(enhRaw.enabled, DEFAULT_BATCH_RECIPE.enhancement.enabled),
      steps: enhanceSteps
    },
    color: {
      enabled: asBool(colorRaw.enabled, DEFAULT_BATCH_RECIPE.color.enabled),
      adjustments: sanitizeAdjustments(colorRaw.adjustments)
    },
    transform: {
      enabled: asBool(transRaw.enabled, DEFAULT_BATCH_RECIPE.transform.enabled),
      resizeEnabled: asBool(transRaw.resizeEnabled, DEFAULT_BATCH_RECIPE.transform.resizeEnabled),
      width: Math.round(clampNumber(transRaw.width, 1, 8192, DEFAULT_BATCH_RECIPE.transform.width)),
      height: Math.round(clampNumber(transRaw.height, 1, 8192, DEFAULT_BATCH_RECIPE.transform.height)),
      mode: resizeMode,
      rotateDeg,
      flipH: asBool(transRaw.flipH, DEFAULT_BATCH_RECIPE.transform.flipH),
      flipV: asBool(transRaw.flipV, DEFAULT_BATCH_RECIPE.transform.flipV)
    },
    watermark: {
      enabled: asBool(wmRaw.enabled, DEFAULT_BATCH_RECIPE.watermark.enabled),
      kind: wmKind,
      layout: wmLayout,
      text: asString(wmRaw.text, DEFAULT_BATCH_RECIPE.watermark.text, 120),
      position: wmPos,
      fontSize: Math.round(clampNumber(wmRaw.fontSize, 10, 140, DEFAULT_BATCH_RECIPE.watermark.fontSize)),
      opacity: Math.round(clampNumber(wmRaw.opacity, 5, 100, DEFAULT_BATCH_RECIPE.watermark.opacity)),
      color: normalizeHexColor(
        asString(wmRaw.color, DEFAULT_BATCH_RECIPE.watermark.color, 16),
        DEFAULT_BATCH_RECIPE.watermark.color
      ),
      strokeColor,
      logoDataUrl,
      logoName,
      logoScale: Math.round(clampNumber(wmRaw.logoScale, 5, 100, DEFAULT_BATCH_RECIPE.watermark.logoScale)),
      tileSpacing: Math.round(clampNumber(wmRaw.tileSpacing, 50, 300, DEFAULT_BATCH_RECIPE.watermark.tileSpacing)),
      tileAngle: Math.round(clampNumber(wmRaw.tileAngle, -45, 45, DEFAULT_BATCH_RECIPE.watermark.tileAngle))
    },
    export: {
      format: exportFormat,
      quality: Math.round(clampNumber(expRaw.quality, 10, 100, DEFAULT_BATCH_RECIPE.export.quality)),
      targetKb,
      suffix: asString(expRaw.suffix, DEFAULT_BATCH_RECIPE.export.suffix, 64),
      namingTemplate:
        typeof expRaw.namingTemplate === "string"
          ? expRaw.namingTemplate.slice(0, MAX_NAMING_TEMPLATE_LENGTH)
          : typeof expRaw.suffix === "string"
          ? `{name}${expRaw.suffix.slice(0, 64)}`.slice(0, MAX_NAMING_TEMPLATE_LENGTH)
          : DEFAULT_BATCH_RECIPE.export.namingTemplate,
      sequenceStart: Math.round(
        clampNumber(expRaw.sequenceStart, 0, 999999, DEFAULT_BATCH_RECIPE.export.sequenceStart)
      ),
      sequencePad: Math.round(
        clampNumber(expRaw.sequencePad, 1, 6, DEFAULT_BATCH_RECIPE.export.sequencePad)
      ),
      bgMode,
      customBg: normalizeHexColor(
        asString(expRaw.customBg, DEFAULT_BATCH_RECIPE.export.customBg, 16),
        DEFAULT_BATCH_RECIPE.export.customBg
      ),
      metadataPolicy,
      ...(typeof expRaw.attributionPresetId === "string" && expRaw.attributionPresetId.trim()
        ? { attributionPresetId: expRaw.attributionPresetId.trim().slice(0, 128) }
        : {}),
      ...(() => {
        const norm = normalizeMetadataOverrides(
          expRaw.attributionOverrides as UserMetadataOverrides | undefined
        );
        return norm && hasAuthoredMetadataOverrides(norm) ? { attributionOverrides: norm } : {};
      })(),
      ...(expRaw.stampAuthoredOnStripAll === true ? { stampAuthoredOnStripAll: true } : {}),
      ...(VALID_AVIF_SPEEDS.has(expRaw.avifSpeed as AvifEncodingSpeed)
        ? { avifSpeed: expRaw.avifSpeed as AvifEncodingSpeed }
        : {})
    }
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

export function loadActiveBatchRecipe(storage: Storage | null = getDefaultStorage()): BatchRecipe {
  if (!storage) return sanitizeBatchRecipe(DEFAULT_BATCH_RECIPE);
  try {
    const raw = storage.getItem(ACTIVE_RECIPE_STORAGE_KEY);
    if (!raw) return sanitizeBatchRecipe(DEFAULT_BATCH_RECIPE);
    const parsed: unknown = JSON.parse(raw);
    return sanitizeBatchRecipe(parsed);
  } catch {
    return sanitizeBatchRecipe(DEFAULT_BATCH_RECIPE);
  }
}

export const ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS = 250;

export interface ActiveBatchRecipePersister {
  schedule: (recipe: BatchRecipe) => void;
  flush: () => void;
  saveNow: (recipe: BatchRecipe) => void;
  cancel: () => void;
  hasPending: () => boolean;
}

export function createActiveBatchRecipePersister(options?: {
  delayMs?: number;
  storage?: Storage | null;
}): ActiveBatchRecipePersister {
  const delayMs = options?.delayMs ?? ACTIVE_RECIPE_PERSIST_DEBOUNCE_MS;
  const hasExplicitStorage = options !== undefined && "storage" in options;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let pendingRecipe: BatchRecipe | null = null;

  const persist = (recipe: BatchRecipe) => {
    if (hasExplicitStorage) {
      saveActiveBatchRecipe(recipe, options?.storage ?? null);
    } else {
      saveActiveBatchRecipe(recipe);
    }
  };

  const cancel = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    pendingRecipe = null;
  };

  const flush = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    if (pendingRecipe === null) return;
    const recipeToSave = pendingRecipe;
    pendingRecipe = null;
    persist(recipeToSave);
  };

  const schedule = (recipe: BatchRecipe) => {
    pendingRecipe = recipe;
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = setTimeout(() => {
      timerId = null;
      if (pendingRecipe === null) return;
      const recipeToSave = pendingRecipe;
      pendingRecipe = null;
      persist(recipeToSave);
    }, delayMs);
  };

  const saveNow = (recipe: BatchRecipe) => {
    cancel();
    persist(recipe);
  };

  return {
    schedule,
    flush,
    saveNow,
    cancel,
    hasPending: () => pendingRecipe !== null
  };
}

export function attachActiveBatchRecipeFlushListeners(
  persister: Pick<ActiveBatchRecipePersister, "flush">,
  targetWindow: Pick<Window, "addEventListener" | "removeEventListener"> | null =
    typeof window !== "undefined" ? window : null,
  targetDocument:
    | (Pick<Document, "addEventListener" | "removeEventListener"> & {
        readonly visibilityState: DocumentVisibilityState;
      })
    | null = typeof document !== "undefined" ? document : null
): () => void {
  const onPageHide = () => {
    persister.flush();
  };
  const onVisibilityChange = () => {
    if (targetDocument?.visibilityState === "hidden") {
      persister.flush();
    }
  };

  targetWindow?.addEventListener("pagehide", onPageHide);
  targetDocument?.addEventListener("visibilitychange", onVisibilityChange);

  return () => {
    targetWindow?.removeEventListener("pagehide", onPageHide);
    targetDocument?.removeEventListener("visibilitychange", onVisibilityChange);
    persister.flush();
  };
}

export function saveActiveBatchRecipe(
  recipe: BatchRecipe,
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(ACTIVE_RECIPE_STORAGE_KEY, JSON.stringify(sanitizeBatchRecipe(recipe)));
  } catch {
    // Ignore quota / private browsing storage failures
  }
}

export function loadUserBatchPresets(storage: Storage | null = getDefaultStorage()): BatchPreset[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(USER_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: BatchPreset[] = [];
    const seenIds = new Set<string>();
    for (const entry of parsed) {
      if (!isRecord(entry)) continue;
      const id = asString(entry.id, "", 80).trim();
      const name = asString(entry.name, "", 80).trim();
      if (!id || !name || seenIds.has(id)) continue;
      seenIds.add(id);
      result.push({
        id,
        name,
        builtIn: false,
        recipe: sanitizeBatchRecipe(entry.recipe)
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function saveUserBatchPresets(
  presets: BatchPreset[],
  storage: Storage | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    const clean = presets
      .filter(p => !p.builtIn && p.id.trim() && p.name.trim())
      .map(p => ({
        id: p.id.trim(),
        name: p.name.trim(),
        recipe: sanitizeBatchRecipe(p.recipe)
      }));
    storage.setItem(USER_PRESETS_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Ignore storage write failures
  }
}

export function getAllBatchPresets(storage: Storage | null = getDefaultStorage()): BatchPreset[] {
  return [...BUILTIN_BATCH_PRESETS, ...loadUserBatchPresets(storage)];
}

export function upsertUserBatchPreset(
  name: string,
  recipe: BatchRecipe,
  storage: Storage | null = getDefaultStorage()
): { preset: BatchPreset; userPresets: BatchPreset[] } {
  const trimmed = name.trim().slice(0, 60);
  if (!trimmed) {
    throw new Error("Preset name cannot be empty.");
  }
  const existing = loadUserBatchPresets(storage);
  const matchIdx = existing.findIndex(p => p.name.toLowerCase() === trimmed.toLowerCase());
  const sanitized = sanitizeBatchRecipe(recipe);

  let preset: BatchPreset;
  let next: BatchPreset[];
  if (matchIdx >= 0) {
    preset = { ...existing[matchIdx], name: trimmed, recipe: sanitized };
    next = existing.map((p, i) => (i === matchIdx ? preset : p));
  } else {
    const slug = trimmed
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    const id = `user-${slug || "preset"}-${Date.now()}`;
    preset = { id, name: trimmed, builtIn: false, recipe: sanitized };
    next = [...existing, preset];
  }

  saveUserBatchPresets(next, storage);
  return { preset, userPresets: next };
}

export function deleteUserBatchPreset(
  id: string,
  storage: Storage | null = getDefaultStorage()
): BatchPreset[] {
  const existing = loadUserBatchPresets(storage);
  const next = existing.filter(p => p.id !== id);
  saveUserBatchPresets(next, storage);
  return next;
}

export const BATCH_RECIPE_BUNDLE_KIND = "kroma-batch-recipe-bundle" as const;
export const BATCH_RECIPE_BUNDLE_VERSION = 1 as const;

export interface BatchRecipeBundle {
  kind: typeof BATCH_RECIPE_BUNDLE_KIND;
  version: typeof BATCH_RECIPE_BUNDLE_VERSION;
  exportedAt: string;
  name: string;
  recipe: BatchRecipe;
  luts: EmbeddedLutPayload[];
}

export async function exportBatchRecipeBundle(
  name: string,
  recipe: BatchRecipe,
  options?: LutStorageOptions
): Promise<BatchRecipeBundle> {
  const sanitized = sanitizeBatchRecipe(recipe);
  const lutId = sanitized.color.adjustments.lut?.id;
  const luts = await encodeEmbeddedLutPayloads(lutId ? [lutId] : [], options);
  return {
    kind: BATCH_RECIPE_BUNDLE_KIND,
    version: BATCH_RECIPE_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    name: name.trim().slice(0, 60) || "Batch Recipe",
    recipe: sanitized,
    luts
  };
}

export async function importBatchRecipeBundle(
  rawInput: string | unknown,
  options?: LutStorageOptions
): Promise<{
  name: string;
  recipe: BatchRecipe;
  importedLutCount: number;
  missingLutIds: string[];
}> {
  let parsed: unknown = rawInput;
  if (typeof rawInput === "string") {
    if (rawInput.length > MAX_PRESET_BUNDLE_BYTES) {
      throw new Error(
        `Batch recipe bundle is too large (${(rawInput.length / (1024 * 1024)).toFixed(1)} MB). Maximum supported size is ${MAX_PRESET_BUNDLE_BYTES / (1024 * 1024)} MB.`
      );
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new Error("Invalid JSON file. Could not parse batch recipe bundle.");
    }
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid batch recipe bundle format.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== BATCH_RECIPE_BUNDLE_KIND || obj.version !== BATCH_RECIPE_BUNDLE_VERSION) {
    throw new Error("Unsupported recipe bundle format. Expected a Kroma Studio batch recipe bundle.");
  }
  if (!obj.recipe || typeof obj.recipe !== "object") {
    throw new Error("Batch recipe bundle is missing recipe data.");
  }

  const importedLutCount = await ingestEmbeddedLutPayloads(obj.luts, options);
  const recipe = sanitizeBatchRecipe(obj.recipe);
  const name =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim().slice(0, 60)
      : "Imported Recipe";

  const missingLutIds: string[] = [];
  const lutId = recipe.color.adjustments.lut?.id;
  if (lutId) {
    const found = await ensureLutHydrated(lutId, options);
    if (!found) missingLutIds.push(lutId);
  }

  return {
    name,
    recipe,
    importedLutCount,
    missingLutIds
  };
}

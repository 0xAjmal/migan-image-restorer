import { DEFAULT_ADJUSTMENTS, type AdjustmentValues } from "./imageOps";

export const COLOR_PRESETS_STORAGE_KEY = "kroma_color_presets_v1";

export interface ColorPreset {
  id: string;
  name: string;
  builtIn: boolean;
  adjustments: AdjustmentValues;
}

export type StorageLike = Pick<Storage, "getItem" | "setItem">;

export const BUILT_IN_PRESETS: readonly ColorPreset[] = [
  {
    id: "builtin-neutral-restore",
    name: "Neutral Restore",
    builtIn: true,
    adjustments: {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 12,
      highlights: -18,
      whites: 4,
      blacks: -6,
      vibrance: 8,
      contrast: 6,
      temperature: 4
    }
  },
  {
    id: "builtin-faded-print",
    name: "Faded Print Revival",
    builtIn: true,
    adjustments: {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 18,
      highlights: -12,
      whites: 10,
      blacks: -14,
      vibrance: 16,
      contrast: 14,
      saturation: 6
    }
  },
  {
    id: "builtin-warm-1940s",
    name: "Warm 1940s Film",
    builtIn: true,
    adjustments: {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 8,
      highlights: -10,
      blacks: -6,
      vibrance: -8,
      temperature: 16,
      tint: 4,
      vignette: 18
    }
  },
  {
    id: "builtin-crisp-studio",
    name: "Crisp Studio",
    builtIn: true,
    adjustments: {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 6,
      highlights: -8,
      whites: 8,
      blacks: -8,
      vibrance: 12,
      contrast: 10
    }
  },
  {
    id: "builtin-soft-sepia",
    name: "Soft Sepia",
    builtIn: true,
    adjustments: {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 10,
      highlights: -10,
      saturation: -45,
      temperature: 28,
      tint: 6,
      vignette: 15
    }
  },
  {
    id: "builtin-archival-bw",
    name: "Archival B&W",
    builtIn: true,
    adjustments: {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 14,
      highlights: -14,
      whites: 8,
      blacks: -10,
      contrast: 18,
      grayscale: true
    }
  }
];

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

export function sanitizeAdjustments(raw: unknown): AdjustmentValues {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_ADJUSTMENTS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    shadows: clampNum(obj.shadows, DEFAULT_ADJUSTMENTS.shadows, -100, 100),
    highlights: clampNum(obj.highlights, DEFAULT_ADJUSTMENTS.highlights, -100, 100),
    whites: clampNum(obj.whites, DEFAULT_ADJUSTMENTS.whites, -100, 100),
    blacks: clampNum(obj.blacks, DEFAULT_ADJUSTMENTS.blacks, -100, 100),
    vibrance: clampNum(obj.vibrance, DEFAULT_ADJUSTMENTS.vibrance, -100, 100),
    brightness: clampNum(obj.brightness, DEFAULT_ADJUSTMENTS.brightness, -100, 100),
    contrast: clampNum(obj.contrast, DEFAULT_ADJUSTMENTS.contrast, -100, 100),
    saturation: clampNum(obj.saturation, DEFAULT_ADJUSTMENTS.saturation, -100, 100),
    exposure: clampNum(obj.exposure, DEFAULT_ADJUSTMENTS.exposure, -100, 100),
    temperature: clampNum(obj.temperature, DEFAULT_ADJUSTMENTS.temperature, -100, 100),
    tint: clampNum(obj.tint, DEFAULT_ADJUSTMENTS.tint, -100, 100),
    grayscale: typeof obj.grayscale === "boolean" ? obj.grayscale : DEFAULT_ADJUSTMENTS.grayscale,
    vignette: clampNum(obj.vignette, DEFAULT_ADJUSTMENTS.vignette, 0, 100),
    blur: clampNum(obj.blur, DEFAULT_ADJUSTMENTS.blur, 0, 20),
    pixelate: clampNum(obj.pixelate, DEFAULT_ADJUSTMENTS.pixelate, 1, 40)
  };
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadCustomPresets(storage?: StorageLike | null): ColorPreset[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(COLOR_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>(BUILT_IN_PRESETS.map(p => p.id));
    const result: ColorPreset[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
      const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 48) : "";
      if (!id || !name || seenIds.has(id)) continue;
      seenIds.add(id);
      result.push({
        id,
        name,
        builtIn: false,
        adjustments: sanitizeAdjustments(obj.adjustments)
      });
    }
    return result;
  } catch {
    return [];
  }
}

export function saveCustomPresets(presets: ColorPreset[], storage?: StorageLike | null): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const payload = presets
      .filter(p => !p.builtIn)
      .map(p => ({
        id: p.id,
        name: p.name.trim().slice(0, 48),
        adjustments: sanitizeAdjustments(p.adjustments)
      }));
    store.setItem(COLOR_PRESETS_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function createCustomPreset(name: string, adjustments: AdjustmentValues): ColorPreset {
  const trimmed = name.trim().slice(0, 48) || "Custom Preset";
  return {
    id: `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    builtIn: false,
    adjustments: sanitizeAdjustments(adjustments)
  };
}

export function renameCustomPreset(
  presets: ColorPreset[],
  id: string,
  nextName: string
): ColorPreset[] {
  const trimmed = nextName.trim().slice(0, 48);
  if (!trimmed) return presets;
  return presets.map(p => (p.id === id && !p.builtIn ? { ...p, name: trimmed } : p));
}

export function deleteCustomPreset(presets: ColorPreset[], id: string): ColorPreset[] {
  return presets.filter(p => !(p.id === id && !p.builtIn));
}

export function getAllPresets(customPresets: ColorPreset[]): ColorPreset[] {
  return [...BUILT_IN_PRESETS, ...customPresets];
}

export function adjustmentsEqual(a: AdjustmentValues, b: AdjustmentValues): boolean {
  return (
    a.shadows === b.shadows &&
    a.highlights === b.highlights &&
    a.whites === b.whites &&
    a.blacks === b.blacks &&
    a.vibrance === b.vibrance &&
    a.brightness === b.brightness &&
    a.contrast === b.contrast &&
    a.saturation === b.saturation &&
    a.exposure === b.exposure &&
    a.temperature === b.temperature &&
    a.tint === b.tint &&
    a.grayscale === b.grayscale &&
    a.vignette === b.vignette &&
    a.blur === b.blur &&
    a.pixelate === b.pixelate
  );
}

export function findMatchingPresetId(
  adj: AdjustmentValues,
  presets: ColorPreset[]
): string {
  const match = presets.find(p => adjustmentsEqual(p.adjustments, adj));
  return match ? match.id : "";
}

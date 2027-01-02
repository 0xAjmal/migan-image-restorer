import {
  DEFAULT_ADJUSTMENTS,
  DEFAULT_CHANNEL_LEVELS,
  DEFAULT_HSL_BAND,
  HSL_BAND_KEYS,
  createDefaultCurvePoints,
  createDefaultCurves,
  createDefaultHsl,
  createDefaultLevels,
  isDefaultCurves,
  isDefaultHsl,
  isDefaultLevels,
  isDefaultLut,
  normalizeCurvePoints,
  type AdjustmentValues,
  type ChannelKey,
  type ChannelLevels,
  type CurvePoint,
  type CurvesAdjustment,
  type HslAdjustment,
  type LevelsAdjustment,
  type LutReference
} from "./imageOps";
import {
  computeLutContentHash,
  decodeLutDataBase64,
  encodeLutDataBase64,
  isSupportedLut3DSize,
  type EmbeddedLutPayload
} from "./lut3d";
import {
  ensureLutHydrated,
  saveLut3D,
  type LutStorageOptions,
  type StoredLut3D
} from "./lutStorage";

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

function clampFloat(val: unknown, fallback: number, min: number, max: number, precision = 2): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  const clamped = Math.max(min, Math.min(max, val));
  const factor = Math.pow(10, precision);
  return Math.round(clamped * factor) / factor;
}

const CHANNEL_KEYS: readonly ChannelKey[] = ["rgb", "r", "g", "b"];

function sanitizeChannelLevels(raw: unknown): ChannelLevels {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_CHANNEL_LEVELS };
  }
  const obj = raw as Record<string, unknown>;
  const inBlack = clampNum(obj.inBlack, DEFAULT_CHANNEL_LEVELS.inBlack, 0, 253);
  const inWhite = clampNum(obj.inWhite, DEFAULT_CHANNEL_LEVELS.inWhite, Math.min(255, inBlack + 2), 255);
  const gamma = clampFloat(obj.gamma, DEFAULT_CHANNEL_LEVELS.gamma, 0.1, 9.99, 2);
  const outBlack = clampNum(obj.outBlack, DEFAULT_CHANNEL_LEVELS.outBlack, 0, 255);
  const outWhite = clampNum(obj.outWhite, DEFAULT_CHANNEL_LEVELS.outWhite, 0, 255);
  return { inBlack, gamma, inWhite, outBlack, outWhite };
}

export function sanitizeLevels(raw: unknown): LevelsAdjustment | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const levels: LevelsAdjustment = {
    rgb: sanitizeChannelLevels(obj.rgb),
    r: sanitizeChannelLevels(obj.r),
    g: sanitizeChannelLevels(obj.g),
    b: sanitizeChannelLevels(obj.b)
  };
  return isDefaultLevels(levels) ? undefined : levels;
}

function sanitizeChannelCurve(raw: unknown): CurvePoint[] {
  if (!Array.isArray(raw)) return createDefaultCurvePoints();
  const parsed: CurvePoint[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const pt = entry as Record<string, unknown>;
    if (typeof pt.x !== "number" || !Number.isFinite(pt.x)) continue;
    if (typeof pt.y !== "number" || !Number.isFinite(pt.y)) continue;
    parsed.push({
      x: Math.max(0, Math.min(255, Math.round(pt.x))),
      y: Math.max(0, Math.min(255, Math.round(pt.y)))
    });
  }
  return normalizeCurvePoints(parsed);
}

export function sanitizeCurves(raw: unknown): CurvesAdjustment | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const curves: CurvesAdjustment = {
    rgb: sanitizeChannelCurve(obj.rgb),
    r: sanitizeChannelCurve(obj.r),
    g: sanitizeChannelCurve(obj.g),
    b: sanitizeChannelCurve(obj.b)
  };
  return isDefaultCurves(curves) ? undefined : curves;
}

export function sanitizeHsl(raw: unknown): HslAdjustment | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const hsl = createDefaultHsl();
  for (const key of HSL_BAND_KEYS) {
    const entry = obj[key];
    if (entry && typeof entry === "object") {
      const b = entry as Record<string, unknown>;
      hsl[key] = {
        h: clampNum(b.h, DEFAULT_HSL_BAND.h, -100, 100),
        s: clampNum(b.s, DEFAULT_HSL_BAND.s, -100, 100),
        l: clampNum(b.l, DEFAULT_HSL_BAND.l, -100, 100)
      };
    }
  }
  return isDefaultHsl(hsl) ? undefined : hsl;
}

export function sanitizeLutReference(raw: unknown): LutReference | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim().slice(0, 120) : "";
  if (!id) return undefined;
  const name =
    typeof obj.name === "string" && obj.name.trim()
      ? obj.name.trim().slice(0, 80)
      : "3D LUT";
  const contentHash =
    typeof obj.contentHash === "string" ? obj.contentHash.trim().slice(0, 64) : "";
  const intensity = clampNum(obj.intensity, 100, 0, 100);
  return { id, name, contentHash, intensity };
}

export function sanitizeAdjustments(raw: unknown): AdjustmentValues {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_ADJUSTMENTS };
  }
  const obj = raw as Record<string, unknown>;
  const base: AdjustmentValues = {
    shadows: clampNum(obj.shadows, DEFAULT_ADJUSTMENTS.shadows, -100, 100),
    highlights: clampNum(obj.highlights, DEFAULT_ADJUSTMENTS.highlights, -100, 100),
    whites: clampNum(obj.whites, DEFAULT_ADJUSTMENTS.whites, -100, 100),
    blacks: clampNum(obj.blacks, DEFAULT_ADJUSTMENTS.blacks, -100, 100),
    vibrance: clampNum(obj.vibrance, DEFAULT_ADJUSTMENTS.vibrance, -100, 100),
    clarity: clampNum(obj.clarity, DEFAULT_ADJUSTMENTS.clarity, -100, 100),
    dehaze: clampNum(obj.dehaze, DEFAULT_ADJUSTMENTS.dehaze, -100, 100),
    brightness: clampNum(obj.brightness, DEFAULT_ADJUSTMENTS.brightness, -100, 100),
    contrast: clampNum(obj.contrast, DEFAULT_ADJUSTMENTS.contrast, -100, 100),
    saturation: clampNum(obj.saturation, DEFAULT_ADJUSTMENTS.saturation, -100, 100),
    exposure: clampNum(obj.exposure, DEFAULT_ADJUSTMENTS.exposure, -100, 100),
    temperature: clampNum(obj.temperature, DEFAULT_ADJUSTMENTS.temperature, -100, 100),
    tint: clampNum(obj.tint, DEFAULT_ADJUSTMENTS.tint, -100, 100),
    grayscale: typeof obj.grayscale === "boolean" ? obj.grayscale : DEFAULT_ADJUSTMENTS.grayscale,
    vignette: clampNum(obj.vignette, DEFAULT_ADJUSTMENTS.vignette, -100, 100),
    blur: clampNum(obj.blur, DEFAULT_ADJUSTMENTS.blur, 0, 20),
    pixelate: clampNum(obj.pixelate, DEFAULT_ADJUSTMENTS.pixelate, 1, 40)
  };
  const levels = sanitizeLevels(obj.levels);
  if (levels) base.levels = levels;
  const curves = sanitizeCurves(obj.curves);
  if (curves) base.curves = curves;
  const hsl = sanitizeHsl(obj.hsl);
  if (hsl) base.hsl = hsl;
  const lut = sanitizeLutReference(obj.lut);
  if (lut) base.lut = lut;
  return base;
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

function levelsEqual(a?: LevelsAdjustment, b?: LevelsAdjustment): boolean {
  const aDef = isDefaultLevels(a);
  const bDef = isDefaultLevels(b);
  if (aDef && bDef) return true;
  if (aDef !== bDef) return false;
  const la = a ?? createDefaultLevels();
  const lb = b ?? createDefaultLevels();
  for (const ch of CHANNEL_KEYS) {
    const ca = la[ch];
    const cb = lb[ch];
    if (
      ca.inBlack !== cb.inBlack ||
      Math.abs(ca.gamma - cb.gamma) > 1e-4 ||
      ca.inWhite !== cb.inWhite ||
      ca.outBlack !== cb.outBlack ||
      ca.outWhite !== cb.outWhite
    ) {
      return false;
    }
  }
  return true;
}

function curvesEqual(a?: CurvesAdjustment, b?: CurvesAdjustment): boolean {
  const aDef = isDefaultCurves(a);
  const bDef = isDefaultCurves(b);
  if (aDef && bDef) return true;
  if (aDef !== bDef) return false;
  const ca = a ?? createDefaultCurves();
  const cb = b ?? createDefaultCurves();
  for (const ch of CHANNEL_KEYS) {
    const pa = normalizeCurvePoints(ca[ch]);
    const pb = normalizeCurvePoints(cb[ch]);
    if (pa.length !== pb.length) return false;
    for (let i = 0; i < pa.length; i++) {
      if (pa[i].x !== pb[i].x || pa[i].y !== pb[i].y) return false;
    }
  }
  return true;
}

function hslEqual(a?: HslAdjustment, b?: HslAdjustment): boolean {
  const aDef = isDefaultHsl(a);
  const bDef = isDefaultHsl(b);
  if (aDef && bDef) return true;
  if (aDef !== bDef) return false;
  const ha = a ?? createDefaultHsl();
  const hb = b ?? createDefaultHsl();
  for (const key of HSL_BAND_KEYS) {
    const ba = ha[key] ?? DEFAULT_HSL_BAND;
    const bb = hb[key] ?? DEFAULT_HSL_BAND;
    if (ba.h !== bb.h || ba.s !== bb.s || ba.l !== bb.l) return false;
  }
  return true;
}

function lutEqual(a?: LutReference, b?: LutReference): boolean {
  const aDef = isDefaultLut(a);
  const bDef = isDefaultLut(b);
  if (aDef && bDef) return true;
  if (aDef !== bDef) return false;
  return (
    a!.id === b!.id &&
    a!.contentHash === b!.contentHash &&
    a!.intensity === b!.intensity
  );
}

export function adjustmentsEqual(a: AdjustmentValues, b: AdjustmentValues): boolean {
  return (
    a.shadows === b.shadows &&
    a.highlights === b.highlights &&
    a.whites === b.whites &&
    a.blacks === b.blacks &&
    a.vibrance === b.vibrance &&
    a.clarity === b.clarity &&
    a.dehaze === b.dehaze &&
    a.brightness === b.brightness &&
    a.contrast === b.contrast &&
    a.saturation === b.saturation &&
    a.exposure === b.exposure &&
    a.temperature === b.temperature &&
    a.tint === b.tint &&
    a.grayscale === b.grayscale &&
    a.vignette === b.vignette &&
    a.blur === b.blur &&
    a.pixelate === b.pixelate &&
    levelsEqual(a.levels, b.levels) &&
    curvesEqual(a.curves, b.curves) &&
    hslEqual(a.hsl, b.hsl) &&
    lutEqual(a.lut, b.lut)
  );
}

export function findMatchingPresetId(
  adj: AdjustmentValues,
  presets: ColorPreset[]
): string {
  const match = presets.find(p => adjustmentsEqual(p.adjustments, adj));
  return match ? match.id : "";
}

export const COLOR_PRESET_BUNDLE_KIND = "kroma-color-preset-bundle" as const;
export const COLOR_PRESET_BUNDLE_VERSION = 1 as const;
export const MAX_PRESET_BUNDLE_BYTES = 32 * 1024 * 1024;
export const MAX_EMBEDDED_LUTS_PER_BUNDLE = 24;

export interface ColorPresetBundle {
  kind: typeof COLOR_PRESET_BUNDLE_KIND;
  version: typeof COLOR_PRESET_BUNDLE_VERSION;
  exportedAt: string;
  presets: Array<{
    id: string;
    name: string;
    adjustments: AdjustmentValues;
  }>;
  luts: EmbeddedLutPayload[];
}

export async function encodeEmbeddedLutPayloads(
  lutIds: Iterable<string>,
  options?: LutStorageOptions
): Promise<EmbeddedLutPayload[]> {
  const seen = new Set<string>();
  const embedded: EmbeddedLutPayload[] = [];
  for (const rawId of lutIds) {
    const id = rawId.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const stored = await ensureLutHydrated(id, options);
    if (!stored) continue;
    embedded.push({
      id: stored.id,
      name: stored.name,
      size: stored.size,
      domainMin: [...stored.domainMin] as [number, number, number],
      domainMax: [...stored.domainMax] as [number, number, number],
      contentHash: stored.contentHash,
      dataBase64: encodeLutDataBase64(stored.data)
    });
  }
  return embedded;
}

export async function ingestEmbeddedLutPayloads(
  rawLuts: unknown,
  options?: LutStorageOptions
): Promise<number> {
  if (!Array.isArray(rawLuts)) return 0;
  if (rawLuts.length > MAX_EMBEDDED_LUTS_PER_BUNDLE) {
    throw new Error(
      `Bundle contains too many embedded 3D LUTs (${rawLuts.length}). Maximum supported per bundle is ${MAX_EMBEDDED_LUTS_PER_BUNDLE}.`
    );
  }
  let ingested = 0;
  for (const entry of rawLuts) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim().slice(0, 120) : "";
    const name =
      typeof obj.name === "string" && obj.name.trim()
        ? obj.name.trim().slice(0, 80)
        : "Imported 3D LUT";
    if (!id || !isSupportedLut3DSize(obj.size) || typeof obj.dataBase64 !== "string") {
      continue;
    }
    const domainMin: [number, number, number] =
      Array.isArray(obj.domainMin) &&
      obj.domainMin.length === 3 &&
      obj.domainMin.every(v => typeof v === "number" && Number.isFinite(v))
        ? [obj.domainMin[0], obj.domainMin[1], obj.domainMin[2]]
        : [0, 0, 0];
    const domainMax: [number, number, number] =
      Array.isArray(obj.domainMax) &&
      obj.domainMax.length === 3 &&
      obj.domainMax.every(v => typeof v === "number" && Number.isFinite(v))
        ? [obj.domainMax[0], obj.domainMax[1], obj.domainMax[2]]
        : [1, 1, 1];
    if (
      domainMax[0] <= domainMin[0] ||
      domainMax[1] <= domainMin[1] ||
      domainMax[2] <= domainMin[2]
    ) {
      continue;
    }

    const expectedFloats = obj.size * obj.size * obj.size * 3;
    const data = decodeLutDataBase64(obj.dataBase64, expectedFloats);
    const contentHash = computeLutContentHash(obj.size, domainMin, domainMax, data);
    const record: StoredLut3D = {
      id,
      name,
      size: obj.size,
      domainMin,
      domainMax,
      data,
      contentHash,
      createdAt: Date.now()
    };
    await saveLut3D(record, options);
    ingested += 1;
  }
  return ingested;
}

export async function exportColorPresetsBundle(
  presets: ColorPreset[],
  options?: LutStorageOptions
): Promise<ColorPresetBundle> {
  const sanitizedPresets = presets.map(p => ({
    id: p.id,
    name: p.name.trim().slice(0, 48) || "Custom Preset",
    adjustments: sanitizeAdjustments(p.adjustments)
  }));
  const lutIds = sanitizedPresets
    .map(p => p.adjustments.lut?.id)
    .filter((id): id is string => Boolean(id));
  const luts = await encodeEmbeddedLutPayloads(lutIds, options);
  return {
    kind: COLOR_PRESET_BUNDLE_KIND,
    version: COLOR_PRESET_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    presets: sanitizedPresets,
    luts
  };
}

export async function importColorPresetsBundle(
  rawInput: string | unknown,
  existingCustomPresets: ColorPreset[],
  options?: LutStorageOptions
): Promise<{
  presets: ColorPreset[];
  importedPresets: ColorPreset[];
  importedLutCount: number;
  missingLutIds: string[];
}> {
  let parsed: unknown = rawInput;
  if (typeof rawInput === "string") {
    if (rawInput.length > MAX_PRESET_BUNDLE_BYTES) {
      throw new Error(
        `Color preset bundle is too large (${(rawInput.length / (1024 * 1024)).toFixed(1)} MB). Maximum supported size is ${MAX_PRESET_BUNDLE_BYTES / (1024 * 1024)} MB.`
      );
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new Error("Invalid JSON file. Could not parse color preset bundle.");
    }
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid color preset bundle format.");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== COLOR_PRESET_BUNDLE_KIND || obj.version !== COLOR_PRESET_BUNDLE_VERSION) {
    throw new Error("Unsupported preset bundle format. Expected a Kroma Studio color preset bundle.");
  }
  if (!Array.isArray(obj.presets) || obj.presets.length === 0) {
    throw new Error("Preset bundle contains no presets.");
  }

  const importedLutCount = await ingestEmbeddedLutPayloads(obj.luts, options);

  const builtInIds = new Set(BUILT_IN_PRESETS.map(p => p.id));
  const merged = [...existingCustomPresets];
  const importedPresets: ColorPreset[] = [];
  const referencedLutIds = new Set<string>();

  for (const entry of obj.presets) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const rawName = typeof raw.name === "string" ? raw.name.trim().slice(0, 48) : "";
    if (!rawName) continue;
    let id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : "";
    if (!id || builtInIds.has(id)) {
      id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    }
    const adjustments = sanitizeAdjustments(raw.adjustments);
    if (adjustments.lut?.id) {
      referencedLutIds.add(adjustments.lut.id);
    }
    const preset: ColorPreset = {
      id,
      name: rawName,
      builtIn: false,
      adjustments
    };
    const existingIdx = merged.findIndex(p => p.id === preset.id);
    if (existingIdx >= 0) {
      merged[existingIdx] = preset;
    } else {
      merged.push(preset);
    }
    importedPresets.push(preset);
  }

  if (importedPresets.length === 0) {
    throw new Error("No valid presets were found in the bundle.");
  }

  const missingLutIds: string[] = [];
  for (const lutId of referencedLutIds) {
    const found = await ensureLutHydrated(lutId, options);
    if (!found) missingLutIds.push(lutId);
  }

  return {
    presets: merged,
    importedPresets,
    importedLutCount,
    missingLutIds
  };
}

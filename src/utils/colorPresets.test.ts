import { describe, expect, it } from "vitest";
import { DEFAULT_ADJUSTMENTS, type AdjustmentValues } from "./imageOps";
import {
  adjustmentsEqual,
  createCustomPreset,
  exportColorPresetsBundle,
  importColorPresetsBundle,
  loadCustomPresets,
  sanitizeAdjustments,
  saveCustomPresets,
  type StorageLike
} from "./colorPresets";

function createMemoryStorage(): StorageLike {
  const store = new Map<string, string>();
  return {
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    }
  };
}

describe("colorPresets Clarity & Dehaze compatibility", () => {
  it("defaults missing legacy clarity and dehaze keys to 0 and clamps out-of-range values", () => {
    const legacyRaw = {
      shadows: 12,
      highlights: -18,
      whites: 4,
      blacks: -6,
      vibrance: 8,
      brightness: 0,
      contrast: 6,
      saturation: 0,
      exposure: 0,
      temperature: 0,
      tint: 0,
      grayscale: false,
      vignette: 0,
      blur: 0,
      pixelate: 1
    };

    const sanitizedLegacy = sanitizeAdjustments(legacyRaw);
    expect(sanitizedLegacy.clarity).toBe(0);
    expect(sanitizedLegacy.dehaze).toBe(0);
    expect(sanitizedLegacy.shadows).toBe(12);
    expect(sanitizedLegacy.highlights).toBe(-18);

    const clamped = sanitizeAdjustments({
      ...legacyRaw,
      clarity: 240,
      dehaze: -180
    });
    expect(clamped.clarity).toBe(100);
    expect(clamped.dehaze).toBe(-100);

    const invalid = sanitizeAdjustments({
      clarity: "not-a-number",
      dehaze: Number.NaN
    });
    expect(invalid.clarity).toBe(0);
    expect(invalid.dehaze).toBe(0);
  });

  it("distinguishes clarity and dehaze changes in adjustmentsEqual", () => {
    const base: AdjustmentValues = {
      ...DEFAULT_ADJUSTMENTS,
      clarity: 34,
      dehaze: 42
    };
    expect(adjustmentsEqual(base, { ...base })).toBe(true);
    expect(adjustmentsEqual(base, { ...base, clarity: 35 })).toBe(false);
    expect(adjustmentsEqual(base, { ...base, dehaze: -42 })).toBe(false);
  });

  it("round-trips clarity and dehaze through localStorage custom presets and preset bundles", async () => {
    const storage = createMemoryStorage();
    const revivalAdj: AdjustmentValues = {
      ...DEFAULT_ADJUSTMENTS,
      shadows: 12,
      highlights: -18,
      clarity: 34,
      dehaze: 42
    };
    const preset = createCustomPreset("Faded Print Revival", revivalAdj);

    expect(saveCustomPresets([preset], storage)).toBe(true);
    const loaded = loadCustomPresets(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].adjustments.clarity).toBe(34);
    expect(loaded[0].adjustments.dehaze).toBe(42);
    expect(adjustmentsEqual(loaded[0].adjustments, revivalAdj)).toBe(true);

    const bundle = await exportColorPresetsBundle(loaded);
    const imported = await importColorPresetsBundle(JSON.stringify(bundle), []);
    expect(imported.importedPresets).toHaveLength(1);
    expect(imported.importedPresets[0].adjustments.clarity).toBe(34);
    expect(imported.importedPresets[0].adjustments.dehaze).toBe(42);
    expect(adjustmentsEqual(imported.importedPresets[0].adjustments, revivalAdj)).toBe(true);
  });
});

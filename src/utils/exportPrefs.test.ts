import { describe, expect, it } from "vitest";
import {
  DEFAULT_EXPORT_PREFS,
  EXPORT_PREFS_STORAGE_KEY,
  areExportPrefsEqual,
  isDefaultExportPrefs,
  loadExportPrefs,
  resetExportPrefs,
  sanitizeExportPrefs,
  saveExportPrefs,
  type ExportPrefs
} from "./exportPrefs";
import { resolveEffectiveBgColor, resolveEffectiveBgMode } from "./exportValidation";

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

function createThrowingStorage(): Storage {
  return {
    get length(): number {
      throw new Error("storage unavailable");
    },
    clear() {
      throw new Error("storage unavailable");
    },
    getItem() {
      throw new Error("storage unavailable");
    },
    key() {
      throw new Error("storage unavailable");
    },
    removeItem() {
      throw new Error("storage unavailable");
    },
    setItem() {
      throw new Error("quota exceeded");
    }
  };
}

describe("sanitizeExportPrefs", () => {
  it("falls back to defaults for null, primitives, arrays, and invalid fields", () => {
    expect(sanitizeExportPrefs(null)).toEqual(DEFAULT_EXPORT_PREFS);
    expect(sanitizeExportPrefs("bad")).toEqual(DEFAULT_EXPORT_PREFS);
    expect(sanitizeExportPrefs([])).toEqual(DEFAULT_EXPORT_PREFS);
    expect(
      sanitizeExportPrefs({
        format: "image/gif",
        quality: "high",
        bgMode: "checkerboard",
        customBg: "red",
        resizeMode: "crop",
        targetKb: "999"
      })
    ).toEqual(DEFAULT_EXPORT_PREFS);
  });

  it("clamps and rounds quality to [10, 100]", () => {
    expect(sanitizeExportPrefs({ quality: 2 }).quality).toBe(10);
    expect(sanitizeExportPrefs({ quality: 140 }).quality).toBe(100);
    expect(sanitizeExportPrefs({ quality: 84.6 }).quality).toBe(85);
    expect(sanitizeExportPrefs({ quality: Number.NaN }).quality).toBe(DEFAULT_EXPORT_PREFS.quality);
    expect(sanitizeExportPrefs({ quality: Number.POSITIVE_INFINITY }).quality).toBe(
      DEFAULT_EXPORT_PREFS.quality
    );
  });

  it("validates 6-digit hex customBg and normalizes to lowercase", () => {
    expect(sanitizeExportPrefs({ customBg: " #12ABef " }).customBg).toBe("#12abef");
    expect(sanitizeExportPrefs({ customBg: "#fff" }).customBg).toBe(DEFAULT_EXPORT_PREFS.customBg);
    expect(sanitizeExportPrefs({ customBg: "#12345678" }).customBg).toBe(
      DEFAULT_EXPORT_PREFS.customBg
    );
    expect(sanitizeExportPrefs({ customBg: "123456" }).customBg).toBe(
      DEFAULT_EXPORT_PREFS.customBg
    );
  });

  it("preserves transparent bgMode intent for JPEG while normalizing unsupported PNG targetKb", () => {
    const jpegTransparent = sanitizeExportPrefs({
      format: "image/jpeg",
      bgMode: "transparent",
      targetKb: "500"
    });
    expect(jpegTransparent).toEqual({
      ...DEFAULT_EXPORT_PREFS,
      format: "image/jpeg",
      bgMode: "transparent",
      targetKb: "500"
    });
    expect(resolveEffectiveBgMode(jpegTransparent.format, jpegTransparent.bgMode)).toBe("white");
    expect(
      resolveEffectiveBgColor(
        jpegTransparent.format,
        jpegTransparent.bgMode,
        jpegTransparent.customBg
      )
    ).toBe("#ffffff");

    expect(
      sanitizeExportPrefs({
        format: "image/png",
        bgMode: "transparent",
        targetKb: "1024"
      })
    ).toEqual({
      ...DEFAULT_EXPORT_PREFS,
      format: "image/png",
      bgMode: "transparent",
      targetKb: ""
    });

    expect(
      sanitizeExportPrefs({
        format: "image/webp",
        quality: 80,
        bgMode: "transparent",
        customBg: "#00ff88",
        resizeMode: "fill",
        targetKb: "2048"
      })
    ).toEqual({
      format: "image/webp",
      quality: 80,
      bgMode: "transparent",
      customBg: "#00ff88",
      resizeMode: "fill",
      targetKb: "2048"
    });

    expect(
      sanitizeExportPrefs({
        format: "image/avif",
        quality: 82,
        bgMode: "transparent",
        customBg: "#112233",
        resizeMode: "fit",
        targetKb: "500"
      })
    ).toEqual({
      format: "image/avif",
      quality: 82,
      bgMode: "transparent",
      customBg: "#112233",
      resizeMode: "fit",
      targetKb: "500"
    });
  });
});

describe("exportPrefs localStorage persistence", () => {
  it("round-trips valid preferences under kroma:export:prefs:v1", () => {
    const storage = createMemoryStorage();
    const prefs: ExportPrefs = {
      format: "image/jpeg",
      quality: 84,
      bgMode: "custom",
      customBg: "#1e293b",
      resizeMode: "fill",
      targetKb: "1024"
    };

    saveExportPrefs(prefs, storage);
    expect(storage.getItem(EXPORT_PREFS_STORAGE_KEY)).not.toBeNull();
    expect(loadExportPrefs(storage)).toEqual(prefs);
  });

  it("returns defaults when storage is empty, null, or throws", () => {
    expect(loadExportPrefs(null)).toEqual(DEFAULT_EXPORT_PREFS);
    expect(loadExportPrefs(createMemoryStorage())).toEqual(DEFAULT_EXPORT_PREFS);
    expect(loadExportPrefs(createThrowingStorage())).toEqual(DEFAULT_EXPORT_PREFS);

    expect(() => saveExportPrefs(DEFAULT_EXPORT_PREFS, null)).not.toThrow();
    expect(() => saveExportPrefs(DEFAULT_EXPORT_PREFS, createThrowingStorage())).not.toThrow();
    expect(resetExportPrefs(createThrowingStorage())).toEqual(DEFAULT_EXPORT_PREFS);
  });

  it("sanitizes corrupt JSON, preserves JPEG transparent intent, and stays compatible with stored white JPEG payloads", () => {
    const corruptStorage = createMemoryStorage({
      [EXPORT_PREFS_STORAGE_KEY]: "{not-valid-json"
    });
    expect(loadExportPrefs(corruptStorage)).toEqual(DEFAULT_EXPORT_PREFS);

    const jpegTransparentStorage = createMemoryStorage({
      [EXPORT_PREFS_STORAGE_KEY]: JSON.stringify({
        format: "image/jpeg",
        quality: 150,
        bgMode: "transparent",
        customBg: "#ABCDEF",
        resizeMode: "stretch",
        targetKb: "500"
      })
    });
    expect(loadExportPrefs(jpegTransparentStorage)).toEqual({
      format: "image/jpeg",
      quality: 100,
      bgMode: "transparent",
      customBg: "#abcdef",
      resizeMode: "stretch",
      targetKb: "500"
    });

    const legacyJpegWhiteStorage = createMemoryStorage({
      [EXPORT_PREFS_STORAGE_KEY]: JSON.stringify({
        format: "image/jpeg",
        quality: 90,
        bgMode: "white",
        customBg: "#ffffff",
        resizeMode: "fit",
        targetKb: "500"
      })
    });
    expect(loadExportPrefs(legacyJpegWhiteStorage)).toEqual({
      format: "image/jpeg",
      quality: 90,
      bgMode: "white",
      customBg: "#ffffff",
      resizeMode: "fit",
      targetKb: "500"
    });
  });

  it("clears kroma:export:prefs:v1 on resetExportPrefs", () => {
    const storage = createMemoryStorage();
    saveExportPrefs(
      {
        format: "image/webp",
        quality: 75,
        bgMode: "black",
        customBg: "#000000",
        resizeMode: "stretch",
        targetKb: "500"
      },
      storage
    );
    expect(storage.getItem(EXPORT_PREFS_STORAGE_KEY)).not.toBeNull();

    const reset = resetExportPrefs(storage);
    expect(reset).toEqual(DEFAULT_EXPORT_PREFS);
    expect(storage.getItem(EXPORT_PREFS_STORAGE_KEY)).toBeNull();
    expect(loadExportPrefs(storage)).toEqual(DEFAULT_EXPORT_PREFS);
  });

  it("detects equality with defaults", () => {
    expect(isDefaultExportPrefs({ ...DEFAULT_EXPORT_PREFS })).toBe(true);
    expect(areExportPrefsEqual({ ...DEFAULT_EXPORT_PREFS }, DEFAULT_EXPORT_PREFS)).toBe(true);
    expect(
      isDefaultExportPrefs({
        ...DEFAULT_EXPORT_PREFS,
        format: "image/webp"
      })
    ).toBe(false);
  });
});

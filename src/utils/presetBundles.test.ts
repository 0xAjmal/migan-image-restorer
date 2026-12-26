import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BATCH_RECIPE_BUNDLE_KIND,
  BATCH_RECIPE_BUNDLE_VERSION,
  exportBatchRecipeBundle,
  importBatchRecipeBundle
} from "./batchPresets";
import {
  BatchQueueRunner,
  computeRecipeHash,
  DEFAULT_BATCH_RECIPE,
  type BatchQueueItem,
  type BatchRecipe
} from "./batchRunner";
import {
  adjustmentsEqual,
  COLOR_PRESET_BUNDLE_KIND,
  COLOR_PRESET_BUNDLE_VERSION,
  createCustomPreset,
  exportColorPresetsBundle,
  importColorPresetsBundle,
  ingestEmbeddedLutPayloads,
  MAX_EMBEDDED_LUTS_PER_BUNDLE,
  MAX_PRESET_BUNDLE_BYTES,
  sanitizeAdjustments,
  saveCustomPresets,
  type StorageLike
} from "./colorPresets";
import { DEFAULT_ADJUSTMENTS } from "./imageOps";
import { computeLutContentHash, encodeLutDataBase64, type Lut3DSize } from "./lut3d";
import {
  clearLutMemoryCache,
  getCachedLut3D,
  loadLut3D,
  saveLut3D,
  type StoredLut3D
} from "./lutStorage";

function createMockLutIndexedDB() {
  const storeData = new Map<string, StoredLut3D>();
  const factory = {
    open() {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          close: () => {},
          transaction() {
            const tx: Record<string, unknown> = {
              error: null,
              objectStore() {
                return {
                  put(record: StoredLut3D) {
                    const putReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      storeData.set(record.id, { ...record, data: new Float32Array(record.data) });
                      if (typeof putReq.onsuccess === "function") (putReq.onsuccess as () => void)();
                      if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                    });
                    return putReq;
                  },
                  get(id: string) {
                    const getReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      getReq.result = storeData.get(id);
                      if (typeof getReq.onsuccess === "function") (getReq.onsuccess as () => void)();
                    });
                    return getReq;
                  },
                  getAll() {
                    const allReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      allReq.result = Array.from(storeData.values());
                      if (typeof allReq.onsuccess === "function") (allReq.onsuccess as () => void)();
                    });
                    return allReq;
                  },
                  delete(id: string) {
                    const delReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      storeData.delete(id);
                      if (typeof delReq.onsuccess === "function") (delReq.onsuccess as () => void)();
                      if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                    });
                    return delReq;
                  }
                };
              }
            };
            return tx;
          }
        };
        req.result = db;
        if (typeof req.onupgradeneeded === "function") (req.onupgradeneeded as () => void)();
        if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
      });
      return req as unknown as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;

  return { factory, storeData };
}

function makeLut(id: string, name: string, size: Lut3DSize = 17): StoredLut3D {
  const data = new Float32Array(size * size * size * 3);
  for (let i = 0; i < data.length; i++) {
    data[i] = ((i * 7) % 101) / 100;
  }
  const domainMin: [number, number, number] = [0, 0, 0];
  const domainMax: [number, number, number] = [1, 1, 1];
  return {
    id,
    name,
    size,
    domainMin,
    domainMax,
    data,
    contentHash: computeLutContentHash(size, domainMin, domainMax, data),
    createdAt: 1_700_000_000_000
  };
}

afterEach(() => {
  clearLutMemoryCache();
});

describe("LUT preset sanitization, equality, and localStorage guardrail", () => {
  it("strips any raw LUT data from AdjustmentValues and stores only compact metadata in localStorage", () => {
    const sanitized = sanitizeAdjustments({
      ...DEFAULT_ADJUSTMENTS,
      contrast: 15,
      lut: {
        id: "lut-kodak",
        name: "Kodak 2383",
        contentHash: "abcdef0123456789",
        intensity: 65,
        data: [0.1, 0.2, 0.3]
      }
    });

    expect(sanitized.lut).toEqual({
      id: "lut-kodak",
      name: "Kodak 2383",
      contentHash: "abcdef0123456789",
      intensity: 65
    });
    expect("data" in (sanitized.lut as unknown as Record<string, unknown>)).toBe(false);

    const store = new Map<string, string>();
    const mockStorage: StorageLike = {
      getItem: k => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      }
    };
    const preset = createCustomPreset("Kodak Film", sanitized);
    expect(saveCustomPresets([preset], mockStorage)).toBe(true);
    const persisted = store.get("kroma_color_presets_v1") ?? "";
    expect(persisted.length).toBeLessThan(2048);
    expect(persisted).toContain("lut-kodak");

    // adjustmentsEqual distinguishes intensity and contentHash changes
    expect(adjustmentsEqual(sanitized, { ...sanitized })).toBe(true);
    expect(
      adjustmentsEqual(sanitized, {
        ...sanitized,
        lut: { ...sanitized.lut!, intensity: 80 }
      })
    ).toBe(false);
    expect(
      adjustmentsEqual(sanitized, {
        ...sanitized,
        lut: { ...sanitized.lut!, contentHash: "1111111111111111" }
      })
    ).toBe(false);
  });
});

describe("Self-contained Color Preset & Batch Recipe JSON bundles", () => {
  it("round-trips custom color presets with embedded 3D LUTs onto a clean IndexedDB profile", async () => {
    const sourceDb = createMockLutIndexedDB();
    const targetDb = createMockLutIndexedDB();
    const lut = makeLut("lut-portra", "Portra 400", 17);
    await saveLut3D(lut, { indexedDBFactory: sourceDb.factory });

    const preset = createCustomPreset("Portra Warm", {
      ...DEFAULT_ADJUSTMENTS,
      temperature: 12,
      lut: {
        id: lut.id,
        name: lut.name,
        contentHash: lut.contentHash,
        intensity: 65
      }
    });

    const bundle = await exportColorPresetsBundle([preset], { indexedDBFactory: sourceDb.factory });
    expect(bundle.presets).toHaveLength(1);
    expect(bundle.luts).toHaveLength(1);
    const jsonText = JSON.stringify(bundle);

    // Simulate clean browser profile
    clearLutMemoryCache();
    expect(getCachedLut3D(lut.id)).toBeNull();

    const imported = await importColorPresetsBundle(jsonText, [], {
      indexedDBFactory: targetDb.factory
    });
    expect(imported.importedPresets).toHaveLength(1);
    expect(imported.importedLutCount).toBe(1);
    expect(imported.missingLutIds).toEqual([]);
    expect(imported.presets[0].adjustments.lut).toEqual({
      id: lut.id,
      name: lut.name,
      contentHash: lut.contentHash,
      intensity: 65
    });

    // Verify LUT is now persisted in target IndexedDB and cached in memory
    expect(getCachedLut3D(lut.id)?.contentHash).toBe(lut.contentHash);
    clearLutMemoryCache();
    const reloaded = await loadLut3D(lut.id, { indexedDBFactory: targetDb.factory });
    expect(reloaded?.contentHash).toBe(lut.contentHash);
  });

  it("round-trips a batch recipe bundle with embedded 3D LUT onto a clean IndexedDB profile", async () => {
    const sourceDb = createMockLutIndexedDB();
    const targetDb = createMockLutIndexedDB();
    const lut = makeLut("lut-cine", "Cine Teal", 17);
    await saveLut3D(lut, { indexedDBFactory: sourceDb.factory });

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      cutout: { enabled: true, threshold: 50, feather: 2 },
      color: {
        enabled: true,
        adjustments: {
          ...DEFAULT_ADJUSTMENTS,
          contrast: 10,
          lut: {
            id: lut.id,
            name: lut.name,
            contentHash: lut.contentHash,
            intensity: 75
          }
        }
      }
    };

    const bundle = await exportBatchRecipeBundle("Studio Cine Cutout", recipe, {
      indexedDBFactory: sourceDb.factory
    });
    expect(bundle.luts).toHaveLength(1);
    const jsonText = JSON.stringify(bundle);

    clearLutMemoryCache();
    const imported = await importBatchRecipeBundle(jsonText, {
      indexedDBFactory: targetDb.factory
    });
    expect(imported.name).toBe("Studio Cine Cutout");
    expect(imported.importedLutCount).toBe(1);
    expect(imported.missingLutIds).toEqual([]);
    expect(imported.recipe.cutout.enabled).toBe(true);
    expect(imported.recipe.color.enabled).toBe(true);
    expect(imported.recipe.color.adjustments.lut?.intensity).toBe(75);
    expect(getCachedLut3D(lut.id)?.contentHash).toBe(lut.contentHash);
  });

  it("rejects oversized preset and batch recipe bundle JSON strings before calling JSON.parse()", async () => {
    const oversizedJson = " ".repeat(MAX_PRESET_BUNDLE_BYTES + 1);
    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      await expect(
        importColorPresetsBundle(oversizedJson, [], { indexedDBFactory: null })
      ).rejects.toThrow(/too large.*32 MB/i);
      await expect(
        importBatchRecipeBundle(oversizedJson, { indexedDBFactory: null })
      ).rejects.toThrow(/too large.*32 MB/i);
      expect(parseSpy).toHaveBeenCalledTimes(0);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("rejects preset and batch recipe bundles exceeding MAX_EMBEDDED_LUTS_PER_BUNDLE", async () => {
    const sampleLut = makeLut("lut-template", "Template", 17);
    const sampleBase64 = encodeLutDataBase64(sampleLut.data);
    const manyLuts = Array.from({ length: 50 }, (_, idx) => ({
      id: `lut-bulk-${idx}`,
      name: `Bulk LUT ${idx}`,
      size: 17 as const,
      domainMin: [0, 0, 0] as [number, number, number],
      domainMax: [1, 1, 1] as [number, number, number],
      contentHash: sampleLut.contentHash,
      dataBase64: sampleBase64
    }));

    const colorBundle = {
      kind: COLOR_PRESET_BUNDLE_KIND,
      version: COLOR_PRESET_BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      presets: [
        {
          id: "preset-1",
          name: "Bulk Test",
          adjustments: DEFAULT_ADJUSTMENTS
        }
      ],
      luts: manyLuts
    };

    const recipeBundle = {
      kind: BATCH_RECIPE_BUNDLE_KIND,
      version: BATCH_RECIPE_BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      name: "Bulk Recipe",
      recipe: DEFAULT_BATCH_RECIPE,
      luts: manyLuts
    };

    await expect(
      ingestEmbeddedLutPayloads(manyLuts, { indexedDBFactory: null })
    ).rejects.toThrow(new RegExp(`too many embedded 3D LUTs.*${MAX_EMBEDDED_LUTS_PER_BUNDLE}`, "i"));

    await expect(
      importColorPresetsBundle(colorBundle, [], { indexedDBFactory: null })
    ).rejects.toThrow(new RegExp(`too many embedded 3D LUTs.*${MAX_EMBEDDED_LUTS_PER_BUNDLE}`, "i"));

    await expect(
      importBatchRecipeBundle(recipeBundle, { indexedDBFactory: null })
    ).rejects.toThrow(new RegExp(`too many embedded 3D LUTs.*${MAX_EMBEDDED_LUTS_PER_BUNDLE}`, "i"));

    expect(getCachedLut3D("lut-bulk-0")).toBeNull();
  });
});

describe("Batch recipe hashing & Step 2 LUT hydration", () => {
  it("changes computeRecipeHash deterministically on lut.contentHash and lut.intensity and stays under 2 ms", () => {
    const baseRecipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      color: {
        enabled: true,
        adjustments: {
          ...DEFAULT_ADJUSTMENTS,
          lut: {
            id: "lut-1",
            name: "Kodak 2383",
            contentHash: "aaaa1111bbbb2222",
            intensity: 65
          }
        }
      }
    };

    const h1 = computeRecipeHash(baseRecipe);
    const h2 = computeRecipeHash({
      ...baseRecipe,
      color: {
        ...baseRecipe.color,
        adjustments: {
          ...baseRecipe.color.adjustments,
          lut: { ...baseRecipe.color.adjustments.lut!, intensity: 80 }
        }
      }
    });
    const h3 = computeRecipeHash({
      ...baseRecipe,
      color: {
        ...baseRecipe.color,
        adjustments: {
          ...baseRecipe.color.adjustments,
          lut: { ...baseRecipe.color.adjustments.lut!, contentHash: "cccc3333dddd4444" }
        }
      }
    });

    expect(h1).toBe(computeRecipeHash(baseRecipe));
    expect(h1).not.toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h2).not.toBe(h3);

    // Performance check: average time per call must be well under 2 ms
    const start = performance.now();
    const iterations = 100;
    for (let i = 0; i < iterations; i++) {
      computeRecipeHash(baseRecipe);
    }
    const avgMs = (performance.now() - start) / iterations;
    expect(avgMs).toBeLessThan(2);
  });

  it("hydrates referenced 3D LUT before executing Step 2 color adjustments in BatchQueueRunner", async () => {
    const callOrder: string[] = [];
    const fakeCanvas = { width: 16, height: 16 } as unknown as HTMLCanvasElement;
    const hydrateLut = vi.fn(async (id: string) => {
      callOrder.push(`hydrate:${id}`);
      return null;
    });
    const applyColor = vi.fn((canvas: HTMLCanvasElement) => {
      callOrder.push("applyColor");
      return canvas;
    });

    const runner = new BatchQueueRunner({
      decodeFile: async () => fakeCanvas,
      runEnhanceWorker: async () => {
        throw new Error("should not run");
      },
      hydrateLut,
      applyColor,
      encodeOutput: async () => ({ blob: new Blob(["ok"]), width: 16, height: 16 })
    });

    const item: BatchQueueItem = {
      id: "item-1",
      file: new File([new Uint8Array([1, 2, 3])], "photo.png", { type: "image/png" }),
      name: "photo.png",
      fileSize: 3,
      width: 16,
      height: 16,
      thumbnailUrl: "",
      included: true,
      status: "queued",
      progress: 0,
      stageLabel: "Queued"
    };

    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      color: {
        enabled: true,
        adjustments: {
          ...DEFAULT_ADJUSTMENTS,
          lut: {
            id: "lut-batch-hydrate",
            name: "Batch Look",
            contentHash: "0123456789abcdef",
            intensity: 100
          }
        }
      }
    };

    const controller = new AbortController();
    const summary = await runner.run([item], recipe, () => {}, controller.signal);
    expect(summary.completed).toBe(1);
    expect(hydrateLut).toHaveBeenCalledWith("lut-batch-hydrate");
    expect(callOrder).toEqual(["hydrate:lut-batch-hydrate", "applyColor"]);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import modelManifest from "../models/manifest.json";
import {
  clearAllCachedModels,
  deleteCachedModel,
  formatCacheSize,
  inspectModelCache,
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  MODEL_CATALOG_LIST
} from "./modelCache";

describe("formatCacheSize", () => {
  it("formats byte sizes cleanly", () => {
    expect(formatCacheSize(0)).toBe("0 B");
    expect(formatCacheSize(512)).toBe("512 B");
    expect(formatCacheSize(2048)).toBe("2.0 KB");
    expect(formatCacheSize(1_659_067)).toBe("1.6 MB");
    expect(formatCacheSize(28_079_181)).toBe("26.8 MB");
  });
});

describe("modelCache Cache Storage helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("exposes all seven manifest models in MODEL_CATALOG_LIST", () => {
    const expectedKeys = [
      "migan",
      "span2x",
      "span4x",
      "cutout",
      "denoise",
      "faceDetect",
      "faceRestore",
      "samEncoder",
      "samDecoder"
    ];
    expect(MODEL_CATALOG_LIST.map(e => e.key)).toEqual(expectedKeys);
    expect(MODEL_CATALOG_LIST.map(e => e.key).sort()).toEqual(Object.keys(modelManifest).sort());
    for (const entry of MODEL_CATALOG_LIST) {
      const manifestEntry = modelManifest[entry.key];
      expect(entry.url).toBe(manifestEntry.url);
      expect(entry.localFile).toBe(manifestEntry.localFile);
      expect(entry.sha256).toBe(manifestEntry.sha256);
      expect(entry.displayName.trim().length).toBeGreaterThan(0);
      expect(entry.taskSummary.trim().length).toBeGreaterThan(10);
      expect(entry.technicalName).toBe(entry.name);
      expect(entry.displayName).not.toMatch(/MI-GAN|SPAN|ClearReality|ORMBG|RealPLKSR|YuNet|CodeFormer|SlimSAM/);
    }
  });

  it("returns supported=false when Cache Storage is unavailable", async () => {
    vi.stubGlobal("caches", undefined);
    const result = await inspectModelCache();
    expect(result.supported).toBe(false);
    expect(result.totalCachedBytes).toBe(0);
    expect(result.entries.map(e => e.key)).toEqual([
      "migan",
      "span2x",
      "span4x",
      "cutout",
      "denoise",
      "faceDetect",
      "faceRestore",
      "samEncoder",
      "samDecoder"
    ]);
    expect(result.entries.every(e => !e.cached)).toBe(true);
    expect(MODEL_CATALOG.samEncoder.maxBytes + MODEL_CATALOG.samDecoder.maxBytes).toBeLessThan(45 * 1024 * 1024);
  });

  it("inspects cached entries, computes total size, and deletes single or all entries including denoise, faceDetect, and faceRestore", async () => {
    const store = new Map<string, Response>();
    store.set(
      MODEL_CATALOG.migan.url,
      new Response(new Uint8Array(1024 * 1024), {
        headers: { "content-length": String(1024 * 1024) }
      })
    );
    store.set(
      MODEL_CATALOG.span2x.url,
      new Response(new Uint8Array(512 * 1024))
    );
    store.set(
      MODEL_CATALOG.denoise.url,
      new Response(new Uint8Array(256 * 1024), {
        headers: { "content-length": String(256 * 1024) }
      })
    );
    store.set(
      MODEL_CATALOG.faceDetect.url,
      new Response(new Uint8Array(64 * 1024), {
        headers: { "content-length": String(64 * 1024) }
      })
    );
    store.set(
      MODEL_CATALOG.faceRestore.url,
      new Response(new Uint8Array(2 * 1024 * 1024), {
        headers: { "content-length": String(2 * 1024 * 1024) }
      })
    );

    const cacheDelete = vi.fn(async (url: string) => store.delete(url));
    const cachesDelete = vi.fn(async (name: string) => {
      if (name === MODEL_CACHE_NAME) {
        store.clear();
        return true;
      }
      return true;
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => [MODEL_CACHE_NAME, "migan-model-v1"]),
      delete: cachesDelete,
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => store.get(url)),
        delete: cacheDelete
      }))
    });

    const initial = await inspectModelCache();
    expect(initial.supported).toBe(true);
    expect(initial.entries).toHaveLength(9);
    expect(initial.totalCachedBytes).toBe(
      1024 * 1024 + 512 * 1024 + 256 * 1024 + 64 * 1024 + 2 * 1024 * 1024
    );
    expect(initial.entries.find(e => e.key === "migan")?.cached).toBe(true);
    expect(initial.entries.find(e => e.key === "span2x")?.cached).toBe(true);
    expect(initial.entries.find(e => e.key === "span4x")?.cached).toBe(false);
    expect(initial.entries.find(e => e.key === "denoise")?.cached).toBe(true);
    expect(initial.entries.find(e => e.key === "faceDetect")?.cached).toBe(true);
    expect(initial.entries.find(e => e.key === "faceRestore")?.cached).toBe(true);

    for (const key of ["span2x", "denoise", "faceDetect", "faceRestore"] as const) {
      const deleted = await deleteCachedModel(key);
      expect(deleted).toBe(true);
      expect(cacheDelete).toHaveBeenCalledWith(MODEL_CATALOG[key].url);
    }

    const afterSingleDeletes = await inspectModelCache();
    expect(afterSingleDeletes.entries.find(e => e.key === "span2x")?.cached).toBe(false);
    expect(afterSingleDeletes.entries.find(e => e.key === "denoise")?.cached).toBe(false);
    expect(afterSingleDeletes.entries.find(e => e.key === "faceDetect")?.cached).toBe(false);
    expect(afterSingleDeletes.entries.find(e => e.key === "faceRestore")?.cached).toBe(false);
    expect(afterSingleDeletes.entries.find(e => e.key === "migan")?.cached).toBe(true);

    const clearedAll = await clearAllCachedModels();
    expect(clearedAll).toBe(true);
    expect(cachesDelete).toHaveBeenCalledWith(MODEL_CACHE_NAME);
    expect(cachesDelete).toHaveBeenCalledWith("migan-model-v1");
  });

  it("deletes denoise, faceDetect, and faceRestore entries individually", async () => {
    const store = new Map<string, Response>();
    for (const key of ["denoise", "faceDetect", "faceRestore"] as const) {
      store.set(
        MODEL_CATALOG[key].url,
        new Response(new Uint8Array(256), { headers: { "content-length": "256" } })
      );
    }

    const cacheDelete = vi.fn(async (url: string) => store.delete(url));
    vi.stubGlobal("caches", {
      keys: vi.fn(async () => [MODEL_CACHE_NAME]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => store.get(url)),
        delete: cacheDelete
      }))
    });

    for (const key of ["denoise", "faceDetect", "faceRestore"] as const) {
      expect(await deleteCachedModel(key)).toBe(true);
      expect(cacheDelete).toHaveBeenCalledWith(MODEL_CATALOG[key].url);
    }

    const after = await inspectModelCache();
    expect(after.totalCachedBytes).toBe(0);
    expect(after.entries.every(e => !e.cached)).toBe(true);
  });
});

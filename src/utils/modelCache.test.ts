import { afterEach, describe, expect, it, vi } from "vitest";
import modelManifest from "../models/manifest.json";
import {
  clearAllCachedModels,
  deleteCachedModel,
  formatApproxCacheSize,
  formatCacheSize,
  formatModelDownloadStatus,
  getRemainingDownloadBytes,
  inspectModelCache,
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  MODEL_CATALOG_LIST,
  summarizeUncachedModels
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

describe("formatApproxCacheSize and getRemainingDownloadBytes", () => {
  it("formats approximate download sizes cleanly", () => {
    expect(formatApproxCacheSize(0)).toBe("0 B");
    expect(formatApproxCacheSize(512)).toBe("~512 B");
    expect(formatApproxCacheSize(232_589)).toBe("~227.1 KB");
    expect(formatApproxCacheSize(1_659_067)).toBe("~1.6 MB");
    expect(formatApproxCacheSize(235_848_063)).toBe("~225 MB");
    expect(formatApproxCacheSize(308_242_449)).toBe("~294 MB");
  });

  it("sums maxBytes only for uncached entries", () => {
    const entries = MODEL_CATALOG_LIST.map(entry => ({
      cached: entry.key === "migan" || entry.key === "cutout",
      maxBytes: entry.maxBytes
    }));
    const expected = MODEL_CATALOG_LIST
      .filter(entry => entry.key !== "migan" && entry.key !== "cutout")
      .reduce((sum, entry) => sum + entry.maxBytes, 0);
    expect(getRemainingDownloadBytes(entries)).toBe(expected);
    expect(formatApproxCacheSize(getRemainingDownloadBytes(entries))).toBe(formatApproxCacheSize(expected));
  });

  it("summarizes uncached model count and total remaining bytes accurately", () => {
    const allUncached = MODEL_CATALOG_LIST.map(entry => ({
      cached: false,
      maxBytes: entry.maxBytes
    }));
    const expectedAllBytes = MODEL_CATALOG_LIST.reduce((sum, entry) => sum + entry.maxBytes, 0);
    expect(summarizeUncachedModels(allUncached)).toEqual({
      count: MODEL_CATALOG_LIST.length,
      totalBytes: expectedAllBytes
    });

    const partial = MODEL_CATALOG_LIST.map(entry => ({
      cached: entry.key === "migan" || entry.key === "span2x",
      maxBytes: entry.maxBytes
    }));
    expect(summarizeUncachedModels(partial)).toEqual({
      count: MODEL_CATALOG_LIST.length - 2,
      totalBytes: expectedAllBytes - MODEL_CATALOG.migan.maxBytes - MODEL_CATALOG.span2x.maxBytes
    });

    const allCached = MODEL_CATALOG_LIST.map(entry => ({
      cached: true,
      maxBytes: entry.maxBytes
    }));
    expect(summarizeUncachedModels(allCached)).toEqual({ count: 0, totalBytes: 0 });
  });

  it("formats determinate and indeterminate model download status messages", () => {
    expect(formatModelDownloadStatus("Background Cutout", 18_612_386, 44_315_205)).toEqual({
      pct: 42,
      message: "Downloading Background Cutout (42%) — workspace tabs locked during download"
    });
    expect(formatModelDownloadStatus("AI Denoise", 12 * 1024 * 1024, 0)).toEqual({
      pct: null,
      message: "Downloading AI Denoise (12.0 MB) — workspace tabs locked during download"
    });
    expect(formatModelDownloadStatus("AI Denoise", 0, 0)).toEqual({
      pct: null,
      message: "Downloading AI Denoise… — workspace tabs locked during download"
    });
  });

  it("uses plain-language names and descriptions for all 12 catalog entries while preserving cache key", () => {
    expect(MODEL_CACHE_NAME).toBe("migan-model-v2");
    const forbiddenAcronyms = /\b(ORMBG|RealPLKSR|YuNet|SlimSAM|ClearReality|CodeFormer|SPAN)\b/;
    for (const entry of MODEL_CATALOG_LIST) {
      expect(entry.name.trim().length).toBeGreaterThan(0);
      expect(entry.description.trim().length).toBeGreaterThan(0);
      expect(entry.name).not.toMatch(forbiddenAcronyms);
      expect(entry.description).not.toMatch(forbiddenAcronyms);
      expect(entry.maxBytes).toBeGreaterThan(0);
    }
  });
});

describe("modelCache Cache Storage helpers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("exposes all manifest models and multi-file bundles in MODEL_CATALOG_LIST", () => {
    const expectedKeys = [
      "migan",
      "lama",
      "span2x",
      "span4x",
      "cutout",
      "denoise",
      "faceDetect",
      "faceRestore",
      "samEncoder",
      "samDecoder",
      "colorize",
      "depth",
      "minit2i",
      "dreamlite2"
    ];
    expect(MODEL_CATALOG_LIST.map(e => e.key)).toEqual(expectedKeys);
    expect(MODEL_CATALOG_LIST.map(e => e.key).sort()).toEqual(Object.keys(modelManifest).sort());
    expect(MODEL_CATALOG.minit2i.assets).toHaveLength(3);
    expect(MODEL_CATALOG.dreamlite2.assets).toHaveLength(6);
    for (const entry of MODEL_CATALOG_LIST) {
      const manifestEntry = modelManifest[entry.key];
      const expectedAssets = "assets" in manifestEntry ? manifestEntry.assets : [manifestEntry];
      expect(entry.assets).toHaveLength(expectedAssets.length);
      for (let i = 0; i < expectedAssets.length; i++) {
        expect(entry.assets[i].url).toBe(expectedAssets[i].url);
        expect(entry.assets[i].localFile).toBe(expectedAssets[i].localFile);
        expect(entry.assets[i].sha256).toBe(expectedAssets[i].sha256);
      }
      expect(entry.displayName.trim().length).toBeGreaterThan(0);
      expect(entry.taskSummary.trim().length).toBeGreaterThan(10);
      expect(entry.technicalName.trim().length).toBeGreaterThan(0);
      expect(entry.displayName).not.toMatch(/MI-GAN|SPAN|ClearReality|ORMBG|RealPLKSR|YuNet|CodeFormer|SlimSAM/);
      expect(entry.displayName).not.toMatch(/\.(onnx|json|bin|data)\b/);
    }
  });

  it("returns supported=false when Cache Storage is unavailable", async () => {
    vi.stubGlobal("caches", undefined);
    const result = await inspectModelCache();
    expect(result.supported).toBe(false);
    expect(result.totalCachedBytes).toBe(0);
    expect(result.entries.map(e => e.key)).toEqual([
      "migan",
      "lama",
      "span2x",
      "span4x",
      "cutout",
      "denoise",
      "faceDetect",
      "faceRestore",
      "samEncoder",
      "samDecoder",
      "colorize",
      "depth",
      "minit2i",
      "dreamlite2"
    ]);
    expect(result.entries.every(e => !e.cached && e.status === "uncached")).toBe(true);
    expect(result.entries.every(e => e.maxBytes === MODEL_CATALOG[e.key].maxBytes)).toBe(true);
    expect(result.entries.every(e => e.description === MODEL_CATALOG[e.key].description)).toBe(true);
    expect(MODEL_CATALOG.samEncoder.maxBytes + MODEL_CATALOG.samDecoder.maxBytes).toBeLessThan(20 * 1024 * 1024);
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
    expect(initial.entries).toHaveLength(14);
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

  it("reads zero response bodies when all catalog assets have Content-Length headers and looks up entries in parallel", async () => {
    const blobSpies: Array<ReturnType<typeof vi.fn>> = [];
    const arrayBufferSpies: Array<ReturnType<typeof vi.fn>> = [];
    const store = new Map<string, Response>();
    let totalAssetCount = 0;

    for (const entry of MODEL_CATALOG_LIST) {
      for (const asset of entry.assets) {
        totalAssetCount += 1;
        const blobSpy = vi.fn(async () => new Blob([new Uint8Array(asset.maxBytes)]));
        const arrayBufferSpy = vi.fn(async () => new ArrayBuffer(asset.maxBytes));
        blobSpies.push(blobSpy);
        arrayBufferSpies.push(arrayBufferSpy);
        store.set(asset.url, {
          headers: new Headers({
            "Content-Type": "application/octet-stream",
            "Content-Length": String(asset.maxBytes)
          }),
          blob: blobSpy,
          arrayBuffer: arrayBufferSpy
        } as unknown as Response);
      }
    }

    let inFlight = 0;
    let maxConcurrent = 0;
    const cachePut = vi.fn(async () => {});
    const cacheMatch = vi.fn(async (url: string) => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight -= 1;
      return store.get(url);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => [MODEL_CACHE_NAME]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: cacheMatch,
        put: cachePut,
        delete: vi.fn(async () => true)
      }))
    });

    const result = await inspectModelCache();
    const expectedTotal = MODEL_CATALOG_LIST.reduce((sum, entry) => sum + entry.maxBytes, 0);

    expect(result.supported).toBe(true);
    expect(result.entries.map(e => e.key)).toEqual(MODEL_CATALOG_LIST.map(e => e.key));
    expect(result.entries.every(e => e.cached && e.status === "cached" && e.sizeBytes === e.maxBytes)).toBe(true);
    expect(result.totalCachedBytes).toBe(expectedTotal);
    expect(maxConcurrent).toBe(totalAssetCount);
    expect(cachePut).not.toHaveBeenCalled();
    for (const spy of blobSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
    for (const spy of arrayBufferSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("backfills Content-Length on legacy entries after a single blob() fallback and uses headers on subsequent inspections", async () => {
    const store = new Map<string, Response>();
    const payload = new Uint8Array(4096);
    const legacyResponse = new Response(payload, {
      headers: { "Content-Type": "application/octet-stream" }
    });
    const legacyBlobSpy = vi.spyOn(legacyResponse, "blob");
    store.set(MODEL_CATALOG.migan.url, legacyResponse);

    const cachePut = vi.fn(async (url: string, res: Response) => {
      store.set(url, res);
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => [MODEL_CACHE_NAME]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => store.get(url)),
        put: cachePut,
        delete: vi.fn(async () => true)
      }))
    });

    const first = await inspectModelCache();
    expect(first.entries.find(e => e.key === "migan")?.sizeBytes).toBe(4096);
    expect(first.totalCachedBytes).toBe(4096);
    expect(legacyBlobSpy).toHaveBeenCalledTimes(1);
    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(cachePut.mock.calls[0][0]).toBe(MODEL_CATALOG.migan.url);
    expect(store.get(MODEL_CATALOG.migan.url)?.headers.get("content-length")).toBe("4096");

    const backfilledRes = store.get(MODEL_CATALOG.migan.url)!;
    const backfilledBlobSpy = vi.spyOn(backfilledRes, "blob");
    const backfilledAbSpy = vi.spyOn(backfilledRes, "arrayBuffer");

    const second = await inspectModelCache();
    expect(second.entries.find(e => e.key === "migan")?.sizeBytes).toBe(4096);
    expect(second.totalCachedBytes).toBe(4096);
    expect(backfilledBlobSpy).not.toHaveBeenCalled();
    expect(backfilledAbSpy).not.toHaveBeenCalled();
    expect(cachePut).toHaveBeenCalledTimes(1);
  });

  it("ignores backfill cache.put errors when inspecting legacy entries", async () => {
    const store = new Map<string, Response>();
    store.set(MODEL_CATALOG.span2x.url, new Response(new Uint8Array(2048)));

    const failingPut = vi.fn(async () => {
      throw new Error("QuotaExceededError");
    });

    vi.stubGlobal("caches", {
      keys: vi.fn(async () => [MODEL_CACHE_NAME]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => store.get(url)),
        put: failingPut,
        delete: vi.fn(async () => true)
      }))
    });

    const result = await inspectModelCache();
    expect(result.supported).toBe(true);
    expect(result.entries.find(e => e.key === "span2x")?.sizeBytes).toBe(2048);
    expect(result.totalCachedBytes).toBe(2048);
    expect(failingPut).toHaveBeenCalledTimes(1);
  });

  it("distinguishes uncached, partial, and cached multi-file bundles and deletes bundle assets atomically without touching other models", async () => {
    const store = new Map<string, Response>();
    // Seed an unrelated model that must remain untouched
    store.set(
      MODEL_CATALOG.migan.url,
      new Response(new Uint8Array(1000), { headers: { "content-length": "1000" } })
    );
    // Seed only 1 of 3 MiniT2I files -> partial state
    const [graphAsset, weightsAsset, vocabAsset] = MODEL_CATALOG.minit2i.assets;
    store.set(
      graphAsset.url,
      new Response(new Uint8Array(2000), { headers: { "content-length": "2000" } })
    );

    const cacheDelete = vi.fn(async (url: string) => store.delete(url));
    vi.stubGlobal("caches", {
      keys: vi.fn(async () => [MODEL_CACHE_NAME]),
      delete: vi.fn(async () => true),
      open: vi.fn(async () => ({
        match: vi.fn(async (url: string) => store.get(url)),
        delete: cacheDelete
      }))
    });

    const partialResult = await inspectModelCache();
    const miniPartial = partialResult.entries.find(e => e.key === "minit2i");
    expect(miniPartial).toMatchObject({
      status: "partial",
      cached: false,
      sizeBytes: 2000,
      assetCount: 3,
      cachedAssetCount: 1
    });
    expect(partialResult.totalCachedBytes).toBe(3000);

    // Remaining download bytes for partial MiniT2I should only count the 2 missing files
    const remaining = summarizeUncachedModels([miniPartial!]);
    expect(remaining).toEqual({
      count: 1,
      totalBytes: weightsAsset.maxBytes + vocabAsset.maxBytes
    });

    // Seed remaining 2 MiniT2I files -> fully cached
    store.set(
      weightsAsset.url,
      new Response(new Uint8Array(5000), { headers: { "content-length": "5000" } })
    );
    store.set(
      vocabAsset.url,
      new Response(new Uint8Array(500), { headers: { "content-length": "500" } })
    );

    const fullResult = await inspectModelCache();
    const miniFull = fullResult.entries.find(e => e.key === "minit2i");
    expect(miniFull).toMatchObject({
      status: "cached",
      cached: true,
      sizeBytes: 7500,
      assetCount: 3,
      cachedAssetCount: 3
    });
    expect(fullResult.totalCachedBytes).toBe(8500);

    // Atomic deletion removes all 3 MiniT2I files and leaves migan intact
    expect(await deleteCachedModel("minit2i")).toBe(true);
    expect(cacheDelete).toHaveBeenCalledWith(graphAsset.url);
    expect(cacheDelete).toHaveBeenCalledWith(weightsAsset.url);
    expect(cacheDelete).toHaveBeenCalledWith(vocabAsset.url);

    const afterDelete = await inspectModelCache();
    expect(afterDelete.entries.find(e => e.key === "minit2i")).toMatchObject({
      status: "uncached",
      cached: false,
      sizeBytes: null,
      cachedAssetCount: 0
    });
    expect(afterDelete.entries.find(e => e.key === "migan")).toMatchObject({
      status: "cached",
      cached: true,
      sizeBytes: 1000
    });
    expect(afterDelete.totalCachedBytes).toBe(1000);
  });
});

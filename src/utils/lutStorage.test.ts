import { afterEach, describe, expect, it } from "vitest";
import { computeLutContentHash, type Lut3DSize } from "./lut3d";
import {
  clearLutMemoryCache,
  deleteLut3D,
  ensureLutHydrated,
  getCachedLut3D,
  getLutMemoryCacheStats,
  hydrateLutCache,
  importCubeLutToStorage,
  listLut3Ds,
  loadLut3D,
  MAX_LUT_CACHE_ENTRIES,
  saveLut3D,
  setCachedLut3D,
  type StoredLut3D
} from "./lutStorage";

function createMockLutIndexedDB(options?: { alwaysQuota?: boolean }) {
  const storeData = new Map<string, StoredLut3D>();

  const factory = {
    open(_name: string, _version?: number) {
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => ({}),
          close: () => {},
          transaction(_storeName: string, _mode: string) {
            const tx: Record<string, unknown> = {
              error: null,
              objectStore() {
                return {
                  put(record: StoredLut3D) {
                    const putReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      if (options?.alwaysQuota) {
                        const err = new Error("Quota exceeded");
                        err.name = "QuotaExceededError";
                        putReq.error = err;
                        tx.error = err;
                        if (typeof putReq.onerror === "function") (putReq.onerror as () => void)();
                        if (typeof tx.onerror === "function") (tx.onerror as () => void)();
                      } else {
                        storeData.set(record.id, {
                          ...record,
                          data: new Float32Array(record.data)
                        });
                        if (typeof putReq.onsuccess === "function") (putReq.onsuccess as () => void)();
                        if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                      }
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

function makeStoredLut(id: string, name: string, size: Lut3DSize = 17): StoredLut3D {
  const data = new Float32Array(size * size * size * 3);
  for (let i = 0; i < data.length; i++) {
    data[i] = (i % 17) / 16;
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

describe("lutStorage IndexedDB CRUD & memory cache", () => {
  it("persists, lists, hydrates, and deletes 3D LUTs with a mock IDBFactory", async () => {
    const { factory } = createMockLutIndexedDB();
    const record = makeStoredLut("lut-kodak", "Kodak 2383", 17);

    const saved = await saveLut3D(record, { indexedDBFactory: factory });
    expect(saved.ok).toBe(true);
    expect(getCachedLut3D("lut-kodak")?.name).toBe("Kodak 2383");

    // Simulate reload by clearing memory cache
    clearLutMemoryCache();
    expect(getCachedLut3D("lut-kodak")).toBeNull();

    const loaded = await loadLut3D("lut-kodak", { indexedDBFactory: factory });
    expect(loaded).not.toBeNull();
    expect(loaded?.data.length).toBe(17 * 17 * 17 * 3);
    expect(getCachedLut3D("lut-kodak")?.contentHash).toBe(record.contentHash);

    clearLutMemoryCache();
    const list = await hydrateLutCache({ indexedDBFactory: factory });
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("lut-kodak");
    expect(getCachedLut3D("lut-kodak")).not.toBeNull();

    const deleted = await deleteLut3D("lut-kodak", { indexedDBFactory: factory });
    expect(deleted).toBe(true);
    expect(getCachedLut3D("lut-kodak")).toBeNull();
    expect(await listLut3Ds({ indexedDBFactory: factory })).toHaveLength(0);
  });

  it("deduplicates identical imported LUTs by contentHash and hydrates lazily via ensureLutHydrated", async () => {
    const { factory } = createMockLutIndexedDB();
    const record = makeStoredLut("lut-1", "Film Look", 17);

    const first = await importCubeLutToStorage(
      {
        name: record.name,
        size: record.size,
        domainMin: record.domainMin,
        domainMax: record.domainMax,
        data: record.data,
        contentHash: record.contentHash
      },
      { indexedDBFactory: factory }
    );
    expect(first.deduplicated).toBe(false);

    const second = await importCubeLutToStorage(
      {
        name: "Film Look Copy",
        size: record.size,
        domainMin: record.domainMin,
        domainMax: record.domainMax,
        data: record.data,
        contentHash: record.contentHash
      },
      { indexedDBFactory: factory }
    );
    expect(second.deduplicated).toBe(true);
    expect(second.record.id).toBe(first.record.id);

    clearLutMemoryCache();
    const hydrated = await ensureLutHydrated(first.record.id, { indexedDBFactory: factory });
    expect(hydrated?.id).toBe(first.record.id);
    expect(getCachedLut3D(first.record.id)).not.toBeNull();
  });

  it("handles QuotaExceededError and unavailable IndexedDB gracefully while keeping memory cache active", async () => {
    const { factory } = createMockLutIndexedDB({ alwaysQuota: true });
    const record = makeStoredLut("lut-big", "Big LUT", 17);

    const quotaRes = await saveLut3D(record, { indexedDBFactory: factory });
    expect(quotaRes.ok).toBe(false);
    if (!quotaRes.ok) {
      expect(quotaRes.reason).toBe("quota");
    }
    // Still available synchronously for active session
    expect(getCachedLut3D("lut-big")?.id).toBe("lut-big");

    clearLutMemoryCache();
    const unavailRes = await saveLut3D(record, { indexedDBFactory: null });
    expect(unavailRes.ok).toBe(false);
    if (!unavailRes.ok) {
      expect(unavailRes.reason).toBe("unavailable");
    }
    expect(getCachedLut3D("lut-big")?.id).toBe("lut-big");
  });
});

describe("lutStorage fault handling, onblocked, and read-error cache fallback", () => {
  function createFaultyLutIndexedDB(options: {
    blockedOnOpen?: boolean;
    throwOn?: "put" | "delete";
    failRequestOn?: "put" | "delete" | "get" | "getAll";
    syncOnAbort?: boolean;
  }) {
    let abortCalls = 0;
    let closeCalls = 0;

    const factory = {
      open(_name: string, _version?: number) {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          if (options.blockedOnOpen) {
            if (typeof req.onblocked === "function") (req.onblocked as () => void)();
            return;
          }

          const db = {
            objectStoreNames: { contains: () => true },
            createObjectStore: () => ({}),
            close: () => {
              closeCalls += 1;
            },
            transaction(_storeName: string, _mode: string) {
              const tx: Record<string, unknown> = {
                error: null,
                abort: () => {
                  abortCalls += 1;
                  if (options.syncOnAbort && typeof tx.onabort === "function") {
                    (tx.onabort as () => void)();
                  } else {
                    queueMicrotask(() => {
                      if (typeof tx.onabort === "function") (tx.onabort as () => void)();
                    });
                  }
                },
                objectStore() {
                  return {
                    put(_record: StoredLut3D) {
                      if (options.throwOn === "put") {
                        throw new Error("Sync LUT put failure");
                      }
                      const putReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        if (options.failRequestOn === "put") {
                          putReq.error = new Error("Async LUT put failure");
                          if (typeof putReq.onerror === "function") (putReq.onerror as () => void)();
                          // Also fire oncomplete to verify settled guard prevents double settlement
                          if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                          return;
                        }
                        if (typeof putReq.onsuccess === "function") (putReq.onsuccess as () => void)();
                        if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                      });
                      return putReq;
                    },
                    delete(_id: string) {
                      if (options.throwOn === "delete") {
                        throw new Error("Sync LUT delete failure");
                      }
                      const delReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        if (options.failRequestOn === "delete") {
                          delReq.error = new Error("Async LUT delete failure");
                          if (typeof delReq.onerror === "function") (delReq.onerror as () => void)();
                          if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                          return;
                        }
                        if (typeof delReq.onsuccess === "function") (delReq.onsuccess as () => void)();
                        if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                      });
                      return delReq;
                    },
                    get(_id: string) {
                      const getReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        if (options.failRequestOn === "get") {
                          getReq.error = new Error("LUT get failed");
                          if (typeof getReq.onerror === "function") (getReq.onerror as () => void)();
                          return;
                        }
                        getReq.result = undefined;
                        if (typeof getReq.onsuccess === "function") (getReq.onsuccess as () => void)();
                      });
                      return getReq;
                    },
                    getAll() {
                      const allReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        if (options.failRequestOn === "getAll") {
                          allReq.error = new Error("LUT getAll failed");
                          if (typeof allReq.onerror === "function") (allReq.onerror as () => void)();
                          return;
                        }
                        allReq.result = [];
                        if (typeof allReq.onsuccess === "function") (allReq.onsuccess as () => void)();
                      });
                      return allReq;
                    }
                  };
                }
              };
              return tx;
            }
          };
          req.result = db;
          if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
        });
        return req as unknown as IDBOpenDBRequest;
      }
    } as unknown as IDBFactory;

    return {
      factory,
      getAbortCalls: () => abortCalls,
      getCloseCalls: () => closeCalls
    };
  }

  it("aborts write transactions on synchronous throw during saveLut3D and deleteLut3D", async () => {
    const record = makeStoredLut("lut-sync-throw", "Sync Throw LUT", 17);

    const saveFaulty = createFaultyLutIndexedDB({ throwOn: "put", syncOnAbort: true });
    const saveRes = await saveLut3D(record, { indexedDBFactory: saveFaulty.factory });
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) {
      expect(saveRes.reason).toBe("error");
      expect(saveRes.message).toBe("Sync LUT put failure");
    }
    expect(saveFaulty.getAbortCalls()).toBe(1);
    expect(saveFaulty.getCloseCalls()).toBe(1);
    expect(getCachedLut3D(record.id)?.id).toBe(record.id);

    const deleteFaulty = createFaultyLutIndexedDB({ throwOn: "delete", syncOnAbort: true });
    const delRes = await deleteLut3D(record.id, { indexedDBFactory: deleteFaulty.factory });
    expect(delRes).toBe(false);
    expect(deleteFaulty.getAbortCalls()).toBe(1);
    expect(deleteFaulty.getCloseCalls()).toBe(1);
    expect(getCachedLut3D(record.id)).toBeNull();
  });

  it("handles request onerror followed by tx.oncomplete cleanly without double settlement", async () => {
    const record = makeStoredLut("lut-req-err", "Request Error LUT", 17);

    const putFaulty = createFaultyLutIndexedDB({ failRequestOn: "put" });
    const saveRes = await saveLut3D(record, { indexedDBFactory: putFaulty.factory });
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) {
      expect(saveRes.reason).toBe("error");
      expect(saveRes.message).toBe("Async LUT put failure");
    }
    expect(putFaulty.getCloseCalls()).toBe(1);

    const delFaulty = createFaultyLutIndexedDB({ failRequestOn: "delete" });
    expect(await deleteLut3D(record.id, { indexedDBFactory: delFaulty.factory })).toBe(false);
    expect(delFaulty.getCloseCalls()).toBe(1);
  });

  it("rejects cleanly on onblocked when opening the LUT database", async () => {
    const record = makeStoredLut("lut-blocked", "Blocked LUT", 17);
    const blocked = createFaultyLutIndexedDB({ blockedOnOpen: true });

    const saveRes = await saveLut3D(record, { indexedDBFactory: blocked.factory });
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) {
      expect(saveRes.reason).toBe("error");
      expect(saveRes.message).toContain("blocked");
    }
    expect(blocked.getCloseCalls()).toBe(0);

    // listLut3Ds falls back to memory cache when open is blocked
    const listed = await listLut3Ds({ indexedDBFactory: blocked.factory });
    expect(listed.map(item => item.id)).toEqual(["lut-blocked"]);

    expect(await deleteLut3D(record.id, { indexedDBFactory: blocked.factory })).toBe(false);
  });

  it("falls back to in-memory cache in listLut3Ds and loadLut3D when IndexedDB reads fail", async () => {
    const record = makeStoredLut("lut-cached", "Cached LUT", 17);
    await saveLut3D(record, { indexedDBFactory: null });

    const getAllFaulty = createFaultyLutIndexedDB({ failRequestOn: "getAll" });
    const list = await listLut3Ds({ indexedDBFactory: getAllFaulty.factory });
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("lut-cached");
    expect(getAllFaulty.getCloseCalls()).toBe(1);

    const getFaulty = createFaultyLutIndexedDB({ failRequestOn: "get" });
    const loaded = await loadLut3D("lut-cached", { indexedDBFactory: getFaulty.factory });
    expect(loaded?.id).toBe("lut-cached");
    expect(getFaulty.getCloseCalls()).toBe(1);
  });

  it("returns true from deleteLut3D when IndexedDB is unavailable and false when delete fails", async () => {
    const record = makeStoredLut("lut-del-semantics", "Delete Semantics LUT", 17);
    await saveLut3D(record, { indexedDBFactory: null });

    expect(await deleteLut3D(record.id, { indexedDBFactory: null })).toBe(true);
    expect(getCachedLut3D(record.id)).toBeNull();

    const failDelete = createFaultyLutIndexedDB({ failRequestOn: "delete" });
    expect(await deleteLut3D(record.id, { indexedDBFactory: failDelete.factory })).toBe(false);
  });

  it("evicts least-recently-used LUT entries and refreshes recency on getCachedLut3D", () => {
    for (let i = 0; i < MAX_LUT_CACHE_ENTRIES; i++) {
      setCachedLut3D(makeStoredLut(`lut-${i}`, `LUT ${i}`, 17));
    }
    expect(getLutMemoryCacheStats().count).toBe(MAX_LUT_CACHE_ENTRIES);

    // Access lut-0 to mark it most-recently-used
    expect(getCachedLut3D("lut-0")?.id).toBe("lut-0");

    // Inserting one more should evict lut-1 (now oldest), keeping lut-0
    setCachedLut3D(makeStoredLut("lut-new", "LUT New", 17));
    expect(getLutMemoryCacheStats().count).toBe(MAX_LUT_CACHE_ENTRIES);
    expect(getCachedLut3D("lut-1")).toBeNull();
    expect(getCachedLut3D("lut-0")?.id).toBe("lut-0");
    expect(getCachedLut3D("lut-new")?.id).toBe("lut-new");
  });
});

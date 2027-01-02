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
  LUT_DB_VERSION,
  LUT_METADATA_STORE_NAME,
  LUT_STORE_NAME,
  MAX_LUT_CACHE_ENTRIES,
  saveLut3D,
  setCachedLut3D,
  type Lut3DMetadata,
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
    // Listing metadata leaves the in-memory payload cache untouched until hydrated on demand
    expect(getCachedLut3D("lut-kodak")).toBeNull();
    expect(getLutMemoryCacheStats()).toEqual({ count: 0, bytes: 0 });

    const hydrated = await ensureLutHydrated("lut-kodak", { indexedDBFactory: factory });
    expect(hydrated?.id).toBe("lut-kodak");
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

interface DualStoreLutStats {
  openCalls: number;
  getAllCalls: Record<string, number>;
  getCalls: Record<string, number>;
  putCalls: Record<string, number>;
  deleteCalls: Record<string, number>;
  transactions: Array<{ stores: string[]; mode: string }>;
  fullPayloadBytesRead: number;
}

function createVersionedDualStoreLutIndexedDB(options?: {
  initialVersion?: number;
  initialStores?: Record<string, Array<[string, unknown]>>;
  failGetAllOn?: string;
}) {
  let dbVersion = options?.initialVersion ?? 0;
  const stores = new Map<string, Map<string, unknown>>();
  if (options?.initialStores) {
    for (const [name, entries] of Object.entries(options.initialStores)) {
      stores.set(name, new Map(entries));
    }
  }

  const stats: DualStoreLutStats = {
    openCalls: 0,
    getAllCalls: {},
    getCalls: {},
    putCalls: {},
    deleteCalls: {},
    transactions: [],
    fullPayloadBytesRead: 0
  };

  function resetStats() {
    stats.openCalls = 0;
    stats.getAllCalls = {};
    stats.getCalls = {};
    stats.putCalls = {};
    stats.deleteCalls = {};
    stats.transactions = [];
    stats.fullPayloadBytesRead = 0;
  }

  function cloneRecord(value: unknown): unknown {
    if (value && typeof value === "object" && "data" in value && (value as StoredLut3D).data instanceof Float32Array) {
      const rec = value as StoredLut3D;
      return { ...rec, data: new Float32Array(rec.data) };
    }
    if (value && typeof value === "object") {
      return { ...(value as Record<string, unknown>) };
    }
    return value;
  }

  function makeTransaction(storeNames: string | string[], mode: string, autoComplete: boolean) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    stats.transactions.push({ stores: names, mode });
    let pendingOps = 0;
    let completed = false;
    let aborted = false;

    const scheduleCompleteIfDone = () => {
      if (!autoComplete || completed || aborted || pendingOps > 0) return;
      completed = true;
      queueMicrotask(() => {
        if (!aborted && typeof tx.oncomplete === "function") {
          (tx.oncomplete as () => void)();
        }
      });
    };

    const tx: Record<string, unknown> = {
      error: null,
      abort() {
        aborted = true;
        queueMicrotask(() => {
          if (typeof tx.onabort === "function") (tx.onabort as () => void)();
        });
      },
      objectStore(name: string) {
        if (!stores.has(name)) {
          throw new Error(`Object store "${name}" does not exist.`);
        }
        const map = stores.get(name)!;
        return {
          put(record: { id: string }) {
            pendingOps += 1;
            stats.putCalls[name] = (stats.putCalls[name] ?? 0) + 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              map.set(record.id, cloneRecord(record));
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          },
          get(key: string) {
            pendingOps += 1;
            stats.getCalls[name] = (stats.getCalls[name] ?? 0) + 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              const raw = map.get(key);
              if (
                name === LUT_STORE_NAME &&
                raw &&
                typeof raw === "object" &&
                "data" in raw &&
                (raw as StoredLut3D).data instanceof Float32Array
              ) {
                stats.fullPayloadBytesRead += (raw as StoredLut3D).data.byteLength;
              }
              req.result = cloneRecord(raw);
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          },
          getAll() {
            pendingOps += 1;
            stats.getAllCalls[name] = (stats.getAllCalls[name] ?? 0) + 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              if (options?.failGetAllOn === name) {
                req.error = new Error(`Failed getAll on ${name}`);
                if (typeof req.onerror === "function") (req.onerror as () => void)();
                return;
              }
              const values = Array.from(map.values()).map(item => {
                if (
                  name === LUT_STORE_NAME &&
                  item &&
                  typeof item === "object" &&
                  "data" in item &&
                  (item as StoredLut3D).data instanceof Float32Array
                ) {
                  stats.fullPayloadBytesRead += (item as StoredLut3D).data.byteLength;
                }
                return cloneRecord(item);
              });
              req.result = values;
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          },
          count() {
            pendingOps += 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              req.result = map.size;
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          },
          delete(key: string) {
            pendingOps += 1;
            stats.deleteCalls[name] = (stats.deleteCalls[name] ?? 0) + 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              map.delete(key);
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          }
        };
      }
    };
    return tx;
  }

  const factory = {
    open(_name: string, requestedVersion = 1) {
      stats.openCalls += 1;
      const req: Record<string, unknown> = {};
      queueMicrotask(() => {
        const db = {
          objectStoreNames: {
            contains: (storeName: string) => stores.has(storeName)
          },
          createObjectStore(storeName: string) {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
            }
            return {};
          },
          close: () => {},
          transaction(storeNames: string | string[], mode: string) {
            return makeTransaction(storeNames, mode, true);
          }
        };
        req.result = db;

        if (requestedVersion > dbVersion) {
          const upgradeTx = makeTransaction(
            [LUT_STORE_NAME, LUT_METADATA_STORE_NAME],
            "versionchange",
            false
          );
          req.transaction = upgradeTx;
          dbVersion = requestedVersion;
          if (typeof req.onupgradeneeded === "function") {
            (req.onupgradeneeded as () => void)();
          }
          setTimeout(() => {
            req.transaction = null;
            if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
          }, 0);
        } else {
          if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
        }
      });
      return req;
    }
  } as unknown as IDBFactory;

  return {
    factory,
    stores,
    stats,
    resetStats,
    getVersion: () => dbVersion
  };
}

describe("lutStorage IndexedDB v2 lut_metadata store and lazy hydration", () => {
  it("upgrades an existing v1 database to v2, backfills lut_metadata, and preserves all LUTs", async () => {
    const lut1: StoredLut3D = {
      ...makeStoredLut("v1-lut-1", "Kodak 2383", 17),
      createdAt: 1_700_000_100_000
    };
    const lut2: StoredLut3D = {
      ...makeStoredLut("v1-lut-2", "Fuji Eterna", 17),
      createdAt: 1_700_000_200_000
    };

    const mock = createVersionedDualStoreLutIndexedDB({
      initialVersion: 1,
      initialStores: {
        [LUT_STORE_NAME]: [
          [lut1.id, lut1],
          [lut2.id, lut2]
        ]
      }
    });

    const list = await listLut3Ds({ indexedDBFactory: mock.factory });
    expect(mock.getVersion()).toBe(LUT_DB_VERSION);
    expect(mock.stores.has(LUT_METADATA_STORE_NAME)).toBe(true);
    expect(mock.stores.get(LUT_METADATA_STORE_NAME)?.size).toBe(2);
    expect(list.map(item => item.id)).toEqual(["v1-lut-2", "v1-lut-1"]);
    expect(getLutMemoryCacheStats()).toEqual({ count: 0, bytes: 0 });

    // Steady-state listing reads only lut_metadata with zero reads from luts
    mock.resetStats();
    const secondList = await listLut3Ds({ indexedDBFactory: mock.factory });
    expect(secondList.map(item => item.id)).toEqual(["v1-lut-2", "v1-lut-1"]);
    expect(mock.stats.getAllCalls[LUT_METADATA_STORE_NAME]).toBe(1);
    expect(mock.stats.getAllCalls[LUT_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullPayloadBytesRead).toBe(0);
    expect(getLutMemoryCacheStats()).toEqual({ count: 0, bytes: 0 });

    // Full LUT payload in luts store is completely intact
    const hydrated = await ensureLutHydrated("v1-lut-1", { indexedDBFactory: mock.factory });
    expect(hydrated?.id).toBe("v1-lut-1");
    expect(hydrated?.data.length).toBe(17 * 17 * 17 * 3);
    expect(getCachedLut3D("v1-lut-1")?.contentHash).toBe(lut1.contentHash);
  });

  it("lazily backfills lut_metadata on first read if v2 metadata store is empty while luts has records", async () => {
    const lut: StoredLut3D = {
      ...makeStoredLut("lazy-lut-1", "Teal Orange", 17),
      createdAt: 1_700_000_300_000
    };

    const mock = createVersionedDualStoreLutIndexedDB({
      initialVersion: LUT_DB_VERSION,
      initialStores: {
        [LUT_STORE_NAME]: [[lut.id, lut]],
        [LUT_METADATA_STORE_NAME]: []
      }
    });

    const first = await listLut3Ds({ indexedDBFactory: mock.factory });
    expect(first.map(item => item.id)).toEqual(["lazy-lut-1"]);
    expect(mock.stores.get(LUT_METADATA_STORE_NAME)?.size).toBe(1);
    expect(getLutMemoryCacheStats()).toEqual({ count: 0, bytes: 0 });

    // Subsequent call reads only lut_metadata
    mock.resetStats();
    const second = await listLut3Ds({ indexedDBFactory: mock.factory });
    expect(second.map(item => item.id)).toEqual(["lazy-lut-1"]);
    expect(mock.stats.getAllCalls[LUT_METADATA_STORE_NAME]).toBe(1);
    expect(mock.stats.getAllCalls[LUT_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullPayloadBytesRead).toBe(0);
  });

  it("updates luts and lut_metadata atomically on saveLut3D and deleteLut3D", async () => {
    const mock = createVersionedDualStoreLutIndexedDB();
    const lut = makeStoredLut("atomic-lut", "Atomic Look", 17);

    const saved = await saveLut3D(lut, { indexedDBFactory: mock.factory });
    expect(saved.ok).toBe(true);
    expect(mock.stores.get(LUT_STORE_NAME)?.has("atomic-lut")).toBe(true);
    expect(mock.stores.get(LUT_METADATA_STORE_NAME)?.has("atomic-lut")).toBe(true);
    const storedMeta = mock.stores.get(LUT_METADATA_STORE_NAME)?.get("atomic-lut") as Lut3DMetadata;
    expect(storedMeta.byteLength).toBe(lut.data.byteLength);
    expect("data" in storedMeta).toBe(false);
    expect(
      mock.stats.transactions.some(
        t =>
          t.mode === "readwrite" &&
          t.stores.includes(LUT_STORE_NAME) &&
          t.stores.includes(LUT_METADATA_STORE_NAME)
      )
    ).toBe(true);

    // Delete removes from both stores atomically in one transaction
    mock.resetStats();
    expect(await deleteLut3D("atomic-lut", { indexedDBFactory: mock.factory })).toBe(true);
    expect(mock.stores.get(LUT_STORE_NAME)?.size).toBe(0);
    expect(mock.stores.get(LUT_METADATA_STORE_NAME)?.size).toBe(0);
    expect(
      mock.stats.transactions.some(
        t =>
          t.mode === "readwrite" &&
          t.stores.includes(LUT_STORE_NAME) &&
          t.stores.includes(LUT_METADATA_STORE_NAME)
      )
    ).toBe(true);
  });

  it("lists 24 stored LUTs without reading luts or polluting lutMemoryCache, and hydrates selected LUT on demand", async () => {
    const mock = createVersionedDualStoreLutIndexedDB();
    const totalLuts = 24;
    for (let i = 0; i < totalLuts; i++) {
      const lut: StoredLut3D = {
        ...makeStoredLut(`lut-lib-${i}`, `Film Stock ${i}`, 17),
        createdAt: 1_700_000_000_000 + i * 1_000
      };
      const res = await saveLut3D(lut, { indexedDBFactory: mock.factory });
      expect(res.ok).toBe(true);
    }

    // Simulate cold startup
    clearLutMemoryCache();
    mock.resetStats();

    const listed = await listLut3Ds({ indexedDBFactory: mock.factory });
    expect(listed).toHaveLength(totalLuts);
    expect(listed[0].id).toBe(`lut-lib-${totalLuts - 1}`);
    expect(listed[totalLuts - 1].id).toBe("lut-lib-0");
    expect(mock.stats.getAllCalls[LUT_METADATA_STORE_NAME]).toBe(1);
    expect(mock.stats.getAllCalls[LUT_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullPayloadBytesRead).toBe(0);
    expect(getLutMemoryCacheStats()).toEqual({ count: 0, bytes: 0 });

    // Selecting any LUT beyond the 16-entry cache limit hydrates only that single LUT
    mock.resetStats();
    const selectedId = "lut-lib-3";
    const hydrated = await ensureLutHydrated(selectedId, { indexedDBFactory: mock.factory });
    expect(hydrated?.id).toBe(selectedId);
    expect(mock.stats.getCalls[LUT_STORE_NAME]).toBe(1);
    expect(mock.stats.getAllCalls[LUT_STORE_NAME] ?? 0).toBe(0);
    expect(getCachedLut3D(selectedId)?.id).toBe(selectedId);
    expect(getLutMemoryCacheStats().count).toBe(1);
  });

  it("deduplicates identical .cube imports by contentHash via lut_metadata even after clearLutMemoryCache()", async () => {
    const mock = createVersionedDualStoreLutIndexedDB();
    const lut = makeStoredLut("lut-dedup-seed", "Cinestill 800T", 17);
    const parsed = {
      name: lut.name,
      size: lut.size,
      domainMin: lut.domainMin,
      domainMax: lut.domainMax,
      data: lut.data,
      contentHash: lut.contentHash
    };

    const first = await importCubeLutToStorage(parsed, { indexedDBFactory: mock.factory });
    expect(first.deduplicated).toBe(false);
    expect(first.persisted).toBe(true);

    // Clear memory cache to simulate a fresh session
    clearLutMemoryCache();
    mock.resetStats();

    const second = await importCubeLutToStorage(
      { ...parsed, name: "Cinestill 800T Copy" },
      { indexedDBFactory: mock.factory }
    );
    expect(second.deduplicated).toBe(true);
    expect(second.persisted).toBe(true);
    expect(second.record.id).toBe(first.record.id);
    // Checked lut_metadata (not full luts scan) and hydrated only the single matched LUT
    expect(mock.stats.getAllCalls[LUT_METADATA_STORE_NAME]).toBe(1);
    expect(mock.stats.getAllCalls[LUT_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.getCalls[LUT_STORE_NAME]).toBe(1);
    expect(getCachedLut3D(first.record.id)?.id).toBe(first.record.id);
    expect(mock.stores.get(LUT_STORE_NAME)?.size).toBe(1);
    expect(mock.stores.get(LUT_METADATA_STORE_NAME)?.size).toBe(1);
  });

  it("falls back to getCachedLutMetadataList when lut_metadata read fails", async () => {
    const lut = makeStoredLut("lut-fallback", "Fallback Look", 17);
    await saveLut3D(lut, { indexedDBFactory: null });

    const failingMock = createVersionedDualStoreLutIndexedDB({
      initialVersion: LUT_DB_VERSION,
      initialStores: {
        [LUT_STORE_NAME]: [],
        [LUT_METADATA_STORE_NAME]: []
      },
      failGetAllOn: LUT_METADATA_STORE_NAME
    });

    const list = await listLut3Ds({ indexedDBFactory: failingMock.factory });
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("lut-fallback");
  });
});

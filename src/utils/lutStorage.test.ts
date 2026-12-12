import { afterEach, describe, expect, it } from "vitest";
import { computeLutContentHash, type Lut3DSize } from "./lut3d";
import {
  clearLutMemoryCache,
  deleteLut3D,
  ensureLutHydrated,
  getCachedLut3D,
  hydrateLutCache,
  importCubeLutToStorage,
  listLut3Ds,
  loadLut3D,
  saveLut3D,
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

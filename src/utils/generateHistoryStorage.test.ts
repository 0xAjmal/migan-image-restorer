import { describe, expect, it } from "vitest";
import { MAX_GENERATE_HISTORY, type GenerateHistoryItem } from "./generateHistory";
import {
  GENERATE_HISTORY_STORE_NAME,
  clearGenerateHistory,
  deleteGenerateHistoryItem,
  loadGenerateHistory,
  normalizePersistedGenerateHistoryItem,
  saveGenerateHistoryItem
} from "./generateHistoryStorage";

function makeItem(
  overrides: Partial<GenerateHistoryItem> & { id: string; seed: number; createdAt: number }
): GenerateHistoryItem {
  const { id, seed, createdAt, ...rest } = overrides;
  return {
    id,
    batchId: "batch-1",
    variationIndex: 0,
    variationTotal: 1,
    prompt: "a futuristic greenhouse inside a misty pine forest, photorealistic",
    seed,
    steps: 4,
    width: 512,
    height: 512,
    modelUsed: "minit2i",
    engineUsed: "wasm",
    vaeEngineUsed: "wasm",
    ditMs: 900,
    decodeMs: 250,
    elapsedMs: 1150,
    matchedTokens: 10,
    matchedWholeWords: 8,
    unmatchedWords: [],
    blob: new Blob([`png-${id}`], { type: "image/png" }),
    objectUrl: `blob:test-${id}`,
    createdAt,
    ...rest
  };
}

interface MockIdbOptions {
  quotaLimit?: number;
  openError?: Error;
}

function createMockIdbFactory(options: MockIdbOptions = {}): {
  factory: IDBFactory;
  records: Map<string, unknown>;
} {
  const records = new Map<string, unknown>();
  let storeCreated = false;

  const createRequest = <T,>(executor: () => T) => {
    const req: Record<string, unknown> = {};
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
      } catch (err) {
        req.error = err;
        if (typeof req.onerror === "function") (req.onerror as () => void)();
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const factory = {
    open: () => {
      const openReq: Record<string, unknown> = {};
      queueMicrotask(() => {
        if (options.openError) {
          openReq.error = options.openError;
          if (typeof openReq.onerror === "function") (openReq.onerror as () => void)();
          return;
        }
        const db = {
          objectStoreNames: {
            contains: (name: string) => storeCreated && name === GENERATE_HISTORY_STORE_NAME
          },
          createObjectStore: (name: string) => {
            if (name === GENERATE_HISTORY_STORE_NAME) storeCreated = true;
            return {};
          },
          close: () => undefined,
          transaction: (_storeNames: string | string[], mode: IDBTransactionMode) => {
            const tx: Record<string, unknown> = { error: null };
            let aborted = false;
            const pendingOps: Array<() => void> = [];

            const scheduleFinish = () => {
              queueMicrotask(() => {
                if (aborted) return;
                for (const op of pendingOps) {
                  try {
                    op();
                  } catch (err) {
                    tx.error = err;
                    aborted = true;
                    if (typeof tx.onerror === "function") (tx.onerror as () => void)();
                    return;
                  }
                }
                if (mode === "readwrite" && typeof tx.oncomplete === "function") {
                  (tx.oncomplete as () => void)();
                }
              });
            };

            const store = {
              getAll: () => createRequest(() => Array.from(records.values())),
              put: (val: { id: string }) => {
                const req: Record<string, unknown> = {};
                pendingOps.push(() => {
                  const isUpdate = records.has(val.id);
                  if (
                    options.quotaLimit !== undefined &&
                    !isUpdate &&
                    records.size >= options.quotaLimit
                  ) {
                    const quotaErr = new Error("Storage quota exceeded");
                    quotaErr.name = "QuotaExceededError";
                    req.error = quotaErr;
                    if (typeof req.onerror === "function") (req.onerror as () => void)();
                    throw quotaErr;
                  }
                  records.set(val.id, val);
                });
                return req as unknown as IDBRequest;
              },
              delete: (key: string) => {
                const req: Record<string, unknown> = {};
                pendingOps.push(() => {
                  records.delete(key);
                });
                return req as unknown as IDBRequest;
              },
              clear: () => {
                const req: Record<string, unknown> = {};
                pendingOps.push(() => {
                  records.clear();
                });
                return req as unknown as IDBRequest;
              }
            };

            if (mode === "readwrite") {
              scheduleFinish();
            }

            tx.objectStore = () => store;
            tx.abort = () => {
              aborted = true;
            };
            return tx as unknown as IDBTransaction;
          }
        } as unknown as IDBDatabase;

        openReq.result = db;
        if (!storeCreated && typeof openReq.onupgradeneeded === "function") {
          (openReq.onupgradeneeded as () => void)();
        }
        if (typeof openReq.onsuccess === "function") (openReq.onsuccess as () => void)();
      });
      return openReq as unknown as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;

  return { factory, records };
}

describe("generateHistoryStorage", () => {
  it("saves items without objectUrl, loads them newest-first, and supports delete & clear", async () => {
    const { factory, records } = createMockIdbFactory();

    const item1 = makeItem({ id: "a", seed: 101, createdAt: 1000 });
    const item2 = makeItem({ id: "b", seed: 102, createdAt: 2000 });
    const item3 = makeItem({ id: "c", seed: 103, createdAt: 3000 });

    expect(await saveGenerateHistoryItem(item1, { indexedDBFactory: factory })).toEqual({
      ok: true,
      evictedIds: []
    });
    expect(await saveGenerateHistoryItem(item2, { indexedDBFactory: factory })).toEqual({
      ok: true,
      evictedIds: []
    });
    expect(await saveGenerateHistoryItem(item3, { indexedDBFactory: factory })).toEqual({
      ok: true,
      evictedIds: []
    });

    // Stored records should omit ephemeral objectUrl
    const storedA = records.get("a") as Record<string, unknown>;
    expect(storedA).toBeDefined();
    expect("objectUrl" in storedA).toBe(false);

    const loaded = await loadGenerateHistory({ indexedDBFactory: factory });
    expect(loaded.ok).toBe(true);
    expect(loaded.items.map(i => i.id)).toEqual(["c", "b", "a"]);

    // Delete single item
    expect(await deleteGenerateHistoryItem("b", { indexedDBFactory: factory })).toEqual({ ok: true });
    const afterDelete = await loadGenerateHistory({ indexedDBFactory: factory });
    expect(afterDelete.items.map(i => i.id)).toEqual(["c", "a"]);

    // Clear all
    expect(await clearGenerateHistory({ indexedDBFactory: factory })).toEqual({ ok: true });
    const afterClear = await loadGenerateHistory({ indexedDBFactory: factory });
    expect(afterClear.items).toEqual([]);
  });

  it("enforces the MAX_GENERATE_HISTORY (24) cap in IndexedDB by pruning oldest items", async () => {
    const { factory, records } = createMockIdbFactory();

    for (let i = 0; i < MAX_GENERATE_HISTORY + 3; i++) {
      const res = await saveGenerateHistoryItem(
        makeItem({ id: `item-${i}`, seed: 500 + i, createdAt: 1000 + i }),
        { indexedDBFactory: factory }
      );
      expect(res.ok).toBe(true);
    }

    expect(records.size).toBe(MAX_GENERATE_HISTORY);
    const loaded = await loadGenerateHistory({ indexedDBFactory: factory });
    expect(loaded.items).toHaveLength(MAX_GENERATE_HISTORY);
    expect(loaded.items[0].id).toBe(`item-${MAX_GENERATE_HISTORY + 2}`);
    expect(loaded.items[loaded.items.length - 1].id).toBe("item-3");
  });

  it("handles QuotaExceededError gracefully by evicting oldest items or returning quota reason", async () => {
    // Allow up to 2 records; saving a 3rd should evict the oldest to succeed
    const { factory, records } = createMockIdbFactory({ quotaLimit: 2 });

    await saveGenerateHistoryItem(makeItem({ id: "old-1", seed: 1, createdAt: 100 }), {
      indexedDBFactory: factory
    });
    await saveGenerateHistoryItem(makeItem({ id: "old-2", seed: 2, createdAt: 200 }), {
      indexedDBFactory: factory
    });

    const third = await saveGenerateHistoryItem(makeItem({ id: "new-3", seed: 3, createdAt: 300 }), {
      indexedDBFactory: factory
    });
    expect(third.ok).toBe(true);
    expect(records.has("old-1")).toBe(false);
    expect(records.has("new-3")).toBe(true);

    // When even 0 items fit (quotaLimit: 0), returns ok: false with reason: "quota"
    const fullMock = createMockIdbFactory({ quotaLimit: 0 });
    const blocked = await saveGenerateHistoryItem(
      makeItem({ id: "blocked", seed: 9, createdAt: 900 }),
      { indexedDBFactory: fullMock.factory }
    );
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.reason).toBe("quota");
    }
  });

  it("handles unavailable IndexedDB gracefully without throwing", async () => {
    const loadRes = await loadGenerateHistory({ indexedDBFactory: null });
    expect(loadRes.ok).toBe(false);
    if (!loadRes.ok) {
      expect(loadRes.reason).toBe("unavailable");
      expect(loadRes.items).toEqual([]);
    }

    const saveRes = await saveGenerateHistoryItem(
      makeItem({ id: "x", seed: 1, createdAt: 100 }),
      { indexedDBFactory: null }
    );
    expect(saveRes.ok).toBe(false);
    if (!saveRes.ok) {
      expect(saveRes.reason).toBe("unavailable");
    }

    const delRes = await deleteGenerateHistoryItem("x", { indexedDBFactory: null });
    expect(delRes.ok).toBe(false);

    const clearRes = await clearGenerateHistory({ indexedDBFactory: null });
    expect(clearRes.ok).toBe(false);
  });

  it("filters out corrupt or malformed records during normalization", () => {
    expect(normalizePersistedGenerateHistoryItem(null)).toBeNull();
    expect(normalizePersistedGenerateHistoryItem({ id: "" })).toBeNull();
    expect(
      normalizePersistedGenerateHistoryItem({
        id: "ok",
        batchId: "b",
        prompt: "p",
        seed: 1,
        width: 512,
        height: 512,
        blob: "not-a-blob"
      })
    ).toBeNull();
  });
});

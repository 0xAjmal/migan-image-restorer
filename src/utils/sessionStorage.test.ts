import { afterEach, describe, expect, it, vi } from "vitest";
import { SESSION_SCHEMA_VERSION, type PersistedSession } from "../types/document";
import {
  ACTIVE_SESSION_KEY,
  blobToCanvas,
  clearAllSessions,
  clearSessionRecord,
  deleteSessionById,
  estimateSessionBytes,
  extractSessionSummary,
  formatRelativeTime,
  ImagePixelLimitError,
  listSessionSummaries,
  loadSessionById,
  migrateLegacyActiveSession,
  saveSessionRecord,
  SESSION_DB_VERSION,
  SESSION_STORE_NAME,
  SESSION_SUMMARY_STORE_NAME,
  trimSessionToBudget
} from "./sessionStorage";

function makeBlob(size: number, type = "image/png"): Blob {
  return new Blob([new Uint8Array(size)], { type });
}

function makeSession(stateSizes: number[], editStateIdx = stateSizes.length - 1): PersistedSession {
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: ACTIVE_SESSION_KEY,
    savedAt: 1_700_000_000_000,
    workspace: "restore",
    document: {
      id: "1",
      original: {
        fileName: "vintage-portrait.png",
        width: 800,
        height: 600,
        format: "image/png"
      },
      working: { width: 800, height: 600 },
      operations: stateSizes.slice(1).map((_, i) => ({
        id: `op-${i + 1}`,
        kind: "enhance" as const,
        label: `Edit ${i + 1}`,
        scale: 1
      })),
      mask: {
        commands: [
          {
            kind: "stroke",
            eraser: false,
            brush: 24,
            hardness: 90,
            opacity: 100,
            points: [
              { x: 10, y: 10 },
              { x: 40, y: 40 }
            ]
          },
          { kind: "box", rect: { x: 50, y: 50, w: 30, h: 30 } }
        ],
        commandIdx: 2
      }
    },
    editStates: stateSizes.map((size, i) => ({
      imageBlob: makeBlob(size),
      width: 800,
      height: 600,
      op:
        i === 0
          ? undefined
          : { id: `op-${i}`, kind: "enhance" as const, label: `Edit ${i}`, scale: 1 }
    })),
    editStateIdx,
    thumbnailBlob: makeBlob(512, "image/jpeg"),
    imgInfo: "PNG · 120 KB · 800×600"
  };
}

/**
 * Minimal in-memory IDBFactory mock for testing IndexedDB persistence, quota failures, and schema checks.
 */
function createMockIndexedDB(options?: { maxPutBytes?: number; alwaysQuota?: boolean }) {
  const storeData = new Map<string, unknown>();
  let putAttempts = 0;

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
                  put(record: PersistedSession) {
                    putAttempts += 1;
                    const putReq: Record<string, unknown> = {};
                    const size = estimateSessionBytes(record);
                    const overQuota =
                      options?.alwaysQuota ||
                      (typeof options?.maxPutBytes === "number" && size > options.maxPutBytes);
                    queueMicrotask(() => {
                      if (overQuota) {
                        const err = new Error("Quota exceeded");
                        err.name = "QuotaExceededError";
                        putReq.error = err;
                        tx.error = err;
                        if (typeof putReq.onerror === "function") (putReq.onerror as () => void)();
                        if (typeof tx.onerror === "function") (tx.onerror as () => void)();
                      } else {
                        storeData.set(record.id, record);
                        if (typeof putReq.onsuccess === "function") (putReq.onsuccess as () => void)();
                        if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                      }
                    });
                    return putReq;
                  },
                  get(key: string) {
                    const getReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      getReq.result = storeData.get(key);
                      if (typeof getReq.onsuccess === "function") (getReq.onsuccess as () => void)();
                    });
                    return getReq;
                  },
                  getAll() {
                    const getAllReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      getAllReq.result = Array.from(storeData.values());
                      if (typeof getAllReq.onsuccess === "function") (getAllReq.onsuccess as () => void)();
                    });
                    return getAllReq;
                  },
                  delete(key: string) {
                    const delReq: Record<string, unknown> = {};
                    queueMicrotask(() => {
                      storeData.delete(key);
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
        if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
      });
      return req;
    }
  } as unknown as IDBFactory;

  return {
    factory,
    storeData,
    getPutAttempts: () => putAttempts
  };
}

describe("sessionStorage", () => {
  it("trims oldest edit history snapshots first while preserving active working image and mask", () => {
    const session = makeSession([10_000, 10_000, 10_000, 10_000], 3);
    const { session: trimmed, trimmedHistoryCount } = trimSessionToBudget(session, 25_000);

    expect(trimmedHistoryCount).toBe(2);
    expect(trimmed.editStates.length).toBe(2);
    expect(trimmed.editStateIdx).toBe(1);
    expect(trimmed.editStates[trimmed.editStateIdx].op?.label).toBe("Edit 3");
    expect(trimmed.document.mask.commands.length).toBe(2);
    expect(trimmed.document.mask.commandIdx).toBe(2);
  });

  it("trims redo snapshots if still over budget after removing older undo history", () => {
    const session = makeSession([10_000, 10_000, 10_000, 10_000], 1);
    const { session: trimmed, trimmedHistoryCount } = trimSessionToBudget(session, 15_000);

    expect(trimmedHistoryCount).toBe(3);
    expect(trimmed.editStates.length).toBe(1);
    expect(trimmed.editStateIdx).toBe(0);
    expect(trimmed.editStates[0].op?.label).toBe("Edit 1");
  });

  it("round-trips save, load, and clear against IndexedDB", async () => {
    const { factory } = createMockIndexedDB();
    const session = makeSession([4_000, 5_000], 1);

    const saveRes = await saveSessionRecord(session, { indexedDBFactory: factory });
    expect(saveRes.ok).toBe(true);

    const loaded = await loadSessionById(session.id, factory);
    expect(loaded).not.toBeNull();
    expect(loaded?.schemaVersion).toBe(SESSION_SCHEMA_VERSION);
    expect(loaded?.document.original.fileName).toBe("vintage-portrait.png");
    expect(loaded?.editStates.length).toBe(2);
    expect(loaded?.editStateIdx).toBe(1);

    const cleared = await deleteSessionById(session.id, factory);
    expect(cleared).toBe(true);
    expect(await loadSessionById(session.id, factory)).toBeNull();
  });

  it("retries with trimmed history when IndexedDB throws QuotaExceededError", async () => {
    const { factory, getPutAttempts } = createMockIndexedDB({ maxPutBytes: 16_000 });
    const session = makeSession([8_000, 8_000, 8_000], 2);

    // Pass a large budget so initial trim does not drop states, forcing IDB QuotaExceededError retry
    const res = await saveSessionRecord(session, {
      indexedDBFactory: factory,
      budgetBytes: 100_000
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.trimmedHistoryCount).toBe(2);
    }
    expect(getPutAttempts()).toBe(2);

    const loaded = await loadSessionById(session.id, factory);
    expect(loaded?.editStates.length).toBe(1);
    expect(loaded?.editStateIdx).toBe(0);
    expect(loaded?.editStates[0].op?.label).toBe("Edit 2");
  });

  it("returns non-fatal quota error when storage is completely full", async () => {
    const { factory } = createMockIndexedDB({ alwaysQuota: true });
    const session = makeSession([8_000, 8_000], 1);

    const res = await saveSessionRecord(session, { indexedDBFactory: factory });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("quota");
      expect(res.message.toLowerCase()).toContain("quota");
    }
  });

  it("returns non-fatal unavailable result when IndexedDB is missing", async () => {
    const session = makeSession([4_000], 0);
    const res = await saveSessionRecord(session, { indexedDBFactory: null });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("unavailable");
    }
    expect(await loadSessionById(session.id, null)).toBeNull();
  });

  it("extracts accurate summary metadata and formats relative timestamps", () => {
    const session = makeSession([4_000, 4_000], 1);
    const summary = extractSessionSummary(session);
    expect(summary.fileName).toBe("vintage-portrait.png");
    expect(summary.width).toBe(800);
    expect(summary.height).toBe(600);
    expect(summary.maskActionCount).toBe(2);
    expect(summary.editCount).toBe(1);

    const now = 1_700_000_120_000; // 2 minutes later
    expect(formatRelativeTime(1_700_000_000_000, now)).toBe("2m ago");
    expect(formatRelativeTime(now - 10_000, now)).toBe("just now");
    expect(formatRelativeTime(now - 3_600_000 * 3, now)).toBe("3h ago");
  });

  it("estimates large Uint8Array patch commands directly without RangeError or JSON inflation", () => {
    const patchSize4K = 3840 * 2160; // ~8.29 MB per 4K patch
    const six4KPatches = Array.from({ length: 6 }, () => ({
      kind: "patch" as const,
      rect: { x: 0, y: 0, w: 3840, h: 2160 },
      data: new Uint8Array(patchSize4K),
      mode: "add" as const
    }));

    const session = makeSession([10_000], 0);
    session.document.mask.commands = six4KPatches;
    session.document.mask.commandIdx = six4KPatches.length;

    const estimated = estimateSessionBytes(session);
    const expectedMaskBytes = six4KPatches.length * (patchSize4K + 96);
    const expectedTotal = 10_000 + 512 + expectedMaskBytes;

    expect(estimated).toBe(expectedTotal);
  });

  it("preserves undo history snapshots when large Uint8Array patches fit within budget", () => {
    const budget50MB = 50 * 1024 * 1024;
    const patchSize1080p = 1920 * 1080; // ~2.07 MB per 1080p patch
    const patches = Array.from({ length: 4 }, () => ({
      kind: "patch" as const,
      rect: { x: 0, y: 0, w: 1920, h: 1080 },
      data: new Uint8Array(patchSize1080p),
      mode: "add" as const
    }));

    // 5 snapshots * 2 MB = 10 MB + 4 patches * ~2.07 MB = ~18.3 MB (well under 50 MB budget)
    const session = makeSession([2_000_000, 2_000_000, 2_000_000, 2_000_000, 2_000_000], 4);
    session.document.mask.commands = patches;
    session.document.mask.commandIdx = patches.length;

    const { session: trimmed, trimmedHistoryCount } = trimSessionToBudget(session, budget50MB);

    expect(trimmedHistoryCount).toBe(0);
    expect(trimmed.editStates.length).toBe(5);
    expect(trimmed.editStateIdx).toBe(4);
  });

  it("trims incrementally when large patch commands plus history exceed budget", () => {
    const patchSize = 100_000;
    const session = makeSession([50_000, 50_000, 50_000, 50_000], 2);
    session.document.mask.commands = [
      { kind: "patch", rect: { x: 0, y: 0, w: 200, h: 500 }, data: new Uint8Array(patchSize), mode: "add" },
      { kind: "lasso", points: [{ x: 0, y: 0 }, { x: 10, y: 10 }] },
      { kind: "morph", op: "grow", radius: 2 },
      { kind: "invert" },
      { kind: "selectAll" },
      { kind: "clear" }
    ];
    session.document.mask.commandIdx = session.document.mask.commands.length;

    // Mask bytes: (100_000 + 96) + (48 + 32) + 48 + 32 + 32 + 32 = 100_320
    // Thumbnail: 512. Base non-state bytes: 100_832.
    // With 2 states (100_000), total = 200_832 <= 210_000.
    // Should trim 2 oldest undo snapshots (idx 2 -> 0) and keep active + 1 redo.
    const { session: trimmed, trimmedHistoryCount } = trimSessionToBudget(session, 210_000);

    expect(trimmedHistoryCount).toBe(2);
    expect(trimmed.editStates.length).toBe(2);
    expect(trimmed.editStateIdx).toBe(0);
    expect(trimmed.editStates[trimmed.editStateIdx].op?.label).toBe("Edit 2");
    expect(estimateSessionBytes(trimmed)).toBe(200_832);
  });

  it("handles patch commands with empty or missing data and preserves 1024-byte floor", () => {
    const session = makeSession([1_000], 0);
    session.document.mask.commands = [
      {
        kind: "patch",
        rect: { x: 0, y: 0, w: 0, h: 0 },
        data: new Uint8Array(0),
        mode: "add"
      },
      {
        kind: "patch",
        rect: { x: 0, y: 0, w: 0, h: 0 },
        data: undefined as unknown as Uint8Array,
        mode: "subtract"
      }
    ];

    // 1_000 (state) + 512 (thumbnail) + 1024 (mask floor) = 2536
    expect(estimateSessionBytes(session)).toBe(2_536);
  });

  it("stores, lists sorted by savedAt, loads, and deletes multiple projects independently", async () => {
    const { factory } = createMockIndexedDB();

    const projA: PersistedSession = {
      ...makeSession([4_000], 0),
      id: "proj-a",
      savedAt: 1_700_000_100_000,
      document: {
        ...makeSession([4_000], 0).document,
        id: "proj-a",
        original: { fileName: "portrait.png", width: 800, height: 600, format: "image/png" }
      }
    };
    const projB: PersistedSession = {
      ...makeSession([6_000], 0),
      id: "proj-b",
      savedAt: 1_700_000_200_000,
      document: {
        ...makeSession([6_000], 0).document,
        id: "proj-b",
        original: { fileName: "landscape.jpg", width: 1200, height: 900, format: "image/jpeg" }
      }
    };

    await saveSessionRecord(projA, { indexedDBFactory: factory });
    await saveSessionRecord(projB, { indexedDBFactory: factory });

    const lib = await listSessionSummaries(factory);
    expect(lib.summaries.map(s => s.id)).toEqual(["proj-b", "proj-a"]);
    expect(lib.totalBytes).toBeGreaterThan(10_000);

    const loadedA = await loadSessionById("proj-a", factory);
    expect(loadedA?.document.original.fileName).toBe("portrait.png");

    await deleteSessionById("proj-b", factory);
    const afterDelete = await listSessionSummaries(factory);
    expect(afterDelete.summaries.map(s => s.id)).toEqual(["proj-a"]);
    expect(afterDelete.totalBytes).toBeLessThan(lib.totalBytes);
  });

  it("migrates legacy active-session record into a unique project ID on startup", async () => {
    const { factory, storeData } = createMockIndexedDB();
    const legacy = makeSession([5_000], 0);
    storeData.set(ACTIVE_SESSION_KEY, legacy);

    const migratedId = await migrateLegacyActiveSession(factory);
    expect(migratedId).toBeTruthy();
    expect(migratedId).not.toBe(ACTIVE_SESSION_KEY);
    expect(storeData.has(ACTIVE_SESSION_KEY)).toBe(false);

    const migrated = await loadSessionById(migratedId!, factory);
    expect(migrated?.id).toBe(migratedId);
    expect(migrated?.document.id).toBe(migratedId);
    expect(migrated?.document.original.fileName).toBe("vintage-portrait.png");

    // Subsequent startup calls are a no-op
    expect(await migrateLegacyActiveSession(factory)).toBeNull();
  });

  it("enforces combined storage budget by trimming oldest inactive project history snapshots first", async () => {
    const { factory } = createMockIndexedDB();

    const oldInactive: PersistedSession = {
      ...makeSession([10_000, 10_000, 10_000], 2),
      id: "old-inactive",
      savedAt: 1_700_000_000_000,
      document: { ...makeSession([10_000, 10_000, 10_000], 2).document, id: "old-inactive" }
    };
    await saveSessionRecord(oldInactive, { indexedDBFactory: factory, budgetBytes: 100_000 });

    const newActive: PersistedSession = {
      ...makeSession([10_000, 10_000], 1),
      id: "new-active",
      savedAt: 1_700_000_500_000,
      document: { ...makeSession([10_000, 10_000], 1).document, id: "new-active" }
    };

    // Combined raw size is ~54 KB; with 40 KB budget, oldInactive should lose its older undo states first
    const saveRes = await saveSessionRecord(newActive, {
      indexedDBFactory: factory,
      budgetBytes: 40_000
    });
    expect(saveRes.ok).toBe(true);
    if (saveRes.ok) {
      expect(saveRes.trimmedInactiveHistoryCount).toBeGreaterThan(0);
      expect(saveRes.trimmedHistoryCount).toBe(0);
    }

    const reloadedOld = await loadSessionById("old-inactive", factory);
    const reloadedNew = await loadSessionById("new-active", factory);
    expect(reloadedOld?.editStates.length).toBe(1);
    expect(reloadedOld?.editStates[0].op?.label).toBe("Edit 2");
    expect(reloadedNew?.editStates.length).toBe(2);
  });
});

function measureFullBlobBytes(record: unknown): number {
  if (!record || typeof record !== "object") return 0;
  const session = record as Partial<PersistedSession>;
  let bytes = 0;
  if (Array.isArray(session.editStates)) {
    for (const state of session.editStates) {
      bytes += state?.imageBlob?.size ?? 0;
    }
  }
  if (session.document?.mask?.checkpointBlob) {
    bytes += session.document.mask.checkpointBlob.size;
  }
  if (session.result?.blob) {
    bytes += session.result.blob.size;
  }
  return bytes;
}

/**
 * Spec-like multi-store, version-aware IndexedDB mock with per-store operation and byte telemetry.
 */
function createVersionedMultiStoreIndexedDB(options?: {
  initialVersion?: number;
  initialStores?: Record<string, Array<[string, unknown]>>;
  maxSessionPutBytes?: number;
  alwaysQuota?: boolean;
}) {
  let dbVersion = options?.initialVersion ?? 0;
  const stores = new Map<string, Map<string, unknown>>();
  if (options?.initialStores) {
    for (const [name, entries] of Object.entries(options.initialStores)) {
      stores.set(name, new Map(entries));
    }
  }

  const stats = {
    openCalls: 0,
    getAllCalls: {} as Record<string, number>,
    getCalls: {} as Record<string, string[]>,
    putCalls: {} as Record<string, number>,
    deleteCalls: {} as Record<string, number>,
    clearCalls: {} as Record<string, number>,
    countCalls: {} as Record<string, number>,
    fullBlobBytesRead: 0,
    transactions: [] as Array<{ stores: string[]; mode: string }>
  };

  const resetStats = () => {
    stats.openCalls = 0;
    stats.getAllCalls = {};
    stats.getCalls = {};
    stats.putCalls = {};
    stats.deleteCalls = {};
    stats.clearCalls = {};
    stats.countCalls = {};
    stats.fullBlobBytesRead = 0;
    stats.transactions = [];
  };

  function makeTransaction(storeNames: string | string[], mode: string, recordTx = true) {
    const allowed = Array.isArray(storeNames) ? storeNames : [storeNames];
    if (recordTx) {
      stats.transactions.push({ stores: [...allowed], mode });
    }

    // Snapshot for atomic rollback on error/abort
    const snapshots = new Map<string, Map<string, unknown>>();
    if (mode === "readwrite" || mode === "versionchange") {
      for (const name of allowed) {
        const existing = stores.get(name);
        if (existing) snapshots.set(name, new Map(existing));
      }
    }

    let aborted = false;
    let pendingOps = 0;
    let completionScheduled = false;

    const tx: Record<string, unknown> = {
      error: null,
      abort() {
        if (aborted) return;
        aborted = true;
        for (const [name, snap] of snapshots) {
          stores.set(name, new Map(snap));
        }
        queueMicrotask(() => {
          if (typeof tx.onabort === "function") (tx.onabort as () => void)();
        });
      },
      objectStore(name: string) {
        if (!allowed.includes(name) || !stores.has(name)) {
          throw new Error(`Object store "${name}" not found in transaction.`);
        }
        const map = stores.get(name)!;

        const scheduleCompleteIfDone = () => {
          if (aborted || pendingOps > 0 || completionScheduled) return;
          completionScheduled = true;
          queueMicrotask(() => {
            if (!aborted && pendingOps === 0 && typeof tx.oncomplete === "function") {
              (tx.oncomplete as () => void)();
            }
            completionScheduled = false;
          });
        };

        return {
          put(record: { id: string }) {
            pendingOps += 1;
            stats.putCalls[name] = (stats.putCalls[name] ?? 0) + 1;
            const req: Record<string, unknown> = {};
            const isSessionStore = name === SESSION_STORE_NAME;
            const size = isSessionStore ? estimateSessionBytes(record as unknown as PersistedSession) : 0;
            const overQuota =
              isSessionStore &&
              (options?.alwaysQuota ||
                (typeof options?.maxSessionPutBytes === "number" && size > options.maxSessionPutBytes));

            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              if (overQuota) {
                aborted = true;
                for (const [snapName, snap] of snapshots) {
                  stores.set(snapName, new Map(snap));
                }
                const err = new Error("Quota exceeded");
                err.name = "QuotaExceededError";
                req.error = err;
                tx.error = err;
                if (typeof req.onerror === "function") (req.onerror as () => void)();
                if (typeof tx.onerror === "function") (tx.onerror as () => void)();
                return;
              }
              map.set(record.id, record);
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          },
          get(key: string) {
            pendingOps += 1;
            stats.getCalls[name] = [...(stats.getCalls[name] ?? []), key];
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              const value = map.get(key);
              if (name === SESSION_STORE_NAME && value) {
                stats.fullBlobBytesRead += measureFullBlobBytes(value);
              }
              req.result = value;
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
              const values = Array.from(map.values());
              if (name === SESSION_STORE_NAME) {
                for (const v of values) {
                  stats.fullBlobBytesRead += measureFullBlobBytes(v);
                }
              }
              req.result = values;
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
              scheduleCompleteIfDone();
            });
            return req;
          },
          count() {
            pendingOps += 1;
            stats.countCalls[name] = (stats.countCalls[name] ?? 0) + 1;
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
          getAllKeys() {
            pendingOps += 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              req.result = Array.from(map.keys());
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
          },
          clear() {
            pendingOps += 1;
            stats.clearCalls[name] = (stats.clearCalls[name] ?? 0) + 1;
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              pendingOps -= 1;
              if (aborted) return;
              map.clear();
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
            [SESSION_STORE_NAME, SESSION_SUMMARY_STORE_NAME],
            "versionchange",
            false
          );
          req.transaction = upgradeTx;
          dbVersion = requestedVersion;
          if (typeof req.onupgradeneeded === "function") {
            (req.onupgradeneeded as () => void)();
          }
          // Wait for any async upgrade requests (like backfill getAll/put) to flush before onsuccess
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

describe("sessionStorage dual-store summaries", () => {
  it("upgrades an existing v1 database to v2 and backfills session_summaries without data loss", async () => {
    const proj1: PersistedSession = {
      ...makeSession([12_000, 14_000], 1),
      id: "v1-proj-1",
      savedAt: 1_700_000_100_000,
      document: {
        ...makeSession([12_000, 14_000], 1).document,
        id: "v1-proj-1",
        original: { fileName: "old-photo-1.png", width: 800, height: 600, format: "image/png" }
      }
    };
    const proj2: PersistedSession = {
      ...makeSession([20_000], 0),
      id: "v1-proj-2",
      savedAt: 1_700_000_200_000,
      document: {
        ...makeSession([20_000], 0).document,
        id: "v1-proj-2",
        original: { fileName: "old-photo-2.png", width: 800, height: 600, format: "image/png" }
      }
    };

    const mock = createVersionedMultiStoreIndexedDB({
      initialVersion: 1,
      initialStores: {
        [SESSION_STORE_NAME]: [
          [proj1.id, proj1],
          [proj2.id, proj2]
        ]
      }
    });

    const snapshot = await listSessionSummaries(mock.factory);
    expect(mock.getVersion()).toBe(SESSION_DB_VERSION);
    expect(mock.stores.has(SESSION_SUMMARY_STORE_NAME)).toBe(true);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.size).toBe(2);
    expect(snapshot.summaries.map(s => s.id)).toEqual(["v1-proj-2", "v1-proj-1"]);
    expect(snapshot.totalBytes).toBe(estimateSessionBytes(proj1) + estimateSessionBytes(proj2));

    // Subsequent reads use only session_summaries with 0 full-blob reads
    mock.resetStats();
    const secondSnapshot = await listSessionSummaries(mock.factory);
    expect(secondSnapshot.summaries.map(s => s.id)).toEqual(["v1-proj-2", "v1-proj-1"]);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);

    // Full project data in sessions store is completely intact
    const loaded1 = await loadSessionById("v1-proj-1", mock.factory);
    expect(loaded1?.editStates.length).toBe(2);
    expect(loaded1?.document.original.fileName).toBe("old-photo-1.png");
  });

  it("lazily backfills session_summaries on first read if v2 store is empty while sessions has records", async () => {
    const proj: PersistedSession = {
      ...makeSession([15_000, 15_000], 1),
      id: "lazy-proj",
      savedAt: 1_700_000_300_000,
      document: { ...makeSession([15_000, 15_000], 1).document, id: "lazy-proj" }
    };

    const mock = createVersionedMultiStoreIndexedDB({
      initialVersion: SESSION_DB_VERSION,
      initialStores: {
        [SESSION_STORE_NAME]: [[proj.id, proj]],
        [SESSION_SUMMARY_STORE_NAME]: []
      }
    });

    const first = await listSessionSummaries(mock.factory);
    expect(first.summaries.map(s => s.id)).toEqual(["lazy-proj"]);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.size).toBe(1);

    mock.resetStats();
    const second = await listSessionSummaries(mock.factory);
    expect(second.summaries.map(s => s.id)).toEqual(["lazy-proj"]);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);
  });

  it("updates sessions and session_summaries atomically on save, delete, migrate, and clearAll", async () => {
    const mock = createVersionedMultiStoreIndexedDB();

    const proj: PersistedSession = {
      ...makeSession([8_000, 9_000], 1),
      id: "atomic-proj",
      savedAt: 1_700_000_100_000,
      document: { ...makeSession([8_000, 9_000], 1).document, id: "atomic-proj" }
    };

    const saveRes = await saveSessionRecord(proj, { indexedDBFactory: mock.factory });
    expect(saveRes.ok).toBe(true);
    expect(mock.stores.get(SESSION_STORE_NAME)?.has("atomic-proj")).toBe(true);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.has("atomic-proj")).toBe(true);
    expect(
      mock.stats.transactions.some(
        t =>
          t.mode === "readwrite" &&
          t.stores.includes(SESSION_STORE_NAME) &&
          t.stores.includes(SESSION_SUMMARY_STORE_NAME)
      )
    ).toBe(true);

    // Delete removes from both stores atomically
    mock.resetStats();
    expect(await deleteSessionById("atomic-proj", mock.factory)).toBe(true);
    expect(mock.stores.get(SESSION_STORE_NAME)?.size).toBe(0);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.size).toBe(0);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);

    // Migrate legacy active-session updates both stores atomically
    const legacy = makeSession([7_000], 0);
    await saveSessionRecord(legacy, { indexedDBFactory: mock.factory });
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.has(ACTIVE_SESSION_KEY)).toBe(true);

    const migratedId = await migrateLegacyActiveSession(mock.factory);
    expect(migratedId).toBeTruthy();
    expect(mock.stores.get(SESSION_STORE_NAME)?.has(ACTIVE_SESSION_KEY)).toBe(false);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.has(ACTIVE_SESSION_KEY)).toBe(false);
    expect(mock.stores.get(SESSION_STORE_NAME)?.has(migratedId!)).toBe(true);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.has(migratedId!)).toBe(true);

    // clearAllSessions empties both stores in one DB open with 0 reads and 0 getAll calls
    mock.resetStats();
    expect(await clearAllSessions(mock.factory)).toBe(true);
    expect(mock.stores.get(SESSION_STORE_NAME)?.size).toBe(0);
    expect(mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.size).toBe(0);
    expect(mock.stats.openCalls).toBe(1);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.getAllCalls[SESSION_SUMMARY_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);
    expect(mock.stats.clearCalls[SESSION_STORE_NAME]).toBe(1);
    expect(mock.stats.clearCalls[SESSION_SUMMARY_STORE_NAME]).toBe(1);
  });

  it("lazily loads only trimmable oldest inactive projects on budget overflow", async () => {
    const mock = createVersionedMultiStoreIndexedDB();

    // Oldest inactive has only 1 edit state (not trimmable -> should NOT be loaded via sessions.get)
    const singleStateOldest: PersistedSession = {
      ...makeSession([10_000], 0),
      id: "inactive-single",
      savedAt: 1_700_000_000_000,
      document: { ...makeSession([10_000], 0).document, id: "inactive-single" }
    };
    // Second oldest has 3 edit states (trimmable -> SHOULD be loaded and trimmed)
    const trimmableInactive: PersistedSession = {
      ...makeSession([10_000, 10_000, 10_000], 2),
      id: "inactive-trimmable",
      savedAt: 1_700_000_100_000,
      document: { ...makeSession([10_000, 10_000, 10_000], 2).document, id: "inactive-trimmable" }
    };
    // Newer inactive with 3 edit states (should NOT be loaded if trimming the older one suffices)
    const newerInactive: PersistedSession = {
      ...makeSession([10_000, 10_000, 10_000], 2),
      id: "inactive-newer",
      savedAt: 1_700_000_200_000,
      document: { ...makeSession([10_000, 10_000, 10_000], 2).document, id: "inactive-newer" }
    };

    await saveSessionRecord(singleStateOldest, { indexedDBFactory: mock.factory, budgetBytes: 200_000 });
    await saveSessionRecord(trimmableInactive, { indexedDBFactory: mock.factory, budgetBytes: 200_000 });
    await saveSessionRecord(newerInactive, { indexedDBFactory: mock.factory, budgetBytes: 200_000 });

    mock.resetStats();

    const active: PersistedSession = {
      ...makeSession([10_000, 10_000], 1),
      id: "active-proj",
      savedAt: 1_700_000_500_000,
      document: { ...makeSession([10_000, 10_000], 1).document, id: "active-proj" }
    };

    // Total raw is ~96 KB. Budget 80 KB requires trimming ~16 KB -> 2 states (20 KB) from inactive-trimmable only.
    const res = await saveSessionRecord(active, {
      indexedDBFactory: mock.factory,
      budgetBytes: 80_000
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.trimmedInactiveHistoryCount).toBe(2);
      expect(res.trimmedHistoryCount).toBe(0);
      expect(res.estimatedBytes).toBe(estimateSessionBytes(active));
      const lib = await listSessionSummaries(mock.factory);
      expect(res.totalBytes).toBe(lib.totalBytes);
    }

    // Never scanned sessions with getAll, and ONLY loaded inactive-trimmable via get()
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.getCalls[SESSION_STORE_NAME]).toEqual(["inactive-trimmable"]);

    // Verify summary for trimmed inactive project was updated atomically too
    const trimmedSummary = mock.stores.get(SESSION_SUMMARY_STORE_NAME)?.get("inactive-trimmable") as {
      editStateCount: number;
      estimatedBytes: number;
    };
    expect(trimmedSummary.editStateCount).toBe(1);
  });

  it("reads 0 B of full-resolution blobs across autosave, startup/drawer list, delete, and clear with 8 projects", async () => {
    const mock = createVersionedMultiStoreIndexedDB();
    const stateSize = 1_660_000; // ~4.75 MiB per 3-state project (~38 MiB across 8 projects)

    const projects: PersistedSession[] = Array.from({ length: 8 }, (_, idx) => {
      const base = makeSession([stateSize, stateSize, stateSize], 2);
      return {
        ...base,
        id: `proj-${idx + 1}`,
        savedAt: 1_700_000_000_000 + idx * 10_000,
        thumbnailBlob: makeBlob(4_096, "image/jpeg"),
        document: {
          ...base.document,
          id: `proj-${idx + 1}`,
          original: { ...base.document.original, fileName: `project-${idx + 1}.png` }
        }
      };
    });

    for (const p of projects) {
      const r = await saveSessionRecord(p, { indexedDBFactory: mock.factory });
      expect(r.ok).toBe(true);
    }

    // 1. Autosave (saveSessionRecord + listSessionSummaries) within 50 MiB budget
    mock.resetStats();
    const updated = { ...projects[7], savedAt: 1_700_001_000_000 };
    const autosaveRes = await saveSessionRecord(updated, { indexedDBFactory: mock.factory });
    expect(autosaveRes.ok).toBe(true);
    const afterSaveLib = await listSessionSummaries(mock.factory);
    expect(afterSaveLib.summaries.length).toBe(8);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.getCalls[SESSION_STORE_NAME] ?? []).toEqual([]);
    expect(mock.stats.fullBlobBytesRead).toBe(0);

    // 2. Startup / ProjectsDrawer open (listSessionSummaries)
    mock.resetStats();
    const drawerLib = await listSessionSummaries(mock.factory);
    expect(drawerLib.summaries.length).toBe(8);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);

    // 3. Delete one project + refresh library
    mock.resetStats();
    expect(await deleteSessionById("proj-1", mock.factory)).toBe(true);
    const afterDeleteLib = await listSessionSummaries(mock.factory);
    expect(afterDeleteLib.summaries.length).toBe(7);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);

    // 4. Clear all sessions
    mock.resetStats();
    expect(await clearAllSessions(mock.factory)).toBe(true);
    expect(mock.stats.openCalls).toBe(1);
    expect(mock.stats.getAllCalls[SESSION_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.getAllCalls[SESSION_SUMMARY_STORE_NAME] ?? 0).toBe(0);
    expect(mock.stats.fullBlobBytesRead).toBe(0);
  });

  it("keeps both stores in sync when retrying after QuotaExceededError", async () => {
    const mock = createVersionedMultiStoreIndexedDB({ maxSessionPutBytes: 16_000 });
    const session: PersistedSession = {
      ...makeSession([8_000, 8_000, 8_000], 2),
      id: "quota-proj",
      document: { ...makeSession([8_000, 8_000, 8_000], 2).document, id: "quota-proj" }
    };

    const res = await saveSessionRecord(session, {
      indexedDBFactory: mock.factory,
      budgetBytes: 100_000
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.trimmedHistoryCount).toBe(2);
    }

    const loaded = await loadSessionById("quota-proj", mock.factory);
    const lib = await listSessionSummaries(mock.factory);
    expect(loaded?.editStates.length).toBe(1);
    expect(lib.summaries.length).toBe(1);
    expect(lib.summaries[0].estimatedBytes).toBe(estimateSessionBytes(loaded!));
  });

  it("persists and restores document.original.metadata and counts its byte budget", async () => {
    const mock = createMockIndexedDB();
    const baseSession = makeSession([4_000], 0);
    const bytesWithoutMeta = estimateSessionBytes(baseSession);

    const iccBytes = new Uint8Array(2048);
    iccBytes.fill(0x42);
    const sessionWithMeta: PersistedSession = {
      ...baseSession,
      id: "meta-session-1",
      document: {
        ...baseSession.document,
        id: "meta-session-1",
        original: {
          ...baseSession.document.original,
          metadata: {
            sourceFormat: "image/jpeg",
            icc: iccBytes,
            summary: {
              camera: "Fujifilm X-T5",
              dateTaken: "2024-08-14 17:42:10",
              colorProfile: "Display P3 (ICC)",
              hasGps: true,
              hasExif: true,
              hasIptc: false,
              hasIcc: true,
              hasXmp: false
            },
            totalBytes: iccBytes.byteLength
          }
        }
      }
    };

    expect(estimateSessionBytes(sessionWithMeta)).toBe(bytesWithoutMeta + 2048);

    const saveRes = await saveSessionRecord(sessionWithMeta, {
      indexedDBFactory: mock.factory,
      budgetBytes: 100_000
    });
    expect(saveRes.ok).toBe(true);

    const loaded = await loadSessionById("meta-session-1", mock.factory);
    expect(loaded?.document.original.metadata?.summary.camera).toBe("Fujifilm X-T5");
    expect(loaded?.document.original.metadata?.summary.hasGps).toBe(true);
    expect(loaded?.document.original.metadata?.icc?.byteLength).toBe(2048);
  });
});

describe("sessionStorage write transaction error handling", () => {
  function createFaultyDualStoreFactory(options: {
    initialSessions?: Array<[string, PersistedSession]>;
    initialSummaries?: Array<[string, unknown]>;
    throwOn?: {
      storeName: string;
      op: "put" | "delete" | "clear";
      error?: Error;
    };
    failRequestOn?: {
      storeName: string;
      op: "put" | "delete" | "clear";
      error?: Error;
    };
    omitAbort?: boolean;
    syncOnAbort?: boolean;
  }) {
    const stores = new Map<string, Map<string, unknown>>([
      [SESSION_STORE_NAME, new Map(options.initialSessions ?? [])],
      [SESSION_SUMMARY_STORE_NAME, new Map(options.initialSummaries ?? [])]
    ]);
    let abortCalls = 0;
    let onAbortInvocations = 0;
    let closeCalls = 0;

    const factory = {
      open(_name: string, _version?: number) {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: {
              contains: (storeName: string) => stores.has(storeName)
            },
            createObjectStore: () => ({}),
            close: () => {
              closeCalls += 1;
            },
            transaction(storeNames: string | string[], mode: string) {
              const allowed = Array.isArray(storeNames) ? storeNames : [storeNames];
              const snapshots = new Map<string, Map<string, unknown>>();
              if (mode === "readwrite") {
                for (const name of allowed) {
                  const existing = stores.get(name);
                  if (existing) snapshots.set(name, new Map(existing));
                }
              }

              let aborted = false;
              let pendingOps = 0;

              const tx: Record<string, unknown> = {
                error: null,
                objectStore(name: string) {
                  const map = stores.get(name)!;
                  const scheduleComplete = () => {
                    queueMicrotask(() => {
                      if (!aborted && pendingOps === 0 && typeof tx.oncomplete === "function") {
                        (tx.oncomplete as () => void)();
                      }
                    });
                  };

                  return {
                    get(key: string) {
                      const getReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        getReq.result = map.get(key);
                        if (typeof getReq.onsuccess === "function") (getReq.onsuccess as () => void)();
                      });
                      return getReq;
                    },
                    put(record: { id: string }) {
                      if (options.throwOn?.storeName === name && options.throwOn.op === "put") {
                        throw options.throwOn.error ?? new Error("Sync put failure");
                      }
                      pendingOps += 1;
                      const putReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        pendingOps -= 1;
                        if (aborted) return;
                        if (options.failRequestOn?.storeName === name && options.failRequestOn.op === "put") {
                          const err = options.failRequestOn.error ?? new Error("Async put request failure");
                          putReq.error = err;
                          if (typeof putReq.onerror === "function") (putReq.onerror as () => void)();
                          // Also fire oncomplete afterwards to ensure settled guard prevents double settlement
                          if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                          return;
                        }
                        map.set(record.id, record);
                        if (typeof putReq.onsuccess === "function") (putReq.onsuccess as () => void)();
                        scheduleComplete();
                      });
                      return putReq;
                    },
                    delete(key: string) {
                      if (options.throwOn?.storeName === name && options.throwOn.op === "delete") {
                        throw options.throwOn.error ?? new Error("Sync delete failure");
                      }
                      pendingOps += 1;
                      const delReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        pendingOps -= 1;
                        if (aborted) return;
                        if (options.failRequestOn?.storeName === name && options.failRequestOn.op === "delete") {
                          const err = options.failRequestOn.error ?? new Error("Async delete request failure");
                          delReq.error = err;
                          if (typeof delReq.onerror === "function") (delReq.onerror as () => void)();
                          if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                          return;
                        }
                        map.delete(key);
                        if (typeof delReq.onsuccess === "function") (delReq.onsuccess as () => void)();
                        scheduleComplete();
                      });
                      return delReq;
                    },
                    clear() {
                      if (options.throwOn?.storeName === name && options.throwOn.op === "clear") {
                        throw options.throwOn.error ?? new Error("Sync clear failure");
                      }
                      pendingOps += 1;
                      const clearReq: Record<string, unknown> = {};
                      queueMicrotask(() => {
                        pendingOps -= 1;
                        if (aborted) return;
                        if (options.failRequestOn?.storeName === name && options.failRequestOn.op === "clear") {
                          const err = options.failRequestOn.error ?? new Error("Async clear request failure");
                          clearReq.error = err;
                          if (typeof clearReq.onerror === "function") (clearReq.onerror as () => void)();
                          if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
                          return;
                        }
                        map.clear();
                        if (typeof clearReq.onsuccess === "function") (clearReq.onsuccess as () => void)();
                        scheduleComplete();
                      });
                      return clearReq;
                    }
                  };
                }
              };

              if (!options.omitAbort) {
                tx.abort = () => {
                  abortCalls += 1;
                  if (aborted) return;
                  aborted = true;
                  for (const [snapName, snap] of snapshots) {
                    stores.set(snapName, new Map(snap));
                  }
                  const fireAbort = () => {
                    onAbortInvocations += 1;
                    if (typeof tx.onabort === "function") (tx.onabort as () => void)();
                  };
                  if (options.syncOnAbort) {
                    fireAbort();
                  } else {
                    queueMicrotask(fireAbort);
                  }
                };
              }

              return tx;
            }
          };
          req.result = db;
          if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
        });
        return req;
      }
    } as unknown as IDBFactory;

    return {
      factory,
      stores,
      getAbortCalls: () => abortCalls,
      getOnAbortInvocations: () => onAbortInvocations,
      getCloseCalls: () => closeCalls
    };
  }

  it("aborts and rolls back deleteSessionById on synchronous mid-transaction error", async () => {
    const proj: PersistedSession = {
      ...makeSession([4_000], 0),
      id: "del-proj",
      document: { ...makeSession([4_000], 0).document, id: "del-proj" }
    };
    const faulty = createFaultyDualStoreFactory({
      initialSessions: [[proj.id, proj]],
      initialSummaries: [[proj.id, { ...extractSessionSummary(proj), editStateCount: 1 }]],
      throwOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "delete" },
      syncOnAbort: true
    });

    const result = await deleteSessionById(proj.id, faulty.factory);
    expect(result).toBe(false);
    expect(faulty.getAbortCalls()).toBe(1);
    expect(faulty.getOnAbortInvocations()).toBe(1);
    expect(faulty.getCloseCalls()).toBe(1);
    // Partial delete in sessions store was rolled back by tx.abort()
    expect(faulty.stores.get(SESSION_STORE_NAME)?.has(proj.id)).toBe(true);
    expect(faulty.stores.get(SESSION_SUMMARY_STORE_NAME)?.has(proj.id)).toBe(true);
  });

  it("aborts and rolls back clearAllSessions on synchronous mid-transaction error", async () => {
    const proj: PersistedSession = {
      ...makeSession([4_000], 0),
      id: "clear-proj",
      document: { ...makeSession([4_000], 0).document, id: "clear-proj" }
    };
    const faulty = createFaultyDualStoreFactory({
      initialSessions: [[proj.id, proj]],
      initialSummaries: [[proj.id, { ...extractSessionSummary(proj), editStateCount: 1 }]],
      throwOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "clear" }
    });

    const result = await clearAllSessions(faulty.factory);
    expect(result).toBe(false);
    expect(faulty.getAbortCalls()).toBe(1);
    expect(faulty.getCloseCalls()).toBe(1);
    expect(faulty.stores.get(SESSION_STORE_NAME)?.has(proj.id)).toBe(true);
    expect(faulty.stores.get(SESSION_SUMMARY_STORE_NAME)?.has(proj.id)).toBe(true);
  });

  it("aborts and rolls back migrateLegacyActiveSession on synchronous mid-transaction error", async () => {
    const legacy = makeSession([5_000], 0);
    const faulty = createFaultyDualStoreFactory({
      initialSessions: [[ACTIVE_SESSION_KEY, legacy]],
      initialSummaries: [[ACTIVE_SESSION_KEY, { ...extractSessionSummary(legacy), editStateCount: 1 }]],
      throwOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "put" }
    });

    const migratedId = await migrateLegacyActiveSession(faulty.factory);
    expect(migratedId).toBeNull();
    expect(faulty.getAbortCalls()).toBe(1);
    expect(faulty.getCloseCalls()).toBe(1);
    // Legacy record must remain intact after rollback
    expect(faulty.stores.get(SESSION_STORE_NAME)?.has(ACTIVE_SESSION_KEY)).toBe(true);
    expect(faulty.stores.get(SESSION_STORE_NAME)?.size).toBe(1);
  });

  it("handles request-level onerror cleanly without double settlement in delete, clear, and migration", async () => {
    const legacy = makeSession([4_000], 0);

    const delFaulty = createFaultyDualStoreFactory({
      initialSessions: [[ACTIVE_SESSION_KEY, legacy]],
      initialSummaries: [[ACTIVE_SESSION_KEY, { ...extractSessionSummary(legacy), editStateCount: 1 }]],
      failRequestOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "delete" }
    });
    expect(await deleteSessionById(ACTIVE_SESSION_KEY, delFaulty.factory)).toBe(false);

    const clearFaulty = createFaultyDualStoreFactory({
      initialSessions: [[ACTIVE_SESSION_KEY, legacy]],
      initialSummaries: [[ACTIVE_SESSION_KEY, { ...extractSessionSummary(legacy), editStateCount: 1 }]],
      failRequestOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "clear" }
    });
    expect(await clearAllSessions(clearFaulty.factory)).toBe(false);

    const migrateFaulty = createFaultyDualStoreFactory({
      initialSessions: [[ACTIVE_SESSION_KEY, legacy]],
      initialSummaries: [[ACTIVE_SESSION_KEY, { ...extractSessionSummary(legacy), editStateCount: 1 }]],
      failRequestOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "delete" }
    });
    expect(await migrateLegacyActiveSession(migrateFaulty.factory)).toBeNull();
  });

  it("settles cleanly on synchronous error when minimal IDB mock omits tx.abort()", async () => {
    const proj: PersistedSession = {
      ...makeSession([4_000], 0),
      id: "no-abort-proj",
      document: { ...makeSession([4_000], 0).document, id: "no-abort-proj" }
    };
    const faulty = createFaultyDualStoreFactory({
      initialSessions: [[proj.id, proj]],
      initialSummaries: [[proj.id, { ...extractSessionSummary(proj), editStateCount: 1 }]],
      throwOn: { storeName: SESSION_SUMMARY_STORE_NAME, op: "delete" },
      omitAbort: true
    });

    expect(await deleteSessionById(proj.id, faulty.factory)).toBe(false);
    expect(faulty.getAbortCalls()).toBe(0);
    expect(faulty.getCloseCalls()).toBe(1);
  });
});

describe("blobToCanvas pixel limit guard", () => {
  const originalCreateImageBitmap = globalThis.createImageBitmap;
  const originalDocument = globalThis.document;
  const originalImage = globalThis.Image;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  afterEach(() => {
    Object.defineProperty(globalThis, "createImageBitmap", {
      value: originalCreateImageBitmap,
      configurable: true,
      writable: true
    });
    Object.defineProperty(globalThis, "document", {
      value: originalDocument,
      configurable: true,
      writable: true
    });
    Object.defineProperty(globalThis, "Image", {
      value: originalImage,
      configurable: true,
      writable: true
    });
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  it("rejects oversized ImageBitmap before allocating a canvas and closes the bitmap", async () => {
    const closeSpy = vi.fn<() => void>();
    const createElementSpy = vi.fn<(tagName: string) => HTMLCanvasElement>();
    const imageCtorSpy = vi.fn<() => void>();

    Object.defineProperty(globalThis, "createImageBitmap", {
      value: vi.fn<(blob: Blob) => Promise<ImageBitmap>>(async () => ({
        width: 8001,
        height: 8000,
        close: closeSpy
      }) as unknown as ImageBitmap),
      configurable: true,
      writable: true
    });
    Object.defineProperty(globalThis, "document", {
      value: { createElement: createElementSpy } as unknown as Document,
      configurable: true,
      writable: true
    });
    Object.defineProperty(globalThis, "Image", {
      value: class {
        constructor() {
          imageCtorSpy();
        }
      },
      configurable: true,
      writable: true
    });

    await expect(blobToCanvas(makeBlob(64), 64_000_000)).rejects.toThrow(ImagePixelLimitError);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(createElementSpy).not.toHaveBeenCalled();
    expect(imageCtorSpy).not.toHaveBeenCalled();
  });

  it("rejects oversized HTMLImageElement in the fallback path before allocating a canvas", async () => {
    const createElementSpy = vi.fn<(tagName: string) => HTMLCanvasElement>();
    const revokeSpy = vi.fn<(url: string) => void>();

    Object.defineProperty(globalThis, "createImageBitmap", {
      value: undefined,
      configurable: true,
      writable: true
    });
    Object.defineProperty(globalThis, "document", {
      value: { createElement: createElementSpy } as unknown as Document,
      configurable: true,
      writable: true
    });
    URL.createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(() => "blob:mock-oversized");
    URL.revokeObjectURL = revokeSpy;
    Object.defineProperty(globalThis, "Image", {
      value: class MockImage {
        naturalWidth = 8001;
        naturalHeight = 8000;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => {
            this.onload?.();
          });
        }
      },
      configurable: true,
      writable: true
    });

    await expect(blobToCanvas(makeBlob(64), 64_000_000)).rejects.toThrow(ImagePixelLimitError);
    expect(revokeSpy).toHaveBeenCalledWith("blob:mock-oversized");
    expect(createElementSpy).not.toHaveBeenCalled();
  });

  it("allocates and draws a canvas when within maxPixels in both paths", async () => {
    const drawImageSpy = vi.fn<(...args: unknown[]) => void>();
    const closeSpy = vi.fn<() => void>();
    const createElementSpy = vi.fn<(tagName: string) => HTMLCanvasElement>(
      () =>
        ({
          width: 0,
          height: 0,
          getContext: () => ({ drawImage: drawImageSpy })
        }) as unknown as HTMLCanvasElement
    );

    Object.defineProperty(globalThis, "document", {
      value: { createElement: createElementSpy } as unknown as Document,
      configurable: true,
      writable: true
    });

    // 1. createImageBitmap path
    Object.defineProperty(globalThis, "createImageBitmap", {
      value: vi.fn<(blob: Blob) => Promise<ImageBitmap>>(async () => ({
        width: 100,
        height: 50,
        close: closeSpy
      }) as unknown as ImageBitmap),
      configurable: true,
      writable: true
    });

    const bmpCanvas = await blobToCanvas(makeBlob(64), 10_000);
    expect(bmpCanvas.width).toBe(100);
    expect(bmpCanvas.height).toBe(50);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(drawImageSpy).toHaveBeenCalledTimes(1);

    // 2. HTMLImageElement fallback path
    Object.defineProperty(globalThis, "createImageBitmap", {
      value: undefined,
      configurable: true,
      writable: true
    });
    URL.createObjectURL = vi.fn<(obj: Blob | MediaSource) => string>(() => "blob:mock-ok");
    URL.revokeObjectURL = vi.fn<(url: string) => void>();
    Object.defineProperty(globalThis, "Image", {
      value: class MockImage {
        naturalWidth = 80;
        naturalHeight = 40;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
          queueMicrotask(() => {
            this.onload?.();
          });
        }
      },
      configurable: true,
      writable: true
    });

    const imgCanvas = await blobToCanvas(makeBlob(64), 10_000);
    expect(imgCanvas.width).toBe(80);
    expect(imgCanvas.height).toBe(40);
    expect(drawImageSpy).toHaveBeenCalledTimes(2);
  });

  it("trims transient editStates before unpinned snapshots and never evicts pinned checkpoints", () => {
    const base = makeSession([10_000, 10_000, 10_000], 2);
    const session: PersistedSession = {
      ...base,
      snapshots: [
        {
          id: "snap-pinned",
          name: "Clean sign removal",
          createdAt: 1_700_000_001_000,
          pinned: true,
          width: 800,
          height: 600,
          imageBlob: makeBlob(12_000),
          thumbnailBlob: makeBlob(256, "image/jpeg")
        },
        {
          id: "snap-unpinned-old",
          name: "Draft warm grade",
          createdAt: 1_700_000_002_000,
          pinned: false,
          width: 800,
          height: 600,
          imageBlob: makeBlob(12_000)
        },
        {
          id: "snap-unpinned-new",
          name: "Latest grade",
          createdAt: 1_700_000_003_000,
          pinned: false,
          width: 800,
          height: 600,
          imageBlob: makeBlob(12_000)
        }
      ]
    };

    // Budget allows active edit state (10k) + pinned snapshot (12k) + 1 unpinned snapshot (12k)
    const { session: trimmed, trimmedHistoryCount, trimmedSnapshotCount } = trimSessionToBudget(
      session,
      38_000
    );

    expect(trimmedHistoryCount).toBe(2);
    expect(trimmed.editStates.length).toBe(1);
    expect(trimmedSnapshotCount).toBe(1);
    expect(trimmed.snapshots?.map(s => s.id)).toEqual(["snap-pinned", "snap-unpinned-new"]);

    // Even under extreme budget pressure (5k), pinned checkpoint MUST survive
    const { session: extremeTrimmed, trimmedSnapshotCount: extremeSnapTrimmed } = trimSessionToBudget(
      session,
      5_000
    );
    expect(extremeSnapTrimmed).toBe(2);
    expect(extremeTrimmed.snapshots?.map(s => s.id)).toEqual(["snap-pinned"]);
  });

  it("never silently deletes pinned checkpoints during quota fallback and pauses autosave instead", async () => {
    // Allow 20k max put bytes: active state (8k) + pinned snapshot (16k) = 24k > 20k
    const { factory } = createMockIndexedDB({ maxPutBytes: 20_000 });
    const base = makeSession([8_000, 8_000], 1);
    const session: PersistedSession = {
      ...base,
      snapshots: [
        {
          id: "snap-pinned",
          name: "Protected milestone",
          createdAt: 1_700_000_001_000,
          pinned: true,
          width: 800,
          height: 600,
          imageBlob: makeBlob(16_000)
        },
        {
          id: "snap-unpinned",
          name: "Unpinned draft",
          createdAt: 1_700_000_002_000,
          pinned: false,
          width: 800,
          height: 600,
          imageBlob: makeBlob(8_000)
        }
      ]
    };

    const res = await saveSessionRecord(session, {
      indexedDBFactory: factory,
      budgetBytes: 100_000
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("quota");
      expect(res.message).toMatch(/pinned checkpoints/i);
      expect(res.message).toMatch(/\.kroma/i);
    }
  });

  it("extracts reverse-chronological snapshot summaries and counts in extractSessionSummary", () => {
    const base = makeSession([5_000], 0);
    const session: PersistedSession = {
      ...base,
      snapshots: [
        {
          id: "snap-1",
          name: "Original import",
          createdAt: 1_700_000_001_000,
          pinned: true,
          width: 800,
          height: 600,
          imageBlob: makeBlob(4_000)
        },
        {
          id: "snap-2",
          name: "Warm grade",
          createdAt: 1_700_000_005_000,
          pinned: false,
          width: 800,
          height: 600,
          imageBlob: makeBlob(6_000)
        }
      ]
    };

    const summary = extractSessionSummary(session);
    expect(summary.snapshotCount).toBe(2);
    expect(summary.pinnedSnapshotCount).toBe(1);
    expect(summary.snapshots?.map(s => s.id)).toEqual(["snap-2", "snap-1"]);
    expect(summary.estimatedBytes).toBeGreaterThanOrEqual(5_000 + 4_000 + 6_000);
  });
});

import { describe, expect, it } from "vitest";
import { SESSION_SCHEMA_VERSION, type PersistedSession } from "../types/document";
import {
  ACTIVE_SESSION_KEY,
  deleteSessionById,
  estimateSessionBytes,
  extractSessionSummary,
  formatRelativeTime,
  listSessionSummaries,
  loadSessionById,
  migrateLegacyActiveSession,
  saveSessionRecord,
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

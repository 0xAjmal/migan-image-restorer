import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getAllFromStore,
  getIdbFactory,
  getRecordFromStore,
  isQuotaError,
  isUnavailableError,
  openDatabase,
  runWriteTransaction,
  withDatabase
} from "./idbHelpers";

describe("idbHelpers error predicates & factory lookup", () => {
  const originalIndexedDBDescriptor = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");

  afterEach(() => {
    if (originalIndexedDBDescriptor) {
      Object.defineProperty(globalThis, "indexedDB", originalIndexedDBDescriptor);
    } else {
      delete (globalThis as Record<string, unknown>).indexedDB;
    }
  });

  it("classifies quota errors by name, legacy code, and message", () => {
    expect(isQuotaError({ name: "QuotaExceededError" })).toBe(true);
    expect(isQuotaError({ name: "NS_ERROR_DOM_QUOTA_REACHED" })).toBe(true);
    expect(isQuotaError({ code: 22 })).toBe(true);
    expect(isQuotaError({ code: 1014 })).toBe(true);
    expect(isQuotaError(new Error("Storage QUOTA exceeded"))).toBe(true);

    expect(isQuotaError(null)).toBe(false);
    expect(isQuotaError("quota")).toBe(false);
    expect(isQuotaError(new Error("Disk write failed"))).toBe(false);
  });

  it("classifies unavailable IndexedDB errors by DOMException name", () => {
    expect(isUnavailableError({ name: "SecurityError" })).toBe(true);
    expect(isUnavailableError({ name: "InvalidStateError" })).toBe(true);
    expect(isUnavailableError({ name: "VersionError" })).toBe(true);
    expect(isUnavailableError({ name: "NotSupportedError" })).toBe(true);

    expect(isUnavailableError({ name: "QuotaExceededError" })).toBe(false);
    expect(isUnavailableError(null)).toBe(false);
    expect(isUnavailableError("SecurityError")).toBe(false);
  });

  it("resolves getIdbFactory from explicit override, null, globalThis, or throwing getter", () => {
    const fakeFactory = { open: vi.fn() } as unknown as IDBFactory;
    expect(getIdbFactory(fakeFactory)).toBe(fakeFactory);
    expect(getIdbFactory(null)).toBeNull();

    Object.defineProperty(globalThis, "indexedDB", {
      value: fakeFactory,
      configurable: true,
      writable: true
    });
    expect(getIdbFactory()).toBe(fakeFactory);

    Object.defineProperty(globalThis, "indexedDB", {
      get() {
        throw new Error("Blocked by privacy mode");
      },
      configurable: true
    });
    expect(getIdbFactory()).toBeNull();
  });
});

describe("openDatabase & withDatabase", () => {
  it("rejects with NotSupportedError when IndexedDB factory is unavailable", async () => {
    await expect(
      openDatabase({
        factory: null,
        dbName: "test-db",
        version: 1,
        messages: { unavailable: "Custom unavailable message." }
      })
    ).rejects.toMatchObject({
      name: "NotSupportedError",
      message: "Custom unavailable message."
    });
  });

  it("rejects when factory.open throws synchronously", async () => {
    const syncErr = new Error("Security blocked");
    syncErr.name = "SecurityError";
    const factory = {
      open: () => {
        throw syncErr;
      }
    } as unknown as IDBFactory;

    await expect(
      openDatabase({ factory, dbName: "test-db", version: 1 })
    ).rejects.toBe(syncErr);
  });

  it("runs onUpgradeNeeded with db and request and resolves on success", async () => {
    const fakeDb = { close: vi.fn() } as unknown as IDBDatabase;
    const upgradeTx = { objectStore: vi.fn() } as unknown as IDBTransaction;
    const onUpgradeNeeded = vi.fn();

    const factory = {
      open: vi.fn(() => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          req.result = fakeDb;
          req.transaction = upgradeTx;
          if (typeof req.onupgradeneeded === "function") (req.onupgradeneeded as () => void)();
          if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
        });
        return req as unknown as IDBOpenDBRequest;
      })
    } as unknown as IDBFactory;

    const db = await openDatabase({
      factory,
      dbName: "test-db",
      version: 2,
      onUpgradeNeeded
    });

    expect(db).toBe(fakeDb);
    expect(onUpgradeNeeded).toHaveBeenCalledTimes(1);
    expect(onUpgradeNeeded.mock.calls[0][0]).toBe(fakeDb);
    expect((onUpgradeNeeded.mock.calls[0][1] as IDBOpenDBRequest).transaction).toBe(upgradeTx);
  });

  it("rejects cleanly on onblocked and closes any late-arriving db handle", async () => {
    const closeSpy = vi.fn();
    const fakeDb = { close: closeSpy } as unknown as IDBDatabase;

    const factory = {
      open: () => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          req.result = fakeDb;
          if (typeof req.onblocked === "function") (req.onblocked as () => void)();
          // Simulate a late onsuccess firing after onblocked already settled the promise
          if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
        });
        return req as unknown as IDBOpenDBRequest;
      }
    } as unknown as IDBFactory;

    await expect(
      openDatabase({
        factory,
        dbName: "test-db",
        version: 2,
        messages: { blocked: "Upgrade blocked by another tab." }
      })
    ).rejects.toThrow("Upgrade blocked by another tab.");
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects with req.error or fallback openError message on onerror", async () => {
    const factory = {
      open: () => {
        const req: Record<string, unknown> = { error: null };
        queueMicrotask(() => {
          if (typeof req.onerror === "function") (req.onerror as () => void)();
        });
        return req as unknown as IDBOpenDBRequest;
      }
    } as unknown as IDBFactory;

    await expect(
      openDatabase({
        factory,
        dbName: "test-db",
        version: 1,
        messages: { openError: "Custom open failure." }
      })
    ).rejects.toThrow("Custom open failure.");
  });

  it("closes the database in withDatabase on both success and failure, and skips close if open fails", async () => {
    const closeSpy = vi.fn();
    const fakeDb = { close: closeSpy } as unknown as IDBDatabase;

    const okResult = await withDatabase(
      async () => fakeDb,
      async db => {
        expect(db).toBe(fakeDb);
        return 42;
      }
    );
    expect(okResult).toBe(42);
    expect(closeSpy).toHaveBeenCalledTimes(1);

    await expect(
      withDatabase(
        async () => fakeDb,
        async () => {
          throw new Error("Operation boom");
        }
      )
    ).rejects.toThrow("Operation boom");
    expect(closeSpy).toHaveBeenCalledTimes(2);

    await expect(
      withDatabase(
        async () => {
          throw new Error("Open boom");
        },
        async () => "never"
      )
    ).rejects.toThrow("Open boom");
    expect(closeSpy).toHaveBeenCalledTimes(2);
  });
});

describe("runWriteTransaction", () => {
  it("resolves once on transaction completion", async () => {
    const db = {
      transaction: () => {
        const tx: Record<string, unknown> = {
          error: null,
          objectStore: () => ({
            put: () => {
              const req: Record<string, unknown> = {};
              queueMicrotask(() => {
                if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
              });
              return req;
            }
          })
        };
        return tx;
      }
    } as unknown as IDBDatabase;

    await expect(
      runWriteTransaction(
        db,
        "items",
        (tx, watchRequest) => {
          watchRequest(tx.objectStore("items").put({ id: "1" }));
        },
        { txError: "tx failed", txAbort: "tx aborted" }
      )
    ).resolves.toBeUndefined();
  });

  it("aborts the transaction and settles once on synchronous throw inside execute", async () => {
    let abortCalls = 0;
    let onAbortCalls = 0;
    const syncErr = new Error("Sync write boom");

    const db = {
      transaction: () => {
        const tx: Record<string, unknown> = {
          error: new Error("Secondary abort error"),
          abort: () => {
            abortCalls += 1;
            onAbortCalls += 1;
            if (typeof tx.onabort === "function") (tx.onabort as () => void)();
          },
          objectStore: () => ({
            put: () => {
              throw syncErr;
            }
          })
        };
        return tx;
      }
    } as unknown as IDBDatabase;

    await expect(
      runWriteTransaction(
        db,
        "items",
        (tx, watchRequest) => {
          watchRequest(tx.objectStore("items").put({ id: "1" }));
        },
        { txError: "tx failed", txAbort: "tx aborted" }
      )
    ).rejects.toBe(syncErr);
    expect(abortCalls).toBe(1);
    expect(onAbortCalls).toBe(1);
  });

  it("settles once on request onerror even if tx.oncomplete fires afterwards", async () => {
    const reqErr = new Error("Request failed");

    const db = {
      transaction: () => {
        const tx: Record<string, unknown> = {
          error: null,
          objectStore: () => ({
            put: () => {
              const req: Record<string, unknown> = { error: reqErr };
              queueMicrotask(() => {
                if (typeof req.onerror === "function") (req.onerror as () => void)();
                if (typeof tx.oncomplete === "function") (tx.oncomplete as () => void)();
              });
              return req;
            }
          })
        };
        return tx;
      }
    } as unknown as IDBDatabase;

    await expect(
      runWriteTransaction(
        db,
        "items",
        (tx, watchRequest) => {
          watchRequest(tx.objectStore("items").put({ id: "1" }));
        },
        { txError: "tx failed", txAbort: "tx aborted" }
      )
    ).rejects.toBe(reqErr);
  });

  it("handles missing tx.abort() gracefully when execute throws synchronously", async () => {
    const syncErr = new Error("Sync failure without abort");
    const db = {
      transaction: () => ({
        error: null,
        objectStore: () => ({
          delete: () => {
            throw syncErr;
          }
        })
      })
    } as unknown as IDBDatabase;

    await expect(
      runWriteTransaction(
        db,
        "items",
        (tx, watchRequest) => {
          watchRequest(tx.objectStore("items").delete("1"));
        },
        { txError: "tx failed", txAbort: "tx aborted" }
      )
    ).rejects.toBe(syncErr);
  });
});

describe("getRecordFromStore & getAllFromStore", () => {
  it("reads single records and respects reject vs resolve-null error modes", async () => {
    const readErr = new Error("Read failed");
    const okDb = {
      transaction: () => ({
        objectStore: () => ({
          get: (key: string) => {
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              req.result = key === "a" ? { id: "a" } : undefined;
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
            });
            return req;
          }
        })
      })
    } as unknown as IDBDatabase;

    expect(await getRecordFromStore(okDb, "items", "a")).toEqual({ id: "a" });
    expect(await getRecordFromStore(okDb, "items", "missing")).toBeUndefined();

    const failDb = {
      transaction: () => ({
        objectStore: () => ({
          get: () => {
            const req: Record<string, unknown> = { error: readErr };
            queueMicrotask(() => {
              if (typeof req.onerror === "function") (req.onerror as () => void)();
            });
            return req;
          }
        })
      })
    } as unknown as IDBDatabase;

    await expect(getRecordFromStore(failDb, "items", "a")).rejects.toBe(readErr);
    expect(
      await getRecordFromStore(failDb, "items", "a", { onError: "resolve-null" })
    ).toBeNull();
  });

  it("supports guard filtering and resolve-empty vs reject modes in getAllFromStore", async () => {
    const isNumber = (v: unknown): v is number => typeof v === "number";

    const okDb = {
      transaction: () => ({
        objectStore: () => ({
          getAll: () => {
            const req: Record<string, unknown> = {};
            queueMicrotask(() => {
              req.result = [1, "bad", 2];
              if (typeof req.onsuccess === "function") (req.onsuccess as () => void)();
            });
            return req;
          }
        })
      })
    } as unknown as IDBDatabase;

    expect(await getAllFromStore(okDb, "items", { guard: isNumber })).toEqual([1, 2]);
    expect(await getAllFromStore(okDb, "items")).toEqual([1, "bad", 2]);

    const missingGetAllDb = {
      transaction: () => ({
        objectStore: () => ({})
      })
    } as unknown as IDBDatabase;

    expect(
      await getAllFromStore(missingGetAllDb, "items", { onError: "resolve-empty" })
    ).toEqual([]);
    await expect(
      getAllFromStore(missingGetAllDb, "items", {
        onError: "reject",
        errorMessage: "No getAll"
      })
    ).rejects.toThrow("No getAll");

    const failErr = new Error("getAll failed");
    const failDb = {
      transaction: () => ({
        objectStore: () => ({
          getAll: () => {
            const req: Record<string, unknown> = { error: failErr };
            queueMicrotask(() => {
              if (typeof req.onerror === "function") (req.onerror as () => void)();
            });
            return req;
          }
        })
      })
    } as unknown as IDBDatabase;

    expect(await getAllFromStore(failDb, "items", { onError: "resolve-empty" })).toEqual([]);
    await expect(
      getAllFromStore(failDb, "items", { onError: "reject" })
    ).rejects.toBe(failErr);
  });
});

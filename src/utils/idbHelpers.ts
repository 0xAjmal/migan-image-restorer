export interface OpenDatabaseMessages {
  unavailable?: string;
  openError?: string;
  blocked?: string;
}

export interface OpenDatabaseOptions {
  factory?: IDBFactory | null;
  dbName: string;
  version: number;
  onUpgradeNeeded?: (db: IDBDatabase, request: IDBOpenDBRequest) => void;
  messages?: OpenDatabaseMessages;
}

export interface WriteTransactionMessages {
  txError: string;
  txAbort: string;
  requestError?: string;
}

export interface GetRecordOptions {
  errorMessage?: string;
  onError?: "reject" | "resolve-null";
}

export interface GetAllFromStoreOptions<T = unknown> {
  guard?: (record: unknown) => record is T;
  onError?: "reject" | "resolve-empty";
  errorMessage?: string;
}

export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number; message?: string };
  if (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  if (e.code === 22 || e.code === 1014) return true;
  if (typeof e.message === "string" && /quota/i.test(e.message)) return true;
  return false;
}

export function isUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string };
  return (
    e.name === "SecurityError" ||
    e.name === "InvalidStateError" ||
    e.name === "VersionError" ||
    e.name === "NotSupportedError"
  );
}

export function getIdbFactory(override?: IDBFactory | null): IDBFactory | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined" || !("indexedDB" in globalThis)) return null;
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

export function openDatabase(options: OpenDatabaseOptions): Promise<IDBDatabase> {
  const { factory, dbName, version, onUpgradeNeeded, messages } = options;
  return new Promise((resolve, reject) => {
    const idb = getIdbFactory(factory);
    if (!idb) {
      const err = new Error(
        messages?.unavailable ?? "IndexedDB is not available in this browser context."
      );
      err.name = "NotSupportedError";
      reject(err);
      return;
    }

    let req: IDBOpenDBRequest;
    try {
      req = idb.open(dbName, version);
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    const succeed = (db: IDBDatabase) => {
      if (settled) {
        try {
          db?.close?.();
        } catch {
          // Ignore close errors if a late open succeeds after prior rejection
        }
        return;
      }
      settled = true;
      resolve(db);
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    if (onUpgradeNeeded) {
      req.onupgradeneeded = () => {
        onUpgradeNeeded(req.result, req);
      };
    }
    req.onsuccess = () => succeed(req.result);
    req.onerror = () => fail(req.error ?? new Error(messages?.openError ?? "Failed to open IndexedDB."));
    req.onblocked = () =>
      fail(new Error(messages?.blocked ?? "IndexedDB upgrade blocked by another tab."));
  });
}

export async function withDatabase<T>(
  open: () => Promise<IDBDatabase>,
  operation: (db: IDBDatabase) => Promise<T>
): Promise<T> {
  const db = await open();
  try {
    return await operation(db);
  } finally {
    db.close();
  }
}

export function runWriteTransaction(
  db: IDBDatabase,
  storeNames: string | string[],
  execute: (
    tx: IDBTransaction,
    watchRequest: (req: IDBRequest | null | undefined, errorMessage?: string) => void
  ) => void,
  messages: WriteTransactionMessages
): Promise<void> {
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try {
      tx = db.transaction(storeNames, "readwrite");
    } catch (err) {
      reject(err);
      return;
    }

    let settled = false;
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    const watchRequest = (req: IDBRequest | null | undefined, errorMessage?: string) => {
      if (!req || typeof req !== "object") return;
      req.onerror = () =>
        fail(req.error ?? new Error(errorMessage ?? messages.requestError ?? messages.txError));
    };

    tx.oncomplete = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    tx.onerror = () => fail(tx.error ?? new Error(messages.txError));
    tx.onabort = () => fail(tx.error ?? new Error(messages.txAbort));

    try {
      execute(tx, watchRequest);
    } catch (err) {
      fail(err);
      try {
        tx.abort();
      } catch {
        // Ignore abort errors if transaction already ended or mock lacks abort()
      }
    }
  });
}

export function getRecordFromStore(
  db: IDBDatabase,
  storeName: string,
  key: IDBValidKey,
  options?: GetRecordOptions
): Promise<unknown> {
  const onError = options?.onError ?? "reject";
  const errorMessage = options?.errorMessage ?? `Failed to read record from ${storeName}.`;

  return new Promise((resolve, reject) => {
    const handleFailure = (err: unknown) => {
      if (onError === "resolve-null") {
        resolve(null);
      } else {
        reject(err);
      }
    };

    try {
      const tx = db.transaction(storeName, "readonly");
      const req = tx.objectStore(storeName).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => handleFailure(req.error ?? new Error(errorMessage));
    } catch (err) {
      handleFailure(err);
    }
  });
}

export function getAllFromStore<T = unknown>(
  db: IDBDatabase,
  storeName: string,
  options?: GetAllFromStoreOptions<T>
): Promise<T[]> {
  const onError = options?.onError ?? "resolve-empty";
  const errorMessage = options?.errorMessage ?? `Failed to list records from ${storeName}.`;
  const guard = options?.guard;

  return new Promise((resolve, reject) => {
    const handleFailure = (err: unknown) => {
      if (onError === "reject") {
        reject(err);
      } else {
        resolve([]);
      }
    };

    try {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      if (typeof store.getAll !== "function") {
        if (onError === "reject") {
          reject(new Error(errorMessage));
        } else {
          resolve([]);
        }
        return;
      }
      const req = store.getAll();
      req.onsuccess = () => {
        const raw = Array.isArray(req.result) ? req.result : [];
        resolve(guard ? raw.filter(guard) : (raw as T[]));
      };
      req.onerror = () => handleFailure(req.error ?? new Error(errorMessage));
    } catch (err) {
      handleFailure(err);
    }
  });
}

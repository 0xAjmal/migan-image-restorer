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
import {
  computeLutContentHash,
  isSupportedLut3DSize,
  type Lut3DSize,
  type Lut3DTable,
  type ParsedLut3D
} from "./lut3d";

export const LUT_DB_NAME = "kroma-studio-luts";
export const LUT_DB_VERSION = 2;
export const LUT_STORE_NAME = "luts";
export const LUT_METADATA_STORE_NAME = "lut_metadata";

export interface StoredLut3D extends Lut3DTable {
  id: string;
  name: string;
  contentHash: string;
  createdAt: number;
}

export interface Lut3DMetadata {
  id: string;
  name: string;
  size: Lut3DSize;
  contentHash: string;
  createdAt: number;
  byteLength: number;
}

export interface LutStorageOptions {
  indexedDBFactory?: IDBFactory | null;
}

export type SaveLutResult =
  | { ok: true; record: StoredLut3D }
  | { ok: false; reason: "quota" | "unavailable" | "error"; message: string };

/**
 * Bounded LRU in-memory cache so createPreviewAdjustmentContext and applyCanvasAdjustments
 * remain synchronous while binary Float32Array LUT payloads persist in IndexedDB.
 */
export const MAX_LUT_CACHE_ENTRIES = 16;
export const MAX_LUT_CACHE_BYTES = 64 * 1024 * 1024; // 64 MiB

const lutMemoryCache = new Map<string, StoredLut3D>();
let lutMemoryCacheBytes = 0;

function evictLutCacheOverflow(protectedId: string): void {
  for (const [key, entry] of lutMemoryCache) {
    if (lutMemoryCache.size <= MAX_LUT_CACHE_ENTRIES && lutMemoryCacheBytes <= MAX_LUT_CACHE_BYTES) {
      break;
    }
    if (key === protectedId) {
      continue;
    }
    lutMemoryCache.delete(key);
    lutMemoryCacheBytes = Math.max(0, lutMemoryCacheBytes - entry.data.byteLength);
  }
}

export function getLutMemoryCacheStats(): { count: number; bytes: number } {
  return { count: lutMemoryCache.size, bytes: lutMemoryCacheBytes };
}

export function getCachedLut3D(id: string): StoredLut3D | null {
  const existing = lutMemoryCache.get(id);
  if (!existing) return null;
  // Refresh recency for LRU eviction
  lutMemoryCache.delete(id);
  lutMemoryCache.set(id, existing);
  return existing;
}

export function setCachedLut3D(record: StoredLut3D): void {
  const existing = lutMemoryCache.get(record.id);
  if (existing) {
    lutMemoryCacheBytes = Math.max(0, lutMemoryCacheBytes - existing.data.byteLength);
    lutMemoryCache.delete(record.id);
  }
  lutMemoryCache.set(record.id, record);
  lutMemoryCacheBytes += record.data.byteLength;
  evictLutCacheOverflow(record.id);
}

export function deleteCachedLut3D(id: string): void {
  const existing = lutMemoryCache.get(id);
  if (!existing) return;
  lutMemoryCache.delete(id);
  lutMemoryCacheBytes = Math.max(0, lutMemoryCacheBytes - existing.data.byteLength);
}

export function clearLutMemoryCache(): void {
  lutMemoryCache.clear();
  lutMemoryCacheBytes = 0;
}

export function getCachedLutMetadataList(): Lut3DMetadata[] {
  return Array.from(lutMemoryCache.values())
    .map(toLutMetadata)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export function toLutMetadata(record: StoredLut3D): Lut3DMetadata {
  return {
    id: record.id,
    name: record.name,
    size: record.size,
    contentHash: record.contentHash,
    createdAt: record.createdAt,
    byteLength: record.data.byteLength
  };
}

export function generateLutId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `lut-${crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const rand2 = Math.random().toString(36).slice(2, 10);
  return `lut-${Date.now().toString(36)}-${rand}-${rand2}`;
}

function normalizeStoredLut(raw: unknown): StoredLut3D | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<StoredLut3D> & { data?: unknown };
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  if (!isSupportedLut3DSize(obj.size)) return null;

  let floatData: Float32Array | null = null;
  const rawData: unknown = obj.data;
  if (rawData instanceof Float32Array) {
    floatData = rawData;
  } else if (rawData instanceof ArrayBuffer) {
    floatData = new Float32Array(rawData);
  } else if (ArrayBuffer.isView(rawData)) {
    const view = rawData as ArrayBufferView;
    const copy = new ArrayBuffer(view.byteLength);
    new Uint8Array(copy).set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
    floatData = new Float32Array(copy);
  }

  const expectedLen = obj.size * obj.size * obj.size * 3;
  if (!floatData || floatData.length !== expectedLen) return null;

  const domainMin: [number, number, number] =
    Array.isArray(obj.domainMin) &&
    obj.domainMin.length === 3 &&
    obj.domainMin.every(v => typeof v === "number" && Number.isFinite(v))
      ? [obj.domainMin[0], obj.domainMin[1], obj.domainMin[2]]
      : [0, 0, 0];

  const domainMax: [number, number, number] =
    Array.isArray(obj.domainMax) &&
    obj.domainMax.length === 3 &&
    obj.domainMax.every(v => typeof v === "number" && Number.isFinite(v))
      ? [obj.domainMax[0], obj.domainMax[1], obj.domainMax[2]]
      : [1, 1, 1];

  const contentHash =
    typeof obj.contentHash === "string" && obj.contentHash.trim()
      ? obj.contentHash.trim()
      : computeLutContentHash(obj.size, domainMin, domainMax, floatData);

  return {
    id: obj.id.trim(),
    name: obj.name.trim().slice(0, 80),
    size: obj.size,
    domainMin,
    domainMax,
    data: floatData,
    contentHash,
    createdAt: typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now()
  };
}

function normalizeStoredLutMetadata(raw: unknown): Lut3DMetadata | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<Lut3DMetadata>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.name !== "string" || !obj.name.trim()) return null;
  if (!isSupportedLut3DSize(obj.size)) return null;
  if (typeof obj.contentHash !== "string" || !obj.contentHash.trim()) return null;

  const expectedByteLength = obj.size * obj.size * obj.size * 3 * Float32Array.BYTES_PER_ELEMENT;
  const byteLength =
    typeof obj.byteLength === "number" && Number.isFinite(obj.byteLength) && obj.byteLength > 0
      ? obj.byteLength
      : expectedByteLength;
  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : Date.now();

  return {
    id: obj.id.trim(),
    name: obj.name.trim().slice(0, 80),
    size: obj.size,
    contentHash: obj.contentHash.trim(),
    createdAt,
    byteLength
  };
}

function hasMetadataStore(db: IDBDatabase): boolean {
  const names = db.objectStoreNames;
  if (!names || typeof names.contains !== "function") return false;
  if (!names.contains(LUT_METADATA_STORE_NAME)) return false;
  // Guard against minimal single-store test mocks whose `contains()` unconditionally returns true
  if (names.contains("__kroma_missing_store_check__")) return false;
  return true;
}

function openLutDatabase(factory?: IDBFactory | null): Promise<IDBDatabase> {
  return openDatabase({
    factory,
    dbName: LUT_DB_NAME,
    version: LUT_DB_VERSION,
    onUpgradeNeeded: (db, req) => {
      const hadLutStore = db.objectStoreNames.contains(LUT_STORE_NAME);
      if (!hadLutStore) {
        db.createObjectStore(LUT_STORE_NAME, { keyPath: "id" });
      }
      const createdMetadataStore = !db.objectStoreNames.contains(LUT_METADATA_STORE_NAME);
      if (createdMetadataStore) {
        db.createObjectStore(LUT_METADATA_STORE_NAME, { keyPath: "id" });
      }
      if (hadLutStore && createdMetadataStore && req.transaction) {
        try {
          const lutsStore = req.transaction.objectStore(LUT_STORE_NAME);
          const metadataStore = req.transaction.objectStore(LUT_METADATA_STORE_NAME);
          if (typeof lutsStore.getAll === "function") {
            const getAllReq = lutsStore.getAll();
            getAllReq.onsuccess = () => {
              const raw = Array.isArray(getAllReq.result) ? getAllReq.result : [];
              for (const record of raw) {
                const normalized = normalizeStoredLut(record);
                if (normalized) {
                  metadataStore.put(toLutMetadata(normalized));
                }
              }
            };
          }
        } catch {
          // Ignore upgrade backfill errors; lazy backfill on first read can recover if needed
        }
      }
    },
    messages: {
      openError: "Failed to open IndexedDB LUT store.",
      blocked: "IndexedDB LUT upgrade blocked by another tab."
    }
  });
}

function putRecord(db: IDBDatabase, record: StoredLut3D): Promise<void> {
  const dualStore = hasMetadataStore(db);
  return runWriteTransaction(
    db,
    dualStore ? [LUT_STORE_NAME, LUT_METADATA_STORE_NAME] : LUT_STORE_NAME,
    (tx, watchRequest) => {
      watchRequest(
        tx.objectStore(LUT_STORE_NAME).put(record),
        "Failed to write 3D LUT to IndexedDB."
      );
      if (dualStore) {
        watchRequest(
          tx.objectStore(LUT_METADATA_STORE_NAME).put(toLutMetadata(record)),
          "Failed to write 3D LUT metadata to IndexedDB."
        );
      }
    },
    {
      txError: "IndexedDB LUT write transaction failed.",
      txAbort: "IndexedDB LUT write transaction aborted."
    }
  );
}

function getRecord(db: IDBDatabase, id: string): Promise<unknown> {
  return getRecordFromStore(db, LUT_STORE_NAME, id, {
    errorMessage: "Failed to read 3D LUT from IndexedDB."
  });
}

function getAllRecords(db: IDBDatabase): Promise<unknown[]> {
  return getAllFromStore(db, LUT_STORE_NAME, {
    onError: "reject",
    errorMessage: "Failed to list 3D LUTs from IndexedDB."
  });
}

function getStoreRecordCount(db: IDBDatabase, storeName: string): Promise<number> {
  return new Promise(resolve => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      if (typeof store.count === "function") {
        const req = store.count();
        req.onsuccess = () => resolve(typeof req.result === "number" ? req.result : 0);
        req.onerror = () => resolve(0);
        return;
      }
      if (typeof store.getAllKeys === "function") {
        const req = store.getAllKeys();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result.length : 0);
        req.onerror = () => resolve(0);
        return;
      }
      resolve(0);
    } catch {
      resolve(0);
    }
  });
}

function putMetadataRecords(db: IDBDatabase, metadataList: Lut3DMetadata[]): Promise<void> {
  if (metadataList.length === 0) return Promise.resolve();
  return runWriteTransaction(
    db,
    LUT_METADATA_STORE_NAME,
    (tx, watchRequest) => {
      const store = tx.objectStore(LUT_METADATA_STORE_NAME);
      for (const metadata of metadataList) {
        watchRequest(store.put(metadata), "Failed to write 3D LUT metadata to IndexedDB.");
      }
    },
    {
      txError: "IndexedDB LUT metadata write transaction failed.",
      txAbort: "IndexedDB LUT metadata write transaction aborted."
    }
  );
}

async function getAllMetadataRecords(db: IDBDatabase): Promise<Lut3DMetadata[]> {
  const rawMetadata = await getAllFromStore(db, LUT_METADATA_STORE_NAME, {
    onError: "reject",
    errorMessage: "Failed to list 3D LUT metadata from IndexedDB."
  });

  const metadata: Lut3DMetadata[] = [];
  for (const raw of rawMetadata) {
    const normalized = normalizeStoredLutMetadata(raw);
    if (normalized) {
      metadata.push(normalized);
    }
  }

  // Lazy backfill on first read if `lut_metadata` is empty while `luts` still has records
  if (metadata.length === 0) {
    const lutCount = await getStoreRecordCount(db, LUT_STORE_NAME);
    if (lutCount > 0) {
      const records = await getAllRecords(db);
      const backfilled: Lut3DMetadata[] = [];
      for (const raw of records) {
        const normalized = normalizeStoredLut(raw);
        if (normalized) {
          backfilled.push(toLutMetadata(normalized));
        }
      }
      try {
        await putMetadataRecords(db, backfilled);
      } catch {
        // Return computed metadata even if backfill persistence fails
      }
      return backfilled;
    }
  }

  return metadata;
}

function deleteRecord(db: IDBDatabase, id: string): Promise<void> {
  const dualStore = hasMetadataStore(db);
  return runWriteTransaction(
    db,
    dualStore ? [LUT_STORE_NAME, LUT_METADATA_STORE_NAME] : LUT_STORE_NAME,
    (tx, watchRequest) => {
      watchRequest(
        tx.objectStore(LUT_STORE_NAME).delete(id),
        "Failed to delete 3D LUT from IndexedDB."
      );
      if (dualStore) {
        watchRequest(
          tx.objectStore(LUT_METADATA_STORE_NAME).delete(id),
          "Failed to delete 3D LUT metadata from IndexedDB."
        );
      }
    },
    {
      txError: "IndexedDB LUT delete transaction failed.",
      txAbort: "IndexedDB LUT delete transaction aborted."
    }
  );
}

export async function saveLut3D(
  record: StoredLut3D,
  options?: LutStorageOptions
): Promise<SaveLutResult> {
  // Always keep memory cache updated so active editing works even if IndexedDB is restricted
  setCachedLut3D(record);

  const factory = getIdbFactory(options?.indexedDBFactory);
  if (!factory) {
    return {
      ok: false,
      reason: "unavailable",
      message: "IndexedDB is unavailable; LUT loaded for this session only."
    };
  }

  try {
    await withDatabase(
      () => openLutDatabase(factory),
      db => putRecord(db, record)
    );
    return { ok: true, record };
  } catch (err) {
    if (isQuotaError(err)) {
      return {
        ok: false,
        reason: "quota",
        message: "Browser storage quota exceeded while saving 3D LUT."
      };
    }
    if (isUnavailableError(err)) {
      return {
        ok: false,
        reason: "unavailable",
        message: "IndexedDB is unavailable; LUT loaded for this session only."
      };
    }
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : "Failed to save 3D LUT."
    };
  }
}

export async function importCubeLutToStorage(
  parsed: ParsedLut3D,
  options?: LutStorageOptions & { id?: string; name?: string }
): Promise<
  | { ok: true; record: StoredLut3D; deduplicated: boolean; persisted: boolean; warning?: string }
> {
  const requestedId = options?.id?.trim();

  // If no explicit ID was requested, reuse an existing identical LUT by contentHash
  if (!requestedId) {
    for (const cached of lutMemoryCache.values()) {
      if (cached.contentHash === parsed.contentHash) {
        getCachedLut3D(cached.id);
        return { ok: true, record: cached, deduplicated: true, persisted: true };
      }
    }

    const persistedMetadata = await listLut3Ds(options);
    const matchedMeta = persistedMetadata.find(item => item.contentHash === parsed.contentHash);
    if (matchedMeta) {
      const hydrated = await ensureLutHydrated(matchedMeta.id, options);
      if (hydrated) {
        return { ok: true, record: hydrated, deduplicated: true, persisted: true };
      }
    }
  }

  const record: StoredLut3D = {
    id: requestedId || generateLutId(),
    name: (options?.name?.trim() || parsed.name).slice(0, 80),
    size: parsed.size,
    domainMin: [...parsed.domainMin] as [number, number, number],
    domainMax: [...parsed.domainMax] as [number, number, number],
    data: parsed.data,
    contentHash: parsed.contentHash,
    createdAt: Date.now()
  };

  const saved = await saveLut3D(record, options);
  if (saved.ok) {
    return { ok: true, record: saved.record, deduplicated: false, persisted: true };
  }
  return {
    ok: true,
    record,
    deduplicated: false,
    persisted: false,
    warning: saved.message
  };
}

export async function loadLut3D(
  id: string,
  options?: LutStorageOptions
): Promise<StoredLut3D | null> {
  const factory = getIdbFactory(options?.indexedDBFactory);
  if (!factory) {
    return getCachedLut3D(id);
  }

  try {
    return await withDatabase(
      () => openLutDatabase(factory),
      async db => {
        const raw = await getRecord(db, id);
        const normalized = normalizeStoredLut(raw);
        if (normalized) {
          setCachedLut3D(normalized);
        }
        return normalized;
      }
    );
  } catch {
    return getCachedLut3D(id);
  }
}

export async function ensureLutHydrated(
  id: string,
  options?: LutStorageOptions
): Promise<StoredLut3D | null> {
  const cached = getCachedLut3D(id);
  if (cached) return cached;
  return loadLut3D(id, options);
}

export async function listLut3Ds(
  options?: LutStorageOptions
): Promise<Lut3DMetadata[]> {
  const factory = getIdbFactory(options?.indexedDBFactory);
  if (!factory) {
    return getCachedLutMetadataList();
  }

  try {
    return await withDatabase(
      () => openLutDatabase(factory),
      async db => {
        if (hasMetadataStore(db)) {
          const metadata = await getAllMetadataRecords(db);
          return metadata.sort((a, b) => b.createdAt - a.createdAt);
        }

        const records = await getAllRecords(db);
        const result: Lut3DMetadata[] = [];
        for (const raw of records) {
          const normalized = normalizeStoredLut(raw);
          if (!normalized) continue;
          result.push(toLutMetadata(normalized));
        }
        return result.sort((a, b) => b.createdAt - a.createdAt);
      }
    );
  } catch {
    return getCachedLutMetadataList();
  }
}

export async function hydrateLutCache(
  options?: LutStorageOptions
): Promise<Lut3DMetadata[]> {
  return listLut3Ds(options);
}

export async function deleteLut3D(
  id: string,
  options?: LutStorageOptions
): Promise<boolean> {
  deleteCachedLut3D(id);

  const factory = getIdbFactory(options?.indexedDBFactory);
  if (!factory) return true;

  try {
    await withDatabase(
      () => openLutDatabase(factory),
      db => deleteRecord(db, id)
    );
    return true;
  } catch {
    return false;
  }
}

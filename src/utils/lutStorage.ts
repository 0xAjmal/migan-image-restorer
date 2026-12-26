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
export const LUT_DB_VERSION = 1;
export const LUT_STORE_NAME = "luts";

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

function openLutDatabase(factory?: IDBFactory | null): Promise<IDBDatabase> {
  return openDatabase({
    factory,
    dbName: LUT_DB_NAME,
    version: LUT_DB_VERSION,
    onUpgradeNeeded: db => {
      if (!db.objectStoreNames.contains(LUT_STORE_NAME)) {
        db.createObjectStore(LUT_STORE_NAME, { keyPath: "id" });
      }
    },
    messages: {
      openError: "Failed to open IndexedDB LUT store.",
      blocked: "IndexedDB LUT upgrade blocked by another tab."
    }
  });
}

function putRecord(db: IDBDatabase, record: StoredLut3D): Promise<void> {
  return runWriteTransaction(
    db,
    LUT_STORE_NAME,
    (tx, watchRequest) => {
      watchRequest(
        tx.objectStore(LUT_STORE_NAME).put(record),
        "Failed to write 3D LUT to IndexedDB."
      );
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

function deleteRecord(db: IDBDatabase, id: string): Promise<void> {
  return runWriteTransaction(
    db,
    LUT_STORE_NAME,
    (tx, watchRequest) => {
      watchRequest(
        tx.objectStore(LUT_STORE_NAME).delete(id),
        "Failed to delete 3D LUT from IndexedDB."
      );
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
        return { ok: true, record: cached, deduplicated: true, persisted: true };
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
        const records = await getAllRecords(db);
        const result: Lut3DMetadata[] = [];
        for (const raw of records) {
          const normalized = normalizeStoredLut(raw);
          if (!normalized) continue;
          setCachedLut3D(normalized);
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

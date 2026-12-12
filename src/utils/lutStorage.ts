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
 * Synchronous in-memory cache so createPreviewAdjustmentContext and applyCanvasAdjustments
 * remain synchronous while binary Float32Array LUT payloads persist in IndexedDB.
 */
const lutMemoryCache = new Map<string, StoredLut3D>();

export function getCachedLut3D(id: string): StoredLut3D | null {
  return lutMemoryCache.get(id) ?? null;
}

export function setCachedLut3D(record: StoredLut3D): void {
  lutMemoryCache.set(record.id, record);
}

export function deleteCachedLut3D(id: string): void {
  lutMemoryCache.delete(id);
}

export function clearLutMemoryCache(): void {
  lutMemoryCache.clear();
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

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: number; message?: string };
  if (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED") return true;
  if (e.code === 22 || e.code === 1014) return true;
  if (typeof e.message === "string" && /quota/i.test(e.message)) return true;
  return false;
}

function isUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string };
  return (
    e.name === "SecurityError" ||
    e.name === "InvalidStateError" ||
    e.name === "VersionError" ||
    e.name === "NotSupportedError"
  );
}

function getIdbFactory(override?: IDBFactory | null): IDBFactory | null {
  if (override !== undefined) return override;
  if (typeof globalThis === "undefined" || !("indexedDB" in globalThis)) return null;
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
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

function openLutDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(LUT_DB_NAME, LUT_DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(LUT_STORE_NAME)) {
        db.createObjectStore(LUT_STORE_NAME, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB LUT store."));
  });
}

function putRecord(db: IDBDatabase, record: StoredLut3D): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LUT_STORE_NAME, "readwrite");
    const store = tx.objectStore(LUT_STORE_NAME);
    const req = store.put(record);
    req.onerror = () => reject(req.error ?? tx.error ?? new Error("Failed to write 3D LUT to IndexedDB."));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? req.error ?? new Error("IndexedDB LUT write transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB LUT write transaction aborted."));
  });
}

function getRecord(db: IDBDatabase, id: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LUT_STORE_NAME, "readonly");
    const store = tx.objectStore(LUT_STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to read 3D LUT from IndexedDB."));
  });
}

function getAllRecords(db: IDBDatabase): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LUT_STORE_NAME, "readonly");
    const store = tx.objectStore(LUT_STORE_NAME);
    const req = store.getAll();
    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
    req.onerror = () => reject(req.error ?? new Error("Failed to list 3D LUTs from IndexedDB."));
  });
}

function deleteRecord(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(LUT_STORE_NAME, "readwrite");
    const store = tx.objectStore(LUT_STORE_NAME);
    const req = store.delete(id);
    req.onerror = () => reject(req.error ?? tx.error ?? new Error("Failed to delete 3D LUT from IndexedDB."));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? req.error ?? new Error("IndexedDB LUT delete transaction failed."));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB LUT delete transaction aborted."));
  });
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

  let db: IDBDatabase | null = null;
  try {
    db = await openLutDatabase(factory);
    await putRecord(db, record);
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
  } finally {
    db?.close();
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

  let db: IDBDatabase | null = null;
  try {
    db = await openLutDatabase(factory);
    const raw = await getRecord(db, id);
    const normalized = normalizeStoredLut(raw);
    if (normalized) {
      setCachedLut3D(normalized);
    }
    return normalized;
  } catch {
    return getCachedLut3D(id);
  } finally {
    db?.close();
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

  let db: IDBDatabase | null = null;
  try {
    db = await openLutDatabase(factory);
    const records = await getAllRecords(db);
    const result: Lut3DMetadata[] = [];
    for (const raw of records) {
      const normalized = normalizeStoredLut(raw);
      if (!normalized) continue;
      setCachedLut3D(normalized);
      result.push(toLutMetadata(normalized));
    }
    return result.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return getCachedLutMetadataList();
  } finally {
    db?.close();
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

  let db: IDBDatabase | null = null;
  try {
    db = await openLutDatabase(factory);
    await deleteRecord(db, id);
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

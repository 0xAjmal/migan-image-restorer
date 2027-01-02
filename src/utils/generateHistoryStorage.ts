import type { InferenceEngine } from "../types/inference";
import {
  MAX_GENERATE_HISTORY,
  sanitizeVariationCount,
  type GenerateHistoryItem,
  type VariationCount
} from "./generateHistory";
import {
  getAllFromStore,
  isQuotaError,
  isUnavailableError,
  openDatabase,
  runWriteTransaction,
  withDatabase
} from "./idbHelpers";

export const GENERATE_HISTORY_DB_NAME = "kroma-studio-generate-history";
export const GENERATE_HISTORY_DB_VERSION = 1;
export const GENERATE_HISTORY_STORE_NAME = "history";

export type PersistedGenerateHistoryItem = Omit<GenerateHistoryItem, "objectUrl">;

export interface GenerateHistoryStorageOptions {
  indexedDBFactory?: IDBFactory | null;
  maxItems?: number;
}

export type LoadGenerateHistoryResult =
  | { ok: true; items: PersistedGenerateHistoryItem[] }
  | {
      ok: false;
      reason: "unavailable" | "error";
      message: string;
      items: PersistedGenerateHistoryItem[];
    };

export type SaveGenerateHistoryResult =
  | { ok: true; evictedIds: string[] }
  | { ok: false; reason: "quota" | "unavailable" | "error"; message: string };

export type GenerateHistoryMutationResult =
  | { ok: true }
  | { ok: false; reason: "unavailable" | "error"; message: string };

function isInferenceEngine(value: unknown): value is InferenceEngine {
  return value === "webgpu" || value === "wasm";
}

function isBlobLike(value: unknown): value is Blob {
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return true;
  }
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as Blob).size === "number" &&
    typeof (value as Blob).type === "string" &&
    typeof (value as Blob).arrayBuffer === "function"
  );
}

export function normalizePersistedGenerateHistoryItem(
  raw: unknown
): PersistedGenerateHistoryItem | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Partial<PersistedGenerateHistoryItem>;
  if (typeof obj.id !== "string" || !obj.id.trim()) return null;
  if (typeof obj.batchId !== "string" || !obj.batchId.trim()) return null;
  if (typeof obj.prompt !== "string") return null;
  if (typeof obj.seed !== "number" || !Number.isFinite(obj.seed)) return null;
  if (typeof obj.width !== "number" || !Number.isFinite(obj.width) || obj.width <= 0) return null;
  if (typeof obj.height !== "number" || !Number.isFinite(obj.height) || obj.height <= 0) return null;
  if (!isBlobLike(obj.blob)) return null;

  const variationTotal: VariationCount = sanitizeVariationCount(obj.variationTotal);
  const variationIndex =
    typeof obj.variationIndex === "number" && Number.isFinite(obj.variationIndex)
      ? Math.max(0, Math.floor(obj.variationIndex))
      : 0;
  const engineUsed: InferenceEngine = isInferenceEngine(obj.engineUsed) ? obj.engineUsed : "wasm";
  const vaeEngineUsed: InferenceEngine = isInferenceEngine(obj.vaeEngineUsed)
    ? obj.vaeEngineUsed
    : engineUsed;
  const modelUsed: "minit2i" | "dreamlite2" | undefined =
    obj.modelUsed === "minit2i" || obj.modelUsed === "dreamlite2" ? obj.modelUsed : undefined;

  return {
    id: obj.id,
    batchId: obj.batchId,
    variationIndex,
    variationTotal,
    prompt: obj.prompt,
    seed: Math.floor(obj.seed),
    steps: typeof obj.steps === "number" && Number.isFinite(obj.steps) ? obj.steps : undefined,
    width: Math.floor(obj.width),
    height: Math.floor(obj.height),
    modelUsed,
    engineUsed,
    vaeEngineUsed,
    ditMs: typeof obj.ditMs === "number" && Number.isFinite(obj.ditMs) ? obj.ditMs : 0,
    decodeMs: typeof obj.decodeMs === "number" && Number.isFinite(obj.decodeMs) ? obj.decodeMs : 0,
    elapsedMs:
      typeof obj.elapsedMs === "number" && Number.isFinite(obj.elapsedMs) ? obj.elapsedMs : 0,
    batchElapsedMs:
      typeof obj.batchElapsedMs === "number" && Number.isFinite(obj.batchElapsedMs)
        ? obj.batchElapsedMs
        : undefined,
    matchedTokens:
      typeof obj.matchedTokens === "number" && Number.isFinite(obj.matchedTokens)
        ? obj.matchedTokens
        : 0,
    matchedWholeWords:
      typeof obj.matchedWholeWords === "number" && Number.isFinite(obj.matchedWholeWords)
        ? obj.matchedWholeWords
        : 0,
    unmatchedWords: Array.isArray(obj.unmatchedWords)
      ? obj.unmatchedWords.filter((w): w is string => typeof w === "string")
      : [],
    blob: obj.blob,
    createdAt:
      typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : 0
  };
}

export function sortPersistedHistoryNewestFirst(
  items: PersistedGenerateHistoryItem[]
): PersistedGenerateHistoryItem[] {
  return [...items].sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    if (b.variationIndex !== a.variationIndex) return b.variationIndex - a.variationIndex;
    return b.id.localeCompare(a.id);
  });
}

export function toPersistedGenerateHistoryItem(
  item: GenerateHistoryItem
): PersistedGenerateHistoryItem {
  const { objectUrl: _objectUrl, ...persisted } = item;
  return persisted;
}

export function openGenerateHistoryDb(
  overrideFactory?: IDBFactory | null
): Promise<IDBDatabase> {
  return openDatabase({
    factory: overrideFactory,
    dbName: GENERATE_HISTORY_DB_NAME,
    version: GENERATE_HISTORY_DB_VERSION,
    onUpgradeNeeded: db => {
      if (!db.objectStoreNames.contains(GENERATE_HISTORY_STORE_NAME)) {
        db.createObjectStore(GENERATE_HISTORY_STORE_NAME, { keyPath: "id" });
      }
    },
    messages: {
      unavailable: "IndexedDB is not available in this browser context.",
      openError: "Failed to open IndexedDB generate history store.",
      blocked: "IndexedDB generate history upgrade blocked by another tab."
    }
  });
}

function getAllHistoryRecords(db: IDBDatabase): Promise<PersistedGenerateHistoryItem[]> {
  return getAllFromStore(db, GENERATE_HISTORY_STORE_NAME, {
    onError: "reject",
    errorMessage: "Failed to load generate history from IndexedDB."
  }).then(raw => {
    const normalized: PersistedGenerateHistoryItem[] = [];
    for (const record of raw) {
      const item = normalizePersistedGenerateHistoryItem(record);
      if (item) normalized.push(item);
    }
    return sortPersistedHistoryNewestFirst(normalized);
  });
}

function writeAndPruneRecords(
  db: IDBDatabase,
  record: PersistedGenerateHistoryItem,
  evictIds: string[]
): Promise<void> {
  return runWriteTransaction(
    db,
    GENERATE_HISTORY_STORE_NAME,
    (tx, watchRequest) => {
      const store = tx.objectStore(GENERATE_HISTORY_STORE_NAME);
      for (const id of evictIds) {
        watchRequest(store.delete(id), "Failed to prune old generate history item.");
      }
      watchRequest(store.put(record), "Failed to save generate history item to IndexedDB.");
    },
    {
      txError: "IndexedDB generate history write transaction failed.",
      txAbort: "IndexedDB generate history write transaction aborted."
    }
  );
}

export async function loadGenerateHistory(
  options?: GenerateHistoryStorageOptions
): Promise<LoadGenerateHistoryResult> {
  const cap = Math.max(1, Math.floor(options?.maxItems ?? MAX_GENERATE_HISTORY));
  try {
    const items = await withDatabase(
      () => openGenerateHistoryDb(options?.indexedDBFactory),
      async db => {
        const all = await getAllHistoryRecords(db);
        return all.slice(0, cap);
      }
    );
    return { ok: true, items };
  } catch (err) {
    if (isUnavailableError(err)) {
      return {
        ok: false,
        reason: "unavailable",
        message: "Browser storage is unavailable; generated history will stay in memory for this session.",
        items: []
      };
    }
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : "Failed to load generate history.",
      items: []
    };
  }
}

export async function saveGenerateHistoryItem(
  item: GenerateHistoryItem | PersistedGenerateHistoryItem,
  options?: GenerateHistoryStorageOptions
): Promise<SaveGenerateHistoryResult> {
  const cap = Math.max(1, Math.floor(options?.maxItems ?? MAX_GENERATE_HISTORY));
  const record: PersistedGenerateHistoryItem =
    "objectUrl" in item ? toPersistedGenerateHistoryItem(item) : item;

  try {
    const evictedIds = await withDatabase(
      () => openGenerateHistoryDb(options?.indexedDBFactory),
      async db => {
        const existing = await getAllHistoryRecords(db);
        const combined = sortPersistedHistoryNewestFirst([
          record,
          ...existing.filter(entry => entry.id !== record.id)
        ]);
        const overflowIds = combined.slice(cap).map(entry => entry.id);

        try {
          await writeAndPruneRecords(db, record, overflowIds);
          return overflowIds;
        } catch (writeErr) {
          if (!isQuotaError(writeErr)) {
            throw writeErr;
          }
          // On quota pressure, try evicting oldest retained items to make room for the newest image
          const retained = combined.slice(1, cap);
          const extraEvictIds = [...overflowIds];
          for (let i = retained.length - 1; i >= 0; i--) {
            extraEvictIds.push(retained[i].id);
            try {
              await writeAndPruneRecords(db, record, extraEvictIds);
              return extraEvictIds;
            } catch (retryErr) {
              if (!isQuotaError(retryErr)) {
                throw retryErr;
              }
            }
          }
          throw writeErr;
        }
      }
    );
    return { ok: true, evictedIds };
  } catch (err) {
    if (isQuotaError(err)) {
      return {
        ok: false,
        reason: "quota",
        message: "Browser storage quota reached; keeping image in memory for this session."
      };
    }
    if (isUnavailableError(err)) {
      return {
        ok: false,
        reason: "unavailable",
        message: "Browser storage is unavailable; keeping image in memory for this session."
      };
    }
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : "Failed to save generated image."
    };
  }
}

export async function deleteGenerateHistoryItem(
  id: string,
  options?: GenerateHistoryStorageOptions
): Promise<GenerateHistoryMutationResult> {
  try {
    await withDatabase(
      () => openGenerateHistoryDb(options?.indexedDBFactory),
      db =>
        runWriteTransaction(
          db,
          GENERATE_HISTORY_STORE_NAME,
          (tx, watchRequest) => {
            watchRequest(
              tx.objectStore(GENERATE_HISTORY_STORE_NAME).delete(id),
              "Failed to delete generate history item."
            );
          },
          {
            txError: "IndexedDB generate history delete transaction failed.",
            txAbort: "IndexedDB generate history delete transaction aborted."
          }
        )
    );
    return { ok: true };
  } catch (err) {
    if (isUnavailableError(err)) {
      return {
        ok: false,
        reason: "unavailable",
        message: "Browser storage is unavailable."
      };
    }
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : "Failed to delete generate history item."
    };
  }
}

export async function clearGenerateHistory(
  options?: GenerateHistoryStorageOptions
): Promise<GenerateHistoryMutationResult> {
  try {
    await withDatabase(
      () => openGenerateHistoryDb(options?.indexedDBFactory),
      db =>
        runWriteTransaction(
          db,
          GENERATE_HISTORY_STORE_NAME,
          (tx, watchRequest) => {
            watchRequest(
              tx.objectStore(GENERATE_HISTORY_STORE_NAME).clear(),
              "Failed to clear generate history."
            );
          },
          {
            txError: "IndexedDB generate history clear transaction failed.",
            txAbort: "IndexedDB generate history clear transaction aborted."
          }
        )
    );
    return { ok: true };
  } catch (err) {
    if (isUnavailableError(err)) {
      return {
        ok: false,
        reason: "unavailable",
        message: "Browser storage is unavailable."
      };
    }
    return {
      ok: false,
      reason: "error",
      message: err instanceof Error ? err.message : "Failed to clear generate history."
    };
  }
}

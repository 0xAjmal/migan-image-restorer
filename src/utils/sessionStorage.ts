import {
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type MaskCommand,
  type PersistedSession,
  type ProjectSnapshot,
  type ProjectSnapshotSummary,
  type SessionSummary
} from "../types/document";

export const SESSION_DB_NAME = "kroma-studio-sessions";
export const SESSION_DB_VERSION = 2;
export const SESSION_STORE_NAME = "sessions";
export const SESSION_SUMMARY_STORE_NAME = "session_summaries";
export const ACTIVE_SESSION_KEY = "active-session";
export const DEFAULT_STORAGE_BUDGET_BYTES = 50 * 1024 * 1024; // 50 MB default local budget
const MIN_STORAGE_BUDGET_BYTES = 4 * 1024 * 1024; // 4 MB floor when quota estimate is tight

export type SaveSessionResult =
  | {
      ok: true;
      trimmedHistoryCount: number;
      trimmedSnapshotCount?: number;
      trimmedInactiveHistoryCount?: number;
      estimatedBytes: number;
      totalBytes?: number;
    }
  | { ok: false; reason: "quota" | "unavailable" | "error"; message: string };

export interface SaveSessionOptions {
  budgetBytes?: number;
  indexedDBFactory?: IDBFactory | null;
}

export interface SessionLibrarySnapshot {
  summaries: SessionSummary[];
  totalBytes: number;
  budgetBytes: number;
}

export interface StoredSessionSummary extends SessionSummary {
  editStateCount: number;
  unpinnedSnapshotCount?: number;
}

export function generateProjectId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const rand2 = Math.random().toString(36).slice(2, 10);
  return `proj-${Date.now().toString(36)}-${rand}-${rand2}`;
}

export function generateSnapshotId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const rand2 = Math.random().toString(36).slice(2, 10);
  return `snap-${Date.now().toString(36)}-${rand}-${rand2}`;
}

export function isValidPersistedSession(record: unknown): record is PersistedSession {
  if (!record || typeof record !== "object") return false;
  const parsed = record as Partial<PersistedSession>;
  return (
    parsed.schemaVersion === SESSION_SCHEMA_VERSION &&
    typeof parsed.id === "string" &&
    parsed.id.length > 0 &&
    Boolean(parsed.document) &&
    Array.isArray(parsed.editStates) &&
    parsed.editStates.length > 0
  );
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

function isValidStoredSessionSummary(record: unknown): record is StoredSessionSummary {
  if (!record || typeof record !== "object") return false;
  const parsed = record as Partial<StoredSessionSummary>;
  return (
    typeof parsed.id === "string" &&
    parsed.id.length > 0 &&
    typeof parsed.fileName === "string" &&
    typeof parsed.width === "number" &&
    typeof parsed.height === "number" &&
    typeof parsed.maskActionCount === "number" &&
    typeof parsed.editCount === "number" &&
    typeof parsed.savedAt === "number" &&
    typeof parsed.workspace === "string" &&
    typeof parsed.estimatedBytes === "number" &&
    typeof parsed.editStateCount === "number"
  );
}

function toStoredSessionSummary(session: PersistedSession): StoredSessionSummary {
  const snapshots = Array.isArray(session.snapshots) ? session.snapshots : [];
  const unpinnedSnapshotCount = snapshots.filter(s => !s.pinned).length;
  return {
    ...extractSessionSummary(session),
    editStateCount: session.editStates.length,
    unpinnedSnapshotCount
  };
}

function toPublicSessionSummary(stored: StoredSessionSummary): SessionSummary {
  const {
    editStateCount: _editStateCount,
    unpinnedSnapshotCount: _unpinnedSnapshotCount,
    ...summary
  } = stored;
  return summary;
}

function hasSummaryStore(db: IDBDatabase): boolean {
  const names = db.objectStoreNames;
  if (!names || typeof names.contains !== "function") return false;
  if (!names.contains(SESSION_SUMMARY_STORE_NAME)) return false;
  // Guard against minimal single-store test mocks whose `contains()` unconditionally returns true
  if (names.contains("__kroma_missing_store_check__")) return false;
  return true;
}

export function openSessionDb(overrideFactory?: IDBFactory | null): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const idb = getIdbFactory(overrideFactory);
    if (!idb) {
      const err = new Error("IndexedDB is not available in this browser context.");
      err.name = "NotSupportedError";
      reject(err);
      return;
    }

    let req: IDBOpenDBRequest;
    try {
      req = idb.open(SESSION_DB_NAME, SESSION_DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    req.onupgradeneeded = () => {
      const db = req.result;
      const hadSessionsStore = db.objectStoreNames.contains(SESSION_STORE_NAME);
      if (!hadSessionsStore) {
        db.createObjectStore(SESSION_STORE_NAME, { keyPath: "id" });
      }
      const createdSummaryStore = !db.objectStoreNames.contains(SESSION_SUMMARY_STORE_NAME);
      if (createdSummaryStore) {
        db.createObjectStore(SESSION_SUMMARY_STORE_NAME, { keyPath: "id" });
      }
      if (hadSessionsStore && createdSummaryStore && req.transaction) {
        try {
          const sessionsStore = req.transaction.objectStore(SESSION_STORE_NAME);
          const summaryStore = req.transaction.objectStore(SESSION_SUMMARY_STORE_NAME);
          if (typeof sessionsStore.getAll === "function") {
            const getAllReq = sessionsStore.getAll();
            getAllReq.onsuccess = () => {
              const raw = Array.isArray(getAllReq.result) ? getAllReq.result : [];
              for (const record of raw) {
                if (isValidPersistedSession(record)) {
                  summaryStore.put(toStoredSessionSummary(record));
                }
              }
            };
          }
        } catch {
          // Ignore upgrade backfill errors; lazy backfill on first read can recover if needed
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB."));
    req.onblocked = () => reject(new Error("IndexedDB upgrade blocked by another tab."));
  });
}

function estimateMaskCommandsBytes(commands: MaskCommand[]): number {
  let bytes = 0;
  for (const cmd of commands) {
    switch (cmd.kind) {
      case "patch":
        bytes += (cmd.data?.byteLength ?? 0) + 96;
        break;
      case "stroke":
        bytes += 64 + (cmd.points?.length ?? 0) * 16;
        break;
      case "lasso":
        bytes += 48 + (cmd.points?.length ?? 0) * 16;
        break;
      case "box":
        bytes += 64;
        break;
      case "morph":
        bytes += 48;
        break;
      case "invert":
      case "selectAll":
      case "clear":
        bytes += 32;
        break;
      default:
        bytes += 64;
        break;
    }
  }
  return Math.max(1024, bytes);
}

export function estimateSnapshotBytes(snapshot: ProjectSnapshot): number {
  return snapshot.imageBlob.size + (snapshot.thumbnailBlob?.size ?? 0) + 128;
}

export function estimateSnapshotsBytes(snapshots?: ProjectSnapshot[]): number {
  if (!Array.isArray(snapshots) || snapshots.length === 0) return 0;
  let bytes = 0;
  for (const snap of snapshots) {
    bytes += estimateSnapshotBytes(snap);
  }
  return bytes;
}

export function estimateSessionBytes(session: PersistedSession): number {
  let bytes = 0;
  for (const state of session.editStates) {
    bytes += state.imageBlob.size;
  }
  bytes += estimateSnapshotsBytes(session.snapshots);
  if (session.document.mask.checkpointBlob) {
    bytes += session.document.mask.checkpointBlob.size;
  }
  if (session.result) {
    bytes += session.result.blob.size;
  }
  if (session.thumbnailBlob) {
    bytes += session.thumbnailBlob.size;
  }
  if (session.document.original.metadata) {
    bytes += session.document.original.metadata.totalBytes;
  }
  // Direct byte estimate for mask commands and metadata (avoids JSON.stringify on Uint8Array patches)
  bytes += estimateMaskCommandsBytes(session.document.mask.commands);
  return bytes;
}

/**
 * Trims older transient edit history states first (and then farthest redo states if still over budget),
 * followed by oldest unpinned snapshots if needed, while always preserving the active working image
 * (`editStates[editStateIdx]`), mask state, and all pinned checkpoints (`pinned: true`).
 */
export function trimSessionToBudget(
  session: PersistedSession,
  maxBytes: number
): { session: PersistedSession; trimmedHistoryCount: number; trimmedSnapshotCount: number } {
  const states = [...session.editStates];
  let idx = Math.max(0, Math.min(session.editStateIdx, states.length - 1));
  let trimmed = 0;
  let trimmedSnapshotCount = 0;
  let totalBytes = estimateSessionBytes(session);

  // First trim oldest transient undo history states (before current idx)
  while (idx > 0 && totalBytes > maxBytes) {
    const removed = states.shift();
    if (removed) {
      totalBytes -= removed.imageBlob.size;
    }
    idx -= 1;
    trimmed += 1;
  }

  // Next trim farthest redo states (after current idx) if still over budget
  while (states.length - 1 > idx && totalBytes > maxBytes) {
    const removed = states.pop();
    if (removed) {
      totalBytes -= removed.imageBlob.size;
    }
    trimmed += 1;
  }

  // Next trim oldest unpinned snapshots if still over budget; NEVER evict pinned checkpoints
  let nextSnapshots = session.snapshots ? [...session.snapshots] : undefined;
  if (nextSnapshots && nextSnapshots.length > 0 && totalBytes > maxBytes) {
    const unpinnedByAge = nextSnapshots
      .filter(s => !s.pinned)
      .sort((a, b) => a.createdAt - b.createdAt);
    const evictedIds = new Set<string>();
    for (const snap of unpinnedByAge) {
      if (totalBytes <= maxBytes) break;
      evictedIds.add(snap.id);
      totalBytes -= estimateSnapshotBytes(snap);
      trimmedSnapshotCount += 1;
    }
    if (evictedIds.size > 0) {
      nextSnapshots = nextSnapshots.filter(s => !evictedIds.has(s.id));
    }
  }

  const candidate: PersistedSession = {
    ...session,
    editStates: states,
    editStateIdx: idx,
    ...(nextSnapshots !== undefined ? { snapshots: nextSnapshots } : {}),
    ...(trimmed > 0
      ? {
          document: {
            ...session.document,
            operations: states
              .map(s => s.op)
              .filter((op): op is NonNullable<typeof op> => Boolean(op))
          }
        }
      : {})
  };

  return { session: candidate, trimmedHistoryCount: trimmed, trimmedSnapshotCount };
}

async function resolveStorageBudget(overrideBytes?: number): Promise<number> {
  if (typeof overrideBytes === "number" && overrideBytes > 0) {
    return overrideBytes;
  }
  try {
    if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.estimate === "function") {
      const est = await navigator.storage.estimate();
      if (typeof est.quota === "number" && typeof est.usage === "number") {
        const available = Math.max(0, est.quota - est.usage);
        if (available > 0) {
          return Math.min(
            DEFAULT_STORAGE_BUDGET_BYTES,
            Math.max(MIN_STORAGE_BUDGET_BYTES, Math.floor(available * 0.5))
          );
        }
      }
    }
  } catch {
    // Ignore storage estimate errors and fall back to default budget
  }
  return DEFAULT_STORAGE_BUDGET_BYTES;
}

interface WriteTransactionMessages {
  txError: string;
  txAbort: string;
  requestError?: string;
}

function runWriteTransaction(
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

function getAllFromStore<T>(
  db: IDBDatabase,
  storeName: string,
  guard: (record: unknown) => record is T
): Promise<T[]> {
  return new Promise(resolve => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      if (typeof store.getAll !== "function") {
        resolve([]);
        return;
      }
      const req = store.getAll();
      req.onsuccess = () => {
        const raw = Array.isArray(req.result) ? req.result : [];
        resolve(raw.filter(guard));
      };
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function withSessionDb<T>(
  overrideFactory: IDBFactory | null | undefined,
  fallback: T,
  operation: (db: IDBDatabase) => Promise<T>
): Promise<T> {
  let db: IDBDatabase;
  try {
    db = await openSessionDb(overrideFactory);
  } catch {
    return fallback;
  }

  try {
    return await operation(db);
  } catch {
    return fallback;
  } finally {
    db.close();
  }
}

function putRecord(db: IDBDatabase, record: PersistedSession): Promise<void> {
  const dualStore = hasSummaryStore(db);
  return runWriteTransaction(
    db,
    dualStore ? [SESSION_STORE_NAME, SESSION_SUMMARY_STORE_NAME] : SESSION_STORE_NAME,
    (tx, watchRequest) => {
      const sessionStore = tx.objectStore(SESSION_STORE_NAME);
      watchRequest(sessionStore.put(record), "IndexedDB put failed.");

      if (dualStore) {
        const summaryStore = tx.objectStore(SESSION_SUMMARY_STORE_NAME);
        watchRequest(summaryStore.put(toStoredSessionSummary(record)), "IndexedDB summary put failed.");
      }
    },
    {
      txError: "IndexedDB transaction failed.",
      txAbort: "IndexedDB transaction aborted."
    }
  );
}

function getAllRecords(db: IDBDatabase): Promise<PersistedSession[]> {
  return getAllFromStore(db, SESSION_STORE_NAME, isValidPersistedSession);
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

function putSummaryRecords(db: IDBDatabase, summaries: StoredSessionSummary[]): Promise<void> {
  if (summaries.length === 0) return Promise.resolve();
  return runWriteTransaction(
    db,
    SESSION_SUMMARY_STORE_NAME,
    (tx, watchRequest) => {
      const store = tx.objectStore(SESSION_SUMMARY_STORE_NAME);
      for (const summary of summaries) {
        watchRequest(store.put(summary), "Failed to put session summary.");
      }
    },
    {
      txError: "Failed to write session summaries.",
      txAbort: "Write session summaries aborted."
    }
  );
}

async function getAllSummaryRecords(db: IDBDatabase): Promise<StoredSessionSummary[]> {
  const summaries = await getAllFromStore(
    db,
    SESSION_SUMMARY_STORE_NAME,
    isValidStoredSessionSummary
  );

  // Lazy backfill on first read if `session_summaries` is empty while `sessions` still has records
  if (summaries.length === 0) {
    const sessionCount = await getStoreRecordCount(db, SESSION_STORE_NAME);
    if (sessionCount > 0) {
      const records = await getAllRecords(db);
      const backfilled = records.map(toStoredSessionSummary);
      try {
        await putSummaryRecords(db, backfilled);
      } catch {
        // Return computed summaries even if backfill persistence fails
      }
      return backfilled;
    }
  }

  return summaries;
}

function getRecordById(db: IDBDatabase, id: string): Promise<PersistedSession | null> {
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(SESSION_STORE_NAME, "readonly");
      const req = tx.objectStore(SESSION_STORE_NAME).get(id);
      req.onsuccess = () => {
        const result = req.result ?? null;
        resolve(isValidPersistedSession(result) ? result : null);
      };
      req.onerror = () => reject(req.error ?? new Error("Failed to read session."));
    } catch (err) {
      reject(err);
    }
  });
}

function deleteRecordById(db: IDBDatabase, id: string): Promise<void> {
  const dualStore = hasSummaryStore(db);
  return runWriteTransaction(
    db,
    dualStore ? [SESSION_STORE_NAME, SESSION_SUMMARY_STORE_NAME] : SESSION_STORE_NAME,
    (tx, watchRequest) => {
      watchRequest(tx.objectStore(SESSION_STORE_NAME).delete(id), "Failed to delete session.");
      if (dualStore) {
        watchRequest(
          tx.objectStore(SESSION_SUMMARY_STORE_NAME).delete(id),
          "Failed to delete session summary."
        );
      }
    },
    {
      txError: "Failed to delete session.",
      txAbort: "Delete session aborted."
    }
  );
}

async function clearAllRecords(db: IDBDatabase): Promise<void> {
  const dualStore = hasSummaryStore(db);
  let hasClear = true;
  try {
    const checkTx = db.transaction(SESSION_STORE_NAME, "readonly");
    hasClear = typeof checkTx.objectStore(SESSION_STORE_NAME).clear === "function";
  } catch {
    hasClear = false;
  }

  if (!hasClear && !dualStore) {
    const existing = await getAllRecords(db);
    for (const record of existing) {
      await deleteRecordById(db, record.id);
    }
    return;
  }

  return runWriteTransaction(
    db,
    dualStore ? [SESSION_STORE_NAME, SESSION_SUMMARY_STORE_NAME] : SESSION_STORE_NAME,
    (tx, watchRequest) => {
      watchRequest(tx.objectStore(SESSION_STORE_NAME).clear(), "Failed to clear sessions.");
      if (dualStore) {
        watchRequest(
          tx.objectStore(SESSION_SUMMARY_STORE_NAME).clear(),
          "Failed to clear session summaries."
        );
      }
    },
    {
      txError: "Failed to clear sessions.",
      txAbort: "Clear sessions aborted."
    }
  );
}

interface InactiveSessionCandidate {
  id: string;
  savedAt: number;
  estimatedBytes: number;
  editStateCount: number;
  unpinnedSnapshotCount: number;
  loadSession: () => Promise<PersistedSession | null>;
}

async function trimInactiveSessionsToBudget(
  db: IDBDatabase,
  activeSessionId: string,
  activeInitialBytes: number,
  budget: number
): Promise<{ inactiveBytes: number; trimmedInactiveHistoryCount: number }> {
  let candidates: InactiveSessionCandidate[];
  if (hasSummaryStore(db)) {
    // Read lightweight summaries to enforce combined storage budget without scanning full project blobs
    const existingSummaries = await getAllSummaryRecords(db);
    candidates = existingSummaries
      .filter(s => s.id !== activeSessionId)
      .map(s => ({
        id: s.id,
        savedAt: s.savedAt,
        estimatedBytes: s.estimatedBytes,
        editStateCount: s.editStateCount,
        unpinnedSnapshotCount: s.unpinnedSnapshotCount ?? 0,
        loadSession: () => getRecordById(db, s.id)
      }));
  } else {
    // Fallback for single-store databases or minimal mock IDBFactory implementations
    const existingRecords = await getAllRecords(db);
    candidates = existingRecords
      .filter(r => r.id !== activeSessionId)
      .map(r => ({
        id: r.id,
        savedAt: r.savedAt,
        estimatedBytes: estimateSessionBytes(r),
        editStateCount: r.editStates.length,
        unpinnedSnapshotCount: Array.isArray(r.snapshots)
          ? r.snapshots.filter(s => !s.pinned).length
          : 0,
        loadSession: () => Promise.resolve(r)
      }));
  }

  candidates.sort((a, b) => a.savedAt - b.savedAt); // Oldest inactive projects first

  let inactiveBytes = candidates.reduce((sum, c) => sum + c.estimatedBytes, 0);
  let trimmedInactiveHistoryCount = 0;

  // Load full inactive records lazily only when combined usage exceeds budget and history or unpinned snapshots are trimmable
  if (inactiveBytes + activeInitialBytes > budget) {
    for (let i = 0; i < candidates.length && inactiveBytes + activeInitialBytes > budget; i++) {
      const candidate = candidates[i];
      if (candidate.editStateCount <= 1 && candidate.unpinnedSnapshotCount <= 0) continue;
      const inactive = await candidate.loadSession();
      const inactiveHasUnpinnedSnapshots = Array.isArray(inactive?.snapshots)
        ? inactive.snapshots.some(s => !s.pinned)
        : false;
      if (!inactive || (inactive.editStates.length <= 1 && !inactiveHasUnpinnedSnapshots)) continue;
      const currentInactiveBytes = estimateSessionBytes(inactive);
      const overflow = inactiveBytes + activeInitialBytes - budget;
      const targetInactiveBytes = Math.max(0, currentInactiveBytes - overflow);
      const {
        session: trimmedInactive,
        trimmedHistoryCount: trimmedCount,
        trimmedSnapshotCount: trimmedSnapshots
      } = trimSessionToBudget(inactive, targetInactiveBytes);
      if (trimmedCount > 0 || trimmedSnapshots > 0) {
        try {
          await putRecord(db, trimmedInactive);
          const updatedBytes = estimateSessionBytes(trimmedInactive);
          inactiveBytes = inactiveBytes - candidate.estimatedBytes + updatedBytes;
          trimmedInactiveHistoryCount += trimmedCount + trimmedSnapshots;
        } catch {
          // Continue attempting to save active session even if inactive trim write fails
        }
      }
    }
  }

  return { inactiveBytes, trimmedInactiveHistoryCount };
}

async function trySaveQuotaFallback(
  db: IDBDatabase,
  candidate: PersistedSession,
  trimmedHistoryCount: number,
  trimmedSnapshotCount: number,
  trimmedInactiveHistoryCount: number,
  inactiveBytes: number
): Promise<SaveSessionResult | null> {
  try {
    await putRecord(db, candidate);
    const estimatedBytes = estimateSessionBytes(candidate);
    return {
      ok: true,
      trimmedHistoryCount,
      ...(trimmedSnapshotCount > 0 ? { trimmedSnapshotCount } : {}),
      trimmedInactiveHistoryCount,
      estimatedBytes,
      totalBytes: inactiveBytes + estimatedBytes
    };
  } catch (retryErr) {
    if (!isQuotaError(retryErr)) {
      return {
        ok: false,
        reason: "error",
        message: "Local autosave failed; continuing in memory only."
      };
    }
    return null;
  }
}

export async function saveSessionRecord(
  session: PersistedSession,
  options?: SaveSessionOptions
): Promise<SaveSessionResult> {
  let db: IDBDatabase;
  try {
    db = await openSessionDb(options?.indexedDBFactory);
  } catch (err) {
    if (isUnavailableError(err)) {
      return {
        ok: false,
        reason: "unavailable",
        message: "Browser local storage (IndexedDB) is unavailable; continuing in memory only."
      };
    }
    return {
      ok: false,
      reason: "error",
      message: "Could not open local autosave storage; continuing in memory only."
    };
  }

  try {
    const budget = await resolveStorageBudget(options?.budgetBytes);
    const activeInitialBytes = estimateSessionBytes(session);
    const { inactiveBytes, trimmedInactiveHistoryCount } = await trimInactiveSessionsToBudget(
      db,
      session.id,
      activeInitialBytes,
      budget
    );

    const remainingForActive = Math.max(0, budget - inactiveBytes);
    const {
      session: budgeted,
      trimmedHistoryCount,
      trimmedSnapshotCount
    } = trimSessionToBudget(session, remainingForActive);

    try {
      await putRecord(db, budgeted);
      const estimatedBytes = estimateSessionBytes(budgeted);
      return {
        ok: true,
        trimmedHistoryCount,
        ...(trimmedSnapshotCount > 0 ? { trimmedSnapshotCount } : {}),
        trimmedInactiveHistoryCount,
        estimatedBytes,
        totalBytes: inactiveBytes + estimatedBytes
      };
    } catch (err) {
      if (!isQuotaError(err)) {
        return {
          ok: false,
          reason: isUnavailableError(err) ? "unavailable" : "error",
          message: "Local autosave failed; continuing in memory only."
        };
      }

      // Quota exceeded: retry keeping active working image + mask + snapshots
      const activeState = budgeted.editStates[budgeted.editStateIdx];
      const hasPinnedSnapshots = Boolean(budgeted.snapshots?.some(s => s.pinned));
      if (activeState) {
        const trimmedAll = Math.max(trimmedHistoryCount, session.editStates.length - 1);
        let fallbackCandidate: PersistedSession = {
          ...budgeted,
          editStates: [activeState],
          editStateIdx: 0,
          document: {
            ...budgeted.document,
            operations: activeState.op ? [activeState.op] : []
          }
        };
        let fallbackTrimmedSnapshots = trimmedSnapshotCount;

        if (budgeted.editStates.length > 1) {
          const retryResult = await trySaveQuotaFallback(
            db,
            fallbackCandidate,
            trimmedAll,
            fallbackTrimmedSnapshots,
            trimmedInactiveHistoryCount,
            inactiveBytes
          );
          if (retryResult) return retryResult;
        }

        // Still over quota: drop unpinned snapshots while keeping all pinned checkpoints intact
        if (fallbackCandidate.snapshots && fallbackCandidate.snapshots.some(s => !s.pinned)) {
          const pinnedOnly = fallbackCandidate.snapshots.filter(s => s.pinned);
          fallbackTrimmedSnapshots += fallbackCandidate.snapshots.length - pinnedOnly.length;
          fallbackCandidate = {
            ...fallbackCandidate,
            snapshots: pinnedOnly
          };
          const retryPinnedResult = await trySaveQuotaFallback(
            db,
            fallbackCandidate,
            trimmedAll,
            fallbackTrimmedSnapshots,
            trimmedInactiveHistoryCount,
            inactiveBytes
          );
          if (retryPinnedResult) return retryPinnedResult;
        }

        // Still over quota: drop optional result/thumbnail while STILL preserving pinned checkpoints
        if (fallbackCandidate.result || fallbackCandidate.thumbnailBlob) {
          const bareMinimum: PersistedSession = {
            ...fallbackCandidate,
            result: undefined,
            thumbnailBlob: undefined
          };
          const finalResult = await trySaveQuotaFallback(
            db,
            bareMinimum,
            trimmedAll,
            fallbackTrimmedSnapshots,
            trimmedInactiveHistoryCount,
            inactiveBytes
          );
          if (finalResult) return finalResult;
        }
      }

      return {
        ok: false,
        reason: "quota",
        message: hasPinnedSnapshots
          ? "Browser storage quota reached with pinned checkpoints. Autosave paused — unpin a checkpoint or export a .kroma archive to free space."
          : "Browser storage quota reached; autosave paused while editing continues in memory."
      };
    }
  } finally {
    db.close();
  }
}

export async function loadSessionById(
  id: string,
  overrideFactory?: IDBFactory | null
): Promise<PersistedSession | null> {
  return withSessionDb(overrideFactory, null, db => getRecordById(db, id));
}

export async function deleteSessionById(
  id: string,
  overrideFactory?: IDBFactory | null
): Promise<boolean> {
  return withSessionDb(overrideFactory, false, async db => {
    await deleteRecordById(db, id);
    return true;
  });
}

export async function clearSessionRecord(overrideFactory?: IDBFactory | null): Promise<boolean> {
  return deleteSessionById(ACTIVE_SESSION_KEY, overrideFactory);
}

export async function clearAllSessions(overrideFactory?: IDBFactory | null): Promise<boolean> {
  return withSessionDb(overrideFactory, false, async db => {
    await clearAllRecords(db);
    return true;
  });
}

export async function listSessionRecords(
  overrideFactory?: IDBFactory | null
): Promise<PersistedSession[]> {
  return withSessionDb(overrideFactory, [], async db => {
    const records = await getAllRecords(db);
    return records.sort((a, b) => b.savedAt - a.savedAt);
  });
}

export async function listSessionSummaries(
  overrideFactory?: IDBFactory | null,
  budgetOverrideBytes?: number
): Promise<SessionLibrarySnapshot> {
  const budgetBytes = await resolveStorageBudget(budgetOverrideBytes);
  return withSessionDb(
    overrideFactory,
    { summaries: [], totalBytes: 0, budgetBytes },
    async db => {
      let summaries: SessionSummary[];
      if (hasSummaryStore(db)) {
        const stored = await getAllSummaryRecords(db);
        summaries = stored
          .sort((a, b) => b.savedAt - a.savedAt)
          .map(toPublicSessionSummary);
      } else {
        const records = await getAllRecords(db);
        summaries = records
          .sort((a, b) => b.savedAt - a.savedAt)
          .map(extractSessionSummary);
      }
      const totalBytes = summaries.reduce((sum, s) => sum + s.estimatedBytes, 0);
      return {
        summaries,
        totalBytes,
        budgetBytes
      };
    }
  );
}

/**
 * Migrates any legacy single-slot `active-session` record into a unique UUID-keyed project
 * so returning users preserve their prior work in the multi-project library.
 */
export async function migrateLegacyActiveSession(
  overrideFactory?: IDBFactory | null
): Promise<string | null> {
  return withSessionDb(overrideFactory, null, async db => {
    const legacy = await getRecordById(db, ACTIVE_SESSION_KEY);
    if (!legacy) return null;

    const migratedId = generateProjectId();
    const migrated: PersistedSession = {
      ...legacy,
      id: migratedId,
      document: {
        ...legacy.document,
        id: migratedId
      }
    };

    const dualStore = hasSummaryStore(db);
    await runWriteTransaction(
      db,
      dualStore ? [SESSION_STORE_NAME, SESSION_SUMMARY_STORE_NAME] : SESSION_STORE_NAME,
      (tx, watchRequest) => {
        const store = tx.objectStore(SESSION_STORE_NAME);
        watchRequest(store.put(migrated), "Legacy session migration put failed.");
        watchRequest(store.delete(ACTIVE_SESSION_KEY), "Legacy session migration delete failed.");
        if (dualStore) {
          const summaryStore = tx.objectStore(SESSION_SUMMARY_STORE_NAME);
          watchRequest(
            summaryStore.put(toStoredSessionSummary(migrated)),
            "Legacy session migration summary put failed."
          );
          watchRequest(
            summaryStore.delete(ACTIVE_SESSION_KEY),
            "Legacy session migration summary delete failed."
          );
        }
      },
      {
        txError: "Legacy session migration failed.",
        txAbort: "Legacy session migration aborted."
      }
    );

    return migratedId;
  });
}

export function extractSessionSummary(session: PersistedSession): SessionSummary {
  const activeState = session.editStates[Math.max(0, Math.min(session.editStateIdx, session.editStates.length - 1))];
  const maskActions = Math.max(0, session.document.mask.commandIdx);
  const rawSnapshots = Array.isArray(session.snapshots) ? session.snapshots : [];
  const snapshots: ProjectSnapshotSummary[] = [...rawSnapshots]
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(snap => ({
      id: snap.id,
      name: snap.name,
      createdAt: snap.createdAt,
      pinned: Boolean(snap.pinned),
      note: snap.note,
      width: snap.width,
      height: snap.height,
      opLabel: snap.opLabel,
      estimatedBytes: estimateSnapshotBytes(snap),
      thumbnailBlob: snap.thumbnailBlob
    }));
  const pinnedSnapshotCount = snapshots.filter(s => s.pinned).length;
  return {
    id: session.id,
    fileName: session.document.original.fileName,
    width: activeState?.width ?? session.document.working.width,
    height: activeState?.height ?? session.document.working.height,
    maskActionCount: maskActions > 0 ? maskActions : session.document.mask.checkpointBlob ? 1 : 0,
    editCount: session.document.operations.length,
    savedAt: session.savedAt,
    workspace: session.workspace,
    estimatedBytes: estimateSessionBytes(session),
    thumbnailBlob: session.thumbnailBlob,
    snapshotCount: snapshots.length,
    pinnedSnapshotCount,
    ...(snapshots.length > 0 ? { snapshots } : {})
  };
}

export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffSec < 45) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export function canvasToBlob(
  canvas: HTMLCanvasElement,
  type: string = "image/png",
  quality?: number
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (!blob) reject(new Error("Failed to encode canvas blob."));
        else resolve(blob);
      },
      type,
      quality
    );
  });
}

export async function createThumbnailBlob(
  canvas: HTMLCanvasElement,
  maxDim: number = 96
): Promise<Blob | undefined> {
  if (canvas.width <= 0 || canvas.height <= 0) return undefined;
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const thumb = document.createElement("canvas");
  thumb.width = w;
  thumb.height = h;
  const ctx = thumb.getContext("2d");
  if (!ctx) return undefined;
  ctx.drawImage(canvas, 0, 0, w, h);
  try {
    return await canvasToBlob(thumb, "image/jpeg", 0.82);
  } catch {
    return undefined;
  }
}

export class ImagePixelLimitError extends Error {
  readonly width: number;
  readonly height: number;
  readonly maxPixels: number;

  constructor(width: number, height: number, maxPixels: number) {
    super(
      `Image (${width.toLocaleString()} × ${height.toLocaleString()}) exceeds the ${(maxPixels / 1e6).toFixed(0)} MP browser memory limit.`
    );
    this.name = "ImagePixelLimitError";
    this.width = width;
    this.height = height;
    this.maxPixels = maxPixels;
  }
}

export async function blobToCanvas(
  blob: Blob,
  maxPixels: number = MAX_SOURCE_PIXELS
): Promise<HTMLCanvasElement> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(blob);
      try {
        if (bmp.width * bmp.height > maxPixels) {
          throw new ImagePixelLimitError(bmp.width, bmp.height, maxPixels);
        }
        const canvas = document.createElement("canvas");
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        canvas.getContext("2d")!.drawImage(bmp, 0, 0);
        return canvas;
      } finally {
        bmp.close();
      }
    } catch (err) {
      if (err instanceof ImagePixelLimitError) {
        throw err;
      }
      // Fall back to HTMLImageElement below
    }
  }

  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (img.naturalWidth * img.naturalHeight > maxPixels) {
        reject(new ImagePixelLimitError(img.naturalWidth, img.naturalHeight, maxPixels));
        return;
      }
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d")!.drawImage(img, 0, 0);
      resolve(canvas);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Failed to decode persisted image blob."));
    };
    img.src = url;
  });
}

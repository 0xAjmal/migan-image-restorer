export interface RefLike<T> {
  current: T;
}

export interface SessionAutosaveRefs<TRecord> {
  timerRef: RefLike<ReturnType<typeof setTimeout> | null>;
  seqRef: RefLike<number>;
  pendingRef: RefLike<boolean>;
  inFlightRef: RefLike<Promise<TRecord | null | undefined> | null>;
}

export interface FlushSessionOptions<TRecord> {
  canPersist: () => boolean;
  persist: (seq: number) => Promise<TRecord | null | undefined>;
  isDrawing?: () => boolean;
}

export interface KickoffSessionFlushOptions<TRecord> {
  canPersist: () => boolean;
  persist: (seq: number) => Promise<TRecord | null | undefined>;
}

export interface ResolveSessionForExportOptions<TRecord extends { id: string }> {
  id: string;
  activeDocId: string | null | undefined;
  flushActive: () => Promise<TRecord | null | undefined>;
  buildActive: () => Promise<TRecord | null | undefined>;
  loadInactive: (id: string) => Promise<TRecord | null>;
}

/**
 * Invokes `persist(seq)` synchronously (so callers like `goHome` can safely
 * capture active document refs before clearing them) and tracks the returned
 * promise in `refs.inFlightRef`, clearing it on settlement only if no newer
 * save has replaced it.
 */
export function runTrackedPersist<TRecord>(
  refs: SessionAutosaveRefs<TRecord>,
  seq: number,
  persist: (seq: number) => Promise<TRecord | null | undefined>
): Promise<TRecord | null | undefined> {
  const rawPromise = persist(seq);
  const tracked = rawPromise.finally(() => {
    if (refs.inFlightRef.current === tracked) {
      refs.inFlightRef.current = null;
    }
  });
  refs.inFlightRef.current = tracked;
  return tracked;
}

/**
 * Cancels any debounced or in-flight autosave and clears pending state.
 */
export function cancelPendingAutosave<TRecord>(refs: SessionAutosaveRefs<TRecord>): void {
  if (refs.timerRef.current !== null) {
    clearTimeout(refs.timerRef.current);
    refs.timerRef.current = null;
  }
  refs.seqRef.current += 1;
  refs.pendingRef.current = false;
  refs.inFlightRef.current = null;
}

/**
 * Flushes any pending or in-flight autosave for the active session.
 *
 * - Returns `null` immediately when the session is clean (`pendingRef === false`,
 *   `timerRef === null`, `inFlightRef === null`) without triggering a write.
 * - Awaits an in-flight save without cancelling or restarting it when no newer
 *   debounce timer is queued.
 * - Clears an active debounce timer and persists immediately with the current
 *   sequence number, looping if a concurrent edit re-arms autosave while awaiting.
 * - Respects active drawing deferral (`isDrawing()`) without spinning.
 */
export async function flushSession<TRecord>(
  refs: SessionAutosaveRefs<TRecord>,
  options: FlushSessionOptions<TRecord>
): Promise<TRecord | null> {
  const { canPersist, persist, isDrawing } = options;
  let lastFlushed: TRecord | null = null;

  while (canPersist()) {
    if (!refs.pendingRef.current && !refs.timerRef.current && !refs.inFlightRef.current) {
      break;
    }

    if (refs.timerRef.current !== null) {
      if (isDrawing?.()) {
        break;
      }
      clearTimeout(refs.timerRef.current);
      refs.timerRef.current = null;
      const seq = refs.seqRef.current;
      lastFlushed = (await runTrackedPersist(refs, seq, persist)) ?? null;
      if (isDrawing?.()) {
        break;
      }
      continue;
    }

    if (refs.inFlightRef.current !== null) {
      const inFlight = refs.inFlightRef.current;
      const result = await inFlight;
      if (result != null) {
        lastFlushed = result;
      }
      continue;
    }

    // pendingRef is true, but both timerRef and inFlightRef are null
    if (isDrawing?.()) {
      const seq = refs.seqRef.current;
      await runTrackedPersist(refs, seq, persist);
      break;
    }

    const seqBefore = refs.seqRef.current;
    lastFlushed = (await runTrackedPersist(refs, seqBefore, persist)) ?? null;
    if (
      refs.seqRef.current === seqBefore &&
      refs.timerRef.current === null &&
      refs.inFlightRef.current === null
    ) {
      break;
    }
  }

  return lastFlushed;
}

/**
 * Fire-and-forget flush guard used by synchronous navigation handlers such as `goHome`.
 *
 * - Skips persistence when no autosave is pending and no timer is queued.
 * - Clears an active debounce timer and starts persisting with the current sequence.
 * - Lets an already in-flight save complete without cancelling it.
 */
export function kickoffSessionFlush<TRecord>(
  refs: SessionAutosaveRefs<TRecord>,
  options: KickoffSessionFlushOptions<TRecord>
): Promise<TRecord | null | undefined> | null {
  if (!options.canPersist()) {
    return null;
  }

  if (refs.timerRef.current !== null) {
    clearTimeout(refs.timerRef.current);
    refs.timerRef.current = null;
    return runTrackedPersist(refs, refs.seqRef.current, options.persist);
  }

  if (refs.inFlightRef.current !== null) {
    return refs.inFlightRef.current;
  }

  if (!refs.pendingRef.current) {
    return null;
  }

  return runTrackedPersist(refs, refs.seqRef.current, options.persist);
}

/**
 * Resolves the `PersistedSession` for `.kroma` archive export.
 *
 * For the active project, flushes any pending autosave and either reuses the
 * flushed record or builds directly from memory without reading IndexedDB.
 * For inactive projects, loads from IndexedDB via `loadInactive(id)`.
 */
export async function resolveSessionForExport<TRecord extends { id: string }>(
  options: ResolveSessionForExportOptions<TRecord>
): Promise<TRecord | null> {
  const { id, activeDocId, flushActive, buildActive, loadInactive } = options;
  if (activeDocId && id === activeDocId) {
    const flushed = await flushActive();
    if (flushed && flushed.id === id) {
      return flushed;
    }
    const built = await buildActive();
    if (built && built.id === id) {
      return built;
    }
    return null;
  }
  return loadInactive(id);
}

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelPendingAutosave,
  flushSession,
  kickoffSessionFlush,
  resolveSessionForExport,
  runTrackedPersist,
  type SessionAutosaveRefs
} from "./sessionFlush";

interface FakeSession {
  id: string;
  revision: number;
}

function createRefs(): SessionAutosaveRefs<FakeSession> {
  return {
    timerRef: { current: null },
    seqRef: { current: 0 },
    pendingRef: { current: false },
    inFlightRef: { current: null }
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("sessionFlush", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips clean session flush with zero IndexedDB writes or library refreshes", async () => {
    const refs = createRefs();
    const saveSessionRecord = vi.fn();
    const refreshProjectLibrary = vi.fn();
    const persist = vi.fn(async (seq: number) => {
      saveSessionRecord(seq);
      refreshProjectLibrary();
      refs.pendingRef.current = false;
      return { id: "proj-1", revision: seq };
    });

    const result = await flushSession(refs, {
      canPersist: () => true,
      persist
    });

    expect(result).toBeNull();
    expect(persist).not.toHaveBeenCalled();
    expect(saveSessionRecord).not.toHaveBeenCalled();
    expect(refreshProjectLibrary).not.toHaveBeenCalled();
    expect(refs.seqRef.current).toBe(0);
    expect(refs.pendingRef.current).toBe(false);
    expect(refs.inFlightRef.current).toBeNull();
  });

  it("flushes a debounced edit once, clearing the timer without bumping seq", async () => {
    vi.useFakeTimers();
    const refs = createRefs();
    const saveSessionRecord = vi.fn();
    const refreshProjectLibrary = vi.fn();

    const persist = vi.fn(async (seq: number) => {
      if (seq !== refs.seqRef.current) return null;
      saveSessionRecord(seq);
      refs.pendingRef.current = false;
      refreshProjectLibrary();
      return { id: "proj-1", revision: seq };
    });

    // Simulate scheduleAutosave
    const seq = ++refs.seqRef.current;
    refs.pendingRef.current = true;
    refs.timerRef.current = setTimeout(() => {
      refs.timerRef.current = null;
      void runTrackedPersist(refs, seq, persist);
    }, 600);

    const flushed = await flushSession(refs, {
      canPersist: () => true,
      persist
    });

    // Advancing timers afterwards must not trigger a duplicate write
    vi.advanceTimersByTime(1000);

    expect(flushed).toEqual({ id: "proj-1", revision: 1 });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(persist).toHaveBeenCalledWith(1);
    expect(saveSessionRecord).toHaveBeenCalledTimes(1);
    expect(refreshProjectLibrary).toHaveBeenCalledTimes(1);
    expect(refs.seqRef.current).toBe(1);
    expect(refs.timerRef.current).toBeNull();
    expect(refs.pendingRef.current).toBe(false);
    expect(refs.inFlightRef.current).toBeNull();
  });

  it("awaits an in-flight save without cancelling or restarting it", async () => {
    const refs = createRefs();
    const gate = createDeferred<void>();
    const saveSessionRecord = vi.fn();

    const persist = vi.fn(async (seq: number) => {
      await gate.promise;
      if (seq !== refs.seqRef.current) return null;
      saveSessionRecord(seq);
      refs.pendingRef.current = false;
      return { id: "proj-1", revision: seq };
    });

    // Simulate debounce timer firing and starting an in-flight save
    refs.seqRef.current = 1;
    refs.pendingRef.current = true;
    void runTrackedPersist(refs, 1, persist);

    expect(persist).toHaveBeenCalledTimes(1);
    expect(refs.inFlightRef.current).not.toBeNull();

    const flushPromise = flushSession(refs, {
      canPersist: () => true,
      persist
    });

    // Flush must not have bumped seq or started a second persist
    expect(refs.seqRef.current).toBe(1);
    expect(persist).toHaveBeenCalledTimes(1);

    gate.resolve();
    const flushed = await flushPromise;

    expect(flushed).toEqual({ id: "proj-1", revision: 1 });
    expect(persist).toHaveBeenCalledTimes(1);
    expect(saveSessionRecord).toHaveBeenCalledTimes(1);
    expect(refs.pendingRef.current).toBe(false);
    expect(refs.inFlightRef.current).toBeNull();
  });

  it("loops and flushes a concurrent edit scheduled while awaiting an in-flight save", async () => {
    vi.useFakeTimers();
    const refs = createRefs();
    const gate1 = createDeferred<void>();
    const savedRevs: number[] = [];

    const persist = vi.fn(async (seq: number) => {
      if (seq === 1) {
        await gate1.promise;
      }
      if (seq !== refs.seqRef.current) return null;
      savedRevs.push(seq);
      refs.pendingRef.current = false;
      return { id: "proj-1", revision: seq };
    });

    // Start save #1 in flight
    refs.seqRef.current = 1;
    refs.pendingRef.current = true;
    void runTrackedPersist(refs, 1, persist);

    // Caller begins flushing while save #1 is in flight
    const flushPromise = flushSession(refs, {
      canPersist: () => true,
      persist
    });

    // Concurrent edit arrives before save #1 finishes
    const seq2 = ++refs.seqRef.current;
    refs.pendingRef.current = true;
    refs.timerRef.current = setTimeout(() => {
      refs.timerRef.current = null;
      void runTrackedPersist(refs, seq2, persist);
    }, 600);

    // Save #1 finishes and aborts on seq mismatch; flush loop must pick up seq #2
    gate1.resolve();
    const flushed = await flushPromise;

    expect(flushed).toEqual({ id: "proj-1", revision: 2 });
    expect(savedRevs).toEqual([2]);
    expect(refs.pendingRef.current).toBe(false);
    expect(refs.timerRef.current).toBeNull();
    expect(refs.inFlightRef.current).toBeNull();
  });

  it("respects active drawing deferral without spinning or clearing the deferral timer", async () => {
    vi.useFakeTimers();
    const refs = createRefs();
    let drawing = true;

    const persist = vi.fn(async (seq: number) => {
      if (drawing) {
        refs.timerRef.current = setTimeout(() => {
          refs.timerRef.current = null;
          void runTrackedPersist(refs, seq, persist);
        }, 400);
        return null;
      }
      refs.pendingRef.current = false;
      return { id: "proj-1", revision: seq };
    });

    // Case 1: pending with no timer yet while drawing
    refs.seqRef.current = 1;
    refs.pendingRef.current = true;

    const firstFlush = await flushSession(refs, {
      canPersist: () => true,
      persist,
      isDrawing: () => drawing
    });

    expect(firstFlush).toBeNull();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(refs.timerRef.current).not.toBeNull();
    expect(refs.pendingRef.current).toBe(true);

    // Case 2: timer already armed while still drawing -> exits immediately without calling persist
    const secondFlush = await flushSession(refs, {
      canPersist: () => true,
      persist,
      isDrawing: () => drawing
    });

    expect(secondFlush).toBeNull();
    expect(persist).toHaveBeenCalledTimes(1);
    expect(refs.timerRef.current).not.toBeNull();

    // Once drawing stops, flush succeeds immediately
    drawing = false;
    const thirdFlush = await flushSession(refs, {
      canPersist: () => true,
      persist,
      isDrawing: () => drawing
    });

    expect(thirdFlush).toEqual({ id: "proj-1", revision: 1 });
    expect(persist).toHaveBeenCalledTimes(2);
    expect(refs.pendingRef.current).toBe(false);
    expect(refs.timerRef.current).toBeNull();
  });

  it("does not clobber newer in-flight save when an older save is cancelled", async () => {
    const refs = createRefs();
    const gate1 = createDeferred<void>();
    const gate2 = createDeferred<void>();

    const persist = vi.fn(async (seq: number) => {
      if (seq === 1) await gate1.promise;
      if (seq === 2) await gate2.promise;
      if (seq !== refs.seqRef.current) return null;
      refs.pendingRef.current = false;
      return { id: "proj-1", revision: seq };
    });

    refs.seqRef.current = 1;
    refs.pendingRef.current = true;
    const p1 = runTrackedPersist(refs, 1, persist);

    // Simulate deleteSavedProject / handleClearSavedSession cancelling save #1
    cancelPendingAutosave(refs);
    expect(refs.seqRef.current).toBe(2);
    expect(refs.pendingRef.current).toBe(false);
    expect(refs.inFlightRef.current).toBeNull();

    // A new save (#2) starts before save #1 resolves
    refs.pendingRef.current = true;
    const p2 = runTrackedPersist(refs, 2, persist);
    expect(refs.inFlightRef.current).toBe(p2);

    // Save #1 finishes now — must NOT clear refs.inFlightRef.current (which holds p2)
    gate1.resolve();
    await p1;
    expect(refs.inFlightRef.current).toBe(p2);

    // Save #2 finishes and clears refs.inFlightRef.current
    gate2.resolve();
    const res2 = await p2;
    expect(res2).toEqual({ id: "proj-1", revision: 2 });
    expect(refs.inFlightRef.current).toBeNull();
  });

  describe("kickoffSessionFlush (goHome)", () => {
    it("skips persistence on clean navigation", () => {
      const refs = createRefs();
      const persist = vi.fn(async (seq: number) => ({ id: "proj-1", revision: seq }));

      const started = kickoffSessionFlush(refs, {
        canPersist: () => true,
        persist
      });

      expect(started).toBeNull();
      expect(persist).not.toHaveBeenCalled();
      expect(refs.seqRef.current).toBe(0);
    });

    it("clears active debounce timer and starts persisting synchronously before refs are cleared", async () => {
      vi.useFakeTimers();
      const refs = createRefs();
      let activeDocId: string | null = "proj-1";
      let capturedDocId: string | null = null;

      const persist = vi.fn(async (seq: number) => {
        // Must capture activeDocId synchronously before goHome clears it
        capturedDocId = activeDocId;
        await Promise.resolve();
        refs.pendingRef.current = false;
        return capturedDocId ? { id: capturedDocId, revision: seq } : null;
      });

      refs.seqRef.current = 1;
      refs.pendingRef.current = true;
      refs.timerRef.current = setTimeout(() => {
        refs.timerRef.current = null;
        void runTrackedPersist(refs, 1, persist);
      }, 600);

      const started = kickoffSessionFlush(refs, {
        canPersist: () => Boolean(activeDocId),
        persist
      });
      // Simulate goHome immediately clearing active document refs synchronously
      activeDocId = null;

      expect(refs.timerRef.current).toBeNull();
      expect(persist).toHaveBeenCalledTimes(1);
      expect(persist).toHaveBeenCalledWith(1);
      expect(capturedDocId).toBe("proj-1");

      const result = await started;
      expect(result).toEqual({ id: "proj-1", revision: 1 });
      expect(refs.inFlightRef.current).toBeNull();
    });

    it("lets an in-flight save finish without cancelling it when no timer is queued", async () => {
      const refs = createRefs();
      const gate = createDeferred<void>();
      const persist = vi.fn(async (seq: number) => {
        await gate.promise;
        if (seq !== refs.seqRef.current) return null;
        refs.pendingRef.current = false;
        return { id: "proj-1", revision: seq };
      });

      refs.seqRef.current = 1;
      refs.pendingRef.current = true;
      const inFlight = runTrackedPersist(refs, 1, persist);

      const returned = kickoffSessionFlush(refs, {
        canPersist: () => true,
        persist
      });

      expect(returned).toBe(inFlight);
      expect(refs.seqRef.current).toBe(1);
      expect(persist).toHaveBeenCalledTimes(1);

      gate.resolve();
      expect(await returned).toEqual({ id: "proj-1", revision: 1 });
    });
  });

  describe("resolveSessionForExport", () => {
    it("exports a clean active session from memory with 0 writes and 0 reads", async () => {
      const refs = createRefs();
      const saveSessionRecord = vi.fn();
      const loadSessionById = vi.fn();
      const buildActive = vi.fn(async () => ({ id: "active-1", revision: 5 }));

      const session = await resolveSessionForExport({
        id: "active-1",
        activeDocId: "active-1",
        flushActive: () =>
          flushSession(refs, {
            canPersist: () => true,
            persist: async seq => {
              saveSessionRecord(seq);
              return { id: "active-1", revision: seq };
            }
          }),
        buildActive,
        loadInactive: loadSessionById
      });

      expect(session).toEqual({ id: "active-1", revision: 5 });
      expect(saveSessionRecord).not.toHaveBeenCalled();
      expect(loadSessionById).not.toHaveBeenCalled();
      expect(buildActive).toHaveBeenCalledTimes(1);
    });

    it("reuses the flushed session for a dirty active export with 1 write and 0 reads", async () => {
      vi.useFakeTimers();
      const refs = createRefs();
      const saveSessionRecord = vi.fn();
      const loadSessionById = vi.fn();
      const buildActive = vi.fn(async () => ({ id: "active-1", revision: 99 }));

      refs.seqRef.current = 1;
      refs.pendingRef.current = true;
      refs.timerRef.current = setTimeout(() => {}, 600);

      const session = await resolveSessionForExport({
        id: "active-1",
        activeDocId: "active-1",
        flushActive: () =>
          flushSession(refs, {
            canPersist: () => true,
            persist: async seq => {
              saveSessionRecord(seq);
              refs.pendingRef.current = false;
              return { id: "active-1", revision: seq };
            }
          }),
        buildActive,
        loadInactive: loadSessionById
      });

      expect(session).toEqual({ id: "active-1", revision: 1 });
      expect(saveSessionRecord).toHaveBeenCalledTimes(1);
      expect(loadSessionById).not.toHaveBeenCalled();
      expect(buildActive).not.toHaveBeenCalled();
    });

    it("exports a deleted active project from memory without writing or reading IndexedDB", async () => {
      const refs = createRefs();
      const saveSessionRecord = vi.fn();
      const loadSessionById = vi.fn();
      const buildActive = vi.fn(async () => ({ id: "deleted-active", revision: 3 }));
      const deletedActiveProject = true;

      const session = await resolveSessionForExport({
        id: "deleted-active",
        activeDocId: "deleted-active",
        flushActive: () =>
          flushSession(refs, {
            canPersist: () => !deletedActiveProject,
            persist: async seq => {
              saveSessionRecord(seq);
              return { id: "deleted-active", revision: seq };
            }
          }),
        buildActive,
        loadInactive: loadSessionById
      });

      expect(session).toEqual({ id: "deleted-active", revision: 3 });
      expect(saveSessionRecord).not.toHaveBeenCalled();
      expect(loadSessionById).not.toHaveBeenCalled();
      expect(buildActive).toHaveBeenCalledTimes(1);
    });

    it("loads inactive projects from IndexedDB unchanged without flushing the active session", async () => {
      const flushActive = vi.fn(async () => ({ id: "active-1", revision: 1 }));
      const buildActive = vi.fn(async () => ({ id: "active-1", revision: 1 }));
      const loadSessionById = vi.fn(async (id: string) => ({ id, revision: 7 }));

      const session = await resolveSessionForExport({
        id: "inactive-2",
        activeDocId: "active-1",
        flushActive,
        buildActive,
        loadInactive: loadSessionById
      });

      expect(session).toEqual({ id: "inactive-2", revision: 7 });
      expect(flushActive).not.toHaveBeenCalled();
      expect(buildActive).not.toHaveBeenCalled();
      expect(loadSessionById).toHaveBeenCalledTimes(1);
      expect(loadSessionById).toHaveBeenCalledWith("inactive-2");
    });
  });

  describe("App.tsx integration regression guards", () => {
    const appSource = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");

    it("wires flushActiveSession, goHome, and exportProjectArchiveById through sessionFlush helpers", () => {
      const flushStart = appSource.indexOf("const flushActiveSession = useCallback(");
      const flushEnd = appSource.indexOf("const scheduleAutosave = useCallback(", flushStart);
      expect(flushStart).toBeGreaterThan(-1);
      expect(flushEnd).toBeGreaterThan(flushStart);
      const flushBody = appSource.slice(flushStart, flushEnd);
      expect(flushBody).toContain("flushSession(autosaveRefs");
      expect(flushBody).not.toContain("++autosaveSeqRef.current");

      const goHomeStart = appSource.indexOf("const goHome = useCallback(");
      const goHomeEnd = appSource.indexOf("disposePreviewContext();", goHomeStart);
      expect(goHomeStart).toBeGreaterThan(-1);
      expect(goHomeEnd).toBeGreaterThan(goHomeStart);
      const goHomeBody = appSource.slice(goHomeStart, goHomeEnd);
      expect(goHomeBody).toContain("kickoffSessionFlush(autosaveRefs");
      expect(goHomeBody).not.toContain("++autosaveSeqRef.current");

      const exportStart = appSource.indexOf("async function exportProjectArchiveById(");
      const exportEnd = appSource.indexOf("async function exportCurrentProjectArchive(", exportStart);
      expect(exportStart).toBeGreaterThan(-1);
      expect(exportEnd).toBeGreaterThan(exportStart);
      const exportBody = appSource.slice(exportStart, exportEnd);
      expect(exportBody).toContain("resolveSessionForExport(");
      expect(exportBody).toContain("buildActivePersistedSession()");
      expect(exportBody).not.toContain("await loadSessionById(id)");
    });
  });
});

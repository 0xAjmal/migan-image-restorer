import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createVersionedCanvasBlobCache,
  type CanvasBlobEncoder
} from "./canvasBlobCache";

function createFakeCanvas(width: number, height: number, tag = "v0"): HTMLCanvasElement & { tag: string } {
  return { width, height, tag } as unknown as HTMLCanvasElement & { tag: string };
}

function createDeferred<T>() {
  let resolvePromise!: (value: T) => void;
  let rejectPromise!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

describe("createVersionedCanvasBlobCache", () => {
  it("returns undefined and never invokes encoder when canvas is null", async () => {
    const encode = vi.fn<CanvasBlobEncoder>(async () => new Blob(["png"], { type: "image/png" }));
    const cache = createVersionedCanvasBlobCache(encode);

    expect(cache.getCanvas()).toBeNull();
    expect(cache.getCachedBlob()).toBeUndefined();
    expect(await cache.getOrEncode("image/png")).toBeUndefined();
    expect(encode).not.toHaveBeenCalled();
  });

  it("caches encoded blobs on unchanged canvases across repeated autosaves", async () => {
    const canvas = createFakeCanvas(3840, 2160, "initial");
    const encodedBlob = new Blob(["encoded-png"], { type: "image/png" });
    const encode = vi.fn<CanvasBlobEncoder>(async () => encodedBlob);
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(canvas);
    expect(cache.getCachedBlob()).toBeUndefined();

    const first = await cache.getOrEncode("image/png");
    const second = await cache.getOrEncode("image/png");
    const third = await cache.getOrEncode("image/png");

    expect(first).toBe(encodedBlob);
    expect(second).toBe(encodedBlob);
    expect(third).toBe(encodedBlob);
    expect(cache.getCachedBlob()).toBe(encodedBlob);
    expect(encode).toHaveBeenCalledTimes(1);
    expect(encode).toHaveBeenCalledWith(canvas, "image/png");
  });

  it("invalidates cached blob on in-place pixel mutation via invalidate() (pushCommand compaction)", async () => {
    const canvas = createFakeCanvas(1920, 1080, "v1");
    let encodeCount = 0;
    const encode = vi.fn<CanvasBlobEncoder>(async target => {
      encodeCount += 1;
      const tagged = target as HTMLCanvasElement & { tag: string };
      return new Blob([`${tagged.tag}#${encodeCount}`], { type: "image/png" });
    });
    const cache = createVersionedCanvasBlobCache(encode);

    const v1 = cache.set(canvas);
    const blob1 = await cache.getOrEncode("image/png");
    expect(await blob1!.text()).toBe("v1#1");
    expect(encode).toHaveBeenCalledTimes(1);

    // Simulate in-place stepMaskCommand mutation on the same checkpoint canvas
    canvas.tag = "v2-compacted";
    const v2 = cache.invalidate();
    expect(v2).toBeGreaterThan(v1);
    expect(cache.getCachedBlob()).toBeUndefined();

    const blob2 = await cache.getOrEncode("image/png");
    expect(await blob2!.text()).toBe("v2-compacted#2");
    expect(encode).toHaveBeenCalledTimes(2);

    // Subsequent autosave without further mutation hits cache
    const blob2Cached = await cache.getOrEncode("image/png");
    expect(blob2Cached).toBe(blob2);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("invalidates cached blob when set() receives the same canvas reference (materializeFullResCutout)", async () => {
    const cutoutCanvas = createFakeCanvas(3840, 2160, "cutout-feather-0");
    let seq = 0;
    const encode = vi.fn<CanvasBlobEncoder>(async target => {
      seq += 1;
      const tagged = target as HTMLCanvasElement & { tag: string };
      return new Blob([`${tagged.tag}#${seq}`], { type: "image/png" });
    });
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(cutoutCanvas);
    const first = await cache.getOrEncode("image/png");
    expect(await first!.text()).toBe("cutout-feather-0#1");

    // Re-materializing cutout rewrites cutoutPreviewCanvasRef.current in place and re-assigns it
    cutoutCanvas.tag = "cutout-feather-4";
    cache.set(cutoutCanvas);
    expect(cache.getCachedBlob()).toBeUndefined();

    const second = await cache.getOrEncode("image/png");
    expect(await second!.text()).toBe("cutout-feather-4#2");
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("does not store stale blob when canvas is invalidated mid-encode", async () => {
    const canvas = createFakeCanvas(2048, 2048, "before");
    const firstEncode = createDeferred<Blob>();
    const freshBlob = new Blob(["fresh-pixels"], { type: "image/png" });
    let call = 0;

    const encode = vi.fn<CanvasBlobEncoder>(async () => {
      call += 1;
      if (call === 1) return firstEncode.promise;
      return freshBlob;
    });
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(canvas);
    const inflightPromise = cache.getOrEncode("image/png");

    // Mutate in place before first encode resolves
    canvas.tag = "after";
    cache.invalidate();

    const staleBlob = new Blob(["stale-pixels"], { type: "image/png" });
    firstEncode.resolve(staleBlob);
    expect(await inflightPromise).toBe(staleBlob);

    // Cache must NOT have stored staleBlob
    expect(cache.getCachedBlob()).toBeUndefined();

    // Next autosave encodes fresh pixels and caches them
    const latest = await cache.getOrEncode("image/png");
    expect(latest).toBe(freshBlob);
    expect(cache.getCachedBlob()).toBe(freshBlob);
    expect(encode).toHaveBeenCalledTimes(2);
  });

  it("does not store stale blob when canvas is replaced or cleared mid-encode", async () => {
    const canvasA = createFakeCanvas(1024, 1024, "A");
    const deferred = createDeferred<Blob>();
    const encode = vi.fn<CanvasBlobEncoder>(async () => deferred.promise);
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(canvasA);
    const pending = cache.getOrEncode("image/png");

    // Clear canvas while encoding is in flight
    cache.clear();
    expect(cache.getCanvas()).toBeNull();
    expect(cache.getCachedBlob()).toBeUndefined();

    deferred.resolve(new Blob(["stale-A"], { type: "image/png" }));
    await pending;

    expect(cache.getCanvas()).toBeNull();
    expect(cache.getCachedBlob()).toBeUndefined();
    expect(await cache.getOrEncode("image/png")).toBeUndefined();
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it("seeds cache on session restore so first autosave performs zero redundant encodes", async () => {
    const restoredCheckpoint = createFakeCanvas(3840, 2160, "restored-cp");
    const restoredCheckpointBlob = new Blob(["persisted-cp-png"], { type: "image/png" });
    const restoredResult = createFakeCanvas(3840, 2160, "restored-res");
    const restoredResultBlob = new Blob(["persisted-res-png"], { type: "image/png" });

    const encode = vi.fn<CanvasBlobEncoder>(async () => new Blob(["unexpected"], { type: "image/png" }));
    const checkpointCache = createVersionedCanvasBlobCache(encode);
    const resultCache = createVersionedCanvasBlobCache(encode);

    checkpointCache.set(restoredCheckpoint, restoredCheckpointBlob);
    resultCache.set(restoredResult, restoredResultBlob);

    // Repeated autosaves reuse both seeded blobs with zero encodes
    for (let i = 0; i < 3; i += 1) {
      expect(await checkpointCache.getOrEncode("image/png")).toBe(restoredCheckpointBlob);
      expect(await resultCache.getOrEncode("image/png")).toBe(restoredResultBlob);
    }
    expect(encode).not.toHaveBeenCalled();
  });

  it("clears cached blob whenever canvas becomes null even if a seeded blob is passed", async () => {
    const canvas = createFakeCanvas(512, 512);
    const seeded = new Blob(["seeded"], { type: "image/png" });
    const encode = vi.fn<CanvasBlobEncoder>(async () => seeded);
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(canvas, seeded);
    expect(cache.getCachedBlob()).toBe(seeded);

    cache.set(null, seeded);
    expect(cache.getCanvas()).toBeNull();
    expect(cache.getCachedBlob()).toBeUndefined();
    expect(await cache.getOrEncode("image/png")).toBeUndefined();
    expect(encode).not.toHaveBeenCalled();
  });

  it("preserves cached checkpoint blob across undoEdit/redoEdit maskHistory round-trips", async () => {
    const cpCanvas = createFakeCanvas(2560, 1440, "state-0-cp");
    const encodedCp = new Blob(["state-0-cp-png"], { type: "image/png" });
    const encode = vi.fn<CanvasBlobEncoder>(async () => encodedCp);
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(cpCanvas);
    expect(await cache.getOrEncode("image/png")).toBe(encodedCp);
    expect(encode).toHaveBeenCalledTimes(1);

    // saveActiveMaskHistory captures both checkpointMask and checkpointBlob
    const savedHistory = {
      checkpointMask: cache.getCanvas(),
      checkpointBlob: cache.getCachedBlob()
    };

    // Pushing a new document state clears checkpointMask
    cache.set(null);
    expect(cache.getCachedBlob()).toBeUndefined();

    // undoEdit restores checkpointMask and checkpointBlob via loadWorkingCanvas
    cache.set(savedHistory.checkpointMask, savedHistory.checkpointBlob);
    expect(await cache.getOrEncode("image/png")).toBe(encodedCp);
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it("propagates encoder errors without poisoning the cache", async () => {
    const canvas = createFakeCanvas(800, 600);
    const okBlob = new Blob(["ok"], { type: "image/png" });
    let attempt = 0;
    const encode = vi.fn<CanvasBlobEncoder>(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("encode failed");
      return okBlob;
    });
    const cache = createVersionedCanvasBlobCache(encode);

    cache.set(canvas);
    await expect(cache.getOrEncode("image/png")).rejects.toThrow("encode failed");
    expect(cache.getCachedBlob()).toBeUndefined();

    expect(await cache.getOrEncode("image/png")).toBe(okBlob);
    expect(cache.getCachedBlob()).toBe(okBlob);
    expect(encode).toHaveBeenCalledTimes(2);
  });
});

describe("archive export single-flush guard regression", () => {
  it("invokes flushActiveSession once per export and respects busy/projectBusyId guard", async () => {
    let busy = false;
    let projectBusyId: string | null = null;
    const activeDocId = "project-42";

    const flushActiveSession = vi.fn(async () => {});
    const loadSessionById = vi.fn(async (id: string) => ({ id }));
    const serializeProjectArchive = vi.fn(async () => new Blob(["kroma"]));

    async function exportProjectArchiveById(id: string) {
      if (busy || projectBusyId) return;
      projectBusyId = id;
      try {
        if (id === activeDocId) {
          await flushActiveSession();
        }
        const session = await loadSessionById(id);
        if (!session) return;
        await serializeProjectArchive();
      } finally {
        projectBusyId = null;
      }
    }

    async function exportCurrentProjectArchive() {
      if (!activeDocId) return;
      await exportProjectArchiveById(activeDocId);
    }

    await exportCurrentProjectArchive();
    expect(flushActiveSession).toHaveBeenCalledTimes(1);
    expect(loadSessionById).toHaveBeenCalledTimes(1);
    expect(serializeProjectArchive).toHaveBeenCalledTimes(1);

    // When busy is true, neither flushActiveSession nor loadSessionById should run
    busy = true;
    await exportCurrentProjectArchive();
    expect(flushActiveSession).toHaveBeenCalledTimes(1);
    expect(loadSessionById).toHaveBeenCalledTimes(1);

    // When another project export is in progress, guard blocks flushActiveSession too
    busy = false;
    projectBusyId = "other-project";
    await exportCurrentProjectArchive();
    expect(flushActiveSession).toHaveBeenCalledTimes(1);
  });
});

describe("App.tsx integration invariants", () => {
  const appSource = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");

  it("routes all checkpointMaskRef and resultCanvasRef writes through setter helpers", () => {
    const directCheckpointWrites = [...appSource.matchAll(/checkpointMaskRef\.current\s*=(?!=)/g)];
    const directResultWrites = [...appSource.matchAll(/resultCanvasRef\.current\s*=(?!=)/g)];

    // Only the single assignment inside setCheckpointMask / setResultCanvas should exist
    expect(directCheckpointWrites).toHaveLength(1);
    expect(directResultWrites).toHaveLength(1);
    expect(appSource).toContain("const setCheckpointMask = useCallback(");
    expect(appSource).toContain("const invalidateCheckpointMaskBlob = useCallback(");
    expect(appSource).toContain("const setResultCanvas = useCallback(");
  });

  it("uses versioned blob caches in persistActiveSession and preserves autosaveSeqRef guards", () => {
    const persistStart = appSource.indexOf("const persistActiveSession = useCallback(");
    const persistEnd = appSource.indexOf("const flushActiveSession = useCallback(", persistStart);
    expect(persistStart).toBeGreaterThan(-1);
    expect(persistEnd).toBeGreaterThan(persistStart);

    const persistBody = appSource.slice(persistStart, persistEnd);
    expect(persistBody).toContain('checkpointBlobCacheRef.current.getOrEncode("image/png")');
    expect(persistBody).toContain('resultBlobCacheRef.current.getOrEncode("image/png")');
    expect(persistBody).not.toContain("canvasToBlob(checkpointMaskRef.current");
    expect(persistBody).not.toContain("canvasToBlob(resultCanvasRef.current");
    expect(persistBody).toContain("if (seq !== autosaveSeqRef.current) return;");
  });

  it("invalidates caches on pushCommand compaction and materializeFullResCutout", () => {
    const pushStart = appSource.indexOf("const pushCommand = useCallback(");
    const pushEnd = appSource.indexOf("const clearActiveSeed = useCallback(", pushStart);
    const pushBody = appSource.slice(pushStart, pushEnd);
    expect(pushBody).toContain("setCheckpointMask(cp)");
    expect(pushBody).toContain("invalidateCheckpointMaskBlob()");

    const cutoutStart = appSource.indexOf("const materializeFullResCutout = useCallback(");
    const cutoutEnd = appSource.indexOf("}, [setResultCanvas]);", cutoutStart);
    expect(cutoutStart).toBeGreaterThan(-1);
    expect(cutoutEnd).toBeGreaterThan(cutoutStart);
    const cutoutBody = appSource.slice(cutoutStart, cutoutEnd);
    expect(cutoutBody).toContain("setResultCanvas(cutoutPreviewCanvasRef.current)");
  });

  it("seeds both caches in restorePersistedSession and round-trips checkpointBlob in maskHistory", () => {
    const restoreStart = appSource.indexOf("async function restorePersistedSession(");
    const restoreEnd = appSource.indexOf("async function openSavedProject(", restoreStart);
    const restoreBody = appSource.slice(restoreStart, restoreEnd);
    expect(restoreBody).toContain("session.document.mask.checkpointBlob");
    expect(restoreBody).toContain("setResultCanvas(decoded.result, session.result.blob)");

    const saveMaskStart = appSource.indexOf("const saveActiveMaskHistory = useCallback(");
    const saveMaskEnd = appSource.indexOf("const loadWorkingCanvas = useCallback(", saveMaskStart);
    const saveMaskBody = appSource.slice(saveMaskStart, saveMaskEnd);
    expect(saveMaskBody).toContain("checkpointBlob: checkpointBlobCacheRef.current.getCachedBlob()");
  });

  it("delegates exportCurrentProjectArchive directly to exportProjectArchiveById without duplicate flush", () => {
    const fnStart = appSource.indexOf("async function exportCurrentProjectArchive()");
    const fnEnd = appSource.indexOf("async function importKromaArchive(", fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);

    const fnBody = appSource.slice(fnStart, fnEnd);
    expect(fnBody).toContain("exportProjectArchiveById(docRef.current.id)");
    expect(fnBody).not.toContain("flushActiveSession");
  });
});

describe("4K autosave benchmark (before vs after)", () => {
  it("eliminates redundant 4K PNG encodes across repeated autosaves and improves autosave duration", async () => {
    const WIDTH = 3840;
    const HEIGHT = 2160;
    const RGBA_BYTES = WIDTH * HEIGHT * 4; // 33,177,600 bytes per 4K canvas
    const AUTOSAVE_RUNS = 8;

    const checkpointRgba = new Uint8Array(RGBA_BYTES);
    const resultRgba = new Uint8Array(RGBA_BYTES);
    checkpointRgba[0] = 255;
    resultRgba[0] = 128;

    const checkpointCanvas = Object.assign(createFakeCanvas(WIDTH, HEIGHT, "4k-cp"), {
      rgba: checkpointRgba
    });
    const resultCanvas = Object.assign(createFakeCanvas(WIDTH, HEIGHT, "4k-res"), {
      rgba: resultRgba
    });

    // Simulate the linear pixel-pass cost of encoding a 4K canvas to PNG
    let uncachedCalls = 0;
    let cachedCalls = 0;
    const simulate4kCanvasToBlob = async (
      canvas: HTMLCanvasElement,
      counter: "uncached" | "cached"
    ): Promise<Blob> => {
      if (counter === "uncached") uncachedCalls += 1;
      else cachedCalls += 1;
      const rgba = (canvas as unknown as { rgba: Uint8Array }).rgba;
      let checksum = 0;
      for (let i = 0; i < rgba.length; i += 64) {
        checksum = (checksum + rgba[i]) | 0;
      }
      return new Blob([new Uint8Array([checksum & 0xff])], { type: "image/png" });
    };

    // Baseline (before): unconditional canvasToBlob on every autosave
    const t0 = performance.now();
    for (let i = 0; i < AUTOSAVE_RUNS; i += 1) {
      await simulate4kCanvasToBlob(checkpointCanvas, "uncached");
      await simulate4kCanvasToBlob(resultCanvas, "uncached");
    }
    const uncachedMs = performance.now() - t0;

    // Optimized (after): versioned blob caches encode once and reuse on unchanged saves
    const checkpointCache = createVersionedCanvasBlobCache(c =>
      simulate4kCanvasToBlob(c, "cached")
    );
    const resultCache = createVersionedCanvasBlobCache(c =>
      simulate4kCanvasToBlob(c, "cached")
    );
    checkpointCache.set(checkpointCanvas);
    resultCache.set(resultCanvas);

    const t1 = performance.now();
    for (let i = 0; i < AUTOSAVE_RUNS; i += 1) {
      await checkpointCache.getOrEncode("image/png");
      await resultCache.getOrEncode("image/png");
    }
    const cachedMs = performance.now() - t1;

    // Restored session (seeded): zero encodes across all AUTOSAVE_RUNS
    let seededCalls = 0;
    const seededCheckpointCache = createVersionedCanvasBlobCache(async () => {
      seededCalls += 1;
      return new Blob(["unexpected"], { type: "image/png" });
    });
    const seededResultCache = createVersionedCanvasBlobCache(async () => {
      seededCalls += 1;
      return new Blob(["unexpected"], { type: "image/png" });
    });
    seededCheckpointCache.set(checkpointCanvas, new Blob(["seeded-cp"], { type: "image/png" }));
    seededResultCache.set(resultCanvas, new Blob(["seeded-res"], { type: "image/png" }));

    for (let i = 0; i < AUTOSAVE_RUNS; i += 1) {
      await seededCheckpointCache.getOrEncode("image/png");
      await seededResultCache.getOrEncode("image/png");
    }

    console.info(
      `[4K autosave benchmark] ${AUTOSAVE_RUNS} saves: uncached=${uncachedCalls} encodes (${uncachedMs.toFixed(2)} ms), cached=${cachedCalls} encodes (${cachedMs.toFixed(2)} ms), restored-seeded=${seededCalls} encodes`
    );

    expect(uncachedCalls).toBe(AUTOSAVE_RUNS * 2);
    expect(cachedCalls).toBe(2);
    expect(seededCalls).toBe(0);
    expect(cachedMs).toBeLessThan(uncachedMs);
  });
});

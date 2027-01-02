import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  MAX_EDIT_STATES,
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type PersistedEditState,
  type PersistedSession
} from "../types/document";
import {
  beginHistoryStep,
  buildLazyDocEditStates,
  clampEditStateIndex,
  createHistoryNavState,
  decodeActiveArchiveBlobs,
  decodeActiveSessionBlobs,
  hydrateDocEditState,
  invalidateHistoryNav,
  isHistoryNavRequestCurrent,
  serializeDocEditStates,
  type DocEditState
} from "./editStateHistory";
import {
  deserializeProjectArchive,
  MAX_ARCHIVE_TOTAL_PIXELS,
  ProjectArchiveError,
  serializeProjectArchive
} from "./projectArchive";
import { ImagePixelLimitError } from "./sessionStorage";

function createFakeCanvas(width: number, height: number, tag: string): HTMLCanvasElement {
  return { width, height, tag } as unknown as HTMLCanvasElement;
}

function createMinimalPngBytes(width: number, height: number): Uint8Array {
  // Minimal valid PNG signature + IHDR chunk (enough for readImageBlobDimensions)
  const buf = new Uint8Array(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

function makeTaggedBlob(tag: string, width = 640, height = 480): Blob {
  const png = createMinimalPngBytes(width, height);
  const tagBytes = new TextEncoder().encode(tag);
  const combined = new Uint8Array(png.length + tagBytes.length);
  combined.set(png, 0);
  combined.set(tagBytes, png.length);
  return new Blob([combined], { type: "image/png" });
}

function makePersistedSession(
  stateCount: number,
  activeIdx: number,
  options?: {
    width?: number;
    height?: number;
    withCheckpoint?: boolean;
    withResult?: boolean;
    withThumbnail?: boolean;
  }
): PersistedSession {
  const width = options?.width ?? 640;
  const height = options?.height ?? 480;
  const editStates: PersistedEditState[] = Array.from({ length: stateCount }, (_, i) => ({
    imageBlob: makeTaggedBlob(`state-${i}`, width, height),
    width,
    height,
    crop: i === 2 ? { x: 10, y: 10, w: width - 20, h: height - 20 } : undefined,
    op: i === 0 ? undefined : { id: `op-${i}`, kind: "enhance", label: `Edit ${i}`, scale: 1 }
  }));

  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: "proj-test-1",
    savedAt: 1_700_000_000_000,
    workspace: "restore",
    document: {
      id: "proj-test-1",
      original: {
        fileName: "photo.png",
        width,
        height,
        format: "image/png"
      },
      working: { width, height },
      operations: editStates.map(s => s.op).filter((x): x is NonNullable<typeof x> => Boolean(x)),
      mask: {
        commands: [],
        commandIdx: 0,
        checkpointBlob: options?.withCheckpoint ? makeTaggedBlob("checkpoint", width, height) : undefined
      }
    },
    editStates,
    editStateIdx: activeIdx,
    result: options?.withResult
      ? {
          blob: makeTaggedBlob("result", width, height),
          width,
          height,
          showResult: true
        }
      : undefined,
    thumbnailBlob: options?.withThumbnail ? makeTaggedBlob("thumb", 96, 72) : undefined,
    imgInfo: `${width} × ${height} PNG`
  };
}

describe("clampEditStateIndex", () => {
  it("clamps negative, in-range, out-of-bounds, and empty counts", () => {
    expect(clampEditStateIndex(0, 0)).toBe(-1);
    expect(clampEditStateIndex(-5, 15)).toBe(0);
    expect(clampEditStateIndex(7, 15)).toBe(7);
    expect(clampEditStateIndex(99, 15)).toBe(14);
  });
});

describe("decodeActiveSessionBlobs (openSavedProject)", () => {
  it("decodes only the active edit state plus checkpoint and result concurrently for a 15-state project", async () => {
    const session = makePersistedSession(MAX_EDIT_STATES, 10, {
      width: 3840,
      height: 2160,
      withCheckpoint: true,
      withResult: true
    });

    const decodedBlobs: Blob[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const decodeBlob = vi.fn(async (blob: Blob, maxPixels?: number) => {
      expect(maxPixels).toBe(MAX_SOURCE_PIXELS);
      decodedBlobs.push(blob);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight -= 1;
      return createFakeCanvas(3840, 2160, `decoded-${decodedBlobs.length}`);
    });

    const decoded = await decodeActiveSessionBlobs(session, decodeBlob, MAX_SOURCE_PIXELS);

    // 1 active edit state + 1 checkpoint + 1 result = 3 decodes (not 17!)
    expect(decodeBlob).toHaveBeenCalledTimes(3);
    expect(decoded.activeIdx).toBe(10);
    expect(decodedBlobs).toEqual([
      session.editStates[10].imageBlob,
      session.document.mask.checkpointBlob,
      session.result!.blob
    ]);
    // All 3 decodes ran concurrently via Promise.all
    expect(maxInFlight).toBe(3);
    expect(decoded.activeCanvas).toBeTruthy();
    expect(decoded.checkpoint).toBeTruthy();
    expect(decoded.result).toBeTruthy();
  });

  it("decodes only 1 blob when checkpoint and result are absent", async () => {
    const session = makePersistedSession(MAX_EDIT_STATES, 14);
    const decodeBlob = vi.fn(async () => createFakeCanvas(640, 480, "active"));

    const decoded = await decodeActiveSessionBlobs(session, decodeBlob, MAX_SOURCE_PIXELS);

    expect(decodeBlob).toHaveBeenCalledTimes(1);
    expect(decodeBlob).toHaveBeenCalledWith(session.editStates[14].imageBlob, MAX_SOURCE_PIXELS);
    expect(decoded.checkpoint).toBeNull();
    expect(decoded.result).toBeNull();
  });
});

describe("decodeActiveArchiveBlobs (importKromaArchive)", () => {
  it("validates all 15 edit states in deserializeProjectArchive and decodes only the active state + auxiliary blobs concurrently", async () => {
    const session = makePersistedSession(MAX_EDIT_STATES, 12, {
      width: 640,
      height: 480,
      withCheckpoint: true,
      withResult: true,
      withThumbnail: true
    });

    const archiveBlob = await serializeProjectArchive(session);
    const importedSession = await deserializeProjectArchive(archiveBlob, MAX_SOURCE_PIXELS);
    expect(importedSession.editStates).toHaveLength(MAX_EDIT_STATES);

    const decodedBlobs: Blob[] = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const decodeBlob = vi.fn(async (blob: Blob, maxPixels?: number) => {
      expect(maxPixels).toBe(MAX_SOURCE_PIXELS);
      decodedBlobs.push(blob);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 1));
      inFlight -= 1;
      return createFakeCanvas(640, 480, `archive-${decodedBlobs.length}`);
    });
    const reencodedThumb = new Blob(["reencoded-thumb"], { type: "image/png" });
    const encodeThumbnail = vi.fn(async () => reencodedThumb);

    const decoded = await decodeActiveArchiveBlobs(importedSession, {
      decodeBlob,
      encodeThumbnail,
      maxPixels: MAX_SOURCE_PIXELS,
      maxTotalPixels: MAX_ARCHIVE_TOTAL_PIXELS
    });

    // Only 1 active edit state + checkpoint + result + thumbnail = 4 decodes (not 18!)
    expect(decodeBlob).toHaveBeenCalledTimes(4);
    expect(maxInFlight).toBe(4);
    expect(decoded.activeIdx).toBe(12);
    expect(decodedBlobs).toEqual([
      importedSession.editStates[12].imageBlob,
      importedSession.document.mask.checkpointBlob,
      importedSession.result!.blob,
      importedSession.thumbnailBlob
    ]);
    expect(encodeThumbnail).toHaveBeenCalledTimes(1);
    expect(decoded.thumbnailBlob).toBe(reencodedThumb);
  });

  it("falls back to generating thumbnail from activeCanvas when imported thumbnail fails to decode", async () => {
    const session = makePersistedSession(5, 3, { withThumbnail: true });
    const activeCanvas = createFakeCanvas(640, 480, "active");
    const fallbackThumb = new Blob(["fallback-thumb"], { type: "image/png" });

    const decodeBlob = vi.fn(async (blob: Blob) => {
      if (blob === session.thumbnailBlob) {
        throw new Error("corrupt thumbnail");
      }
      return activeCanvas;
    });
    const encodeThumbnail = vi.fn(async () => fallbackThumb);

    const decoded = await decodeActiveArchiveBlobs(session, {
      decodeBlob,
      encodeThumbnail
    });

    expect(encodeThumbnail).toHaveBeenCalledWith(activeCanvas, 96);
    expect(decoded.thumbnailBlob).toBe(fallbackThumb);
  });

  it("wraps ImagePixelLimitError into ProjectArchiveError", async () => {
    const session = makePersistedSession(3, 1);
    const decodeBlob = vi.fn(async () => {
      throw new ImagePixelLimitError(10000, 10000, MAX_SOURCE_PIXELS);
    });

    await expect(
      decodeActiveArchiveBlobs(session, { decodeBlob })
    ).rejects.toBeInstanceOf(ProjectArchiveError);
  });
});

describe("buildLazyDocEditStates & hydrateDocEditState", () => {
  it("populates active state with decoded canvas and inactive states with null canvas + metadata", () => {
    const session = makePersistedSession(MAX_EDIT_STATES, 9, {
      width: 1920,
      height: 1080,
      withThumbnail: true
    });
    const activeCanvas = createFakeCanvas(1920, 1080, "active-9");

    const { states, activeIdx } = buildLazyDocEditStates(session, activeCanvas);

    expect(activeIdx).toBe(9);
    expect(states).toHaveLength(MAX_EDIT_STATES);
    for (let i = 0; i < states.length; i += 1) {
      expect(states[i].blob).toBe(session.editStates[i].imageBlob);
      expect(states[i].width).toBe(1920);
      expect(states[i].height).toBe(1080);
      if (i === 9) {
        expect(states[i].canvas).toBe(activeCanvas);
        expect(states[i].thumbBlob).toBe(session.thumbnailBlob);
      } else {
        expect(states[i].canvas).toBeNull();
        expect(states[i].thumbBlob).toBeUndefined();
      }
    }
  });

  it("hydrates an inactive entry once on demand, caches entry.canvas, and deduplicates concurrent decodes", async () => {
    const session = makePersistedSession(4, 3);
    const { states } = buildLazyDocEditStates(session, createFakeCanvas(640, 480, "active-3"));
    const target = states[1];
    expect(target.canvas).toBeNull();

    const decodedCanvas = createFakeCanvas(640, 480, "decoded-1");
    let resolveDecode!: (c: HTMLCanvasElement) => void;
    const decodeBlob = vi.fn(
      () =>
        new Promise<HTMLCanvasElement>(resolve => {
          resolveDecode = resolve;
        })
    );

    const p1 = hydrateDocEditState(target, decodeBlob, MAX_SOURCE_PIXELS);
    const p2 = hydrateDocEditState(target, decodeBlob, MAX_SOURCE_PIXELS);
    expect(decodeBlob).toHaveBeenCalledTimes(1);

    resolveDecode(decodedCanvas);
    const [c1, c2] = await Promise.all([p1, p2]);
    expect(c1).toBe(decodedCanvas);
    expect(c2).toBe(decodedCanvas);
    expect(target.canvas).toBe(decodedCanvas);

    // Subsequent hydration returns cached canvas with zero additional decodes
    const c3 = await hydrateDocEditState(target, decodeBlob, MAX_SOURCE_PIXELS);
    expect(c3).toBe(decodedCanvas);
    expect(decodeBlob).toHaveBeenCalledTimes(1);
  });

  it("leaves entry.canvas null when hydration fails with ImagePixelLimitError", async () => {
    const session = makePersistedSession(3, 2);
    const { states } = buildLazyDocEditStates(session, createFakeCanvas(640, 480, "active-2"));
    const decodeBlob = vi.fn(async () => {
      throw new ImagePixelLimitError(12000, 12000, MAX_SOURCE_PIXELS);
    });

    await expect(
      hydrateDocEditState(states[0], decodeBlob, MAX_SOURCE_PIXELS)
    ).rejects.toBeInstanceOf(ImagePixelLimitError);
    expect(states[0].canvas).toBeNull();
  });
});

describe("serializeDocEditStates (persistActiveSession)", () => {
  it("persists unhydrated entries using original blob, width, and height with zero decodes and zero encodes", async () => {
    const session = makePersistedSession(MAX_EDIT_STATES, 14, { width: 3840, height: 2160 });
    const { states } = buildLazyDocEditStates(session, createFakeCanvas(3840, 2160, "active-14"));

    const encodeCanvas = vi.fn(async () => new Blob(["unexpected-encode"], { type: "image/png" }));
    const persisted = await serializeDocEditStates(states, { encodeCanvas });

    expect(encodeCanvas).not.toHaveBeenCalled();
    expect(persisted).toHaveLength(MAX_EDIT_STATES);
    for (let i = 0; i < MAX_EDIT_STATES; i += 1) {
      expect(persisted![i].imageBlob).toBe(session.editStates[i].imageBlob);
      expect(persisted![i].width).toBe(3840);
      expect(persisted![i].height).toBe(2160);
      expect(persisted![i].crop).toEqual(session.editStates[i].crop);
      expect(persisted![i].op).toEqual(session.editStates[i].op);
    }
  });

  it("encodes only newly pushed entries that lack a cached blob", async () => {
    const session = makePersistedSession(3, 2);
    const { states } = buildLazyDocEditStates(session, createFakeCanvas(640, 480, "active-2"));
    const pushedCanvas = createFakeCanvas(800, 600, "new-edit");
    states.push({ canvas: pushedCanvas, width: 800, height: 600 });

    const newBlob = new Blob(["encoded-new"], { type: "image/png" });
    const encodeCanvas = vi.fn(async () => newBlob);

    const persisted = await serializeDocEditStates(states, { encodeCanvas });

    expect(encodeCanvas).toHaveBeenCalledTimes(1);
    expect(encodeCanvas).toHaveBeenCalledWith(pushedCanvas, "image/png");
    expect(persisted).toHaveLength(4);
    expect(persisted![3].imageBlob).toBe(newBlob);
    expect(persisted![3].width).toBe(800);
    expect(persisted![3].height).toBe(600);
  });

  it("aborts cleanly when isCancelled returns true", async () => {
    const states: DocEditState[] = [
      { canvas: createFakeCanvas(100, 100, "a"), width: 100, height: 100 }
    ];
    const encodeCanvas = vi.fn(async () => new Blob(["a"]));
    const persisted = await serializeDocEditStates(states, {
      encodeCanvas,
      isCancelled: () => true
    });
    expect(persisted).toBeNull();
    expect(encodeCanvas).not.toHaveBeenCalled();
  });
});

describe("rapid undo/redo navigation cancellation", () => {
  it("cancels superseded async decodes and lands on the final requested history index", async () => {
    const session = makePersistedSession(6, 5);
    const { states } = buildLazyDocEditStates(session, createFakeCanvas(640, 480, "active-5"));
    const nav = createHistoryNavState();
    let currentIdx = 5;
    let currentDocId = 1;
    const appliedIndices: number[] = [];

    const resolvers = new Map<number, (canvas: HTMLCanvasElement) => void>();
    const decodeBlob = vi.fn(
      (blob: Blob) =>
        new Promise<HTMLCanvasElement>(resolve => {
          const idx = states.findIndex(s => s.blob === blob);
          resolvers.set(idx, resolve);
        })
    );

    const triggerStep = async (delta: -1 | 1) => {
      const req = beginHistoryStep(nav, states, currentIdx, currentDocId, delta);
      if (!req) return;
      if (req.targetState.canvas) {
        currentIdx = req.targetIdx;
        appliedIndices.push(req.targetIdx);
        return;
      }
      await hydrateDocEditState(req.targetState, decodeBlob, MAX_SOURCE_PIXELS);
      if (!isHistoryNavRequestCurrent(nav, req, currentDocId, states)) {
        return;
      }
      nav.pendingIdx = null;
      currentIdx = req.targetIdx;
      appliedIndices.push(req.targetIdx);
    };

    // Rapidly trigger 3 undos (5 -> 4 -> 3 -> 2) before any decode resolves
    const p4 = triggerStep(-1);
    const p3 = triggerStep(-1);
    const p2 = triggerStep(-1);

    expect(nav.pendingIdx).toBe(2);
    expect(decodeBlob).toHaveBeenCalledTimes(3);

    // Resolve out of order: 3 first, then 2 (final target), then 4 (stale)
    resolvers.get(3)!(createFakeCanvas(640, 480, "state-3"));
    await p3;
    expect(appliedIndices).toEqual([]); // stale epoch ignored

    resolvers.get(2)!(createFakeCanvas(640, 480, "state-2"));
    await p2;
    expect(appliedIndices).toEqual([2]);
    expect(currentIdx).toBe(2);
    expect(nav.pendingIdx).toBeNull();

    resolvers.get(4)!(createFakeCanvas(640, 480, "state-4"));
    await p4;
    expect(appliedIndices).toEqual([2]); // stale epoch ignored, no canvas flash
    expect(currentIdx).toBe(2);

    // Switching projects cancels any in-flight decode
    const p1 = triggerStep(-1);
    currentDocId += 1;
    invalidateHistoryNav(nav);
    resolvers.get(1)!(createFakeCanvas(640, 480, "state-1"));
    await p1;
    expect(appliedIndices).toEqual([2]);
  });
});

describe("App.tsx lazy history decoding integration regression guards", () => {
  const appSource = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");

  it("does not eagerly loop over session.editStates in openSavedProject", () => {
    const start = appSource.indexOf("async function openSavedProject(");
    const end = appSource.indexOf("function discardActiveDrafts()", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const body = appSource.slice(start, end);
    expect(body).toContain("decodeActiveSessionBlobs(");
    expect(body).not.toContain("for (const state of session.editStates)");
    expect(body).not.toContain("for (let i = 0; i < session.editStates.length");
  });

  it("does not eagerly loop over session.editStates in importKromaArchive", () => {
    const start = appSource.indexOf("async function importKromaArchive(");
    const end = appSource.indexOf("async function handleClearSavedSession()", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const body = appSource.slice(start, end);
    expect(body).toContain("deserializeProjectArchive(");
    expect(body).toContain("decodeActiveArchiveBlobs(");
    expect(body).not.toContain("for (const state of session.editStates)");
    expect(body).not.toContain("for (let i = 0; i < session.editStates.length");
  });

  it("hydrates unhydrated states on demand in undoEdit, redoEdit, and resetCrop and avoids decoding in persistActiveSession", () => {
    const navStart = appSource.indexOf("const navigateEditHistory = useCallback(");
    const navEnd = appSource.indexOf("const redoEdit = useCallback(", navStart);
    expect(navStart).toBeGreaterThan(-1);
    expect(navEnd).toBeGreaterThan(navStart);
    const navBody = appSource.slice(navStart, navEnd);
    expect(navBody).toContain("hydrateDocEditState(");
    expect(navBody).toContain("isHistoryNavRequestCurrent(");

    const resetStart = appSource.indexOf("async function resetCrop()");
    const resetEnd = appSource.indexOf("function cancelCrop()", resetStart);
    expect(resetStart).toBeGreaterThan(-1);
    expect(resetEnd).toBeGreaterThan(resetStart);
    const resetBody = appSource.slice(resetStart, resetEnd);
    expect(resetBody).toContain("hydrateDocEditState(");

    const persistStart = appSource.indexOf("const persistActiveSession = useCallback(");
    const persistEnd = appSource.indexOf("const flushActiveSession = useCallback(", persistStart);
    const persistBody = appSource.slice(persistStart, persistEnd);
    expect(persistBody).toContain("serializeDocEditStates(");
  });
});

describe("15-state 4K project open benchmark (before vs after)", () => {
  it("reduces first-paint edit-state decodes from 15 to 1 and RGBA allocation from 474.6 MiB to 31.6 MiB", async () => {
    const WIDTH = 3840;
    const HEIGHT = 2160;
    const BYTES_PER_4K_CANVAS = WIDTH * HEIGHT * 4; // 33,177,600 bytes (31.64 MiB)
    const session = makePersistedSession(MAX_EDIT_STATES, MAX_EDIT_STATES - 1, {
      width: WIDTH,
      height: HEIGHT,
      withCheckpoint: true,
      withResult: true
    });

    // Simulate decoding a 4K image into a full-resolution RGBA backing store
    let eagerDecodeCount = 0;
    let eagerAllocatedBytes = 0;
    let eagerEditStateAllocatedBytes = 0;
    const simulateEagerDecode = async (blob: Blob, isEditState: boolean): Promise<HTMLCanvasElement> => {
      eagerDecodeCount += 1;
      const rgba = new Uint8Array(BYTES_PER_4K_CANVAS);
      rgba[0] = blob.size & 0xff;
      eagerAllocatedBytes += rgba.byteLength;
      if (isEditState) eagerEditStateAllocatedBytes += rgba.byteLength;
      // Deterministic linear pass simulating decode work
      let checksum = 0;
      for (let i = 0; i < rgba.length; i += 256) {
        checksum = (checksum + rgba[i]) | 0;
      }
      return createFakeCanvas(WIDTH, HEIGHT, `eager-${checksum}`);
    };

    // Baseline (before): serial decode of all 15 edit states + checkpoint + result
    const t0 = performance.now();
    for (const state of session.editStates) {
      await simulateEagerDecode(state.imageBlob, true);
    }
    if (session.document.mask.checkpointBlob) {
      await simulateEagerDecode(session.document.mask.checkpointBlob, false);
    }
    if (session.result) {
      await simulateEagerDecode(session.result.blob, false);
    }
    const eagerMs = performance.now() - t0;

    // Optimized (after): lazy decode of active edit state + checkpoint + result concurrently
    let lazyDecodeCount = 0;
    let lazyEditStateDecodeCount = 0;
    let lazyAllocatedBytes = 0;
    let lazyEditStateAllocatedBytes = 0;
    const editStateBlobSet = new Set(session.editStates.map(s => s.imageBlob));
    const simulateLazyDecode = async (blob: Blob): Promise<HTMLCanvasElement> => {
      lazyDecodeCount += 1;
      const isEditState = editStateBlobSet.has(blob);
      if (isEditState) lazyEditStateDecodeCount += 1;
      const rgba = new Uint8Array(BYTES_PER_4K_CANVAS);
      rgba[0] = blob.size & 0xff;
      lazyAllocatedBytes += rgba.byteLength;
      if (isEditState) lazyEditStateAllocatedBytes += rgba.byteLength;
      let checksum = 0;
      for (let i = 0; i < rgba.length; i += 256) {
        checksum = (checksum + rgba[i]) | 0;
      }
      return createFakeCanvas(WIDTH, HEIGHT, `lazy-${checksum}`);
    };

    const t1 = performance.now();
    const decoded = await decodeActiveSessionBlobs(session, simulateLazyDecode, MAX_SOURCE_PIXELS);
    const { states } = buildLazyDocEditStates(session, decoded.activeCanvas);
    const lazyMs = performance.now() - t1;

    const toMiB = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
    console.info(
      `[15-state 4K project open benchmark] before: ${eagerDecodeCount} decodes (${eagerMs.toFixed(2)} ms, edit-states=${toMiB(eagerEditStateAllocatedBytes)} MiB, total=${toMiB(eagerAllocatedBytes)} MiB) | after: ${lazyDecodeCount} decodes (${lazyMs.toFixed(2)} ms, edit-states=${toMiB(lazyEditStateAllocatedBytes)} MiB, total=${toMiB(lazyAllocatedBytes)} MiB)`
    );

    expect(eagerDecodeCount).toBe(MAX_EDIT_STATES + 2); // 17 serial decodes
    expect(lazyEditStateDecodeCount).toBe(1); // 1 active edit state
    expect(lazyDecodeCount).toBe(3); // 1 active + checkpoint + result
    expect(eagerEditStateAllocatedBytes).toBe(MAX_EDIT_STATES * BYTES_PER_4K_CANVAS); // 474.6 MiB
    expect(lazyEditStateAllocatedBytes).toBe(BYTES_PER_4K_CANVAS); // 31.6 MiB
    expect(eagerAllocatedBytes).toBe((MAX_EDIT_STATES + 2) * BYTES_PER_4K_CANVAS); // 537.9 MiB
    expect(lazyAllocatedBytes).toBe(3 * BYTES_PER_4K_CANVAS); // 94.9 MiB
    expect(states.filter(s => s.canvas !== null)).toHaveLength(1);
    expect(states.filter(s => s.canvas === null)).toHaveLength(MAX_EDIT_STATES - 1);
  });
});

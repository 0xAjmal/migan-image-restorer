import type { EditOperation, MaskCommand, PersistedEditState, PersistedSession } from "../types/document";
import { MAX_SOURCE_PIXELS } from "../types/document";
import type { Rect } from "./maskRoi";
import { MAX_ARCHIVE_TOTAL_PIXELS, ProjectArchiveError } from "./projectArchive";
import { blobToCanvas, canvasToBlob, createThumbnailBlob, ImagePixelLimitError } from "./sessionStorage";

export interface DocEditStateMaskHistory {
  commands: MaskCommand[];
  commandIdx: number;
  checkpointMask: HTMLCanvasElement | null;
  checkpointBlob?: Blob;
}

export interface DocEditState {
  canvas: HTMLCanvasElement | null;
  width: number;
  height: number;
  crop?: Rect;
  op?: EditOperation;
  blob?: Blob;
  thumbBlob?: Blob;
  maskHistory?: DocEditStateMaskHistory;
}

export type BlobCanvasDecoder = (blob: Blob, maxPixels?: number) => Promise<HTMLCanvasElement>;
export type CanvasBlobEncoder = (canvas: HTMLCanvasElement, mimeType?: string) => Promise<Blob>;
export type ThumbnailBlobEncoder = (canvas: HTMLCanvasElement, maxSize?: number) => Promise<Blob | undefined>;

export interface DecodedActiveSession {
  activeCanvas: HTMLCanvasElement;
  activeIdx: number;
  checkpoint: HTMLCanvasElement | null;
  result: HTMLCanvasElement | null;
}

export interface DecodedActiveArchive extends DecodedActiveSession {
  thumbnailBlob: Blob | undefined;
}

const inFlightHydrations = new WeakMap<DocEditState, Promise<HTMLCanvasElement>>();

export function clampEditStateIndex(editStateIdx: number, count: number): number {
  if (count <= 0) return -1;
  return Math.max(0, Math.min(editStateIdx, count - 1));
}

export function buildLazyDocEditStates(
  session: PersistedSession,
  activeCanvas: HTMLCanvasElement
): { states: DocEditState[]; activeIdx: number } {
  const activeIdx = clampEditStateIndex(session.editStateIdx, session.editStates.length);
  const states: DocEditState[] = session.editStates.map((state, idx) => {
    const isActive = idx === activeIdx;
    return {
      canvas: isActive ? activeCanvas : null,
      width: isActive ? activeCanvas.width : state.width,
      height: isActive ? activeCanvas.height : state.height,
      crop: state.crop,
      op: state.op,
      blob: state.imageBlob,
      thumbBlob: isActive ? session.thumbnailBlob : undefined
    };
  });
  return { states, activeIdx };
}

export async function hydrateDocEditState(
  entry: DocEditState,
  decodeBlob: BlobCanvasDecoder = blobToCanvas,
  maxPixels: number = MAX_SOURCE_PIXELS
): Promise<HTMLCanvasElement> {
  if (entry.canvas) {
    return entry.canvas;
  }
  const pending = inFlightHydrations.get(entry);
  if (pending) {
    return pending;
  }
  if (!entry.blob) {
    throw new Error("Missing persisted image blob for edit history state.");
  }

  const blob = entry.blob;
  const task = (async () => {
    const canvas = await decodeBlob(blob, maxPixels);
    entry.canvas = canvas;
    entry.width = canvas.width;
    entry.height = canvas.height;
    return canvas;
  })();

  inFlightHydrations.set(entry, task);
  try {
    return await task;
  } finally {
    if (inFlightHydrations.get(entry) === task) {
      inFlightHydrations.delete(entry);
    }
  }
}

export async function decodeActiveSessionBlobs(
  session: PersistedSession,
  decodeBlob: BlobCanvasDecoder = blobToCanvas,
  maxPixels: number = MAX_SOURCE_PIXELS
): Promise<DecodedActiveSession> {
  if (session.editStates.length === 0) {
    throw new Error("Persisted session has no edit states.");
  }
  const activeIdx = clampEditStateIndex(session.editStateIdx, session.editStates.length);
  const activeState = session.editStates[activeIdx];

  const [activeCanvas, checkpoint, result] = await Promise.all([
    decodeBlob(activeState.imageBlob, maxPixels),
    session.document.mask.checkpointBlob
      ? decodeBlob(session.document.mask.checkpointBlob, maxPixels)
      : Promise.resolve(null),
    session.result
      ? decodeBlob(session.result.blob, maxPixels)
      : Promise.resolve(null)
  ]);

  return { activeCanvas, activeIdx, checkpoint, result };
}

export async function decodeActiveArchiveBlobs(
  session: PersistedSession,
  options?: {
    decodeBlob?: BlobCanvasDecoder;
    encodeThumbnail?: ThumbnailBlobEncoder;
    maxPixels?: number;
    maxTotalPixels?: number;
  }
): Promise<DecodedActiveArchive> {
  if (session.editStates.length === 0) {
    throw new ProjectArchiveError("Invalid .kroma project file: archive contains no edit states.");
  }

  const decodeBlob = options?.decodeBlob ?? blobToCanvas;
  const encodeThumbnail = options?.encodeThumbnail ?? createThumbnailBlob;
  const maxPixels = options?.maxPixels ?? MAX_SOURCE_PIXELS;
  const maxTotalPixels = options?.maxTotalPixels ?? MAX_ARCHIVE_TOTAL_PIXELS;

  const activeIdx = clampEditStateIndex(session.editStateIdx, session.editStates.length);
  const activeState = session.editStates[activeIdx];

  const decodeArchiveBlob = async (blob: Blob, label: string): Promise<HTMLCanvasElement> => {
    let canvas: HTMLCanvasElement;
    try {
      canvas = await decodeBlob(blob, maxPixels);
    } catch (err) {
      if (err instanceof ImagePixelLimitError) {
        throw new ProjectArchiveError(`Cannot import .kroma archive: ${label} ${err.message}`);
      }
      throw err;
    }
    const pixels = canvas.width * canvas.height;
    if (pixels > maxPixels) {
      throw new ProjectArchiveError(
        `Cannot import .kroma archive: ${label} (${canvas.width.toLocaleString()} × ${canvas.height.toLocaleString()}) exceeds the ${(maxPixels / 1e6).toFixed(0)} MP limit.`
      );
    }
    return canvas;
  };

  const [activeCanvas, checkpoint, result, decodedThumb] = await Promise.all([
    decodeArchiveBlob(activeState.imageBlob, `edit state ${activeIdx}`),
    session.document.mask.checkpointBlob
      ? decodeArchiveBlob(session.document.mask.checkpointBlob, "mask checkpoint")
      : Promise.resolve(null),
    session.result
      ? decodeArchiveBlob(session.result.blob, "result image")
      : Promise.resolve(null),
    session.thumbnailBlob
      ? decodeBlob(session.thumbnailBlob, maxPixels).catch(() => null)
      : Promise.resolve(null)
  ]);

  const totalDecodedPixels =
    activeCanvas.width * activeCanvas.height +
    (checkpoint ? checkpoint.width * checkpoint.height : 0) +
    (result ? result.width * result.height : 0);

  if (totalDecodedPixels > maxTotalPixels) {
    throw new ProjectArchiveError(
      `Cannot import .kroma archive: total decoded image pixels exceed the ${(maxTotalPixels / 1e6).toFixed(0)} MP archive memory limit.`
    );
  }

  let thumbnailBlob: Blob | undefined;
  if (decodedThumb) {
    try {
      thumbnailBlob = await encodeThumbnail(decodedThumb, 96);
    } catch {
      thumbnailBlob = undefined;
    }
  }
  if (!thumbnailBlob) {
    thumbnailBlob = await encodeThumbnail(activeCanvas, 96);
  }

  return {
    activeCanvas,
    activeIdx,
    checkpoint,
    result,
    thumbnailBlob
  };
}

export async function serializeDocEditStates(
  states: readonly DocEditState[],
  options?: {
    encodeCanvas?: CanvasBlobEncoder;
    isCancelled?: () => boolean;
  }
): Promise<PersistedEditState[] | null> {
  const encodeCanvas = options?.encodeCanvas ?? canvasToBlob;
  const isCancelled = options?.isCancelled;
  const persistedStates: PersistedEditState[] = [];

  for (const entry of states) {
    if (isCancelled?.()) return null;
    if (!entry.blob) {
      if (!entry.canvas) {
        throw new Error("Cannot persist edit history state without a canvas or cached blob.");
      }
      entry.blob = await encodeCanvas(entry.canvas, "image/png");
      if (isCancelled?.()) return null;
    }
    persistedStates.push({
      imageBlob: entry.blob,
      width: entry.canvas ? entry.canvas.width : entry.width,
      height: entry.canvas ? entry.canvas.height : entry.height,
      crop: entry.crop,
      op: entry.op
    });
  }

  return persistedStates;
}

export interface HistoryNavRequest {
  epoch: number;
  docId: number;
  targetIdx: number;
  targetState: DocEditState;
}

export interface HistoryNavState {
  epoch: number;
  pendingIdx: number | null;
}

export function createHistoryNavState(): HistoryNavState {
  return { epoch: 0, pendingIdx: null };
}

export function invalidateHistoryNav(nav: HistoryNavState): number {
  nav.epoch += 1;
  nav.pendingIdx = null;
  return nav.epoch;
}

export function beginHistoryStep(
  nav: HistoryNavState,
  states: readonly DocEditState[],
  currentIdx: number,
  docId: number,
  delta: -1 | 1
): HistoryNavRequest | null {
  const baseIdx = nav.pendingIdx ?? currentIdx;
  const targetIdx = baseIdx + delta;
  if (targetIdx < 0 || targetIdx >= states.length) {
    return null;
  }
  const targetState = states[targetIdx];
  if (!targetState) {
    return null;
  }
  nav.epoch += 1;
  nav.pendingIdx = targetState.canvas ? null : targetIdx;
  return {
    epoch: nav.epoch,
    docId,
    targetIdx,
    targetState
  };
}

export function isHistoryNavRequestCurrent(
  nav: HistoryNavState,
  req: HistoryNavRequest,
  currentDocId: number,
  states: readonly DocEditState[]
): boolean {
  return (
    nav.epoch === req.epoch &&
    currentDocId === req.docId &&
    states[req.targetIdx] === req.targetState
  );
}

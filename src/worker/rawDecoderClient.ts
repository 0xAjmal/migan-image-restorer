import type LibRawType from "libraw-wasm";
import type { LibRawSettings } from "libraw-wasm";
import { MAX_SOURCE_PIXELS } from "../types/document";
import { createAbortError } from "../utils/abortError";
import {
  downscaleRgbaBox,
  rgbToRgba,
  type RawWorkerRequest,
  type RawWorkerResponse
} from "./rawDecoderWorker";

export const DEFAULT_MAX_RAW_PIXELS = MAX_SOURCE_PIXELS;
export const MAX_RAW_SENSOR_PIXELS = MAX_SOURCE_PIXELS * 4;

export type RawWhiteBalanceMode = "camera" | "auto" | "daylight";
export type RawColorSpace = "srgb" | "display-p3" | "adobe-rgb";

export interface RawDevelopOptions {
  whiteBalance: RawWhiteBalanceMode;
  exposureEv: number;
  colorSpace: RawColorSpace;
  halfSize: boolean;
}

export const DEFAULT_RAW_DEVELOP_OPTIONS: RawDevelopOptions = {
  whiteBalance: "camera",
  exposureEv: 0,
  colorSpace: "srgb",
  halfSize: false
};

export interface RawInspectResult {
  width: number;
  height: number;
  bitDepth: number;
  make?: string;
  model?: string;
  lens?: string;
}

export interface RawDecodeResult {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  bitDepth: number;
  rgba: Uint8ClampedArray;
}

export interface RawDecoderSession {
  inspect(signal?: AbortSignal): Promise<RawInspectResult>;
  decode(options?: {
    develop?: Partial<RawDevelopOptions>;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
  }): Promise<RawDecodeResult>;
  close(): void;
}

export class RawOversizedError extends Error {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly bitDepth: number;

  constructor(sourceWidth: number, sourceHeight: number, bitDepth: number) {
    super(`RAW image (${sourceWidth} × ${sourceHeight}) exceeds the maximum pixel limit.`);
    this.name = "RawOversizedError";
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    this.bitDepth = bitDepth;
  }
}

export function buildLibRawSettings(options: RawDevelopOptions): LibRawSettings {
  const clampedEv = Math.max(-2, Math.min(2, Number.isFinite(options.exposureEv) ? options.exposureEv : 0));
  const useExpCorrec = Math.abs(clampedEv) >= 0.01;
  const outputColor =
    options.colorSpace === "adobe-rgb" ? 2 : options.colorSpace === "display-p3" ? 7 : 1;

  return {
    useCameraWb: options.whiteBalance === "camera",
    useAutoWb: options.whiteBalance === "auto",
    expCorrec: useExpCorrec,
    expShift: useExpCorrec ? Math.pow(2, clampedEv) : 1.0,
    expPreser: useExpCorrec && clampedEv > 0 ? 0.5 : 0.0,
    outputColor,
    outputBps: 8,
    halfSize: Boolean(options.halfSize),
    userQual: options.halfSize ? 0 : 3,
    useCameraMatrix: 1
  };
}

interface QueuedRawWorkerJob {
  id: number;
  request: RawWorkerRequest;
  transfer: Transferable[];
  signal?: AbortSignal;
  onAbort?: () => void;
  onAbortedSettled?: (resp: RawWorkerResponse) => void;
  resolve: (resp: RawWorkerResponse) => void;
  reject: (err: unknown) => void;
}

const IDLE_TERMINATE_MS = 30_000;

let workerInstance: Worker | null = null;
let nextRequestId = 1;
let nextSessionId = 1;
let activeJob: QueuedRawWorkerJob | null = null;
const pendingQueue: QueuedRawWorkerJob[] = [];
let activeSessionId: number | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

// Persistent LibRaw instance & serialized execution tail
let sharedLibRaw: LibRawType | null = null;
let libRawQueueTail: Promise<void> = Promise.resolve();
let activeLibRawOps = 0;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleTerminate(): void {
  clearIdleTimer();
  if (
    activeJob ||
    pendingQueue.length > 0 ||
    activeSessionId !== null ||
    activeLibRawOps > 0
  ) {
    return;
  }
  if (!workerInstance && !sharedLibRaw) {
    return;
  }
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (
      !activeJob &&
      pendingQueue.length === 0 &&
      activeSessionId === null &&
      activeLibRawOps === 0
    ) {
      if (workerInstance) {
        workerInstance.terminate();
        workerInstance = null;
      }
      if (sharedLibRaw) {
        sharedLibRaw.dispose();
        sharedLibRaw = null;
      }
    }
  }, IDLE_TERMINATE_MS);
  if (typeof idleTimer === "object" && idleTimer !== null && "unref" in idleTimer) {
    (idleTimer as { unref?: () => void }).unref?.();
  }
}

function cleanupJobListener(job: QueuedRawWorkerJob): void {
  if (job.signal && job.onAbort) {
    job.signal.removeEventListener("abort", job.onAbort);
    job.onAbort = undefined;
  }
}

function getWorker(): Worker {
  clearIdleTimer();
  if (!workerInstance) {
    workerInstance = new Worker(new URL("./rawDecoderWorker.ts", import.meta.url), {
      type: "module"
    });
    workerInstance.onmessage = (event: MessageEvent<RawWorkerResponse>) => {
      const resp = event.data;
      if (activeJob && activeJob.id === resp.id) {
        const job = activeJob;
        activeJob = null;
        cleanupJobListener(job);
        if (job.signal?.aborted) {
          job.onAbortedSettled?.(resp);
        } else {
          job.resolve(resp);
        }
      }
      pumpQueue();
      scheduleIdleTerminate();
    };
    workerInstance.onerror = (event: ErrorEvent) => {
      const err = new Error(event.message || "RAW pixel worker failed.");
      activeSessionId = null;
      clearIdleTimer();
      if (activeJob) {
        const job = activeJob;
        activeJob = null;
        cleanupJobListener(job);
        if (!job.signal?.aborted) {
          job.reject(err);
        }
      }
      workerInstance?.terminate();
      workerInstance = null;
      while (pendingQueue.length > 0) {
        const queued = pendingQueue.shift()!;
        cleanupJobListener(queued);
        if (!queued.signal?.aborted) {
          queued.reject(err);
        }
      }
    };
  }
  return workerInstance;
}

function pumpQueue(): void {
  if (activeJob) return;
  while (pendingQueue.length > 0) {
    const next = pendingQueue.shift()!;
    if (next.signal?.aborted) {
      cleanupJobListener(next);
      continue;
    }
    activeJob = next;
    try {
      const worker = getWorker();
      worker.postMessage(next.request, next.transfer);
    } catch (err) {
      activeJob = null;
      cleanupJobListener(next);
      next.reject(err);
      continue;
    }
    return;
  }
}

function enqueueWorkerRequest(
  buildRequest: (id: number) => RawWorkerRequest,
  transfer: Transferable[],
  signal?: AbortSignal,
  onAbortedSettled?: (resp: RawWorkerResponse) => void
): Promise<RawWorkerResponse> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (typeof Worker === "undefined") {
    return Promise.reject(new Error("Web Workers are not available for RAW pixel processing."));
  }

  return new Promise<RawWorkerResponse>((resolve, reject) => {
    const id = nextRequestId++;
    const job: QueuedRawWorkerJob = {
      id,
      request: buildRequest(id),
      transfer,
      signal,
      onAbortedSettled,
      resolve,
      reject
    };

    if (signal) {
      const onAbort = () => {
        cleanupJobListener(job);
        const idx = pendingQueue.indexOf(job);
        if (idx >= 0) {
          pendingQueue.splice(idx, 1);
        }
        job.reject(createAbortError());
      };
      job.onAbort = onAbort;
      signal.addEventListener("abort", onAbort, { once: true });
    }

    pendingQueue.push(job);
    pumpQueue();
  });
}

function enqueueSessionClose(sessionId: number): void {
  if (activeSessionId === sessionId) {
    activeSessionId = null;
  }
  if (!workerInstance) {
    scheduleIdleTerminate();
    return;
  }
  void enqueueWorkerRequest(
    id => ({ id, type: "close", sessionId }),
    []
  ).catch(() => {
    // Ignore close errors if worker crashed or terminated
  });
}

async function getSharedLibRaw(): Promise<LibRawType> {
  clearIdleTimer();
  if (!sharedLibRaw) {
    const { default: LibRaw } = await import("libraw-wasm");
    if (!sharedLibRaw) {
      sharedLibRaw = new LibRaw();
    }
  }
  return sharedLibRaw;
}

function disposeSharedLibRaw(): void {
  if (sharedLibRaw) {
    const instance = sharedLibRaw;
    sharedLibRaw = null;
    instance.dispose();
  }
}

function runSerializedLibRaw<T>(
  task: (raw: LibRawType, isAborted: () => boolean) => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  const run = async (): Promise<T> => {
    if (signal?.aborted) {
      throw createAbortError();
    }
    clearIdleTimer();
    activeLibRawOps += 1;
    let aborted = false;

    const onAbort = () => {
      aborted = true;
      disposeSharedLibRaw();
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      const raw = await getSharedLibRaw();
      if (aborted || signal?.aborted) {
        throw createAbortError();
      }
      return await task(raw, () => aborted || Boolean(signal?.aborted));
    } catch (err) {
      if (aborted || signal?.aborted) {
        throw createAbortError();
      }
      throw err;
    } finally {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      activeLibRawOps = Math.max(0, activeLibRawOps - 1);
      scheduleIdleTerminate();
    }
  };

  const next = libRawQueueTail.then(run, run);
  libRawQueueTail = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function convertRgbToRgbaOffMainThread(params: {
  data: Uint8Array | Uint16Array;
  width: number;
  height: number;
  colors: number;
  bits: number;
  maxDim?: number;
  signal?: AbortSignal;
}): Promise<{ width: number; height: number; rgba: Uint8ClampedArray }> {
  if (params.signal?.aborted) {
    throw createAbortError();
  }

  if (typeof Worker === "undefined") {
    let rgba = rgbToRgba(params.data, params.width, params.height, params.colors, params.bits);
    let outW = params.width;
    let outH = params.height;
    if (params.maxDim && params.maxDim > 0 && Math.max(outW, outH) > params.maxDim) {
      const scale = params.maxDim / Math.max(outW, outH);
      outW = Math.max(1, Math.round(outW * scale));
      outH = Math.max(1, Math.round(outH * scale));
      rgba = downscaleRgbaBox(rgba, params.width, params.height, outW, outH);
    }
    return { width: outW, height: outH, rgba };
  }

  const rawBuffer = params.data.buffer as ArrayBuffer;
  const resp = await enqueueWorkerRequest(
    id => ({
      id,
      type: "convert-rgba",
      data: rawBuffer,
      byteOffset: params.data.byteOffset,
      byteLength: params.data.byteLength,
      isUint16: params.data instanceof Uint16Array,
      width: params.width,
      height: params.height,
      colors: params.colors,
      bits: params.bits,
      maxDim: params.maxDim
    }),
    [rawBuffer],
    params.signal
  );

  if (resp.type === "error") {
    throw new Error(resp.message);
  }
  if (resp.type !== "converted-rgba") {
    throw new Error("Unexpected RAW pixel worker response.");
  }
  return {
    width: resp.width,
    height: resp.height,
    rgba: new Uint8ClampedArray(resp.rgba)
  };
}

async function decodeOwnedRawBuffer(
  ownedBuffer: ArrayBuffer,
  options: {
    develop?: Partial<RawDevelopOptions>;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
  }
): Promise<RawDecodeResult> {
  const develop: RawDevelopOptions = {
    ...DEFAULT_RAW_DEVELOP_OPTIONS,
    ...options.develop
  };

  const demosaiced = await runSerializedLibRaw(async (raw, isAborted) => {
    const settings = buildLibRawSettings(develop);
    await raw.open(new Uint8Array(ownedBuffer), settings);
    if (isAborted()) {
      throw createAbortError();
    }

    const meta = await raw.metadata(false).catch(() => undefined);
    if (isAborted()) {
      throw createAbortError();
    }

    const fullW = Number(meta?.width) || 0;
    const fullH = Number(meta?.height) || 0;
    const bitDepth = 14;
    const effectiveMaxPixels =
      typeof options.maxPixels === "number" &&
      Number.isFinite(options.maxPixels) &&
      options.maxPixels > 0
        ? options.maxPixels
        : DEFAULT_MAX_RAW_PIXELS;

    if (fullW > 0 && fullH > 0) {
      const fullPixels = fullW * fullH;
      if (fullPixels > MAX_RAW_SENSOR_PIXELS) {
        throw new RawOversizedError(fullW, fullH, bitDepth);
      }
      const effectivePixels = develop.halfSize
        ? Math.ceil(fullW / 2) * Math.ceil(fullH / 2)
        : fullPixels;
      if (effectivePixels > effectiveMaxPixels) {
        throw new RawOversizedError(fullW, fullH, bitDepth);
      }
    }

    const img = await raw.imageData();
    if (isAborted()) {
      throw createAbortError();
    }
    if (!img || !img.data || img.width <= 0 || img.height <= 0) {
      throw new Error("Could not demosaic RAW image data.");
    }

    const sourceWidth = fullW > 0 ? fullW : img.width;
    const sourceHeight = fullH > 0 ? fullH : img.height;

    if (img.width * img.height > effectiveMaxPixels) {
      throw new RawOversizedError(img.width, img.height, bitDepth);
    }

    return {
      data: img.data,
      width: img.width,
      height: img.height,
      colors: img.colors || 3,
      bits: img.bits || 8,
      sourceWidth,
      sourceHeight,
      bitDepth
    };
  }, options.signal);

  const converted = await convertRgbToRgbaOffMainThread({
    data: demosaiced.data,
    width: demosaiced.width,
    height: demosaiced.height,
    colors: demosaiced.colors,
    bits: demosaiced.bits,
    maxDim: options.maxDim,
    signal: options.signal
  });

  return {
    width: converted.width,
    height: converted.height,
    sourceWidth: demosaiced.sourceWidth,
    sourceHeight: demosaiced.sourceHeight,
    bitDepth: demosaiced.bitDepth,
    rgba: converted.rgba
  };
}

async function inspectOwnedRawBuffer(
  ownedBuffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<RawInspectResult> {
  return runSerializedLibRaw(async (raw, isAborted) => {
    await raw.open(new Uint8Array(ownedBuffer), { halfSize: true, outputBps: 8 });
    if (isAborted()) {
      throw createAbortError();
    }
    const meta = await raw.metadata(false);
    if (isAborted()) {
      throw createAbortError();
    }
    return {
      width: Number(meta?.width) || 0,
      height: Number(meta?.height) || 0,
      bitDepth: 14,
      make: typeof meta?.make === "string" && meta.make.trim() ? meta.make.trim() : undefined,
      model: typeof meta?.model === "string" && meta.model.trim() ? meta.model.trim() : undefined
    };
  }, signal);
}

export async function openRawSession(
  buffer: ArrayBuffer,
  options: {
    signal?: AbortSignal;
    transferBuffer?: boolean;
  } = {}
): Promise<RawDecoderSession> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  if (activeSessionId !== null) {
    enqueueSessionClose(activeSessionId);
  }

  const sessionId = nextSessionId++;
  activeSessionId = sessionId;
  const payload = options.transferBuffer ? buffer : buffer.slice(0);

  let closed = false;
  let cachedInspect: RawInspectResult | null = null;

  try {
    const resp = await enqueueWorkerRequest(
      id => ({ id, type: "open", sessionId, buffer: payload }),
      [payload],
      options.signal,
      abortedResp => {
        if (abortedResp.type === "opened") {
          enqueueSessionClose(sessionId);
        }
      }
    );
    if (resp.type === "error") {
      throw new Error(resp.message);
    }
    if (resp.type !== "opened") {
      throw new Error("Unexpected RAW pixel worker response.");
    }
  } catch (err) {
    if (activeSessionId === sessionId) {
      activeSessionId = null;
      scheduleIdleTerminate();
    }
    throw err;
  }

  const cloneSessionBufferOffMainThread = async (signal?: AbortSignal): Promise<ArrayBuffer> => {
    if (signal?.aborted) {
      throw createAbortError();
    }
    if (closed || activeSessionId !== sessionId) {
      throw new Error("RAW decoder session is closed.");
    }
    const resp = await enqueueWorkerRequest(
      id => ({ id, type: "clone-buffer", sessionId }),
      [],
      signal
    );
    if (resp.type === "error") {
      throw new Error(resp.message);
    }
    if (resp.type !== "cloned-buffer") {
      throw new Error("Unexpected RAW pixel worker response.");
    }
    return resp.buffer;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    cachedInspect = null;
    enqueueSessionClose(sessionId);
  };

  return {
    async inspect(signal?: AbortSignal): Promise<RawInspectResult> {
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (closed || activeSessionId !== sessionId) {
        throw new Error("RAW decoder session is closed.");
      }
      if (cachedInspect) {
        return cachedInspect;
      }
      const cloned = await cloneSessionBufferOffMainThread(signal);
      const info = await inspectOwnedRawBuffer(cloned, signal);
      cachedInspect = info;
      return info;
    },

    async decode(decodeOptions: {
      develop?: Partial<RawDevelopOptions>;
      maxPixels?: number;
      maxDim?: number;
      signal?: AbortSignal;
    } = {}): Promise<RawDecodeResult> {
      if (decodeOptions.signal?.aborted) {
        throw createAbortError();
      }
      if (closed || activeSessionId !== sessionId) {
        throw new Error("RAW decoder session is closed.");
      }
      const cloned = await cloneSessionBufferOffMainThread(decodeOptions.signal);
      return decodeOwnedRawBuffer(cloned, decodeOptions);
    },

    close
  };
}

export async function decodeRawBuffer(
  buffer: ArrayBuffer,
  options: {
    develop?: Partial<RawDevelopOptions>;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
    transferBuffer?: boolean;
  } = {}
): Promise<RawDecodeResult> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }
  const payload = options.transferBuffer ? buffer : buffer.slice(0);
  return decodeOwnedRawBuffer(payload, options);
}

export async function inspectRawBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal,
  options: { transferBuffer?: boolean } = {}
): Promise<RawInspectResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  const payload = options.transferBuffer ? buffer : buffer.slice(0);
  return inspectOwnedRawBuffer(payload, signal);
}

/** @internal Reset persistent worker and LibRaw state in unit tests. */
export function __resetRawWorkerForTests(): void {
  clearIdleTimer();
  activeSessionId = null;
  if (activeJob) {
    cleanupJobListener(activeJob);
    activeJob = null;
  }
  while (pendingQueue.length > 0) {
    const queued = pendingQueue.shift()!;
    cleanupJobListener(queued);
  }
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  disposeSharedLibRaw();
  activeLibRawOps = 0;
  libRawQueueTail = Promise.resolve();
}

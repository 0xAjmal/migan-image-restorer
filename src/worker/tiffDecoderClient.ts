import type {
  TiffPageSummary,
  TiffWorkerRequest,
  TiffWorkerResponse
} from "./tiffDecoderWorker";

export type { TiffPageSummary };

export interface TiffInspectResult {
  pageCount: number;
  pages: TiffPageSummary[];
}

export interface TiffDecodeResult {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  pageCount: number;
  bitsPerSample: number;
  rgba: Uint8ClampedArray;
}

export interface TiffDecoderSession {
  inspect(signal?: AbortSignal): Promise<TiffInspectResult>;
  decode(options?: {
    pageIndex?: number;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
  }): Promise<TiffDecodeResult>;
  close(): void;
}

export class TiffOversizedError extends Error {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly pageCount: number;
  readonly bitsPerSample: number;

  constructor(sourceWidth: number, sourceHeight: number, pageCount: number, bitsPerSample: number) {
    super(`TIFF image (${sourceWidth} × ${sourceHeight}) exceeds the maximum pixel limit.`);
    this.name = "TiffOversizedError";
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    this.pageCount = pageCount;
    this.bitsPerSample = bitsPerSample;
  }
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

interface QueuedTiffJob {
  id: number;
  request: TiffWorkerRequest;
  transfer: Transferable[];
  signal?: AbortSignal;
  onAbort?: () => void;
  onAbortedSettled?: (resp: TiffWorkerResponse) => void;
  resolve: (resp: TiffWorkerResponse) => void;
  reject: (err: unknown) => void;
}

const IDLE_TERMINATE_MS = 30_000;

let workerInstance: Worker | null = null;
let nextRequestId = 1;
let nextSessionId = 1;
let activeJob: QueuedTiffJob | null = null;
const pendingQueue: QueuedTiffJob[] = [];
let activeSessionId: number | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function clearIdleTimer(): void {
  if (idleTimer !== null) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleTerminate(): void {
  clearIdleTimer();
  if (!workerInstance || activeJob || pendingQueue.length > 0 || activeSessionId !== null) {
    return;
  }
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!activeJob && pendingQueue.length === 0 && activeSessionId === null && workerInstance) {
      workerInstance.terminate();
      workerInstance = null;
    }
  }, IDLE_TERMINATE_MS);
  if (typeof idleTimer === "object" && idleTimer !== null && "unref" in idleTimer) {
    (idleTimer as { unref?: () => void }).unref?.();
  }
}

function cleanupJobListener(job: QueuedTiffJob): void {
  if (job.signal && job.onAbort) {
    job.signal.removeEventListener("abort", job.onAbort);
    job.onAbort = undefined;
  }
}

function getWorker(): Worker {
  clearIdleTimer();
  if (!workerInstance) {
    workerInstance = new Worker(new URL("./tiffDecoderWorker.ts", import.meta.url), {
      type: "module"
    });
    workerInstance.onmessage = (event: MessageEvent<TiffWorkerResponse>) => {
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
      const err = new Error(event.message || "TIFF decoder worker failed.");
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
  buildRequest: (id: number) => TiffWorkerRequest,
  transfer: Transferable[],
  signal?: AbortSignal,
  onAbortedSettled?: (resp: TiffWorkerResponse) => void
): Promise<TiffWorkerResponse> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (typeof Worker === "undefined") {
    return Promise.reject(new Error("Web Workers are not available for TIFF decoding."));
  }

  return new Promise<TiffWorkerResponse>((resolve, reject) => {
    const id = nextRequestId++;
    const job: QueuedTiffJob = {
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
    return;
  }
  void enqueueWorkerRequest(
    id => ({ id, type: "close", sessionId }),
    []
  ).catch(() => {
    // Ignore close errors if worker crashed or terminated
  });
}

function parseInspectResponse(resp: TiffWorkerResponse): TiffInspectResult {
  if (resp.type === "error") {
    throw new Error(resp.message);
  }
  if (resp.type !== "inspected" && resp.type !== "opened") {
    throw new Error("Unexpected TIFF worker response.");
  }
  return { pageCount: resp.pageCount, pages: resp.pages };
}

function parseDecodeResponse(resp: TiffWorkerResponse): TiffDecodeResult {
  if (resp.type === "error") {
    throw new Error(resp.message);
  }
  if (resp.type === "oversized") {
    throw new TiffOversizedError(
      resp.sourceWidth,
      resp.sourceHeight,
      resp.pageCount,
      resp.bitsPerSample
    );
  }
  if (resp.type !== "decoded") {
    throw new Error("Unexpected TIFF worker response.");
  }
  return {
    width: resp.width,
    height: resp.height,
    sourceWidth: resp.sourceWidth,
    sourceHeight: resp.sourceHeight,
    pageCount: resp.pageCount,
    bitsPerSample: resp.bitsPerSample,
    rgba: new Uint8ClampedArray(resp.rgba)
  };
}

export async function openTiffSession(
  buffer: ArrayBuffer,
  options: {
    signal?: AbortSignal;
    transferBuffer?: boolean;
  } = {}
): Promise<TiffDecoderSession> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  // Enforce single active session to avoid accumulating retained buffers
  if (activeSessionId !== null) {
    enqueueSessionClose(activeSessionId);
  }

  const sessionId = nextSessionId++;
  activeSessionId = sessionId;
  const payload = options.transferBuffer ? buffer : buffer.slice(0);

  let cachedInspect: TiffInspectResult | null = null;
  let closed = false;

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
    cachedInspect = parseInspectResponse(resp);
  } catch (err) {
    if (activeSessionId === sessionId) {
      activeSessionId = null;
      scheduleIdleTerminate();
    }
    throw err;
  }

  const close = () => {
    if (closed) return;
    closed = true;
    cachedInspect = null;
    enqueueSessionClose(sessionId);
  };

  return {
    async inspect(signal?: AbortSignal): Promise<TiffInspectResult> {
      if (signal?.aborted) {
        throw createAbortError();
      }
      if (closed || activeSessionId !== sessionId) {
        throw new Error("TIFF decoder session is closed.");
      }
      if (cachedInspect) {
        return cachedInspect;
      }
      const resp = await enqueueWorkerRequest(
        id => ({ id, type: "inspect", sessionId }),
        [],
        signal
      );
      cachedInspect = parseInspectResponse(resp);
      return cachedInspect;
    },

    async decode(decodeOptions: {
      pageIndex?: number;
      maxPixels?: number;
      maxDim?: number;
      signal?: AbortSignal;
    } = {}): Promise<TiffDecodeResult> {
      if (decodeOptions.signal?.aborted) {
        throw createAbortError();
      }
      if (closed || activeSessionId !== sessionId) {
        throw new Error("TIFF decoder session is closed.");
      }
      const resp = await enqueueWorkerRequest(
        id => ({
          id,
          type: "decode",
          sessionId,
          pageIndex: decodeOptions.pageIndex ?? 0,
          maxPixels: decodeOptions.maxPixels,
          maxDim: decodeOptions.maxDim
        }),
        [],
        decodeOptions.signal
      );
      return parseDecodeResponse(resp);
    },

    close
  };
}

export async function inspectTiffBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal,
  options: { transferBuffer?: boolean } = {}
): Promise<TiffInspectResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  const payload = options.transferBuffer ? buffer : buffer.slice(0);
  const resp = await enqueueWorkerRequest(
    id => ({ id, type: "inspect", buffer: payload }),
    [payload],
    signal
  );
  return parseInspectResponse(resp);
}

export async function decodeTiffBuffer(
  buffer: ArrayBuffer,
  options: {
    pageIndex?: number;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
    transferBuffer?: boolean;
  } = {}
): Promise<TiffDecodeResult> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }
  const payload = options.transferBuffer ? buffer : buffer.slice(0);
  const resp = await enqueueWorkerRequest(
    id => ({
      id,
      type: "decode",
      buffer: payload,
      pageIndex: options.pageIndex ?? 0,
      maxPixels: options.maxPixels,
      maxDim: options.maxDim
    }),
    [payload],
    options.signal
  );
  return parseDecodeResponse(resp);
}

/** @internal Reset persistent worker state in unit tests. */
export function __resetTiffWorkerForTests(): void {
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
}

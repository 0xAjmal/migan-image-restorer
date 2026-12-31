import type { AvifWorkerEncodeRequest, AvifWorkerEncodeResponse } from "./avifEncoderWorker";

interface QueuedAvifJob {
  id: number;
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
  quality: number;
  speed: number;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (blob: Blob) => void;
  reject: (err: unknown) => void;
}

let workerInstance: Worker | null = null;
let nextRequestId = 1;
let activeJob: QueuedAvifJob | null = null;
const pendingQueue: QueuedAvifJob[] = [];

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function cleanupJobListener(job: QueuedAvifJob): void {
  if (job.signal && job.onAbort) {
    job.signal.removeEventListener("abort", job.onAbort);
    job.onAbort = undefined;
  }
}

function getWorker(): Worker {
  if (!workerInstance) {
    const worker = new Worker(new URL("./avifEncoderWorker.ts", import.meta.url), {
      type: "module"
    });
    workerInstance = worker;
    worker.onmessage = (event: MessageEvent<AvifWorkerEncodeResponse>) => {
      if (worker !== workerInstance) return;
      const { id, avifBuffer, error } = event.data;
      if (activeJob && activeJob.id === id) {
        const job = activeJob;
        activeJob = null;
        cleanupJobListener(job);
        if (!job.signal?.aborted) {
          if (error) {
            job.reject(new Error(error));
          } else if (avifBuffer) {
            job.resolve(new Blob([avifBuffer], { type: "image/avif" }));
          } else {
            job.reject(new Error("AVIF WebAssembly worker returned no data."));
          }
        }
      }
      pumpQueue();
    };
    worker.onerror = (event: ErrorEvent) => {
      if (worker !== workerInstance) return;
      const err = new Error(event.message || "AVIF WebAssembly worker crashed.");
      if (activeJob) {
        const job = activeJob;
        activeJob = null;
        cleanupJobListener(job);
        if (!job.signal?.aborted) {
          job.reject(err);
        }
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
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

function terminateActiveWorker(): void {
  if (!workerInstance) return;
  const worker = workerInstance;
  workerInstance = null;
  worker.onmessage = null;
  worker.onerror = null;
  worker.terminate();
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
    const worker = getWorker();
    const request: AvifWorkerEncodeRequest = {
      id: next.id,
      width: next.width,
      height: next.height,
      rgbaBuffer: next.rgbaBuffer,
      quality: next.quality,
      speed: next.speed
    };
    worker.postMessage(request, [next.rgbaBuffer]);
    return;
  }
}

export function encodeRgbaToAvifInWorker(params: {
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
  quality: number;
  speed: number;
  signal?: AbortSignal;
}): Promise<Blob> {
  if (params.signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  if (typeof Worker === "undefined") {
    return Promise.reject(new Error("Web Workers are not available for AVIF encoding."));
  }

  return new Promise<Blob>((resolve, reject) => {
    const job: QueuedAvifJob = {
      id: nextRequestId++,
      width: params.width,
      height: params.height,
      rgbaBuffer: params.rgbaBuffer,
      quality: params.quality,
      speed: params.speed,
      signal: params.signal,
      resolve,
      reject
    };

    if (params.signal) {
      const onAbort = () => {
        cleanupJobListener(job);
        if (activeJob === job) {
          activeJob = null;
          terminateActiveWorker();
          job.reject(createAbortError());
          pumpQueue();
          return;
        }
        const idx = pendingQueue.indexOf(job);
        if (idx >= 0) {
          pendingQueue.splice(idx, 1);
        }
        job.reject(createAbortError());
      };
      job.onAbort = onAbort;
      params.signal.addEventListener("abort", onAbort, { once: true });
    }

    pendingQueue.push(job);
    pumpQueue();
  });
}

/**
 * Test-only helper to terminate any active worker and clear queued state.
 */
export function _resetAvifEncoderClientForTests(): void {
  if (activeJob) {
    cleanupJobListener(activeJob);
    activeJob = null;
  }
  while (pendingQueue.length > 0) {
    cleanupJobListener(pendingQueue.shift()!);
  }
  terminateActiveWorker();
  nextRequestId = 1;
}

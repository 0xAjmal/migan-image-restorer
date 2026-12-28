import type { GifWorkerRequest, GifWorkerResponse } from "./gifEncoderWorker";

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

export interface GifWorkerSession {
  addFrame(index: number, rgbaBuffer: ArrayBuffer, delayCs: number): Promise<void>;
  finish(): Promise<Blob>;
  dispose(): void;
}

/**
 * Starts a dedicated Web Worker session for streaming GIF89a encoding.
 * Aborting `signal` immediately terminates the worker to stop encoding
 * and free worker memory.
 */
export async function startGifWorkerSession(params: {
  width: number;
  height: number;
  sampleFrames: ArrayBuffer[];
  loopCount?: number;
  signal?: AbortSignal;
}): Promise<GifWorkerSession> {
  const { width, height, sampleFrames, loopCount = 0, signal } = params;

  if (signal?.aborted) {
    throw createAbortError();
  }
  if (typeof Worker === "undefined") {
    throw new Error("Web Workers are not available for animated GIF encoding.");
  }

  const worker = new Worker(new URL("./gifEncoderWorker.ts", import.meta.url), {
    type: "module"
  });

  let disposed = false;
  let pendingResolve: ((res: GifWorkerResponse) => void) | null = null;
  let pendingReject: ((err: unknown) => void) | null = null;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  };

  const onAbort = () => {
    const reject = pendingReject;
    pendingResolve = null;
    pendingReject = null;
    dispose();
    if (reject) {
      reject(createAbortError());
    }
  };

  if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }

  worker.onmessage = (event: MessageEvent<GifWorkerResponse>) => {
    const resolve = pendingResolve;
    const reject = pendingReject;
    pendingResolve = null;
    pendingReject = null;
    if (!resolve || !reject) return;
    if (event.data.type === "error") {
      dispose();
      reject(new Error(event.data.message));
      return;
    }
    resolve(event.data);
  };

  worker.onerror = (event: ErrorEvent) => {
    const reject = pendingReject;
    pendingResolve = null;
    pendingReject = null;
    dispose();
    if (reject) {
      reject(new Error(event.message || "Animated GIF worker crashed."));
    }
  };

  const sendAndWait = (msg: GifWorkerRequest, transfer: Transferable[] = []): Promise<GifWorkerResponse> => {
    if (signal?.aborted) {
      dispose();
      return Promise.reject(createAbortError());
    }
    if (disposed) {
      return Promise.reject(new Error("GIF worker session has already been closed."));
    }
    return new Promise<GifWorkerResponse>((resolve, reject) => {
      pendingResolve = resolve;
      pendingReject = reject;
      worker.postMessage(msg, transfer);
    });
  };

  try {
    await sendAndWait(
      {
        type: "init",
        width,
        height,
        sampleFrames,
        loopCount
      },
      sampleFrames
    );
  } catch (err) {
    dispose();
    throw err;
  }

  return {
    async addFrame(index: number, rgbaBuffer: ArrayBuffer, delayCs: number): Promise<void> {
      await sendAndWait(
        {
          type: "frame",
          index,
          rgbaBuffer,
          delayCs
        },
        [rgbaBuffer]
      );
    },
    async finish(): Promise<Blob> {
      try {
        const response = await sendAndWait({ type: "finish" });
        if (response.type !== "done") {
          throw new Error("GIF worker did not return encoded data.");
        }
        return new Blob([response.gifBuffer], { type: "image/gif" });
      } finally {
        dispose();
      }
    },
    dispose
  };
}

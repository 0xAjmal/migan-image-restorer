import type {
  HeicColorSpace,
  HeicFrameSummary,
  HeicHdrToneMapMode,
  HeicWorkerRequest,
  HeicWorkerResponse
} from "./heicDecoderWorker";

export type { HeicColorSpace, HeicFrameSummary, HeicHdrToneMapMode };

export type HeicDecoderBackend = "native" | "worker-wasm";

export interface HeicInspectResult {
  frameCount: number;
  primaryIndex: number;
  bitDepth: number;
  colorSpace: HeicColorSpace;
  colorSpaceLabel: string;
  isHdr: boolean;
  frames: HeicFrameSummary[];
}

export interface HeicDecodeResult {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  frameCount: number;
  bitDepth: number;
  colorSpace: HeicColorSpace;
  colorSpaceLabel: string;
  isHdr: boolean;
  rgba: Uint8ClampedArray;
}

export class HeicOversizedError extends Error {
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly frameCount: number;
  readonly bitDepth: number;

  constructor(sourceWidth: number, sourceHeight: number, frameCount: number, bitDepth: number) {
    super(`HEIC/HEIF image (${sourceWidth} × ${sourceHeight}) exceeds the maximum pixel limit.`);
    this.name = "HeicOversizedError";
    this.sourceWidth = sourceWidth;
    this.sourceHeight = sourceHeight;
    this.frameCount = frameCount;
    this.bitDepth = bitDepth;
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

let nextRequestId = 1;

function runHeicWorkerTask<T>(
  buildRequest: (id: number) => HeicWorkerRequest,
  transfer: Transferable[],
  onResponse: (resp: HeicWorkerResponse) => T,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL("./heicDecoderWorker.ts", import.meta.url), {
      type: "module"
    });
    const id = nextRequestId++;
    let settled = false;

    const cleanup = () => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError());
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    worker.onmessage = (event: MessageEvent<HeicWorkerResponse>) => {
      if (settled || event.data.id !== id) return;
      settled = true;
      cleanup();
      try {
        resolve(onResponse(event.data));
      } catch (err) {
        reject(err);
      }
    };

    worker.onerror = err => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(err.message || "HEIC decoder worker failed."));
    };

    worker.postMessage(buildRequest(id), transfer);
  });
}

export async function inspectHeicBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal,
  thumbnailMaxDim = 160
): Promise<HeicInspectResult> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  const copy = buffer.slice(0);
  return runHeicWorkerTask(
    id => ({ id, type: "inspect", buffer: copy, thumbnailMaxDim }),
    [copy],
    resp => {
      if (resp.type === "error") {
        throw new Error(resp.message);
      }
      if (resp.type !== "inspected") {
        throw new Error("Unexpected HEIC worker response.");
      }
      return {
        frameCount: resp.frameCount,
        primaryIndex: resp.primaryIndex,
        bitDepth: resp.bitDepth,
        colorSpace: resp.colorSpace,
        colorSpaceLabel: resp.colorSpaceLabel,
        isHdr: resp.isHdr,
        frames: resp.frames
      };
    },
    signal
  );
}

export async function decodeHeicBuffer(
  buffer: ArrayBuffer,
  options: {
    imageIndex?: number;
    hdrToneMap?: HeicHdrToneMapMode;
    colorSpace?: HeicColorSpace;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
  } = {}
): Promise<HeicDecodeResult> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }
  const copy = buffer.slice(0);
  return runHeicWorkerTask(
    id => ({
      id,
      type: "decode",
      buffer: copy,
      imageIndex: options.imageIndex ?? 0,
      hdrToneMap: options.hdrToneMap ?? "auto-sdr",
      colorSpace: options.colorSpace,
      maxPixels: options.maxPixels,
      maxDim: options.maxDim
    }),
    [copy],
    resp => {
      if (resp.type === "error") {
        throw new Error(resp.message);
      }
      if (resp.type === "oversized") {
        throw new HeicOversizedError(
          resp.sourceWidth,
          resp.sourceHeight,
          resp.frameCount,
          resp.bitDepth
        );
      }
      if (resp.type !== "decoded") {
        throw new Error("Unexpected HEIC worker response.");
      }
      return {
        width: resp.width,
        height: resp.height,
        sourceWidth: resp.sourceWidth,
        sourceHeight: resp.sourceHeight,
        frameCount: resp.frameCount,
        bitDepth: resp.bitDepth,
        colorSpace: resp.colorSpace,
        colorSpaceLabel: resp.colorSpaceLabel,
        isHdr: resp.isHdr,
        rgba: new Uint8ClampedArray(resp.rgba)
      };
    },
    options.signal
  );
}

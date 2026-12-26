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

let nextRequestId = 1;

function runTiffWorkerTask<T>(
  buildRequest: (id: number) => TiffWorkerRequest,
  transfer: Transferable[],
  onResponse: (resp: TiffWorkerResponse) => T,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    const worker = new Worker(new URL("./tiffDecoderWorker.ts", import.meta.url), {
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

    worker.onmessage = (event: MessageEvent<TiffWorkerResponse>) => {
      if (settled || event.data.id !== id) return;
      settled = true;
      cleanup();
      try {
        resolve(onResponse(event.data));
      } catch (err) {
        reject(err);
      }
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(err.message || "TIFF decoder worker failed."));
    };

    worker.postMessage(buildRequest(id), transfer);
  });
}

export async function inspectTiffBuffer(
  buffer: ArrayBuffer,
  signal?: AbortSignal
): Promise<TiffInspectResult> {
  const copy = buffer.slice(0);
  return runTiffWorkerTask(
    id => ({ id, type: "inspect", buffer: copy }),
    [copy],
    resp => {
      if (resp.type === "error") {
        throw new Error(resp.message);
      }
      if (resp.type !== "inspected") {
        throw new Error("Unexpected TIFF worker response.");
      }
      return { pageCount: resp.pageCount, pages: resp.pages };
    },
    signal
  );
}

export async function decodeTiffBuffer(
  buffer: ArrayBuffer,
  options: {
    pageIndex?: number;
    maxPixels?: number;
    maxDim?: number;
    signal?: AbortSignal;
  } = {}
): Promise<TiffDecodeResult> {
  const copy = buffer.slice(0);
  return runTiffWorkerTask(
    id => ({
      id,
      type: "decode",
      buffer: copy,
      pageIndex: options.pageIndex ?? 0,
      maxPixels: options.maxPixels,
      maxDim: options.maxDim
    }),
    [copy],
    resp => {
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
    },
    options.signal
  );
}

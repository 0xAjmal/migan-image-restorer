/// <reference lib="webworker" />

import type { AVIFModule, EncodeOptions } from "@jsquash/avif/codec/enc/avif_enc.js";

export interface AvifWorkerEncodeRequest {
  id: number;
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
  quality: number;
  speed: number;
}

export interface AvifWorkerEncodeResponse {
  id: number;
  avifBuffer?: ArrayBuffer;
  error?: string;
}

let modulePromise: Promise<AVIFModule> | null = null;

async function getAvifModule(): Promise<AVIFModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const [{ default: createAvifModule }, { default: wasmUrl }] = await Promise.all([
        import("@jsquash/avif/codec/enc/avif_enc.js"),
        import("@jsquash/avif/codec/enc/avif_enc.wasm?url")
      ]);
      return createAvifModule({
        noInitialRun: true,
        locateFile(file: string) {
          if (file.endsWith(".wasm")) {
            return wasmUrl;
          }
          return file;
        }
      });
    })();
    modulePromise.catch(() => {
      modulePromise = null;
    });
  }
  return modulePromise;
}

const workerScope = self as DedicatedWorkerGlobalScope;

workerScope.onmessage = async (event: MessageEvent<AvifWorkerEncodeRequest>) => {
  const { id, width, height, rgbaBuffer, quality, speed } = event.data;
  try {
    const mod = await getAvifModule();
    const clampedQuality = Math.max(1, Math.min(100, Math.round(quality)));
    const clampedSpeed = Math.max(0, Math.min(10, Math.round(speed)));
    const options: EncodeOptions = {
      quality: clampedQuality,
      qualityAlpha: -1,
      denoiseLevel: 0,
      tileColsLog2: 0,
      tileRowsLog2: 0,
      speed: clampedSpeed,
      subsample: 1,
      chromaDeltaQ: false,
      sharpness: 0,
      enableSharpYUV: false,
      tune: 0,
      bitDepth: 8
    };

    const rgba = new Uint8Array(rgbaBuffer);
    const encoded = mod.encode(rgba, width, height, options);
    if (!encoded || encoded.byteLength === 0) {
      throw new Error("AVIF WebAssembly encoder returned empty output.");
    }

    // Copy into a standalone ArrayBuffer before transferring out of WASM memory.
    const outBuffer = encoded.buffer.slice(
      encoded.byteOffset,
      encoded.byteOffset + encoded.byteLength
    );
    const response: AvifWorkerEncodeResponse = { id, avifBuffer: outBuffer };
    workerScope.postMessage(response, [outBuffer]);
  } catch (err) {
    const message = err instanceof Error ? err.message : "AVIF WebAssembly encoding failed.";
    const response: AvifWorkerEncodeResponse = { id, error: message };
    workerScope.postMessage(response);
  }
};

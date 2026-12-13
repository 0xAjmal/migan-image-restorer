import {
  detectDustAndScratches,
  type DefectDetectionOptions,
  type DefectDetectionResult
} from "../utils/defectDetection";
import type { MaskWorkerRequest, MaskWorkerResponse } from "./maskWorker";

export interface DefectDetectionCanvasLike {
  width: number;
  height: number;
  getContext(
    contextId: "2d",
    options?: CanvasRenderingContext2DSettings
  ): Pick<CanvasRenderingContext2D, "getImageData"> | null;
}

export interface DefectDetectionWorkerLike {
  addEventListener(type: "message", listener: (event: MessageEvent<MaskWorkerResponse>) => void): void;
  addEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent<MaskWorkerResponse>) => void): void;
  removeEventListener(type: "error", listener: (event: ErrorEvent) => void): void;
  postMessage(message: MaskWorkerRequest, transfer?: Transferable[]): void;
}

export interface ExecuteDefectDetectionParams<
  TCanvas extends DefectDetectionCanvasLike = HTMLCanvasElement,
  TWorker extends DefectDetectionWorkerLike = Worker
> {
  base: TCanvas;
  options: DefectDetectionOptions;
  requestId: number;
  retried?: boolean;
  getMaskWorker: () => TWorker;
  syncWorkerSourceImage: (worker: TWorker, base: TCanvas, imageVersion: number) => void;
  getSourceImageVersion: () => number;
  resetWorkerImageVersion: () => void;
  detectSync?: typeof detectDustAndScratches;
}

/**
 * Routes defect detection through the mask worker whenever `Worker` is available,
 * falling back to synchronous main-thread detection only when `Worker` is undefined.
 */
export function executeDefectDetection<
  TCanvas extends DefectDetectionCanvasLike = HTMLCanvasElement,
  TWorker extends DefectDetectionWorkerLike = Worker
>(params: ExecuteDefectDetectionParams<TCanvas, TWorker>): Promise<DefectDetectionResult> {
  const {
    base,
    options,
    requestId,
    retried = false,
    getMaskWorker,
    syncWorkerSourceImage,
    getSourceImageVersion,
    resetWorkerImageVersion,
    detectSync = detectDustAndScratches
  } = params;

  if (typeof Worker === "undefined") {
    const { width, height, data } = base
      .getContext("2d", { willReadFrequently: true })!
      .getImageData(0, 0, base.width, base.height);
    return Promise.resolve(detectSync(data, width, height, options));
  }

  return new Promise((resolve, reject) => {
    const worker = getMaskWorker();
    const imageVersion = getSourceImageVersion();
    syncWorkerSourceImage(worker, base, imageVersion);
    const onMessage = (event: MessageEvent<MaskWorkerResponse>) => {
      const msg = event.data;
      if (!("requestId" in msg) || msg.requestId !== requestId) return;
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      if (msg.type === "patchResult") {
        resolve({
          patch: msg.rect && msg.data ? { rect: msg.rect, data: new Uint8Array(msg.data) } : null,
          regionCount: typeof msg.regionCount === "number" ? msg.regionCount : 0
        });
      } else if (msg.type === "error") {
        if (msg.code === "IMAGE_VERSION_MISMATCH") {
          resetWorkerImageVersion();
          if (!retried && getSourceImageVersion() === imageVersion) {
            executeDefectDetection({
              ...params,
              retried: true
            }).then(resolve, reject);
            return;
          }
        }
        reject(new Error(msg.message));
      }
    };
    const onError = (err: ErrorEvent) => {
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      resetWorkerImageVersion();
      reject(new Error(err.message || "Mask worker failed."));
    };
    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.postMessage({
      type: "detectDefects",
      requestId,
      imageVersion,
      polarity: options.polarity,
      sensitivity: options.sensitivity,
      maxSize: options.maxSize,
      scratchBoost: options.scratchBoost,
      scopeRect: options.scopeRect ?? null
    });
  });
}

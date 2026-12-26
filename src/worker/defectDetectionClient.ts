import {
  detectDustAndScratches,
  type DefectDetectionOptions,
  type DefectDetectionResult
} from "../utils/defectDetection";
import { sendMaskWorkerSourceRequest, type MaskWorkerTarget } from "./maskWorkerClient";

export interface DefectDetectionCanvasLike {
  width: number;
  height: number;
  getContext(
    contextId: "2d",
    options?: CanvasRenderingContext2DSettings
  ): Pick<CanvasRenderingContext2D, "getImageData"> | null;
}

export type DefectDetectionWorkerLike = MaskWorkerTarget;

export interface ExecuteDefectDetectionParams<
  TCanvas extends DefectDetectionCanvasLike = HTMLCanvasElement,
  TWorker extends DefectDetectionWorkerLike = Worker
> {
  base: TCanvas;
  options: DefectDetectionOptions;
  requestId: number;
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

  const worker = getMaskWorker();
  return sendMaskWorkerSourceRequest({
    worker,
    getCurrentImageVersion: getSourceImageVersion,
    syncSourceImage: (_worker, imageVersion) => syncWorkerSourceImage(worker, base, imageVersion),
    onResetWorkerImageVersion: resetWorkerImageVersion,
    buildRequest: imageVersion => ({
      type: "detectDefects",
      requestId,
      imageVersion,
      polarity: options.polarity,
      sensitivity: options.sensitivity,
      maxSize: options.maxSize,
      scratchBoost: options.scratchBoost,
      scopeRect: options.scopeRect ?? null
    })
  }).then(msg => ({
    patch: msg.rect && msg.data ? { rect: msg.rect, data: new Uint8Array(msg.data) } : null,
    regionCount: typeof msg.regionCount === "number" ? msg.regionCount : 0
  }));
}

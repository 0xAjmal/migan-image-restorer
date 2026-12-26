import type { MorphOp } from "../types/document";
import {
  computeDefectResponseMap,
  normalizeDefectMaxSize,
  normalizeDefectScopeRect,
  thresholdDefectResponseMap,
  type DefectPolarity,
  type DefectResponseMap
} from "../utils/defectDetection";
import type { Rect } from "../utils/maskRoi";
import {
  applyMorphToRoiRgba,
  computeColorRangeMask,
  computeFloodFillMask,
  createFloodFillScratch,
  type FloodFillScratch
} from "../utils/maskSelection";

export type MaskWorkerRequest =
  | {
      type: "setSourceImage";
      imageVersion: number;
      imageRgba: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      type: "clearSourceImage";
    }
  | {
      type: "floodFill";
      requestId: number;
      imageVersion: number;
      seedX: number;
      seedY: number;
      tolerance: number;
    }
  | {
      type: "colorRange";
      requestId: number;
      imageVersion: number;
      seedX: number;
      seedY: number;
      tolerance: number;
    }
  | {
      type: "detectDefects";
      requestId: number;
      imageVersion: number;
      polarity: DefectPolarity;
      sensitivity: number;
      maxSize: number;
      scratchBoost: boolean;
      scopeRect?: Rect | null;
    }
  | {
      type: "morph";
      requestId: number;
      roiRgba: ArrayBuffer;
      dirtyRect: Rect;
      op: MorphOp;
      radius: number;
    };

export type MaskWorkerResponse =
  | {
      type: "patchResult";
      requestId: number;
      rect: Rect | null;
      data: ArrayBuffer | null;
      regionCount?: number;
    }
  | {
      type: "morphResult";
      requestId: number;
      rgba: ArrayBuffer;
      dirtyRect: Rect;
      nextBounds: Rect | null;
    }
  | {
      type: "error";
      requestId: number;
      message: string;
      code?: "IMAGE_VERSION_MISMATCH";
    };

interface CachedSourceImage {
  imageVersion: number;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

interface CachedDefectResponse {
  imageVersion: number;
  polarity: DefectPolarity;
  maxSize: number;
  scratchBoost: boolean;
  scopeRect: Rect | null;
  responseMap: DefectResponseMap;
}

function rectsEqual(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
}

export interface MaskWorkerHandlerDeps {
  computeDefectResponseMap?: typeof computeDefectResponseMap;
  thresholdDefectResponseMap?: typeof thresholdDefectResponseMap;
}

export type MaskWorkerPostMessage = (msg: MaskWorkerResponse, transfer?: Transferable[]) => void;

export function createMaskWorkerHandler(
  postMessage: MaskWorkerPostMessage,
  deps?: MaskWorkerHandlerDeps
) {
  const computeResponseMap = deps?.computeDefectResponseMap ?? computeDefectResponseMap;
  const thresholdResponseMap = deps?.thresholdDefectResponseMap ?? thresholdDefectResponseMap;

  let cachedImage: CachedSourceImage | null = null;
  let floodFillScratch: FloodFillScratch | null = null;
  let cachedDefectResponse: CachedDefectResponse | null = null;

  return (event: MessageEvent<MaskWorkerRequest>) => {
    const msg = event.data;
    try {
      if (msg.type === "setSourceImage") {
        const dimensionsChanged =
          !cachedImage ||
          cachedImage.width !== msg.width ||
          cachedImage.height !== msg.height;
        cachedImage = {
          imageVersion: msg.imageVersion,
          rgba: new Uint8ClampedArray(msg.imageRgba),
          width: msg.width,
          height: msg.height
        };
        cachedDefectResponse = null;
        if (dimensionsChanged || !floodFillScratch) {
          floodFillScratch = createFloodFillScratch(msg.width * msg.height);
        }
        return;
      }

      if (msg.type === "clearSourceImage") {
        cachedImage = null;
        floodFillScratch = null;
        cachedDefectResponse = null;
        return;
      }

      if (msg.type === "floodFill" || msg.type === "colorRange" || msg.type === "detectDefects") {
        if (!cachedImage || cachedImage.imageVersion !== msg.imageVersion) {
          postMessage({
            type: "error",
            requestId: msg.requestId,
            code: "IMAGE_VERSION_MISMATCH",
            message: cachedImage
              ? `Mask worker image version mismatch (requested ${msg.imageVersion}, cached ${cachedImage.imageVersion}).`
              : `Mask worker has no cached source image for version ${msg.imageVersion}.`
          });
          return;
        }

        if (msg.type === "detectDefects") {
          if (!(msg.sensitivity > 0)) {
            postMessage({
              type: "patchResult",
              requestId: msg.requestId,
              rect: null,
              data: null,
              regionCount: 0
            });
            return;
          }

          const normalizedMaxSize = normalizeDefectMaxSize(msg.maxSize);
          const normalizedScopeRect = normalizeDefectScopeRect(
            msg.scopeRect,
            cachedImage.width,
            cachedImage.height
          );

          const isCacheHit =
            cachedDefectResponse !== null &&
            cachedDefectResponse.imageVersion === msg.imageVersion &&
            cachedDefectResponse.polarity === msg.polarity &&
            cachedDefectResponse.maxSize === normalizedMaxSize &&
            cachedDefectResponse.scratchBoost === msg.scratchBoost &&
            rectsEqual(cachedDefectResponse.scopeRect, normalizedScopeRect);

          if (!isCacheHit) {
            const responseMap = computeResponseMap(
              cachedImage.rgba,
              cachedImage.width,
              cachedImage.height,
              {
                polarity: msg.polarity,
                maxSize: normalizedMaxSize,
                scratchBoost: msg.scratchBoost,
                scopeRect: normalizedScopeRect
              }
            );
            cachedDefectResponse = {
              imageVersion: msg.imageVersion,
              polarity: msg.polarity,
              maxSize: normalizedMaxSize,
              scratchBoost: msg.scratchBoost,
              scopeRect: normalizedScopeRect,
              responseMap
            };
          }

          const { patch, regionCount } = thresholdResponseMap(
            cachedDefectResponse!.responseMap,
            msg.sensitivity
          );
          if (patch) {
            postMessage(
              {
                type: "patchResult",
                requestId: msg.requestId,
                rect: patch.rect,
                data: patch.data.buffer,
                regionCount
              },
              [patch.data.buffer]
            );
          } else {
            postMessage({
              type: "patchResult",
              requestId: msg.requestId,
              rect: null,
              data: null,
              regionCount: 0
            });
          }
          return;
        }

        if (msg.type === "floodFill" && !floodFillScratch) {
          floodFillScratch = createFloodFillScratch(cachedImage.width * cachedImage.height);
        }

        const patch =
          msg.type === "floodFill"
            ? computeFloodFillMask(
                cachedImage.rgba,
                cachedImage.width,
                cachedImage.height,
                msg.seedX,
                msg.seedY,
                msg.tolerance,
                floodFillScratch ?? undefined
              )
            : computeColorRangeMask(
                cachedImage.rgba,
                cachedImage.width,
                cachedImage.height,
                msg.seedX,
                msg.seedY,
                msg.tolerance
              );
        if (patch) {
          postMessage(
            { type: "patchResult", requestId: msg.requestId, rect: patch.rect, data: patch.data.buffer },
            [patch.data.buffer]
          );
        } else {
          postMessage({ type: "patchResult", requestId: msg.requestId, rect: null, data: null });
        }
      } else if (msg.type === "morph") {
        const roiRgba = new Uint8ClampedArray(msg.roiRgba);
        const { rgba, localBounds } = applyMorphToRoiRgba(
          roiRgba,
          msg.dirtyRect.w,
          msg.dirtyRect.h,
          msg.op,
          msg.radius
        );
        const nextBounds = localBounds
          ? {
              x: msg.dirtyRect.x + localBounds.x,
              y: msg.dirtyRect.y + localBounds.y,
              w: localBounds.w,
              h: localBounds.h
            }
          : null;
        postMessage(
          {
            type: "morphResult",
            requestId: msg.requestId,
            rgba: rgba.buffer,
            dirtyRect: msg.dirtyRect,
            nextBounds
          },
          [rgba.buffer]
        );
      }
    } catch (err) {
      if ("requestId" in msg) {
        postMessage({
          type: "error",
          requestId: msg.requestId,
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }
  };
}

if (typeof self !== "undefined" && typeof self.postMessage === "function") {
  self.onmessage = createMaskWorkerHandler((msg, transfer) => {
    if (transfer && transfer.length > 0) {
      self.postMessage(msg, { transfer });
    } else {
      self.postMessage(msg);
    }
  });
}

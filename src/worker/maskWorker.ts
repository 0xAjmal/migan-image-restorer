import type { MorphOp } from "../types/document";
import { detectDustAndScratches, type DefectPolarity } from "../utils/defectDetection";
import type { Rect } from "../utils/maskRoi";
import {
  applyMorphToRoiRgba,
  computeColorRangeMask,
  computeFloodFillMask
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

export type MaskWorkerPostMessage = (msg: MaskWorkerResponse, transfer?: Transferable[]) => void;

export function createMaskWorkerHandler(postMessage: MaskWorkerPostMessage) {
  let cachedImage: CachedSourceImage | null = null;

  return (event: MessageEvent<MaskWorkerRequest>) => {
    const msg = event.data;
    try {
      if (msg.type === "setSourceImage") {
        cachedImage = {
          imageVersion: msg.imageVersion,
          rgba: new Uint8ClampedArray(msg.imageRgba),
          width: msg.width,
          height: msg.height
        };
        return;
      }

      if (msg.type === "clearSourceImage") {
        cachedImage = null;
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
          const { patch, regionCount } = detectDustAndScratches(
            cachedImage.rgba,
            cachedImage.width,
            cachedImage.height,
            {
              polarity: msg.polarity,
              sensitivity: msg.sensitivity,
              maxSize: msg.maxSize,
              scratchBoost: msg.scratchBoost,
              scopeRect: msg.scopeRect
            }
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

        const patch =
          msg.type === "floodFill"
            ? computeFloodFillMask(
                cachedImage.rgba,
                cachedImage.width,
                cachedImage.height,
                msg.seedX,
                msg.seedY,
                msg.tolerance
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

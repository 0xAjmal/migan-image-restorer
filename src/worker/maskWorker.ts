import type { MorphOp } from "../types/document";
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
  let floodFillScratch: FloodFillScratch | null = null;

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
        if (dimensionsChanged || !floodFillScratch) {
          floodFillScratch = createFloodFillScratch(msg.width * msg.height);
        }
        return;
      }

      if (msg.type === "clearSourceImage") {
        cachedImage = null;
        floodFillScratch = null;
        return;
      }

      if (msg.type === "floodFill" || msg.type === "colorRange") {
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

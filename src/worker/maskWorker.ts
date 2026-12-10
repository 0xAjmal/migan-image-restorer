import type { MorphOp } from "../types/document";
import type { Rect } from "../utils/maskRoi";
import {
  applyMorphToMaskRgba,
  computeColorRangeMask,
  computeFloodFillMask
} from "../utils/maskSelection";

type MaskWorkerRequest =
  | {
      type: "floodFill";
      requestId: number;
      imageRgba: ArrayBuffer;
      width: number;
      height: number;
      seedX: number;
      seedY: number;
      tolerance: number;
    }
  | {
      type: "colorRange";
      requestId: number;
      imageRgba: ArrayBuffer;
      width: number;
      height: number;
      seedX: number;
      seedY: number;
      tolerance: number;
    }
  | {
      type: "morph";
      requestId: number;
      maskRgba: ArrayBuffer;
      width: number;
      height: number;
      op: MorphOp;
      radius: number;
      bounds?: Rect | null;
    };

self.onmessage = (event: MessageEvent<MaskWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "floodFill" || msg.type === "colorRange") {
      const rgba = new Uint8ClampedArray(msg.imageRgba);
      const patch =
        msg.type === "floodFill"
          ? computeFloodFillMask(rgba, msg.width, msg.height, msg.seedX, msg.seedY, msg.tolerance)
          : computeColorRangeMask(rgba, msg.width, msg.height, msg.seedX, msg.seedY, msg.tolerance);
      if (patch) {
        self.postMessage(
          { type: "patchResult", requestId: msg.requestId, rect: patch.rect, data: patch.data.buffer },
          { transfer: [patch.data.buffer] }
        );
      } else {
        self.postMessage({ type: "patchResult", requestId: msg.requestId, rect: null, data: null });
      }
    } else if (msg.type === "morph") {
      const maskRgba = new Uint8ClampedArray(msg.maskRgba);
      const { rgba, dirtyRect } = applyMorphToMaskRgba(
        maskRgba,
        msg.width,
        msg.height,
        msg.op,
        msg.radius,
        msg.bounds
      );
      self.postMessage(
        { type: "morphResult", requestId: msg.requestId, rgba: rgba.buffer, dirtyRect },
        { transfer: [rgba.buffer] }
      );
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err)
    });
  }
};

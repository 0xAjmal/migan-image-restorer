import { warpPerspectiveRgba, type Matrix3x3 } from "../utils/perspective";

export type GeometrySourceSlot = "preview" | "apply";

export type GeometryWorkerRequest =
  | {
      type: "setSourceImage";
      slot?: GeometrySourceSlot;
      sourceKey: string;
      imageRgba: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      type: "clearSourceImage";
      slot?: GeometrySourceSlot;
    }
  | {
      type: "warp";
      requestId: number;
      slot?: GeometrySourceSlot;
      sourceKey: string;
      dstToSrc: Matrix3x3;
      outWidth: number;
      outHeight: number;
      recycleBuffer?: ArrayBuffer;
    };

export type GeometryWorkerResponse =
  | {
      type: "warpResult";
      requestId: number;
      rgba: ArrayBuffer;
      width: number;
      height: number;
    }
  | {
      type: "error";
      requestId: number;
      message: string;
      code?: "SOURCE_MISMATCH";
    };

interface CachedGeometrySource {
  sourceKey: string;
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

export type GeometryWorkerPostMessage = (
  msg: GeometryWorkerResponse,
  transfer?: Transferable[]
) => void;

export function createGeometryWorkerHandler(postMessage: GeometryWorkerPostMessage) {
  const cachedSources: Record<GeometrySourceSlot, CachedGeometrySource | null> = {
    preview: null,
    apply: null
  };

  return (event: MessageEvent<GeometryWorkerRequest>) => {
    const msg = event.data;
    try {
      if (msg.type === "setSourceImage") {
        const slot: GeometrySourceSlot = msg.slot ?? "preview";
        cachedSources[slot] = {
          sourceKey: msg.sourceKey,
          rgba: new Uint8ClampedArray(msg.imageRgba),
          width: msg.width,
          height: msg.height
        };
        return;
      }

      if (msg.type === "clearSourceImage") {
        if (msg.slot) {
          cachedSources[msg.slot] = null;
        } else {
          cachedSources.preview = null;
          cachedSources.apply = null;
        }
        return;
      }

      if (msg.type === "warp") {
        const slot: GeometrySourceSlot = msg.slot ?? "preview";
        const cached = cachedSources[slot];
        if (!cached || cached.sourceKey !== msg.sourceKey) {
          postMessage({
            type: "error",
            requestId: msg.requestId,
            code: "SOURCE_MISMATCH",
            message: cached
              ? `Geometry worker source mismatch on "${slot}" (requested ${msg.sourceKey}, cached ${cached.sourceKey}).`
              : `Geometry worker has no cached "${slot}" source image for ${msg.sourceKey}.`
          });
          return;
        }

        const outW = Math.max(1, Math.round(msg.outWidth));
        const outH = Math.max(1, Math.round(msg.outHeight));
        const requiredBytes = outW * outH * 4;
        const reusableOut =
          msg.recycleBuffer && msg.recycleBuffer.byteLength === requiredBytes
            ? new Uint8ClampedArray(msg.recycleBuffer)
            : undefined;

        const warped = warpPerspectiveRgba(
          cached.rgba,
          cached.width,
          cached.height,
          msg.dstToSrc,
          outW,
          outH,
          reusableOut
        );

        postMessage(
          {
            type: "warpResult",
            requestId: msg.requestId,
            rgba: warped.buffer,
            width: outW,
            height: outH
          },
          [warped.buffer]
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
  self.onmessage = createGeometryWorkerHandler((msg, transfer) => {
    if (transfer && transfer.length > 0) {
      self.postMessage(msg, { transfer });
    } else {
      self.postMessage(msg);
    }
  });
}

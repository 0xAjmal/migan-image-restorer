import { warpPerspectiveRgba, type Matrix3x3 } from "../utils/perspective";
import { warpFieldRgba, type WarpMeshSpec } from "../utils/warpLiquify";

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
    }
  | {
      type: "warpField";
      requestId: number;
      slot?: GeometrySourceSlot;
      sourceKey: string;
      outWidth: number;
      outHeight: number;
      mesh?: WarpMeshSpec | null;
      liquify?: {
        width: number;
        height: number;
        field: ArrayBuffer;
      } | null;
      recycleBuffer?: ArrayBuffer;
    };

export const MAX_GEOMETRY_OUTPUT_DIM = 16_384;
export const MAX_GEOMETRY_OUTPUT_PIXELS = 64 * 1024 * 1024; // 64 MP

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
      code?: "SOURCE_MISMATCH" | "INVALID_DIMENSIONS";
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

        if (
          !Number.isFinite(msg.outWidth) ||
          !Number.isFinite(msg.outHeight) ||
          msg.outWidth <= 0 ||
          msg.outHeight <= 0
        ) {
          postMessage({
            type: "error",
            requestId: msg.requestId,
            code: "INVALID_DIMENSIONS",
            message: `Geometry output dimensions must be finite positive numbers (received ${String(msg.outWidth)}×${String(msg.outHeight)}).`
          });
          return;
        }

        const outW = Math.round(msg.outWidth);
        const outH = Math.round(msg.outHeight);
        if (
          outW < 1 ||
          outH < 1 ||
          outW > MAX_GEOMETRY_OUTPUT_DIM ||
          outH > MAX_GEOMETRY_OUTPUT_DIM ||
          outW * outH > MAX_GEOMETRY_OUTPUT_PIXELS
        ) {
          postMessage({
            type: "error",
            requestId: msg.requestId,
            code: "INVALID_DIMENSIONS",
            message: `Geometry output size (${outW}×${outH}) exceeds the browser safety limit (max ${MAX_GEOMETRY_OUTPUT_DIM}px per side, ${Math.round(MAX_GEOMETRY_OUTPUT_PIXELS / (1024 * 1024))} MP total).`
          });
          return;
        }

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
        return;
      }

      if (msg.type === "warpField") {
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

        if (
          !Number.isFinite(msg.outWidth) ||
          !Number.isFinite(msg.outHeight) ||
          msg.outWidth <= 0 ||
          msg.outHeight <= 0
        ) {
          postMessage({
            type: "error",
            requestId: msg.requestId,
            code: "INVALID_DIMENSIONS",
            message: `Geometry output dimensions must be finite positive numbers (received ${String(msg.outWidth)}×${String(msg.outHeight)}).`
          });
          return;
        }

        const outW = Math.round(msg.outWidth);
        const outH = Math.round(msg.outHeight);
        if (
          outW < 1 ||
          outH < 1 ||
          outW > MAX_GEOMETRY_OUTPUT_DIM ||
          outH > MAX_GEOMETRY_OUTPUT_DIM ||
          outW * outH > MAX_GEOMETRY_OUTPUT_PIXELS
        ) {
          postMessage({
            type: "error",
            requestId: msg.requestId,
            code: "INVALID_DIMENSIONS",
            message: `Geometry output size (${outW}×${outH}) exceeds the browser safety limit (max ${MAX_GEOMETRY_OUTPUT_DIM}px per side, ${Math.round(MAX_GEOMETRY_OUTPUT_PIXELS / (1024 * 1024))} MP total).`
          });
          return;
        }

        const requiredBytes = outW * outH * 4;
        const reusableOut =
          msg.recycleBuffer && msg.recycleBuffer.byteLength === requiredBytes
            ? new Uint8ClampedArray(msg.recycleBuffer)
            : undefined;

        const liquify =
          msg.liquify &&
          msg.liquify.width > 0 &&
          msg.liquify.height > 0 &&
          msg.liquify.field.byteLength === msg.liquify.width * msg.liquify.height * 2 * 4
            ? {
                width: msg.liquify.width,
                height: msg.liquify.height,
                data: new Float32Array(msg.liquify.field)
              }
            : null;

        const warped = warpFieldRgba(
          cached.rgba,
          cached.width,
          cached.height,
          outW,
          outH,
          {
            mesh: msg.mesh ?? null,
            liquify
          },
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

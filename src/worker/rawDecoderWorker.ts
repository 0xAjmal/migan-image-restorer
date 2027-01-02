export type RawWorkerRequest =
  | {
      id: number;
      type: "open";
      sessionId: number;
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      type: "clone-buffer";
      sessionId: number;
    }
  | {
      id: number;
      type: "convert-rgba";
      data: ArrayBuffer;
      byteOffset: number;
      byteLength: number;
      isUint16: boolean;
      width: number;
      height: number;
      colors: number;
      bits: number;
      maxDim?: number;
    }
  | {
      id: number;
      type: "close";
      sessionId: number;
    };

export type RawWorkerResponse =
  | {
      id: number;
      type: "opened";
    }
  | {
      id: number;
      type: "cloned-buffer";
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      type: "converted-rgba";
      width: number;
      height: number;
      rgba: ArrayBuffer;
    }
  | {
      id: number;
      type: "closed";
    }
  | {
      id: number;
      type: "error";
      message: string;
    };

export function rgbToRgba(
  data: Uint8Array | Uint16Array,
  width: number,
  height: number,
  colors: number,
  bits: number
): Uint8ClampedArray {
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const shift = bits > 8 ? bits - 8 : 0;

  if (colors === 4) {
    if (shift === 0 && data instanceof Uint8Array) {
      rgba.set(data.subarray(0, pixelCount * 4));
      return rgba;
    }
    for (let i = 0; i < pixelCount * 4; i++) {
      rgba[i] = data[i] >> shift;
    }
    return rgba;
  }

  if (colors === 1) {
    for (let p = 0; p < pixelCount; p++) {
      const v = data[p] >> shift;
      const di = p * 4;
      rgba[di] = v;
      rgba[di + 1] = v;
      rgba[di + 2] = v;
      rgba[di + 3] = 255;
    }
    return rgba;
  }

  // Standard 3-channel RGB from LibRaw
  for (let p = 0; p < pixelCount; p++) {
    const si = p * 3;
    const di = p * 4;
    rgba[di] = data[si] >> shift;
    rgba[di + 1] = data[si + 1] >> shift;
    rgba[di + 2] = data[si + 2] >> shift;
    rgba[di + 3] = 255;
  }
  return rgba;
}

export function downscaleRgbaBox(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  const dst = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.floor((y + 0.5) * scaleY));
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.floor((x + 0.5) * scaleX));
      const si = (sy * srcW + sx) * 4;
      const di = (y * dstW + x) * 4;
      dst[di] = src[si];
      dst[di + 1] = src[si + 1];
      dst[di + 2] = src[si + 2];
      dst[di + 3] = src[si + 3];
    }
  }
  return dst;
}

export function createRawWorkerHandler(
  postMessage: (message: RawWorkerResponse, transfer?: Transferable[]) => void
): {
  handleRequest: (req: RawWorkerRequest) => void;
  hasActiveSession: () => boolean;
} {
  let activeSession: { sessionId: number; buffer: ArrayBuffer } | null = null;

  const handleRequest = (req: RawWorkerRequest): void => {
    try {
      if (req.type === "close") {
        if (activeSession && activeSession.sessionId === req.sessionId) {
          activeSession = null;
        }
        postMessage({ id: req.id, type: "closed" });
        return;
      }

      if (req.type === "open") {
        activeSession = {
          sessionId: req.sessionId,
          buffer: req.buffer
        };
        postMessage({ id: req.id, type: "opened" });
        return;
      }

      if (req.type === "clone-buffer") {
        if (!activeSession || activeSession.sessionId !== req.sessionId) {
          postMessage({
            id: req.id,
            type: "error",
            message: "RAW decoder session is not open."
          });
          return;
        }
        const copy = activeSession.buffer.slice(0);
        postMessage(
          {
            id: req.id,
            type: "cloned-buffer",
            buffer: copy
          },
          [copy]
        );
        return;
      }

      const view = req.isUint16
        ? new Uint16Array(req.data, req.byteOffset, req.byteLength / 2)
        : new Uint8Array(req.data, req.byteOffset, req.byteLength);

      let outRgba = rgbToRgba(view, req.width, req.height, req.colors, req.bits);
      let outW = req.width;
      let outH = req.height;

      if (req.maxDim && req.maxDim > 0 && Math.max(outW, outH) > req.maxDim) {
        const scale = req.maxDim / Math.max(outW, outH);
        outW = Math.max(1, Math.round(outW * scale));
        outH = Math.max(1, Math.round(outH * scale));
        outRgba = downscaleRgbaBox(outRgba, req.width, req.height, outW, outH);
      }

      const transferBuffer =
        outRgba.byteOffset === 0 && outRgba.byteLength === outRgba.buffer.byteLength
          ? (outRgba.buffer as ArrayBuffer)
          : outRgba.slice().buffer;

      postMessage(
        {
          id: req.id,
          type: "converted-rgba",
          width: outW,
          height: outH,
          rgba: transferBuffer
        },
        [transferBuffer]
      );
    } catch (err) {
      postMessage({
        id: req.id,
        type: "error",
        message: err instanceof Error ? err.message : "Could not process RAW pixel data."
      });
    }
  };

  return {
    handleRequest,
    hasActiveSession: () => activeSession !== null
  };
}

if (typeof self !== "undefined") {
  const workerScope = self as unknown as {
    onmessage: ((event: MessageEvent<RawWorkerRequest>) => void) | null;
    postMessage: (message: RawWorkerResponse, transfer?: Transferable[]) => void;
  };
  const { handleRequest } = createRawWorkerHandler((message, transfer) => {
    if (transfer && transfer.length > 0) {
      workerScope.postMessage(message, transfer);
    } else {
      workerScope.postMessage(message);
    }
  });
  workerScope.onmessage = (event: MessageEvent<RawWorkerRequest>) => {
    handleRequest(event.data);
  };
}

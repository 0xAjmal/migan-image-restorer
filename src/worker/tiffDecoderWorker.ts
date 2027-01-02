import UTIF from "utif2";
import { MAX_SOURCE_PIXELS } from "../types/document";

export const DEFAULT_MAX_TIFF_PIXELS = MAX_SOURCE_PIXELS;

export interface TiffPageSummary {
  index: number;
  width: number;
  height: number;
  bitsPerSample: number;
  compression: string;
}

export type TiffWorkerRequest =
  | {
      id: number;
      type: "inspect";
      buffer: ArrayBuffer;
    }
  | {
      id: number;
      type: "decode";
      buffer: ArrayBuffer;
      pageIndex: number;
      maxPixels?: number;
      maxDim?: number;
    };

export type TiffWorkerResponse =
  | {
      id: number;
      type: "inspected";
      pageCount: number;
      pages: TiffPageSummary[];
    }
  | {
      id: number;
      type: "decoded";
      width: number;
      height: number;
      sourceWidth: number;
      sourceHeight: number;
      pageCount: number;
      bitsPerSample: number;
      rgba: ArrayBuffer;
    }
  | {
      id: number;
      type: "oversized";
      sourceWidth: number;
      sourceHeight: number;
      pageCount: number;
      bitsPerSample: number;
    }
  | {
      id: number;
      type: "error";
      message: string;
    };

function readTagNumber(ifd: UTIF.IFD, key: string, fallback: number): number {
  const raw = ifd[key];
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === "number" && Number.isFinite(raw[0])) {
    return raw[0];
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw;
  }
  return fallback;
}

function describeCompression(code: number): string {
  switch (code) {
    case 1:
      return "Uncompressed";
    case 5:
      return "LZW";
    case 6:
    case 7:
      return "JPEG";
    case 8:
    case 32946:
      return "Deflate";
    case 32773:
      return "PackBits";
    default:
      return code > 0 ? `TIFF #${code}` : "Unknown";
  }
}

function extractImageIfds(buffer: ArrayBuffer): UTIF.IFD[] {
  const ifds = UTIF.decode(buffer);
  const valid = ifds.filter(ifd => {
    const w = readTagNumber(ifd, "t256", ifd.width || 0);
    const h = readTagNumber(ifd, "t257", ifd.height || 0);
    return w > 0 && h > 0;
  });
  return valid.length > 0 ? valid : ifds;
}

function downscaleRgbaBox(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8Array {
  const dst = new Uint8Array(dstW * dstH * 4);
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

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<TiffWorkerRequest>) => void) | null;
  postMessage: (message: TiffWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (event: MessageEvent<TiffWorkerRequest>) => {
  const req = event.data;
  try {
    const ifds = extractImageIfds(req.buffer);
    if (ifds.length === 0) {
      workerScope.postMessage({
        id: req.id,
        type: "error",
        message: "No image pages found in TIFF file."
      });
      return;
    }

    if (req.type === "inspect") {
      const pages: TiffPageSummary[] = ifds.map((ifd, index) => ({
        index,
        width: readTagNumber(ifd, "t256", ifd.width || 0),
        height: readTagNumber(ifd, "t257", ifd.height || 0),
        bitsPerSample: readTagNumber(ifd, "t258", 8),
        compression: describeCompression(readTagNumber(ifd, "t259", 1))
      }));
      workerScope.postMessage({
        id: req.id,
        type: "inspected",
        pageCount: pages.length,
        pages
      });
      return;
    }

    const clampedIndex = Math.max(0, Math.min(ifds.length - 1, Math.floor(req.pageIndex || 0)));
    const ifd = ifds[clampedIndex];
    const headerW = readTagNumber(ifd, "t256", ifd.width || 0);
    const headerH = readTagNumber(ifd, "t257", ifd.height || 0);
    const bitsPerSample = readTagNumber(ifd, "t258", 8);
    const effectiveMaxPixels =
      typeof req.maxPixels === "number" && Number.isFinite(req.maxPixels) && req.maxPixels > 0
        ? req.maxPixels
        : DEFAULT_MAX_TIFF_PIXELS;

    if (headerW > 0 && headerH > 0 && headerW * headerH > effectiveMaxPixels) {
      workerScope.postMessage({
        id: req.id,
        type: "oversized",
        sourceWidth: headerW,
        sourceHeight: headerH,
        pageCount: ifds.length,
        bitsPerSample
      });
      return;
    }

    UTIF.decodeImage(req.buffer, ifd);
    const sourceWidth = ifd.width || headerW;
    const sourceHeight = ifd.height || headerH;
    if (sourceWidth <= 0 || sourceHeight <= 0) {
      workerScope.postMessage({
        id: req.id,
        type: "error",
        message: "TIFF page has invalid dimensions."
      });
      return;
    }

    if (sourceWidth * sourceHeight > effectiveMaxPixels) {
      workerScope.postMessage({
        id: req.id,
        type: "oversized",
        sourceWidth,
        sourceHeight,
        pageCount: ifds.length,
        bitsPerSample
      });
      return;
    }

    const fullRgba = UTIF.toRGBA8(ifd);
    let outRgba: Uint8Array = fullRgba;
    let outW = sourceWidth;
    let outH = sourceHeight;

    if (req.maxDim && req.maxDim > 0 && Math.max(sourceWidth, sourceHeight) > req.maxDim) {
      const scale = req.maxDim / Math.max(sourceWidth, sourceHeight);
      outW = Math.max(1, Math.round(sourceWidth * scale));
      outH = Math.max(1, Math.round(sourceHeight * scale));
      outRgba = downscaleRgbaBox(fullRgba, sourceWidth, sourceHeight, outW, outH);
    }

    // Ensure transferable ArrayBuffer owns exact slice
    const transferBuffer =
      outRgba.byteOffset === 0 && outRgba.byteLength === outRgba.buffer.byteLength
        ? (outRgba.buffer as ArrayBuffer)
        : outRgba.slice().buffer;

    workerScope.postMessage(
      {
        id: req.id,
        type: "decoded",
        width: outW,
        height: outH,
        sourceWidth,
        sourceHeight,
        pageCount: ifds.length,
        bitsPerSample,
        rgba: transferBuffer
      },
      [transferBuffer]
    );
  } catch (err) {
    workerScope.postMessage({
      id: req.id,
      type: "error",
      message: err instanceof Error ? err.message : "Could not decode TIFF file."
    });
  }
};

export type HeicHdrToneMapMode = "auto-sdr" | "preserve-highlights";
export type HeicColorSpace = "display-p3" | "srgb" | "rec2020";

export interface HeicFrameSummary {
  index: number;
  width: number;
  height: number;
  isPrimary: boolean;
  hasAlpha: boolean;
  bitDepth: number;
  colorSpace: HeicColorSpace;
  colorSpaceLabel: string;
  isHdr: boolean;
  thumbnailWidth?: number;
  thumbnailHeight?: number;
  thumbnailRgba?: ArrayBuffer;
}

export type HeicWorkerRequest =
  | {
      id: number;
      type: "inspect";
      buffer: ArrayBuffer;
      thumbnailMaxDim?: number;
    }
  | {
      id: number;
      type: "decode";
      buffer: ArrayBuffer;
      imageIndex: number;
      hdrToneMap?: HeicHdrToneMapMode;
      colorSpace?: HeicColorSpace;
      maxPixels?: number;
      maxDim?: number;
    };

export type HeicWorkerResponse =
  | {
      id: number;
      type: "inspected";
      frameCount: number;
      primaryIndex: number;
      bitDepth: number;
      colorSpace: HeicColorSpace;
      colorSpaceLabel: string;
      isHdr: boolean;
      frames: HeicFrameSummary[];
    }
  | {
      id: number;
      type: "decoded";
      width: number;
      height: number;
      sourceWidth: number;
      sourceHeight: number;
      frameCount: number;
      bitDepth: number;
      colorSpace: HeicColorSpace;
      colorSpaceLabel: string;
      isHdr: boolean;
      rgba: ArrayBuffer;
    }
  | {
      id: number;
      type: "oversized";
      sourceWidth: number;
      sourceHeight: number;
      frameCount: number;
      bitDepth: number;
    }
  | {
      id: number;
      type: "error";
      message: string;
    };

interface LibheifImage {
  get_width(): number;
  get_height(): number;
  is_primary(): boolean;
  has_alpha_channel(): boolean;
  display(
    imageData: { data: Uint8ClampedArray; width: number; height: number },
    callback: (displayData: { data: Uint8ClampedArray; width: number; height: number } | null) => void
  ): void;
  free(): void;
}

interface LibheifDecoder {
  decoder?: unknown;
  decode(buffer: Uint8Array): LibheifImage[];
}

interface LibheifModule {
  HeifDecoder: new () => LibheifDecoder;
  heif_context_free?: (ctx: unknown) => void;
}

interface ContainerColorMetadata {
  bitDepth: number;
  colorSpace: HeicColorSpace;
  colorSpaceLabel: string;
  isHdr: boolean;
}

let libheifPromise: Promise<LibheifModule> | null = null;

async function getLibheif(): Promise<LibheifModule> {
  if (!libheifPromise) {
    libheifPromise = (async () => {
      const mod = await import("libheif-js/libheif-wasm/libheif-bundle.mjs");
      const factory = (mod as { default?: unknown }).default ?? mod;
      const instance =
        typeof factory === "function" ? await (factory as () => LibheifModule | Promise<LibheifModule>)() : factory;
      return instance as LibheifModule;
    })().catch(err => {
      libheifPromise = null;
      throw err;
    });
  }
  return libheifPromise;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3]
  );
}

/**
 * Lightweight ISOBMFF box scanner to extract bit depth (`pixi`) and color space / HDR
 * signaling (`colr` nclx or ICC profile description) directly from HEIC/HEIF headers.
 */
export function parseHeifContainerMetadata(bytes: Uint8Array): ContainerColorMetadata {
  let bitDepth = 8;
  let colorSpace: HeicColorSpace = "srgb";
  let colorSpaceLabel = "sRGB IEC61966-2.1";
  let isHdr = false;

  const CONTAINER_BOXES = new Set(["meta", "iprp", "ipco"]);
  const FULL_BOXES = new Set(["meta"]);

  const scanRange = (start: number, end: number, depth: number) => {
    if (depth > 6) return;
    let pos = start;
    while (pos + 8 <= end) {
      let size = readUint32BE(bytes, pos);
      const type = readFourCC(bytes, pos + 4);
      let headerSize = 8;

      if (size === 1) {
        if (pos + 16 > end) break;
        const hi = readUint32BE(bytes, pos + 8);
        const lo = readUint32BE(bytes, pos + 12);
        size = hi * 0x100000000 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - pos;
      }

      if (size < headerSize || pos + size > end) break;
      const bodyStart = pos + headerSize;
      const bodyEnd = pos + size;

      if (type === "pixi" && bodyStart + 5 <= bodyEnd) {
        // FullBox: 4 bytes version+flags, 1 byte num_channels, then 1 byte per channel bit depth
        const numChannels = bytes[bodyStart + 4];
        if (numChannels > 0 && bodyStart + 5 + numChannels <= bodyEnd) {
          let maxBits = 0;
          for (let i = 0; i < numChannels; i++) {
            const b = bytes[bodyStart + 5 + i];
            if (b > maxBits && b <= 16) maxBits = b;
          }
          if (maxBits >= 8) {
            bitDepth = Math.max(bitDepth, maxBits);
          }
        }
      } else if (type === "colr" && bodyStart + 4 <= bodyEnd) {
        const colourType = readFourCC(bytes, bodyStart);
        if (colourType === "nclx" && bodyStart + 10 <= bodyEnd) {
          const primaries = readUint16BE(bytes, bodyStart + 4);
          const transfer = readUint16BE(bytes, bodyStart + 6);
          if (primaries === 12 || primaries === 11) {
            colorSpace = "display-p3";
            colorSpaceLabel = "Display P3";
          } else if (primaries === 9) {
            colorSpace = "rec2020";
            colorSpaceLabel = "Rec. 2020";
          } else if (primaries === 1) {
            colorSpace = "srgb";
            colorSpaceLabel = "sRGB IEC61966-2.1";
          }
          // PQ (16) or HLG (18) transfer characteristics indicate HDR
          if (transfer === 16 || transfer === 18) {
            isHdr = true;
          }
        } else if ((colourType === "prof" || colourType === "rICC") && bodyStart + 4 < bodyEnd) {
          // Search ICC profile ASCII bytes for common wide-gamut identifiers
          const iccSlice = bytes.subarray(bodyStart + 4, Math.min(bodyEnd, bodyStart + 4096));
          let ascii = "";
          for (let i = 0; i < iccSlice.length; i++) {
            const ch = iccSlice[i];
            ascii += ch >= 32 && ch <= 126 ? String.fromCharCode(ch) : " ";
          }
          if (/Display\s*P3|DCI-P3|P3\b/i.test(ascii)) {
            colorSpace = "display-p3";
            colorSpaceLabel = "Display P3";
          } else if (/2020|BT\.2020|Rec\.?\s*2020/i.test(ascii)) {
            colorSpace = "rec2020";
            colorSpaceLabel = "Rec. 2020";
          }
          if (/PQ|HLG|HDR|2100/i.test(ascii)) {
            isHdr = true;
          }
        }
      } else if (CONTAINER_BOXES.has(type)) {
        const childStart = FULL_BOXES.has(type) ? bodyStart + 4 : bodyStart;
        if (childStart < bodyEnd) {
          scanRange(childStart, bodyEnd, depth + 1);
        }
      }

      pos = bodyEnd;
    }
  };

  scanRange(0, bytes.length, 0);
  if (bitDepth >= 10) {
    isHdr = true;
  }

  return { bitDepth, colorSpace, colorSpaceLabel, isHdr };
}

function displayHeifImage(image: LibheifImage, width: number, height: number): Promise<Uint8ClampedArray> {
  const rgba = new Uint8ClampedArray(width * height * 4);
  return new Promise((resolve, reject) => {
    image.display({ data: rgba, width, height }, displayData => {
      if (!displayData || !displayData.data) {
        reject(new Error("HEIC/HEIF image decoding failed."));
        return;
      }
      resolve(displayData.data);
    });
  });
}

/**
 * Soft-knee highlight roll-off curve for "preserve-highlights" tone-mapping mode.
 * Gently compresses upper highlights (> 0.72) while keeping midtones and shadows intact.
 */
function applyHighlightPreserveToneMap(rgba: Uint8ClampedArray): void {
  const lut = new Uint8Array(256);
  const knee = 0.72;
  const range = 1 - knee;
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let y: number;
    if (x <= knee) {
      y = x;
    } else {
      const t = (x - knee) / range;
      // Smooth Reinhard-style roll-off above the knee
      y = knee + range * ((t * 0.88) / (1 + t * 0.35));
    }
    lut[i] = Math.max(0, Math.min(255, Math.round(y * 255)));
  }

  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = lut[rgba[i]];
    rgba[i + 1] = lut[rgba[i + 1]];
    rgba[i + 2] = lut[rgba[i + 2]];
  }
}

function downscaleRgba(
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

function toOwnedArrayBuffer(arr: Uint8ClampedArray): ArrayBuffer {
  if (arr.byteOffset === 0 && arr.byteLength === arr.buffer.byteLength) {
    return arr.buffer as ArrayBuffer;
  }
  return arr.slice().buffer;
}

const MAX_INSPECT_THUMBNAIL_FRAMES = 6;
const MAX_INSPECT_THUMBNAIL_SOURCE_PIXELS = 40_000_000;

const workerScope =
  typeof self !== "undefined"
    ? (self as unknown as {
        onmessage: ((event: MessageEvent<HeicWorkerRequest>) => void) | null;
        postMessage: (message: HeicWorkerResponse, transfer?: Transferable[]) => void;
      })
    : null;

if (workerScope) {
  workerScope.onmessage = async (event: MessageEvent<HeicWorkerRequest>) => {
    const req = event.data;
    let decoder: LibheifDecoder | null = null;
    let images: LibheifImage[] = [];
    let libheif: LibheifModule | null = null;

    try {
      const bytes = new Uint8Array(req.buffer);
      const containerMeta = parseHeifContainerMetadata(bytes);
      libheif = await getLibheif();
      decoder = new libheif.HeifDecoder();
      images = decoder.decode(bytes) || [];

      if (images.length === 0) {
        workerScope.postMessage({
          id: req.id,
          type: "error",
          message: "No decodable images found in HEIC/HEIF file."
        });
        return;
      }

      if (req.type === "inspect") {
        const frames: HeicFrameSummary[] = [];
        const transfers: Transferable[] = [];
        let primaryIndex = 0;
        const thumbMaxDim = req.thumbnailMaxDim ?? 160;
        const shouldRenderThumbnails = images.length > 1 && thumbMaxDim > 0;

        for (let index = 0; index < images.length; index++) {
          const img = images[index];
          const width = img.get_width();
          const height = img.get_height();
          const isPrimary = Boolean(img.is_primary());
          if (isPrimary) {
            primaryIndex = index;
          }
          const summary: HeicFrameSummary = {
            index,
            width,
            height,
            isPrimary,
            hasAlpha: Boolean(img.has_alpha_channel()),
            bitDepth: containerMeta.bitDepth,
            colorSpace: containerMeta.colorSpace,
            colorSpaceLabel: containerMeta.colorSpaceLabel,
            isHdr: containerMeta.isHdr
          };

          if (
            shouldRenderThumbnails &&
            index < MAX_INSPECT_THUMBNAIL_FRAMES &&
            width > 0 &&
            height > 0 &&
            width * height <= MAX_INSPECT_THUMBNAIL_SOURCE_PIXELS
          ) {
            try {
              const fullRgba = await displayHeifImage(img, width, height);
              const scale = Math.min(1, thumbMaxDim / Math.max(width, height));
              const tw = Math.max(1, Math.round(width * scale));
              const th = Math.max(1, Math.round(height * scale));
              const thumbRgba =
                tw === width && th === height
                  ? fullRgba
                  : downscaleRgba(fullRgba, width, height, tw, th);
              const thumbBuf = toOwnedArrayBuffer(thumbRgba);
              summary.thumbnailWidth = tw;
              summary.thumbnailHeight = th;
              summary.thumbnailRgba = thumbBuf;
              transfers.push(thumbBuf);
            } catch {
              // Skip thumbnail if a secondary/auxiliary frame fails to render
            }
          }

          frames.push(summary);
        }

        workerScope.postMessage(
          {
            id: req.id,
            type: "inspected",
            frameCount: frames.length,
            primaryIndex,
            bitDepth: containerMeta.bitDepth,
            colorSpace: containerMeta.colorSpace,
            colorSpaceLabel: containerMeta.colorSpaceLabel,
            isHdr: containerMeta.isHdr,
            frames
          },
          transfers
        );
        return;
      }

      const clampedIndex = Math.max(
        0,
        Math.min(images.length - 1, Math.floor(req.imageIndex || 0))
      );
      const image = images[clampedIndex];
      const sourceWidth = image.get_width();
      const sourceHeight = image.get_height();

      if (sourceWidth <= 0 || sourceHeight <= 0) {
        workerScope.postMessage({
          id: req.id,
          type: "error",
          message: "HEIC/HEIF image frame has invalid dimensions."
        });
        return;
      }

      if (req.maxPixels && sourceWidth * sourceHeight > req.maxPixels && !req.maxDim) {
        workerScope.postMessage({
          id: req.id,
          type: "oversized",
          sourceWidth,
          sourceHeight,
          frameCount: images.length,
          bitDepth: containerMeta.bitDepth
        });
        return;
      }

      const fullRgba = await displayHeifImage(image, sourceWidth, sourceHeight);

      if (req.hdrToneMap === "preserve-highlights") {
        applyHighlightPreserveToneMap(fullRgba);
      }

      let outRgba = fullRgba;
      let outW = sourceWidth;
      let outH = sourceHeight;

      if (req.maxDim && req.maxDim > 0 && Math.max(sourceWidth, sourceHeight) > req.maxDim) {
        const scale = req.maxDim / Math.max(sourceWidth, sourceHeight);
        outW = Math.max(1, Math.round(sourceWidth * scale));
        outH = Math.max(1, Math.round(sourceHeight * scale));
        outRgba = downscaleRgba(fullRgba, sourceWidth, sourceHeight, outW, outH);
      }

      const transferBuffer = toOwnedArrayBuffer(outRgba);

      workerScope.postMessage(
        {
          id: req.id,
          type: "decoded",
          width: outW,
          height: outH,
          sourceWidth,
          sourceHeight,
          frameCount: images.length,
          bitDepth: containerMeta.bitDepth,
          colorSpace: containerMeta.colorSpace,
          colorSpaceLabel: containerMeta.colorSpaceLabel,
          isHdr: containerMeta.isHdr,
          rgba: transferBuffer
        },
        [transferBuffer]
      );
    } catch (err) {
      workerScope.postMessage({
        id: req.id,
        type: "error",
        message: err instanceof Error ? err.message : "Could not decode HEIC/HEIF file."
      });
    } finally {
      for (const img of images) {
        try {
          img.free();
        } catch {
          // Ignore double-free errors
        }
      }
      if (decoder?.decoder && libheif?.heif_context_free) {
        try {
          libheif.heif_context_free(decoder.decoder);
          decoder.decoder = undefined;
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  };
}

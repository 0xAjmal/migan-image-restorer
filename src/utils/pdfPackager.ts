import { createYieldState, maybeYield, type YieldState } from "./zipPackager";

export type PdfPageSize = "a4" | "letter" | "fit";
export type PdfOrientation = "auto" | "portrait" | "landscape";
export type PdfMarginMm = 0 | 10 | 15;
export type PdfImageEncoding = "auto" | "jpeg" | "flate";

export const PDF_POINTS_PER_INCH = 72;
export const PDF_MM_PER_INCH = 25.4;

export const PDF_PAGE_DIMENSIONS_PT: Readonly<Record<Exclude<PdfPageSize, "fit">, { width: number; height: number }>> = {
  a4: { width: 595.28, height: 841.89 },
  letter: { width: 612, height: 792 }
};

export const PDF_DEFAULT_DPI = 72;
export const PDF_CAPTION_FONT_SIZE_PT = 9;
export const PDF_CAPTION_BAND_HEIGHT_PT = 18;

export interface PdfLayoutOptions {
  pageSize?: PdfPageSize;
  orientation?: PdfOrientation;
  marginMm?: number;
  dpi?: number;
  showCaptions?: boolean;
}

export interface PdfCanvasOptions extends PdfLayoutOptions {
  quality?: number;
  bgColor?: string;
  encoding?: PdfImageEncoding;
  caption?: string;
}

export interface PdfBuildProgress {
  current: number;
  total: number;
}

export interface PdfBuildOptions extends PdfLayoutOptions {
  bgColor?: string;
  jpegQuality?: number;
  encoding?: PdfImageEncoding;
  signal?: AbortSignal;
  onProgress?: (progress: PdfBuildProgress) => void;
}

export interface PdfJpegImageInput {
  kind: "jpeg";
  data: Uint8Array;
  width: number;
  height: number;
  colorSpace?: "DeviceRGB" | "DeviceGray" | "DeviceCMYK";
}

export interface PdfRgbImageInput {
  kind: "rgb";
  data: Uint8Array;
  width: number;
  height: number;
}

export interface PdfRgbaImageInput {
  kind: "rgba";
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
  bgColor?: string;
}

export type PdfImageInput = PdfJpegImageInput | PdfRgbImageInput | PdfRgbaImageInput;

export interface PdfPageInput {
  image: PdfImageInput;
  caption?: string;
  dpi?: number;
}

export interface PdfBlobEntry {
  blob: Blob;
  caption?: string;
  width?: number;
  height?: number;
  dpi?: number;
}

export interface PdfPageLayout {
  pageWidthPt: number;
  pageHeightPt: number;
  imageXPt: number;
  imageYPt: number;
  imageWidthPt: number;
  imageHeightPt: number;
  captionText: string;
  captionXPt: number;
  captionYPt: number;
}

const textEncoder = new TextEncoder();

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

export function mmToPoints(mm: number): number {
  if (!Number.isFinite(mm) || mm <= 0) return 0;
  return (mm * PDF_POINTS_PER_INCH) / PDF_MM_PER_INCH;
}

function formatPdfNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  const rounded = Math.round(value * 100) / 100;
  if (Object.is(rounded, -0) || rounded === 0) return "0";
  if (Number.isInteger(rounded)) return String(rounded);
  return rounded.toFixed(2).replace(/\.?0+$/, "");
}

/**
 * Parses a hex color string (#rgb or #rrggbb) into [r, g, b], defaulting to white.
 */
export function parseHexRgb(color?: string): [number, number, number] {
  if (!color || color === "transparent") return [255, 255, 255];
  const trimmed = color.trim();
  const hex6 = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (hex6) {
    const n = Number.parseInt(hex6[1], 16);
    return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
  }
  const hex3 = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (hex3) {
    const r = Number.parseInt(hex3[1][0], 16) * 17;
    const g = Number.parseInt(hex3[1][1], 16) * 17;
    const b = Number.parseInt(hex3[1][2], 16) * 17;
    return [r, g, b];
  }
  if (trimmed.toLowerCase() === "black") return [0, 0, 0];
  return [255, 255, 255];
}

/**
 * Flattens an RGBA pixel buffer onto a solid RGB background color, returning a packed 3-byte RGB buffer.
 */
export function flattenRgbaToRgb(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  bgColor?: string
): Uint8Array {
  const pixelCount = Math.max(0, Math.floor(width) * Math.floor(height));
  const rgb = new Uint8Array(pixelCount * 3);
  const [bgR, bgG, bgB] = parseHexRgb(bgColor);

  for (let i = 0; i < pixelCount; i++) {
    const src = i * 4;
    const dst = i * 3;
    const a = rgba[src + 3] ?? 255;
    if (a === 255) {
      rgb[dst] = rgba[src];
      rgb[dst + 1] = rgba[src + 1];
      rgb[dst + 2] = rgba[src + 2];
    } else if (a === 0) {
      rgb[dst] = bgR;
      rgb[dst + 1] = bgG;
      rgb[dst + 2] = bgB;
    } else {
      const invA = 255 - a;
      rgb[dst] = Math.round((rgba[src] * a + bgR * invA) / 255);
      rgb[dst + 1] = Math.round((rgba[src + 1] * a + bgG * invA) / 255);
      rgb[dst + 2] = Math.round((rgba[src + 2] * a + bgB * invA) / 255);
    }
  }
  return rgb;
}

/**
 * Sanitizes a caption string to printable ASCII suitable for the built-in Helvetica Type 1 font.
 */
export function sanitizePdfCaption(raw: string, maxChars = 120): string {
  const leaf = raw.replace(/^.*[\\/]/, "");
  let out = "";
  for (let i = 0; i < leaf.length; i++) {
    const code = leaf.charCodeAt(i);
    if (code >= 0x20 && code <= 0x7e) {
      out += leaf[i];
    } else if (code > 0x7e) {
      out += "?";
    }
  }
  const collapsed = out.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxChars) return collapsed;
  return `${collapsed.slice(0, Math.max(1, maxChars - 3))}...`;
}

/**
 * Escapes PDF literal string delimiters (`\`, `(`, `)`) for use inside `(...) Tj`.
 */
export function escapePdfLiteralString(ascii: string): string {
  return ascii.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

/**
 * Parses JPEG SOF headers to extract width, height, and PDF color space.
 * Returns null if the buffer is not a valid JPEG image.
 */
export function parseJpegHeader(
  bytes: Uint8Array
): { width: number; height: number; colorSpace: "DeviceRGB" | "DeviceGray" | "DeviceCMYK" } | null {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset];
    offset += 1;

    // Standalone markers without length
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      if (marker === 0xd9) break; // EOI
      continue;
    }

    if (offset + 2 > bytes.byteLength) break;
    const segmentLen = (bytes[offset] << 8) | bytes[offset + 1];
    if (segmentLen < 2 || offset + segmentLen > bytes.byteLength) break;

    // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);

    if (isSof && segmentLen >= 8) {
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const components = bytes[offset + 7];
      if (width > 0 && height > 0) {
        const colorSpace =
          components === 1
            ? "DeviceGray"
            : components === 4
            ? "DeviceCMYK"
            : "DeviceRGB";
        return { width, height, colorSpace };
      }
    }

    if (marker === 0xda) {
      // Start of Scan: image data follows
      break;
    }

    offset += segmentLen;
  }
  return null;
}

/**
 * Compresses raw bytes using RFC 1950 zlib ("deflate") via browser CompressionStream.
 * Returns null if CompressionStream is unavailable or compression fails.
 */
async function tryDeflateCompress(data: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === "undefined") {
    return null;
  }
  try {
    const cs = new CompressionStream("deflate");
    const writer = cs.writable.getWriter();
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const writePromise = writer.write(copy).then(() => writer.close());

    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        chunks.push(value);
        totalLength += value.byteLength;
      }
    }

    await writePromise;

    const out = new Uint8Array(totalLength);
    let pos = 0;
    for (const chunk of chunks) {
      out.set(chunk, pos);
      pos += chunk.byteLength;
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Computes the page MediaBox and non-overlapping image & caption bounding coordinates in PDF points.
 */
export function computePdfPageLayout(
  imageWidthPx: number,
  imageHeightPx: number,
  options: {
    pageSize?: PdfPageSize;
    orientation?: PdfOrientation;
    marginMm?: number;
    dpi?: number;
    caption?: string;
  } = {}
): PdfPageLayout {
  const safeImgW = Math.max(1, imageWidthPx);
  const safeImgH = Math.max(1, imageHeightPx);
  const pageSize = options.pageSize ?? "a4";
  const orientation = options.orientation ?? "auto";
  const marginPt = mmToPoints(options.marginMm ?? 0);
  const safeDpi =
    options.dpi !== undefined && Number.isFinite(options.dpi) && options.dpi > 0
      ? options.dpi
      : PDF_DEFAULT_DPI;

  const captionText = options.caption ? sanitizePdfCaption(options.caption) : "";
  const captionBandPt = captionText ? PDF_CAPTION_BAND_HEIGHT_PT : 0;

  let pageWidthPt: number;
  let pageHeightPt: number;

  if (pageSize === "fit") {
    const physicalW = (safeImgW / safeDpi) * PDF_POINTS_PER_INCH;
    const physicalH = (safeImgH / safeDpi) * PDF_POINTS_PER_INCH;
    let baseW = physicalW + marginPt * 2;
    let baseH = physicalH + marginPt * 2 + captionBandPt;

    if (orientation === "portrait" && baseW > baseH) {
      [baseW, baseH] = [baseH, baseW];
    } else if (orientation === "landscape" && baseH > baseW) {
      [baseW, baseH] = [baseH, baseW];
    }
    pageWidthPt = Math.max(1, baseW);
    pageHeightPt = Math.max(1, baseH);
  } else {
    const preset = PDF_PAGE_DIMENSIONS_PT[pageSize];
    const isLandscape =
      orientation === "landscape" ||
      (orientation === "auto" && safeImgW > safeImgH);
    pageWidthPt = isLandscape ? preset.height : preset.width;
    pageHeightPt = isLandscape ? preset.width : preset.height;
  }

  // Clamp effective margin so image box always stays positive even on very small pages
  const maxMarginX = Math.max(0, (pageWidthPt - 2) / 2);
  const maxMarginY = Math.max(0, (pageHeightPt - captionBandPt - 2) / 2);
  const effMarginX = Math.min(marginPt, maxMarginX);
  const effMarginY = Math.min(marginPt, maxMarginY);

  const availW = Math.max(1, pageWidthPt - effMarginX * 2);
  const availH = Math.max(1, pageHeightPt - effMarginY * 2 - captionBandPt);

  const scale = Math.min(availW / safeImgW, availH / safeImgH);
  const imageWidthPt = safeImgW * scale;
  const imageHeightPt = safeImgH * scale;

  // Image sits centered inside the available region ABOVE the caption band
  const imageXPt = effMarginX + (availW - imageWidthPt) / 2;
  const imageYPt = effMarginY + captionBandPt + (availH - imageHeightPt) / 2;

  // Caption sits centered horizontally inside the footer band strictly below imageYPt
  const approxCharWidthPt = PDF_CAPTION_FONT_SIZE_PT * 0.52;
  const maxCaptionChars = Math.max(8, Math.floor(availW / approxCharWidthPt));
  const fittedCaption =
    captionText.length > maxCaptionChars
      ? `${captionText.slice(0, Math.max(1, maxCaptionChars - 3))}...`
      : captionText;
  const approxTextWidthPt = fittedCaption.length * approxCharWidthPt;
  const captionXPt = Math.max(effMarginX, (pageWidthPt - approxTextWidthPt) / 2);
  const captionYPt = effMarginY + Math.max(4, (captionBandPt - PDF_CAPTION_FONT_SIZE_PT) / 2);

  return {
    pageWidthPt,
    pageHeightPt,
    imageXPt,
    imageYPt,
    imageWidthPt,
    imageHeightPt,
    captionText: fittedCaption,
    captionXPt,
    captionYPt
  };
}

interface PreparedPdfImageStream {
  width: number;
  height: number;
  colorSpace: "DeviceRGB" | "DeviceGray" | "DeviceCMYK";
  filter: "/DCTDecode" | "/FlateDecode" | null;
  streamBytes: Uint8Array;
}

async function preparePdfImageStream(
  image: PdfImageInput,
  defaultBgColor?: string
): Promise<PreparedPdfImageStream> {
  if (image.kind === "jpeg") {
    const parsed = parseJpegHeader(image.data);
    return {
      width: Math.max(1, Math.round(parsed?.width ?? image.width)),
      height: Math.max(1, Math.round(parsed?.height ?? image.height)),
      colorSpace: image.colorSpace ?? parsed?.colorSpace ?? "DeviceRGB",
      filter: "/DCTDecode",
      streamBytes: image.data
    };
  }

  const rgb =
    image.kind === "rgb"
      ? image.data
      : flattenRgbaToRgb(image.data, image.width, image.height, image.bgColor ?? defaultBgColor);

  const compressed = await tryDeflateCompress(rgb);
  if (compressed && compressed.byteLength < rgb.byteLength) {
    return {
      width: Math.max(1, Math.round(image.width)),
      height: Math.max(1, Math.round(image.height)),
      colorSpace: "DeviceRGB",
      filter: "/FlateDecode",
      streamBytes: compressed
    };
  }

  return {
    width: Math.max(1, Math.round(image.width)),
    height: Math.max(1, Math.round(image.height)),
    colorSpace: "DeviceRGB",
    filter: null,
    streamBytes: rgb
  };
}

/**
 * Generates a PDF 1.4 Blob containing one page per entry with exact xref byte offsets.
 */
export async function createPdfBlob(
  pages: ReadonlyArray<PdfPageInput>,
  options: PdfBuildOptions = {}
): Promise<Blob> {
  if (pages.length === 0) {
    throw new Error("Cannot create PDF with zero pages.");
  }

  const {
    pageSize = "a4",
    orientation = "auto",
    marginMm = 0,
    dpi = PDF_DEFAULT_DPI,
    showCaptions = false,
    bgColor = "#ffffff",
    signal,
    onProgress
  } = options;

  throwIfAborted(signal);

  const yieldState: YieldState = createYieldState();
  const hasAnyCaption = showCaptions && pages.some(p => Boolean(p.caption && sanitizePdfCaption(p.caption)));

  // Object numbering:
  // 1 = Catalog
  // 2 = Pages
  // 3 (optional) = Helvetica Font
  // Per page i (0-indexed):
  //   imgObj     = baseObj + i * 3
  //   contentObj = baseObj + i * 3 + 1
  //   pageObj    = baseObj + i * 3 + 2
  const fontObjNum = hasAnyCaption ? 3 : null;
  const firstPageBaseObj = hasAnyCaption ? 4 : 3;
  const totalObjects = firstPageBaseObj - 1 + pages.length * 3;
  const pageObjNums: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    pageObjNums.push(firstPageBaseObj + i * 3 + 2);
  }

  const parts: Uint8Array[] = [];
  let byteOffset = 0;
  const offsets = new Array<number>(totalObjects + 1).fill(0);

  const pushBytes = (bytes: Uint8Array): void => {
    parts.push(bytes);
    byteOffset += bytes.byteLength;
  };

  const pushText = (text: string): void => {
    pushBytes(textEncoder.encode(text));
  };

  // PDF 1.4 Header + 4-byte binary comment marker
  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // Object 1: Catalog
  offsets[1] = byteOffset;
  pushText("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // Object 2: Pages
  offsets[2] = byteOffset;
  const kidsList = pageObjNums.map(num => `${num} 0 R`).join(" ");
  pushText(`2 0 obj\n<< /Type /Pages /Kids [${kidsList}] /Count ${pages.length} >>\nendobj\n`);

  // Optional Object 3: Built-in Helvetica Type 1 font
  if (fontObjNum !== null) {
    offsets[fontObjNum] = byteOffset;
    pushText(
      `${fontObjNum} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`
    );
  }

  for (let i = 0; i < pages.length; i++) {
    throwIfAborted(signal);
    onProgress?.({ current: i + 1, total: pages.length });

    const page = pages[i];
    const prepared = await preparePdfImageStream(page.image, bgColor);
    const caption = showCaptions ? page.caption : undefined;
    const layout = computePdfPageLayout(prepared.width, prepared.height, {
      pageSize,
      orientation,
      marginMm,
      dpi: page.dpi ?? dpi,
      caption
    });

    const imgObjNum = firstPageBaseObj + i * 3;
    const contentObjNum = imgObjNum + 1;
    const pageObjNum = imgObjNum + 2;

    // Image XObject
    offsets[imgObjNum] = byteOffset;
    const filterEntry = prepared.filter ? ` /Filter ${prepared.filter}` : "";
    pushText(
      `${imgObjNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${prepared.width} /Height ${prepared.height} /ColorSpace /${prepared.colorSpace} /BitsPerComponent 8${filterEntry} /Length ${prepared.streamBytes.byteLength} >>\nstream\n`
    );
    pushBytes(prepared.streamBytes);
    pushText("\nendstream\nendobj\n");

    // Page Content Stream
    const drawOps: string[] = [
      "q",
      `${formatPdfNumber(layout.imageWidthPt)} 0 0 ${formatPdfNumber(layout.imageHeightPt)} ${formatPdfNumber(layout.imageXPt)} ${formatPdfNumber(layout.imageYPt)} cm`,
      "/Im0 Do",
      "Q"
    ];

    if (layout.captionText && fontObjNum !== null) {
      const escaped = escapePdfLiteralString(layout.captionText);
      drawOps.push(
        "q",
        "BT",
        `/F1 ${PDF_CAPTION_FONT_SIZE_PT} Tf`,
        "0.35 0.35 0.35 rg",
        `${formatPdfNumber(layout.captionXPt)} ${formatPdfNumber(layout.captionYPt)} Td`,
        `(${escaped}) Tj`,
        "ET",
        "Q"
      );
    }

    const contentStreamBytes = textEncoder.encode(`${drawOps.join("\n")}\n`);
    offsets[contentObjNum] = byteOffset;
    pushText(
      `${contentObjNum} 0 obj\n<< /Length ${contentStreamBytes.byteLength} >>\nstream\n`
    );
    pushBytes(contentStreamBytes);
    pushText("\nendstream\nendobj\n");

    // Page Object
    offsets[pageObjNum] = byteOffset;
    const fontResource =
      layout.captionText && fontObjNum !== null ? ` /Font << /F1 ${fontObjNum} 0 R >>` : "";
    pushText(
      `${pageObjNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${formatPdfNumber(layout.pageWidthPt)} ${formatPdfNumber(layout.pageHeightPt)}] /Resources << /XObject << /Im0 ${imgObjNum} 0 R >>${fontResource} >> /Contents ${contentObjNum} 0 R >>\nendobj\n`
    );

    await maybeYield(yieldState);
  }

  // Cross-reference (xref) table
  const xrefOffset = byteOffset;
  let xrefTable = `xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`;
  for (let objNum = 1; objNum <= totalObjects; objNum++) {
    xrefTable += `${String(offsets[objNum]).padStart(10, "0")} 00000 n \n`;
  }
  pushText(xrefTable);

  // Trailer
  pushText(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return new Blob(parts as BlobPart[], { type: "application/pdf" });
}

function flattenCanvasForPdf(
  sourceCanvas: HTMLCanvasElement,
  bgColor?: string
): { canvas: HTMLCanvasElement; owned: boolean } {
  const resolvedBg = !bgColor || bgColor === "transparent" ? "#ffffff" : bgColor;
  if (typeof document === "undefined") {
    return { canvas: sourceCanvas, owned: false };
  }
  const flat = document.createElement("canvas");
  flat.width = sourceCanvas.width;
  flat.height = sourceCanvas.height;
  const ctx = flat.getContext("2d");
  if (!ctx) {
    return { canvas: sourceCanvas, owned: false };
  }
  ctx.fillStyle = resolvedBg;
  ctx.fillRect(0, 0, flat.width, flat.height);
  ctx.drawImage(sourceCanvas, 0, 0);
  return { canvas: flat, owned: true };
}

function canvasToJpegBytes(
  canvas: HTMLCanvasElement,
  quality: number
): Promise<Uint8Array | null> {
  if (typeof canvas.toBlob !== "function") {
    return Promise.resolve(null);
  }
  return new Promise(resolve => {
    try {
      canvas.toBlob(
        blob => {
          if (!blob || blob.type !== "image/jpeg" || blob.size === 0) {
            resolve(null);
            return;
          }
          blob
            .arrayBuffer()
            .then(buf => {
              const bytes = new Uint8Array(buf);
              resolve(parseJpegHeader(bytes) ? bytes : null);
            })
            .catch(() => resolve(null));
        },
        "image/jpeg",
        quality
      );
    } catch {
      resolve(null);
    }
  });
}

async function canvasToPdfImageInput(
  sourceCanvas: HTMLCanvasElement,
  options: { quality?: number; bgColor?: string; encoding?: PdfImageEncoding } = {}
): Promise<PdfImageInput> {
  const { quality = 0.92, bgColor = "#ffffff", encoding = "auto" } = options;
  const resolvedBg = !bgColor || bgColor === "transparent" ? "#ffffff" : bgColor;
  const useJpeg = encoding === "jpeg" || (encoding === "auto" && quality < 1);

  const { canvas: flatCanvas, owned } = flattenCanvasForPdf(sourceCanvas, resolvedBg);
  try {
    if (useJpeg) {
      const clampedQuality = Math.max(0.1, Math.min(1, quality));
      const jpegBytes = await canvasToJpegBytes(flatCanvas, clampedQuality);
      if (jpegBytes) {
        return {
          kind: "jpeg",
          data: jpegBytes,
          width: flatCanvas.width,
          height: flatCanvas.height
        };
      }
    }

    const ctx = flatCanvas.getContext("2d");
    if (!ctx) {
      throw new Error("Could not acquire 2D canvas context for PDF export.");
    }
    const imageData = ctx.getImageData(0, 0, flatCanvas.width, flatCanvas.height);
    return {
      kind: "rgba",
      data: imageData.data,
      width: flatCanvas.width,
      height: flatCanvas.height,
      bgColor: resolvedBg
    };
  } finally {
    if (owned) {
      flatCanvas.width = 0;
      flatCanvas.height = 0;
    }
  }
}

/**
 * Encodes a single HTMLCanvasElement into a single-page PDF 1.4 Blob.
 */
export async function createPdfBlobFromCanvas(
  canvas: HTMLCanvasElement,
  options: PdfCanvasOptions = {}
): Promise<Blob> {
  const image = await canvasToPdfImageInput(canvas, {
    quality: options.quality,
    bgColor: options.bgColor,
    encoding: options.encoding
  });

  return createPdfBlob(
    [
      {
        image,
        caption: options.caption,
        dpi: options.dpi
      }
    ],
    {
      pageSize: options.pageSize ?? "a4",
      orientation: options.orientation ?? "auto",
      marginMm: options.marginMm ?? 0,
      dpi: options.dpi ?? PDF_DEFAULT_DPI,
      showCaptions: Boolean(options.showCaptions && options.caption),
      bgColor: options.bgColor
    }
  );
}

async function decodeBlobToCanvasForPdf(blob: Blob): Promise<HTMLCanvasElement> {
  if (typeof document === "undefined") {
    throw new Error("Canvas decoding is unavailable in this environment.");
  }

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Could not acquire 2D canvas context.");
      ctx.drawImage(bitmap, 0, 0);
      return canvas;
    } finally {
      bitmap.close();
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Could not decode image blob for PDF export."));
      el.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not acquire 2D canvas context.");
    ctx.drawImage(img, 0, 0);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Packages multiple image Blobs (e.g. completed batch queue items) into a multi-page PDF 1.4 Blob.
 * JPEG blobs are embedded directly via DCTDecode without re-encoding; other formats are decoded
 * and flattened against the background color before embedding.
 */
export async function createPdfBlobFromBlobs(
  entries: ReadonlyArray<PdfBlobEntry>,
  options: PdfBuildOptions = {}
): Promise<Blob> {
  if (entries.length === 0) {
    throw new Error("Cannot create PDF with zero images.");
  }

  const {
    bgColor = "#ffffff",
    jpegQuality = 0.92,
    encoding = "auto",
    signal,
    onProgress
  } = options;

  const yieldState = createYieldState();
  const pages: PdfPageInput[] = [];

  for (let i = 0; i < entries.length; i++) {
    throwIfAborted(signal);
    onProgress?.({ current: i + 1, total: entries.length });

    const entry = entries[i];
    let imageInput: PdfImageInput | null = null;

    if (entry.blob.type === "image/jpeg" && encoding !== "flate") {
      const rawBytes = new Uint8Array(await entry.blob.arrayBuffer());
      const header = parseJpegHeader(rawBytes);
      if (header) {
        imageInput = {
          kind: "jpeg",
          data: rawBytes,
          width: header.width,
          height: header.height,
          colorSpace: header.colorSpace
        };
      }
    }

    if (!imageInput) {
      const canvas = await decodeBlobToCanvasForPdf(entry.blob);
      try {
        imageInput = await canvasToPdfImageInput(canvas, {
          quality: jpegQuality,
          bgColor,
          encoding
        });
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    }

    pages.push({
      image: imageInput,
      caption: entry.caption,
      dpi: entry.dpi
    });

    await maybeYield(yieldState);
  }

  return createPdfBlob(pages, {
    ...options,
    // Progress already reported during decoding/preparation; avoid resetting to 1/N
    onProgress: undefined
  });
}

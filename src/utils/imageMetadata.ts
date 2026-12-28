import type { ExportFormat } from "./exportImage";

export type MetadataPolicy = "strip_gps" | "preserve_all" | "strip_all";

export const DEFAULT_METADATA_POLICY: MetadataPolicy = "strip_gps";
export const MAX_PERSISTED_METADATA_BYTES = 256 * 1024; // 256 KB per project
export const MAX_PNG_ZLIB_INFLATE_BYTES = 2 * 1024 * 1024; // 2 MiB per PNG decompression budget

export interface PngTextChunk {
  keyword: string;
  text: string;
  type: "tEXt" | "iTXt";
}

export interface UserMetadataOverrides {
  creator?: string;
  copyright?: string;
  caption?: string;
  dateTaken?: string;
  keywords?: string[];
}

export interface MetadataSummary {
  camera?: string;
  dateTaken?: string;
  colorProfile?: string;
  attribution?: string;
  creator?: string;
  copyright?: string;
  caption?: string;
  keywords?: string[];
  hasGps: boolean;
  hasExif: boolean;
  hasIptc: boolean;
  hasIcc: boolean;
  hasXmp: boolean;
  orientation?: number;
}

export interface ExtractedMetadata {
  sourceFormat: string;
  exif?: Uint8Array;
  iptc?: Uint8Array;
  xmp?: Uint8Array;
  icc?: Uint8Array;
  iccName?: string;
  pngTextChunks?: PngTextChunk[];
  overrides?: UserMetadataOverrides;
  summary: MetadataSummary;
  totalBytes: number;
  truncated?: boolean;
  malformed?: boolean;
}

export interface SerializedExtractedMetadata {
  sourceFormat: string;
  exifBase64?: string;
  iptcBase64?: string;
  xmpBase64?: string;
  iccBase64?: string;
  iccName?: string;
  pngTextChunks?: PngTextChunk[];
  overrides?: UserMetadataOverrides;
  summary: MetadataSummary;
  totalBytes: number;
  truncated?: boolean;
  malformed?: boolean;
}

export interface InjectMetadataResult {
  blob: Blob;
  injected: boolean;
  fallbackNotice?: string;
}

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"
const XMP_JPEG_HEADER_STR = "http://ns.adobe.com/xap/1.0/\0";
const ICC_JPEG_HEADER_STR = "ICC_PROFILE\0";
const PHOTOSHOP_HEADER_STR = "Photoshop 3.0\0";

const textEncoder = new TextEncoder();
const textDecoderUtf8 = new TextDecoder("utf-8", { fatal: false });
const textDecoderLatin1 = new TextDecoder("latin1", { fatal: false });

const XMP_JPEG_HEADER = textEncoder.encode(XMP_JPEG_HEADER_STR);
const ICC_JPEG_HEADER = textEncoder.encode(ICC_JPEG_HEADER_STR);
const PHOTOSHOP_HEADER = textEncoder.encode(PHOTOSHOP_HEADER_STR);

// TIFF field type sizes (1-indexed per TIFF 6.0 spec)
const TIFF_TYPE_SIZES: Record<number, number> = {
  1: 1, // BYTE
  2: 1, // ASCII
  3: 2, // SHORT
  4: 4, // LONG
  5: 8, // RATIONAL
  6: 1, // SBYTE
  7: 1, // UNDEFINED
  8: 2, // SSHORT
  9: 4, // SLONG
  10: 8, // SRATIONAL
  11: 4, // FLOAT
  12: 8 // DOUBLE
};

// CRC-32 lookup table (IEEE 802.3 polynomial 0xEDB88320)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readU16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) |
      (bytes[offset + 1] << 16) |
      (bytes[offset + 2] << 8) |
      bytes[offset + 3]) >>>
    0
  );
}

function readU32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function writeU16BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeU16LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32BE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function writeU32LE(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function readU16(bytes: Uint8Array, offset: number, le: boolean): number {
  return le ? readU16LE(bytes, offset) : readU16BE(bytes, offset);
}

function readU32(bytes: Uint8Array, offset: number, le: boolean): number {
  return le ? readU32LE(bytes, offset) : readU32BE(bytes, offset);
}

function writeU16(bytes: Uint8Array, offset: number, value: number, le: boolean): void {
  if (le) writeU16LE(bytes, offset, value);
  else writeU16BE(bytes, offset, value);
}

function writeU32(bytes: Uint8Array, offset: number, value: number, le: boolean): void {
  if (le) writeU32LE(bytes, offset, value);
  else writeU32BE(bytes, offset, value);
}

function startsWithBytes(haystack: Uint8Array, prefix: Uint8Array, offset = 0): boolean {
  if (offset + prefix.length > haystack.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (haystack[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  const end = Math.min(bytes.length, start + length);
  return textDecoderLatin1.decode(bytes.subarray(start, end));
}

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function toArrayBufferSlice(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function zlibInflate(
  compressed: Uint8Array,
  maxOutputBytes: number = MAX_PNG_ZLIB_INFLATE_BYTES
): Promise<Uint8Array | null> {
  if (typeof DecompressionStream === "undefined") return null;
  if (!Number.isFinite(maxOutputBytes) || maxOutputBytes < 0) return null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const stream = new Blob([toArrayBufferSlice(compressed)])
      .stream()
      .pipeThrough(new DecompressionStream("deflate"));
    reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxOutputBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore secondary cancellation errors
        }
        return null;
      }
      chunks.push(value);
    }
    if (chunks.length === 0) return new Uint8Array(0);
    return chunks.length === 1 ? chunks[0] : concatUint8Arrays(chunks);
  } catch {
    if (reader) {
      try {
        await reader.cancel();
      } catch {
        // Ignore secondary cancellation errors on already-errored streams
      }
    }
    return null;
  } finally {
    reader?.releaseLock();
  }
}

function computeAdler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return (((b << 16) | a) >>> 0);
}

function zlibStoreFallback(raw: Uint8Array): Uint8Array {
  // Valid RFC 1950 zlib stream using uncompressed DEFLATE stored blocks (BTYPE=00)
  const MAX_BLOCK = 65535;
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_BLOCK));
  const out = new Uint8Array(2 + raw.length + blockCount * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  let offset = 0;
  for (let b = 0; b < blockCount; b++) {
    const isFinal = b === blockCount - 1 ? 1 : 0;
    const len = Math.min(MAX_BLOCK, raw.length - offset);
    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    if (len > 0) {
      out.set(raw.subarray(offset, offset + len), pos);
      pos += len;
      offset += len;
    }
  }
  writeU32BE(out, pos, computeAdler32(raw));
  return out;
}

async function zlibDeflate(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== "undefined") {
    try {
      const stream = new Blob([toArrayBufferSlice(raw)])
        .stream()
        .pipeThrough(new CompressionStream("deflate"));
      const buf = await new Response(stream).arrayBuffer();
      const result = new Uint8Array(buf);
      if (result.length > 0) return result;
    } catch {
      // Fall back to stored-block zlib below
    }
  }
  return zlibStoreFallback(raw);
}

function sanitizeCleanText(str: string): string {
  return str.replace(/\0+$/g, "").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").trim();
}

function formatExifDate(raw: string): string {
  const cleaned = sanitizeCleanText(raw);
  // Standard EXIF format "YYYY:MM:DD HH:MM:SS" -> "YYYY-MM-DD HH:MM:SS"
  const match = /^(\d{4}):(\d{2}):(\d{2})(.*)$/.exec(cleaned);
  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}${match[4]}`;
  }
  return cleaned;
}

function formatNumberTrim(value: number, maxDecimals = 1): string {
  if (!Number.isFinite(value)) return "";
  if (Math.abs(value - Math.round(value)) < 0.01) return String(Math.round(value));
  return value.toFixed(maxDecimals).replace(/\.?0+$/, "");
}

// ============================================================================
// TIFF / EXIF Parsing & Clean Rebuilding
// ============================================================================

interface ParsedExifSummary {
  make?: string;
  model?: string;
  lensModel?: string;
  focalLengthMm?: number;
  fNumber?: number;
  dateTaken?: string;
  artist?: string;
  copyright?: string;
  description?: string;
  orientation?: number;
  colorSpace?: number;
  hasGps: boolean;
  valid: boolean;
}

interface RawIfdEntry {
  tag: number;
  type: number;
  count: number;
  valueBytes: Uint8Array;
}

function readTiffHeader(tiff: Uint8Array): { le: boolean; ifd0Offset: number } | null {
  if (tiff.length < 8) return null;
  let le: boolean;
  if (tiff[0] === 0x49 && tiff[1] === 0x49) {
    le = true;
  } else if (tiff[0] === 0x4d && tiff[1] === 0x4d) {
    le = false;
  } else {
    return null;
  }
  const magic = readU16(tiff, 2, le);
  if (magic !== 42) return null;
  const ifd0Offset = readU32(tiff, 4, le);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiff.length) return null;
  return { le, ifd0Offset };
}

const MAX_IFD_ENTRIES = 512;
const MAX_EXIF_PARSE_BYTES = 1024 * 1024; // 1 MiB cumulative value budget
const MAX_IFD_NODES = 16;
const MAX_SERIALIZED_EXIF_BYTES = 512 * 1024; // 512 KiB output cap

interface ExifParseBudget {
  usedBytes: number;
  maxBytes: number;
  exceeded: boolean;
}

interface IfdTraversalState {
  visitedOffsets: Set<number>;
  nodeCount: number;
  maxNodes: number;
  budget: ExifParseBudget;
}

function createExifParseBudget(tiffLength: number): ExifParseBudget {
  return {
    usedBytes: 0,
    maxBytes: Math.min(Math.max(tiffLength * 2, 0), MAX_EXIF_PARSE_BYTES),
    exceeded: false
  };
}

function parseIfdEntries(
  tiff: Uint8Array,
  ifdOffset: number,
  le: boolean,
  options?: { budget?: ExifParseBudget; copyValues?: boolean }
): { entries: RawIfdEntry[]; nextIfdOffset: number } | null {
  if (ifdOffset < 8 || ifdOffset + 2 > tiff.length) return null;
  const budget = options?.budget ?? createExifParseBudget(tiff.length);
  const copyValues = options?.copyValues ?? true;

  const count = readU16(tiff, ifdOffset, le);
  if (count > MAX_IFD_ENTRIES) {
    budget.exceeded = true;
    return null;
  }
  const tableEnd = ifdOffset + 2 + count * 12;
  if (tableEnd > tiff.length) return null;

  const entries: RawIfdEntry[] = [];
  for (let i = 0; i < count; i++) {
    const entryOffset = ifdOffset + 2 + i * 12;
    const tag = readU16(tiff, entryOffset, le);
    const type = readU16(tiff, entryOffset + 2, le);
    const valueCount = readU32(tiff, entryOffset + 4, le);
    const typeSize = TIFF_TYPE_SIZES[type];
    if (!typeSize || valueCount > 0x01000000) continue;

    const totalSize = valueCount * typeSize;
    let valueStart: number;
    if (totalSize <= 4) {
      valueStart = entryOffset + 8;
    } else {
      const valueOffset = readU32(tiff, entryOffset + 8, le);
      if (valueOffset < 8 || valueOffset + totalSize > tiff.length) continue;
      valueStart = valueOffset;
    }

    if (budget.usedBytes + totalSize > budget.maxBytes) {
      budget.exceeded = true;
      return null;
    }
    budget.usedBytes += totalSize;

    const valueBytes = copyValues
      ? tiff.slice(valueStart, valueStart + totalSize)
      : tiff.subarray(valueStart, valueStart + totalSize);

    entries.push({ tag, type, count: valueCount, valueBytes });
  }

  const nextIfdOffset = tableEnd + 4 <= tiff.length ? readU32(tiff, tableEnd, le) : 0;
  return { entries, nextIfdOffset };
}

function readEntryAscii(entry: RawIfdEntry): string {
  return sanitizeCleanText(textDecoderUtf8.decode(entry.valueBytes));
}

function readEntryU16(entry: RawIfdEntry, le: boolean): number | undefined {
  if (entry.type === 3 && entry.valueBytes.length >= 2) {
    return readU16(entry.valueBytes, 0, le);
  }
  if (entry.type === 4 && entry.valueBytes.length >= 4) {
    return readU32(entry.valueBytes, 0, le);
  }
  return undefined;
}

function readEntryU32(entry: RawIfdEntry, le: boolean): number | undefined {
  if (entry.type === 4 && entry.valueBytes.length >= 4) {
    return readU32(entry.valueBytes, 0, le);
  }
  if (entry.type === 3 && entry.valueBytes.length >= 2) {
    return readU16(entry.valueBytes, 0, le);
  }
  return undefined;
}

function readEntryRational(entry: RawIfdEntry, le: boolean): number | undefined {
  if (entry.type === 5 && entry.valueBytes.length >= 8) {
    const num = readU32(entry.valueBytes, 0, le);
    const den = readU32(entry.valueBytes, 4, le);
    if (den === 0) return undefined;
    return num / den;
  }
  return undefined;
}

export function parseExifTiff(tiff: Uint8Array): ParsedExifSummary {
  const header = readTiffHeader(tiff);
  if (!header) return { hasGps: false, valid: false };

  const budget = createExifParseBudget(tiff.length);
  const visitedOffsets = new Set<number>([header.ifd0Offset]);
  const ifd0 = parseIfdEntries(tiff, header.ifd0Offset, header.le, {
    budget,
    copyValues: false
  });
  if (!ifd0) return { hasGps: false, valid: false };

  const result: ParsedExifSummary = { hasGps: false, valid: true };
  let exifIfdOffset: number | undefined;
  let gpsIfdOffset: number | undefined;
  let dateTimeFallback: string | undefined;

  for (const entry of ifd0.entries) {
    switch (entry.tag) {
      case 0x010e:
        result.description = readEntryAscii(entry);
        break;
      case 0x010f:
        result.make = readEntryAscii(entry);
        break;
      case 0x0110:
        result.model = readEntryAscii(entry);
        break;
      case 0x0112:
        result.orientation = readEntryU16(entry, header.le);
        break;
      case 0x0132:
        dateTimeFallback = formatExifDate(readEntryAscii(entry));
        break;
      case 0x013b:
        result.artist = readEntryAscii(entry);
        break;
      case 0x8298:
        result.copyright = readEntryAscii(entry);
        break;
      case 0x8769:
        if (exifIfdOffset === undefined) {
          exifIfdOffset = readEntryU32(entry, header.le);
        }
        break;
      case 0x8825:
        if (gpsIfdOffset === undefined) {
          gpsIfdOffset = readEntryU32(entry, header.le);
        }
        result.hasGps = true;
        break;
      default:
        break;
    }
  }

  if (exifIfdOffset !== undefined && !visitedOffsets.has(exifIfdOffset)) {
    visitedOffsets.add(exifIfdOffset);
    const exifIfd = parseIfdEntries(tiff, exifIfdOffset, header.le, {
      budget,
      copyValues: false
    });
    if (budget.exceeded) return { hasGps: false, valid: false };
    if (exifIfd) {
      let createDate: string | undefined;
      for (const entry of exifIfd.entries) {
        switch (entry.tag) {
          case 0x9003: // DateTimeOriginal
            result.dateTaken = formatExifDate(readEntryAscii(entry));
            break;
          case 0x9004: // CreateDate
            createDate = formatExifDate(readEntryAscii(entry));
            break;
          case 0x920a: // FocalLength
            result.focalLengthMm = readEntryRational(entry, header.le);
            break;
          case 0x829d: // FNumber
            result.fNumber = readEntryRational(entry, header.le);
            break;
          case 0xa434: // LensModel
            result.lensModel = readEntryAscii(entry);
            break;
          case 0xa001: // ColorSpace
            result.colorSpace = readEntryU16(entry, header.le);
            break;
          default:
            break;
        }
      }
      if (!result.dateTaken && createDate) {
        result.dateTaken = createDate;
      }
    }
  }

  if (!result.dateTaken && dateTimeFallback) {
    result.dateTaken = dateTimeFallback;
  }

  if (gpsIfdOffset !== undefined && !visitedOffsets.has(gpsIfdOffset)) {
    visitedOffsets.add(gpsIfdOffset);
    const gpsIfd = parseIfdEntries(tiff, gpsIfdOffset, header.le, {
      budget,
      copyValues: false
    });
    if (budget.exceeded) return { hasGps: false, valid: false };
    if (gpsIfd) {
      result.hasGps = gpsIfd.entries.length > 0;
    }
  }

  return result;
}

interface BuiltIfdNode {
  entries: Array<
    | { kind: "data"; tag: number; type: number; count: number; valueBytes: Uint8Array }
    | { kind: "subifd"; tag: number; child: BuiltIfdNode }
  >;
}

function buildSubIfdNode(
  tiff: Uint8Array,
  offset: number,
  le: boolean,
  state: IfdTraversalState,
  depth = 0,
  allowInterop = false
): BuiltIfdNode | null {
  if (depth > 3 || state.nodeCount >= state.maxNodes || state.visitedOffsets.has(offset)) {
    return null;
  }
  state.visitedOffsets.add(offset);
  state.nodeCount += 1;

  const parsed = parseIfdEntries(tiff, offset, le, {
    budget: state.budget,
    copyValues: true
  });
  if (!parsed) return null;

  const entries: BuiltIfdNode["entries"] = [];
  let hasInteropSubIfd = false;
  for (const entry of parsed.entries) {
    if (entry.tag === 0xa005) {
      // Interop IFD pointer inside Exif Sub-IFD (at most one per Exif sub-IFD)
      if (!allowInterop || hasInteropSubIfd) {
        continue;
      }
      hasInteropSubIfd = true;
      const subOffset = readEntryU32(entry, le);
      if (subOffset !== undefined) {
        const child = buildSubIfdNode(tiff, subOffset, le, state, depth + 1, false);
        if (state.budget.exceeded) return null;
        if (child && child.entries.length > 0) {
          entries.push({ kind: "subifd", tag: entry.tag, child });
        }
      }
      continue;
    }
    entries.push({
      kind: "data",
      tag: entry.tag,
      type: entry.type,
      count: entry.count,
      valueBytes: entry.valueBytes
    });
  }

  entries.sort((a, b) => a.tag - b.tag);
  return { entries };
}

function serializeIfdTree(
  root: BuiltIfdNode,
  le: boolean,
  maxOutputBytes = MAX_SERIALIZED_EXIF_BYTES
): Uint8Array {
  // Two-pass layout: compute offsets for each IFD table and its out-of-line data
  interface PlannedIfd {
    node: BuiltIfdNode;
    tableOffset: number;
    dataOffsets: Map<number, number>;
    childPlans: Map<number, PlannedIfd>;
  }

  let cursor = 8; // 8-byte TIFF header

  function assertOutputBudget(): void {
    if (cursor > maxOutputBytes) {
      throw new Error("Sanitized EXIF payload exceeds maximum output size.");
    }
  }

  function planNode(node: BuiltIfdNode): PlannedIfd {
    const tableOffset = cursor;
    const tableSize = 2 + node.entries.length * 12 + 4;
    cursor += tableSize;
    assertOutputBudget();

    const dataOffsets = new Map<number, number>();
    const childPlans = new Map<number, PlannedIfd>();

    for (let i = 0; i < node.entries.length; i++) {
      const entry = node.entries[i];
      if (entry.kind === "data" && entry.valueBytes.length > 4) {
        if ((cursor & 1) !== 0) cursor += 1;
        dataOffsets.set(i, cursor);
        cursor += entry.valueBytes.length;
        assertOutputBudget();
      }
    }

    for (let i = 0; i < node.entries.length; i++) {
      const entry = node.entries[i];
      if (entry.kind === "subifd") {
        if ((cursor & 1) !== 0) cursor += 1;
        assertOutputBudget();
        childPlans.set(i, planNode(entry.child));
      }
    }

    return { node, tableOffset, dataOffsets, childPlans };
  }

  const rootPlan = planNode(root);
  const out = new Uint8Array(cursor);

  // Write TIFF header
  if (le) {
    out[0] = 0x49;
    out[1] = 0x49;
  } else {
    out[0] = 0x4d;
    out[1] = 0x4d;
  }
  writeU16(out, 2, 42, le);
  writeU32(out, 4, rootPlan.tableOffset, le);

  function writePlan(plan: PlannedIfd): void {
    const { node, tableOffset, dataOffsets, childPlans } = plan;
    writeU16(out, tableOffset, node.entries.length, le);

    for (let i = 0; i < node.entries.length; i++) {
      const entry = node.entries[i];
      const pos = tableOffset + 2 + i * 12;
      if (entry.kind === "subifd") {
        const child = childPlans.get(i)!;
        writeU16(out, pos, entry.tag, le);
        writeU16(out, pos + 2, 4, le); // LONG
        writeU32(out, pos + 4, 1, le);
        writeU32(out, pos + 8, child.tableOffset, le);
        writePlan(child);
      } else {
        writeU16(out, pos, entry.tag, le);
        writeU16(out, pos + 2, entry.type, le);
        writeU32(out, pos + 4, entry.count, le);
        if (entry.valueBytes.length <= 4) {
          out.set(entry.valueBytes, pos + 8);
        } else {
          const dataOffset = dataOffsets.get(i)!;
          writeU32(out, pos + 8, dataOffset, le);
          out.set(entry.valueBytes, dataOffset);
        }
      }
    }

    // Next IFD offset = 0 (no stale IFD1 thumbnail)
    writeU32(out, tableOffset + 2 + node.entries.length * 12, 0, le);
  }

  writePlan(rootPlan);
  return out;
}

function encodeExifAsciiBytes(text: string): Uint8Array {
  const encoded = textEncoder.encode(text);
  const out = new Uint8Array(encoded.length + 1);
  out.set(encoded, 0);
  out[encoded.length] = 0; // NUL terminator
  return out;
}

function formatDateForExif(input: string): string {
  const trimmed = input.trim();
  const fullMatch = /^(\d{4})[-:](\d{2})[-:](\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/.exec(trimmed);
  if (fullMatch) {
    const [, y, mo, d, h, mi, s] = fullMatch;
    return `${y}:${mo}:${d} ${h}:${mi}:${s ?? "00"}`;
  }
  const dateOnlyMatch = /^(\d{4})[-:](\d{2})[-:](\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const [, y, mo, d] = dateOnlyMatch;
    return `${y}:${mo}:${d} 00:00:00`;
  }
  return trimmed;
}

function formatDateForXmp(input: string): string {
  const trimmed = input.trim();
  const fullMatch = /^(\d{4})[-:](\d{2})[-:](\d{2})[T\s](\d{2}):(\d{2})(?::(\d{2}))?/.exec(trimmed);
  if (fullMatch) {
    const [, y, mo, d, h, mi, s] = fullMatch;
    return `${y}-${mo}-${d}T${h}:${mi}:${s ?? "00"}`;
  }
  const dateOnlyMatch = /^(\d{4})[-:](\d{2})[-:](\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const [, y, mo, d] = dateOnlyMatch;
    return `${y}-${mo}-${d}`;
  }
  return trimmed;
}

function patchExifNodeWithOverrides(
  rootEntries: BuiltIfdNode["entries"],
  overrides: UserMetadataOverrides | undefined
): void {
  if (!overrides) return;

  const replaceOrDeleteRootTag = (tag: number, value: string | undefined) => {
    if (value === undefined) return;
    for (let i = rootEntries.length - 1; i >= 0; i--) {
      if (rootEntries[i].tag === tag) {
        rootEntries.splice(i, 1);
      }
    }
    const clean = value.trim();
    if (clean) {
      const bytes = encodeExifAsciiBytes(clean);
      rootEntries.push({
        kind: "data",
        tag,
        type: 2, // ASCII
        count: bytes.length,
        valueBytes: bytes
      });
    }
  };

  replaceOrDeleteRootTag(0x013b, overrides.creator); // Artist
  replaceOrDeleteRootTag(0x8298, overrides.copyright); // Copyright
  replaceOrDeleteRootTag(0x010e, overrides.caption); // ImageDescription

  if (overrides.dateTaken !== undefined) {
    const cleanDate = overrides.dateTaken.trim();
    const exifDate = cleanDate ? formatDateForExif(cleanDate) : "";
    replaceOrDeleteRootTag(0x0132, exifDate); // DateTime (IFD0)

    const existingExifSubIfd = rootEntries.find(
      (e): e is { kind: "subifd"; tag: number; child: BuiltIfdNode } =>
        e.kind === "subifd" && e.tag === 0x8769
    );

    if (existingExifSubIfd) {
      const childEntries = existingExifSubIfd.child.entries;
      for (let i = childEntries.length - 1; i >= 0; i--) {
        if (childEntries[i].tag === 0x9003) {
          childEntries.splice(i, 1);
        }
      }
      if (exifDate) {
        const bytes = encodeExifAsciiBytes(exifDate);
        childEntries.push({
          kind: "data",
          tag: 0x9003, // DateTimeOriginal
          type: 2,
          count: bytes.length,
          valueBytes: bytes
        });
        childEntries.sort((a, b) => a.tag - b.tag);
      }
    } else if (exifDate) {
      const bytes = encodeExifAsciiBytes(exifDate);
      rootEntries.push({
        kind: "subifd",
        tag: 0x8769,
        child: {
          entries: [
            {
              kind: "data",
              tag: 0x9003,
              type: 2,
              count: bytes.length,
              valueBytes: bytes
            }
          ]
        }
      });
    }
  }
}

export function buildSynthesizedExifTiff(options: {
  overrides?: UserMetadataOverrides;
  dpi?: number;
  resetOrientation?: boolean;
}): Uint8Array | undefined {
  const validDpi =
    options.dpi !== undefined && Number.isFinite(options.dpi) && options.dpi > 0
      ? Math.max(1, Math.min(65535, Math.round(options.dpi)))
      : undefined;

  const hasExifTags = Boolean(
    options.overrides &&
      ((options.overrides.creator && options.overrides.creator.trim()) ||
        (options.overrides.copyright && options.overrides.copyright.trim()) ||
        (options.overrides.caption && options.overrides.caption.trim()) ||
        (options.overrides.dateTaken && options.overrides.dateTaken.trim()))
  );

  if (!hasExifTags && validDpi === undefined) {
    return undefined;
  }

  const le = true;
  const rootEntries: BuiltIfdNode["entries"] = [];

  if (options.resetOrientation !== false) {
    const val = new Uint8Array(2);
    writeU16(val, 0, 1, le);
    rootEntries.push({ kind: "data", tag: 0x0112, type: 3, count: 1, valueBytes: val });
  }

  if (validDpi !== undefined) {
    const xRes = new Uint8Array(8);
    writeU32(xRes, 0, validDpi, le);
    writeU32(xRes, 4, 1, le);
    rootEntries.push({ kind: "data", tag: 0x011a, type: 5, count: 1, valueBytes: xRes });

    const yRes = new Uint8Array(8);
    writeU32(yRes, 0, validDpi, le);
    writeU32(yRes, 4, 1, le);
    rootEntries.push({ kind: "data", tag: 0x011b, type: 5, count: 1, valueBytes: yRes });

    const resUnit = new Uint8Array(2);
    writeU16(resUnit, 0, 2, le);
    rootEntries.push({ kind: "data", tag: 0x0128, type: 3, count: 1, valueBytes: resUnit });
  }

  patchExifNodeWithOverrides(rootEntries, options.overrides);
  rootEntries.sort((a, b) => a.tag - b.tag);
  return serializeIfdTree({ entries: rootEntries }, le, MAX_SERIALIZED_EXIF_BYTES);
}

export function sanitizeExifTiff(
  tiff: Uint8Array,
  options: {
    stripGps: boolean;
    resetOrientation: boolean;
    dpi?: number;
    overrides?: UserMetadataOverrides;
  }
): Uint8Array {
  const header = readTiffHeader(tiff);
  if (!header) {
    throw new Error("Malformed EXIF TIFF header.");
  }

  const budget = createExifParseBudget(tiff.length);
  const traversalState: IfdTraversalState = {
    visitedOffsets: new Set<number>([header.ifd0Offset]),
    nodeCount: 1,
    maxNodes: MAX_IFD_NODES,
    budget
  };

  const ifd0 = parseIfdEntries(tiff, header.ifd0Offset, header.le, {
    budget,
    copyValues: true
  });
  if (!ifd0) {
    if (budget.exceeded) {
      throw new Error("EXIF metadata exceeds safety budget.");
    }
    throw new Error("Malformed EXIF IFD0 table.");
  }

  const validDpi =
    options.dpi !== undefined && Number.isFinite(options.dpi) && options.dpi > 0
      ? Math.max(1, Math.min(65535, Math.round(options.dpi)))
      : undefined;

  const rootEntries: BuiltIfdNode["entries"] = [];
  let hasOrientation = false;
  let hasExifSubIfd = false;
  let hasGpsSubIfd = false;

  for (const entry of ifd0.entries) {
    if (entry.tag === 0x8825) {
      // GPSInfoIFDPointer (at most one in IFD0)
      if (options.stripGps || hasGpsSubIfd) {
        continue;
      }
      hasGpsSubIfd = true;
      const gpsOffset = readEntryU32(entry, header.le);
      if (gpsOffset !== undefined) {
        const gpsNode = buildSubIfdNode(tiff, gpsOffset, header.le, traversalState, 1, false);
        if (budget.exceeded) {
          throw new Error("EXIF metadata exceeds safety budget.");
        }
        if (gpsNode && gpsNode.entries.length > 0) {
          rootEntries.push({ kind: "subifd", tag: 0x8825, child: gpsNode });
        }
      }
      continue;
    }

    if (entry.tag === 0x8769) {
      // ExifIFDPointer (at most one in IFD0)
      if (hasExifSubIfd) {
        continue;
      }
      hasExifSubIfd = true;
      const exifOffset = readEntryU32(entry, header.le);
      if (exifOffset !== undefined) {
        const exifNode = buildSubIfdNode(tiff, exifOffset, header.le, traversalState, 1, true);
        if (budget.exceeded) {
          throw new Error("EXIF metadata exceeds safety budget.");
        }
        if (exifNode && exifNode.entries.length > 0) {
          rootEntries.push({ kind: "subifd", tag: 0x8769, child: exifNode });
        }
      }
      continue;
    }

    if (entry.tag === 0x0112 && options.resetOrientation) {
      hasOrientation = true;
      const val = new Uint8Array(2);
      writeU16(val, 0, 1, header.le);
      rootEntries.push({ kind: "data", tag: 0x0112, type: 3, count: 1, valueBytes: val });
      continue;
    }

    if (
      validDpi !== undefined &&
      (entry.tag === 0x011a || entry.tag === 0x011b || entry.tag === 0x0128)
    ) {
      // Replaced below with updated XResolution, YResolution, ResolutionUnit
      continue;
    }

    rootEntries.push({
      kind: "data",
      tag: entry.tag,
      type: entry.type,
      count: entry.count,
      valueBytes: entry.valueBytes
    });
  }

  if (options.resetOrientation && !hasOrientation) {
    const val = new Uint8Array(2);
    writeU16(val, 0, 1, header.le);
    rootEntries.push({ kind: "data", tag: 0x0112, type: 3, count: 1, valueBytes: val });
  }

  if (validDpi !== undefined) {
    const xRes = new Uint8Array(8);
    writeU32(xRes, 0, validDpi, header.le);
    writeU32(xRes, 4, 1, header.le);
    rootEntries.push({ kind: "data", tag: 0x011a, type: 5, count: 1, valueBytes: xRes });

    const yRes = new Uint8Array(8);
    writeU32(yRes, 0, validDpi, header.le);
    writeU32(yRes, 4, 1, header.le);
    rootEntries.push({ kind: "data", tag: 0x011b, type: 5, count: 1, valueBytes: yRes });

    const resUnit = new Uint8Array(2);
    writeU16(resUnit, 0, 2, header.le); // 2 = inches
    rootEntries.push({ kind: "data", tag: 0x0128, type: 3, count: 1, valueBytes: resUnit });
  }

  patchExifNodeWithOverrides(rootEntries, options.overrides);

  rootEntries.sort((a, b) => a.tag - b.tag);
  const maxOutputBytes = Math.min(Math.max(tiff.length * 2, 8192), MAX_SERIALIZED_EXIF_BYTES);
  return serializeIfdTree({ entries: rootEntries }, header.le, maxOutputBytes);
}

// ============================================================================
// ICC Profile Description Parsing
// ============================================================================

export function parseIccDescription(icc: Uint8Array): string | undefined {
  if (icc.length < 132) return undefined;
  const sig = readAscii(icc, 36, 4);
  if (sig !== "acsp") return undefined;

  const tagCount = readU32BE(icc, 128);
  if (132 + tagCount * 12 > icc.length) return undefined;

  for (let i = 0; i < tagCount; i++) {
    const entryOffset = 132 + i * 12;
    const tagSig = readAscii(icc, entryOffset, 4);
    if (tagSig !== "desc") continue;

    const offset = readU32BE(icc, entryOffset + 4);
    const size = readU32BE(icc, entryOffset + 8);
    if (offset + size > icc.length || size < 12) return undefined;

    const typeSig = readAscii(icc, offset, 4);
    if (typeSig === "desc") {
      // ICC v2 textDescriptionType
      const asciiLen = readU32BE(icc, offset + 8);
      if (asciiLen > 0 && offset + 12 + asciiLen <= icc.length) {
        return sanitizeCleanText(readAscii(icc, offset + 12, asciiLen));
      }
    } else if (typeSig === "mluc" && size >= 28) {
      // ICC v4 multiLocalizedUnicodeType
      const recCount = readU32BE(icc, offset + 8);
      if (recCount >= 1) {
        const strLen = readU32BE(icc, offset + 20);
        const strOffset = readU32BE(icc, offset + 24);
        const absStart = offset + strOffset;
        if (strLen >= 2 && absStart + strLen <= icc.length) {
          // Decode UTF-16BE
          let decoded = "";
          for (let j = 0; j + 1 < strLen; j += 2) {
            const codeUnit = readU16BE(icc, absStart + j);
            if (codeUnit === 0) break;
            decoded += String.fromCharCode(codeUnit);
          }
          const clean = sanitizeCleanText(decoded);
          if (clean) return clean;
        }
      }
    }
  }
  return undefined;
}

// ============================================================================
// IPTC (Photoshop APP13 / 8BIM 0x0404) Parsing
// ============================================================================

interface ParsedIptcSummary {
  byline?: string;
  credit?: string;
  copyright?: string;
}

export function parseIptcApp13(app13: Uint8Array): ParsedIptcSummary {
  const result: ParsedIptcSummary = {};
  let pos = 0;
  if (startsWithBytes(app13, PHOTOSHOP_HEADER, 0)) {
    pos = PHOTOSHOP_HEADER.length;
  }

  while (pos + 12 <= app13.length) {
    const sig = readAscii(app13, pos, 4);
    if (sig !== "8BIM") break;
    pos += 4;
    const resourceId = readU16BE(app13, pos);
    pos += 2;
    const nameLen = app13[pos];
    pos += 1 + nameLen;
    if (((1 + nameLen) & 1) !== 0) pos += 1; // Pascal string padded to even length
    if (pos + 4 > app13.length) break;
    const dataLen = readU32BE(app13, pos);
    pos += 4;
    if (pos + dataLen > app13.length) break;

    if (resourceId === 0x0404) {
      parseIptcIimBlock(app13.subarray(pos, pos + dataLen), result);
    }

    pos += dataLen;
    if ((dataLen & 1) !== 0) pos += 1;
  }

  return result;
}

function parseIptcIimBlock(block: Uint8Array, out: ParsedIptcSummary): void {
  let pos = 0;
  while (pos + 5 <= block.length) {
    if (block[pos] !== 0x1c) {
      pos += 1;
      continue;
    }
    const record = block[pos + 1];
    const dataset = block[pos + 2];
    let size = readU16BE(block, pos + 3);
    pos += 5;
    if ((size & 0x8000) !== 0) {
      const lenBytes = size & 0x7fff;
      if (lenBytes === 0 || lenBytes > 4 || lenBytes > block.length - pos) break;
      size = 0;
      for (let i = 0; i < lenBytes; i++) {
        size = (size << 8) | block[pos++];
      }
      size >>>= 0;
    }
    if (size < 0 || size > block.length - pos) break;

    if (record === 2) {
      const text = sanitizeCleanText(textDecoderUtf8.decode(block.subarray(pos, pos + size)));
      if (text) {
        if (dataset === 80 && !out.byline) out.byline = text;
        else if (dataset === 110 && !out.credit) out.credit = text;
        else if (dataset === 116 && !out.copyright) out.copyright = text;
      }
    }
    pos += size;
  }
}

// ============================================================================
// XMP Namespace-Aware Parsing & Fail-Closed GPS Scrubbing
// ============================================================================

interface ParsedXmpSummary {
  creator?: string;
  rights?: string;
  credit?: string;
  description?: string;
  keywords?: string[];
  dateTaken?: string;
  hasGps: boolean;
}

const EXIF_XMP_NAMESPACE_URIS = new Set([
  "http://ns.adobe.com/exif/1.0",
  "http://ns.adobe.com/exif/1.0/aux",
  "http://cipa.jp/exif/1.0"
]);

const XML_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?$/;
const GPS_LOCAL_NAME_RE = /^GPS[A-Za-z0-9_.-]*$/i;
const RESIDUAL_XMP_GPS_TOKEN_RE =
  /(?:<\/?(?:[A-Za-z_][A-Za-z0-9_.-]*:)?GPS[A-Za-z0-9_.-]*(?=[\s/>])|(?:^|[\s])(?:[A-Za-z_][A-Za-z0-9_.-]*:)?GPS[A-Za-z0-9_.-]*\s*=)/i;

function normalizeXmlNamespaceUri(uri: string): string {
  return uri.trim().replace(/\/+$/, "").toLowerCase();
}

function splitXmlQName(qname: string): { prefix: string | null; localName: string } {
  const colonIdx = qname.indexOf(":");
  if (colonIdx === -1) {
    return { prefix: null, localName: qname };
  }
  return {
    prefix: qname.slice(0, colonIdx),
    localName: qname.slice(colonIdx + 1)
  };
}

function isXmlWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r";
}

function isXmlNameChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 65 && c <= 90) || // A-Z
    (c >= 97 && c <= 122) || // a-z
    (c >= 48 && c <= 57) || // 0-9
    ch === "_" ||
    ch === "-" ||
    ch === "." ||
    ch === ":"
  );
}

interface ParsedXmlAttr {
  name: string;
  quote: '"' | "'";
  value: string;
  raw: string;
}

interface XmpScopeFrame {
  tagName: string;
  isGpsSubtree: boolean;
  exifPrefixes: Set<string>;
  defaultNsIsExif: boolean;
}

interface XmpScanResult {
  valid: boolean;
  hasGps: boolean;
  scrubbedXml?: string;
}

/**
 * Deterministic, single-pass, namespace-aware XML scanner for XMP packets.
 * Works identically in browsers and Node/Vitest without DOMParser dependency.
 * Validates tag nesting, attribute quoting, and comments/PIs/CDATA, resolves
 * scoped xmlns bindings to EXIF/AUX namespaces, detects GPS nodes/attributes,
 * and emits a GPS-scrubbed XML string when valid.
 */
function scanAndScrubXmpXml(xml: string, emitScrubbed: boolean): XmpScanResult {
  const len = xml.length;
  let pos = 0;
  // Skip optional UTF-8 BOM
  if (len > 0 && xml.charCodeAt(0) === 0xfeff) {
    pos = 1;
  }

  const stack: XmpScopeFrame[] = [];
  const baseExifPrefixes = new Set<string>(["exif"]);
  let sawRootElement = false;
  let hasGps = false;
  const out: string[] = [];

  const inGpsSubtree = (): boolean => stack.length > 0 && stack[stack.length - 1].isGpsSubtree;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) {
      const trailingText = xml.slice(pos);
      if (stack.length === 0 && trailingText.trim().length > 0) {
        return { valid: false, hasGps };
      }
      if (emitScrubbed && !inGpsSubtree()) {
        out.push(trailingText);
      }
      pos = len;
      break;
    }

    if (lt > pos) {
      const textChunk = xml.slice(pos, lt);
      if (stack.length === 0 && textChunk.trim().length > 0) {
        return { valid: false, hasGps };
      }
      if (emitScrubbed && !inGpsSubtree()) {
        out.push(textChunk);
      }
      pos = lt;
    }

    // Comment: <!-- ... -->
    if (xml.startsWith("<!--", pos)) {
      const end = xml.indexOf("-->", pos + 4);
      if (end === -1) return { valid: false, hasGps };
      const commentRaw = xml.slice(pos, end + 3);
      if (RESIDUAL_XMP_GPS_TOKEN_RE.test(commentRaw)) {
        hasGps = true;
      }
      if (emitScrubbed && !inGpsSubtree() && !RESIDUAL_XMP_GPS_TOKEN_RE.test(commentRaw)) {
        out.push(commentRaw);
      }
      pos = end + 3;
      continue;
    }

    // CDATA: <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", pos)) {
      const end = xml.indexOf("]]>", pos + 9);
      if (end === -1) return { valid: false, hasGps };
      if (emitScrubbed && !inGpsSubtree()) {
        out.push(xml.slice(pos, end + 3));
      }
      pos = end + 3;
      continue;
    }

    // Processing Instruction: <? ... ?> (e.g. <?xpacket ...?>)
    if (xml.startsWith("<?", pos)) {
      const end = xml.indexOf("?>", pos + 2);
      if (end === -1) return { valid: false, hasGps };
      if (emitScrubbed && !inGpsSubtree()) {
        out.push(xml.slice(pos, end + 2));
      }
      pos = end + 2;
      continue;
    }

    // Disallow DOCTYPE / ENTITY / other <! declarations in XMP (fail closed)
    if (xml.startsWith("<!", pos)) {
      return { valid: false, hasGps };
    }

    // Closing tag: </name>
    if (xml.startsWith("</", pos)) {
      let cur = pos + 2;
      const nameStart = cur;
      while (cur < len && isXmlNameChar(xml[cur])) cur++;
      const closeName = xml.slice(nameStart, cur);
      if (!closeName || !XML_NAME_RE.test(closeName)) {
        return { valid: false, hasGps };
      }
      while (cur < len && isXmlWhitespace(xml[cur])) cur++;
      if (cur >= len || xml[cur] !== ">") {
        return { valid: false, hasGps };
      }
      const top = stack.pop();
      if (!top || top.tagName !== closeName) {
        return { valid: false, hasGps };
      }
      if (emitScrubbed && !top.isGpsSubtree) {
        out.push(xml.slice(pos, cur + 1));
      }
      pos = cur + 1;
      continue;
    }

    // Opening or self-closing tag: <name ... > or <name ... />
    let cur = pos + 1;
    const nameStart = cur;
    while (cur < len && isXmlNameChar(xml[cur])) cur++;
    const tagName = xml.slice(nameStart, cur);
    if (!tagName || !XML_NAME_RE.test(tagName)) {
      return { valid: false, hasGps };
    }

    const attrs: ParsedXmlAttr[] = [];
    let selfClosing = false;
    let closedTag = false;

    while (cur < len) {
      const wsStart = cur;
      while (cur < len && isXmlWhitespace(xml[cur])) cur++;
      if (cur >= len) return { valid: false, hasGps };

      if (xml[cur] === ">") {
        closedTag = true;
        cur += 1;
        break;
      }
      if (xml[cur] === "/" && cur + 1 < len && xml[cur + 1] === ">") {
        selfClosing = true;
        closedTag = true;
        cur += 2;
        break;
      }

      // Attributes must be separated from tag name or prior attribute by whitespace
      if (cur === wsStart) {
        return { valid: false, hasGps };
      }

      const attrNameStart = cur;
      while (cur < len && isXmlNameChar(xml[cur])) cur++;
      const attrName = xml.slice(attrNameStart, cur);
      if (!attrName || !XML_NAME_RE.test(attrName)) {
        return { valid: false, hasGps };
      }

      while (cur < len && isXmlWhitespace(xml[cur])) cur++;
      if (cur >= len || xml[cur] !== "=") {
        return { valid: false, hasGps };
      }
      cur += 1; // consume '='
      while (cur < len && isXmlWhitespace(xml[cur])) cur++;
      if (cur >= len || (xml[cur] !== '"' && xml[cur] !== "'")) {
        return { valid: false, hasGps };
      }

      const quote = xml[cur] as '"' | "'";
      cur += 1;
      const valStart = cur;
      const valEnd = xml.indexOf(quote, cur);
      if (valEnd === -1) {
        return { valid: false, hasGps };
      }
      const value = xml.slice(valStart, valEnd);
      cur = valEnd + 1;
      attrs.push({
        name: attrName,
        quote,
        value,
        raw: xml.slice(wsStart, cur)
      });
    }

    if (!closedTag) {
      return { valid: false, hasGps };
    }

    sawRootElement = true;

    // Resolve namespace bindings declared on this element
    const parentFrame = stack.length > 0 ? stack[stack.length - 1] : null;
    let exifPrefixes = parentFrame ? parentFrame.exifPrefixes : baseExifPrefixes;
    let defaultNsIsExif = parentFrame ? parentFrame.defaultNsIsExif : false;
    let clonedPrefixes = false;

    for (const attr of attrs) {
      if (attr.name === "xmlns") {
        defaultNsIsExif = EXIF_XMP_NAMESPACE_URIS.has(normalizeXmlNamespaceUri(attr.value));
      } else if (attr.name.startsWith("xmlns:")) {
        const boundPrefix = attr.name.slice(6);
        if (boundPrefix) {
          const isExifNs = EXIF_XMP_NAMESPACE_URIS.has(normalizeXmlNamespaceUri(attr.value));
          if (isExifNs !== exifPrefixes.has(boundPrefix)) {
            if (!clonedPrefixes) {
              exifPrefixes = new Set(exifPrefixes);
              clonedPrefixes = true;
            }
            if (isExifNs) {
              exifPrefixes.add(boundPrefix);
            } else {
              exifPrefixes.delete(boundPrefix);
            }
          }
        }
      }
    }

    const { prefix: tagPrefix, localName: tagLocalName } = splitXmlQName(tagName);
    const tagIsGps =
      GPS_LOCAL_NAME_RE.test(tagLocalName) &&
      ((tagPrefix !== null && exifPrefixes.has(tagPrefix)) ||
        (tagPrefix === null && defaultNsIsExif));

    if (tagIsGps) {
      hasGps = true;
    }

    const elemInGpsSubtree = inGpsSubtree() || tagIsGps;

    const keptAttrs: ParsedXmlAttr[] = [];
    for (const attr of attrs) {
      const { prefix: attrPrefix, localName: attrLocalName } = splitXmlQName(attr.name);
      const attrIsGps =
        attrPrefix !== null &&
        exifPrefixes.has(attrPrefix) &&
        GPS_LOCAL_NAME_RE.test(attrLocalName);
      if (attrIsGps) {
        hasGps = true;
      } else if (emitScrubbed && !elemInGpsSubtree) {
        keptAttrs.push(attr);
      }
    }

    if (emitScrubbed && !elemInGpsSubtree) {
      out.push("<", tagName);
      for (const attr of keptAttrs) {
        out.push(attr.raw);
      }
      out.push(selfClosing ? "/>" : ">");
    }

    if (!selfClosing) {
      stack.push({
        tagName,
        isGpsSubtree: elemInGpsSubtree,
        exifPrefixes,
        defaultNsIsExif
      });
    }

    pos = cur;
  }

  if (!sawRootElement || stack.length > 0) {
    return { valid: false, hasGps };
  }

  return {
    valid: true,
    hasGps,
    scrubbedXml: emitScrubbed ? out.join("") : undefined
  };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function parseXmpPacket(xmpBytes: Uint8Array): ParsedXmpSummary {
  const xml = textDecoderUtf8.decode(xmpBytes);
  const scan = scanAndScrubXmpXml(xml, false);
  const result: ParsedXmpSummary = {
    hasGps: scan.hasGps || RESIDUAL_XMP_GPS_TOKEN_RE.test(xml)
  };

  const creatorMatch = /<dc:creator[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i.exec(xml);
  if (creatorMatch) result.creator = sanitizeCleanText(decodeXmlEntities(creatorMatch[1]));

  const rightsMatch = /<dc:rights[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i.exec(xml);
  if (rightsMatch) result.rights = sanitizeCleanText(decodeXmlEntities(rightsMatch[1]));

  const descMatch = /<dc:description[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i.exec(xml);
  if (descMatch) result.description = sanitizeCleanText(decodeXmlEntities(descMatch[1]));

  const subjectMatch = /<dc:subject\b[^>]*>([\s\S]*?)<\/dc:subject>/i.exec(xml);
  if (subjectMatch) {
    const liRe = /<rdf:li[^>]*>([^<]+)<\/rdf:li>/gi;
    const kwList: string[] = [];
    const seen = new Set<string>();
    let m: RegExpExecArray | null;
    while ((m = liRe.exec(subjectMatch[1])) !== null) {
      const kw = sanitizeCleanText(decodeXmlEntities(m[1]));
      if (kw && !seen.has(kw.toLowerCase())) {
        seen.add(kw.toLowerCase());
        kwList.push(kw);
      }
    }
    if (kwList.length > 0) result.keywords = kwList;
  }

  const creditMatch =
    /<photoshop:Credit[^>]*>([^<]+)<\/photoshop:Credit>/i.exec(xml) ??
    /photoshop:Credit\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(xml);
  if (creditMatch) {
    result.credit = sanitizeCleanText(decodeXmlEntities(creditMatch[1] ?? creditMatch[2] ?? ""));
  }

  const dateMatch =
    /<[A-Za-z_][A-Za-z0-9_.-]*:DateTimeOriginal[^>]*>([^<]+)<\/[A-Za-z_][A-Za-z0-9_.-]*:DateTimeOriginal>/i.exec(
      xml
    ) ??
    /[A-Za-z_][A-Za-z0-9_.-]*:DateTimeOriginal\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(xml) ??
    /<xmp:CreateDate[^>]*>([^<]+)<\/xmp:CreateDate>/i.exec(xml) ??
    /xmp:CreateDate\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(xml);
  if (dateMatch) {
    result.dateTaken = sanitizeCleanText(decodeXmlEntities(dateMatch[1] ?? dateMatch[2] ?? ""))
      .replace("T", " ")
      .replace(/Z$/, "");
  }

  return result;
}

export function scrubXmpGps(xmpBytes: Uint8Array): Uint8Array | undefined {
  const xml = textDecoderUtf8.decode(xmpBytes);
  const scan = scanAndScrubXmpXml(xml, true);
  if (!scan.valid || scan.scrubbedXml === undefined) {
    return undefined;
  }
  if (RESIDUAL_XMP_GPS_TOKEN_RE.test(scan.scrubbedXml)) {
    return undefined;
  }
  return textEncoder.encode(scan.scrubbedXml);
}

function buildXmpOverrideFragments(overrides: UserMetadataOverrides): string {
  const parts: string[] = [];
  if (overrides.creator && overrides.creator.trim()) {
    parts.push(
      `<dc:creator><rdf:Seq><rdf:li>${escapeXmlText(overrides.creator.trim())}</rdf:li></rdf:Seq></dc:creator>`
    );
  }
  if (overrides.copyright && overrides.copyright.trim()) {
    parts.push(
      `<dc:rights><rdf:Alt><rdf:li xml:lang="x-default">${escapeXmlText(overrides.copyright.trim())}</rdf:li></rdf:Alt></dc:rights>`
    );
  }
  if (overrides.caption && overrides.caption.trim()) {
    parts.push(
      `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${escapeXmlText(overrides.caption.trim())}</rdf:li></rdf:Alt></dc:description>`
    );
  }
  if (overrides.dateTaken && overrides.dateTaken.trim()) {
    parts.push(
      `<xmp:CreateDate>${escapeXmlText(formatDateForXmp(overrides.dateTaken.trim()))}</xmp:CreateDate>`
    );
  }
  if (overrides.keywords && overrides.keywords.length > 0) {
    const items = overrides.keywords
      .map(k => k.trim())
      .filter(Boolean)
      .map(k => `<rdf:li>${escapeXmlText(k)}</rdf:li>`)
      .join("");
    if (items) {
      parts.push(`<dc:subject><rdf:Bag>${items}</rdf:Bag></dc:subject>`);
    }
  }
  return parts.join("");
}

export function buildSynthesizedXmpPacket(overrides: UserMetadataOverrides): Uint8Array | undefined {
  const fragments = buildXmpOverrideFragments(overrides);
  if (!fragments) return undefined;
  const xml =
    `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>` +
    `<x:xmpmeta xmlns:x="adobe:ns:meta/">` +
    `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">` +
    `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/">` +
    fragments +
    `</rdf:Description>` +
    `</rdf:RDF>` +
    `</x:xmpmeta>` +
    `<?xpacket end="w"?>`;
  return textEncoder.encode(xml);
}

function patchXmpXmlWithOverrides(xml: string, overrides: UserMetadataOverrides): string | null {
  let patched = xml;
  if (overrides.creator !== undefined) {
    patched = patched.replace(/<dc:creator\b[^>]*>[\s\S]*?<\/dc:creator>/gi, "");
  }
  if (overrides.copyright !== undefined) {
    patched = patched.replace(/<dc:rights\b[^>]*>[\s\S]*?<\/dc:rights>/gi, "");
  }
  if (overrides.caption !== undefined) {
    patched = patched.replace(/<dc:description\b[^>]*>[\s\S]*?<\/dc:description>/gi, "");
  }
  if (overrides.dateTaken !== undefined) {
    patched = patched
      .replace(/<xmp:CreateDate\b[^>]*>[\s\S]*?<\/xmp:CreateDate>/gi, "")
      .replace(/\sxmp:CreateDate\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
  }
  if (overrides.keywords !== undefined) {
    patched = patched.replace(/<dc:subject\b[^>]*>[\s\S]*?<\/dc:subject>/gi, "");
  }

  const fragments = buildXmpOverrideFragments(overrides);
  if (!fragments) {
    const check = scanAndScrubXmpXml(patched, false);
    return check.valid ? patched : null;
  }

  // Ensure dc and xmp namespace declarations exist on the first rdf:Description
  const descOpenRe = /<rdf:Description\b([^>]*?)(\/?)>/i;
  const match = descOpenRe.exec(patched);
  if (!match) return null;

  let attrs = match[1];
  const isSelfClosing = match[2] === "/";
  if (!/xmlns:dc\s*=/i.test(attrs)) {
    attrs += ' xmlns:dc="http://purl.org/dc/elements/1.1/"';
  }
  if (!/xmlns:xmp\s*=/i.test(attrs)) {
    attrs += ' xmlns:xmp="http://ns.adobe.com/xap/1.0/"';
  }

  if (isSelfClosing) {
    patched =
      patched.slice(0, match.index) +
      `<rdf:Description${attrs}>${fragments}</rdf:Description>` +
      patched.slice(match.index + match[0].length);
  } else {
    const closeIdx = patched.indexOf("</rdf:Description>", match.index + match[0].length);
    if (closeIdx === -1) return null;
    patched =
      patched.slice(0, match.index) +
      `<rdf:Description${attrs}>` +
      patched.slice(match.index + match[0].length, closeIdx) +
      fragments +
      patched.slice(closeIdx);
  }

  const check = scanAndScrubXmpXml(patched, false);
  return check.valid ? patched : null;
}

// ============================================================================
// PNG Text Chunk Allowlist & GPS / Raw Profile Detection
// ============================================================================

const SAFE_PNG_TEXT_KEYWORDS = new Set([
  "author",
  "copyright",
  "description",
  "title",
  "software",
  "creation time",
  "comment",
  "keywords"
]);

const PNG_TEXT_GPS_KEYWORD_RE =
  /^(?:raw profile type (?:exif|xmp|app1)|xml:com\.adobe\.xmp)$|(?:^|[:._-])gps[a-z0-9_-]*$/i;

const PNG_TEXT_GPS_CONTENT_RE =
  /(?:^|[\s<:/])(?:[A-Za-z_][A-Za-z0-9_.-]*:)?GPS(?:Latitude|Longitude|Altitude|Position|DateStamp|TimeStamp|MapDatum|ImgDirection|Speed|Track|Dest|AreaInformation|ProcessingMethod|VersionID|Satellites|Status|MeasureMode|DOP|Differential|HPositioningError)[A-Za-z0-9_]*\b|raw profile type (?:exif|xmp)|xml:com\.adobe\.xmp/i;

function pngTextChunkMayContainGps(chunk: PngTextChunk): boolean {
  const normalizedKeyword = chunk.keyword.trim().toLowerCase();
  if (PNG_TEXT_GPS_KEYWORD_RE.test(normalizedKeyword)) {
    return true;
  }
  if (PNG_TEXT_GPS_CONTENT_RE.test(chunk.text)) {
    return true;
  }
  return false;
}

function filterSafePngTextChunks(chunks?: PngTextChunk[]): PngTextChunk[] | undefined {
  if (!chunks || chunks.length === 0) return undefined;
  const filtered = chunks.filter((chunk) => {
    const normalizedKeyword = chunk.keyword.trim().toLowerCase();
    if (!SAFE_PNG_TEXT_KEYWORDS.has(normalizedKeyword)) {
      return false;
    }
    return !pngTextChunkMayContainGps(chunk);
  });
  return filtered.length > 0 ? filtered : undefined;
}

// ============================================================================
// Summary Assembly
// ============================================================================

function buildSummary(parts: {
  exif?: Uint8Array;
  iptc?: Uint8Array;
  xmp?: Uint8Array;
  icc?: Uint8Array;
  iccName?: string;
  pngTextChunks?: PngTextChunk[];
}): { summary: MetadataSummary; malformed: boolean } {
  let malformed = false;
  let exifParsed: ParsedExifSummary | null = null;
  if (parts.exif && parts.exif.length > 0) {
    exifParsed = parseExifTiff(parts.exif);
    if (!exifParsed.valid) {
      malformed = true;
    }
  }

  const iptcParsed = parts.iptc ? parseIptcApp13(parts.iptc) : null;
  const xmpParsed = parts.xmp ? parseXmpPacket(parts.xmp) : null;

  // Camera string (e.g. "Fujifilm X-T5 · 35mm f/1.4")
  let camera: string | undefined;
  if (exifParsed?.valid) {
    const make = exifParsed.make?.trim();
    const model = exifParsed.model?.trim();
    let body = "";
    if (make && model) {
      body = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
    } else {
      body = model || make || "";
    }

    const lensParts: string[] = [];
    if (exifParsed.focalLengthMm !== undefined && exifParsed.focalLengthMm > 0) {
      lensParts.push(`${formatNumberTrim(exifParsed.focalLengthMm, 1)}mm`);
    }
    if (exifParsed.fNumber !== undefined && exifParsed.fNumber > 0) {
      lensParts.push(`f/${formatNumberTrim(exifParsed.fNumber, 1)}`);
    }
    const lensSuffix =
      lensParts.length > 0 ? lensParts.join(" ") : exifParsed.lensModel?.trim() || "";

    if (body && lensSuffix) camera = `${body} · ${lensSuffix}`;
    else if (body) camera = body;
    else if (lensSuffix) camera = lensSuffix;
  }

  // Date Taken
  const pngCreationTime = parts.pngTextChunks?.find(
    c => c.keyword.toLowerCase() === "creation time"
  )?.text;
  const dateTaken = exifParsed?.dateTaken || xmpParsed?.dateTaken || pngCreationTime || undefined;

  // Color Profile
  let colorProfile: string | undefined;
  if (parts.icc && parts.icc.length > 0) {
    const desc = parseIccDescription(parts.icc) || parts.iccName;
    if (desc) {
      colorProfile = desc.toLowerCase().includes("icc") ? desc : `${desc} (ICC)`;
    } else {
      colorProfile = "Embedded ICC Profile";
    }
  } else if (exifParsed?.colorSpace === 1) {
    colorProfile = "sRGB";
  } else if (exifParsed?.colorSpace === 2) {
    colorProfile = "Adobe RGB";
  }

  // Attribution, Caption, Keywords
  const pngAuthor = parts.pngTextChunks?.find(c => c.keyword.toLowerCase() === "author")?.text;
  const pngCopyright = parts.pngTextChunks?.find(
    c => c.keyword.toLowerCase() === "copyright"
  )?.text;
  const pngDescription = parts.pngTextChunks?.find(
    c => c.keyword.toLowerCase() === "description"
  )?.text;
  const pngKeywordsRaw = parts.pngTextChunks?.find(
    c => c.keyword.toLowerCase() === "keywords"
  )?.text;
  const pngKeywords = pngKeywordsRaw
    ? pngKeywordsRaw
        .split(",")
        .map(k => sanitizeCleanText(k))
        .filter(Boolean)
    : undefined;

  const creator =
    iptcParsed?.byline || exifParsed?.artist || xmpParsed?.creator || pngAuthor || undefined;
  const rights =
    iptcParsed?.copyright ||
    exifParsed?.copyright ||
    xmpParsed?.rights ||
    iptcParsed?.credit ||
    xmpParsed?.credit ||
    pngCopyright ||
    undefined;
  const caption =
    exifParsed?.description || xmpParsed?.description || pngDescription || undefined;
  const keywords =
    xmpParsed?.keywords && xmpParsed.keywords.length > 0
      ? xmpParsed.keywords
      : pngKeywords && pngKeywords.length > 0
      ? pngKeywords
      : undefined;

  const attribution = formatAttributionSummary(creator, rights);

  const hasPngTextGps = Boolean(parts.pngTextChunks?.some(pngTextChunkMayContainGps));
  const hasGps = Boolean(exifParsed?.hasGps || xmpParsed?.hasGps || hasPngTextGps);

  return {
    summary: {
      camera,
      dateTaken,
      colorProfile,
      attribution,
      creator,
      copyright: rights,
      caption,
      keywords,
      hasGps,
      hasExif: Boolean(parts.exif && parts.exif.length > 0 && exifParsed?.valid),
      hasIptc: Boolean(parts.iptc && parts.iptc.length > 0),
      hasIcc: Boolean(parts.icc && parts.icc.length > 0),
      hasXmp: Boolean(parts.xmp && parts.xmp.length > 0),
      orientation: exifParsed?.orientation
    },
    malformed
  };
}

export function formatAttributionSummary(
  creator?: string,
  copyright?: string
): string | undefined {
  const c = creator?.trim();
  const r = copyright?.trim();
  if (c && r) {
    return r.toLowerCase().includes(c.toLowerCase()) ? r : `${c} · ${r}`;
  }
  return c || r || undefined;
}

export function normalizeMetadataOverrides(
  overrides?: UserMetadataOverrides | null
): UserMetadataOverrides | undefined {
  if (!overrides || typeof overrides !== "object") return undefined;
  const normalized: UserMetadataOverrides = {};
  let hasAnyKey = false;

  if (typeof overrides.creator === "string") {
    normalized.creator = overrides.creator.trim().slice(0, 256);
    hasAnyKey = true;
  }
  if (typeof overrides.copyright === "string") {
    normalized.copyright = overrides.copyright.trim().slice(0, 256);
    hasAnyKey = true;
  }
  if (typeof overrides.caption === "string") {
    normalized.caption = overrides.caption.trim().slice(0, 1024);
    hasAnyKey = true;
  }
  if (typeof overrides.dateTaken === "string") {
    normalized.dateTaken = overrides.dateTaken.trim().slice(0, 64);
    hasAnyKey = true;
  }
  if (Array.isArray(overrides.keywords)) {
    const seen = new Set<string>();
    const kw: string[] = [];
    for (const item of overrides.keywords) {
      if (typeof item !== "string") continue;
      const clean = item.trim().slice(0, 120);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      kw.push(clean);
      if (kw.length >= 64) break;
    }
    normalized.keywords = kw;
    hasAnyKey = true;
  }

  return hasAnyKey ? normalized : undefined;
}

export function countAuthoredMetadataTags(overrides?: UserMetadataOverrides | null): number {
  if (!overrides) return 0;
  let count = 0;
  if (overrides.creator && overrides.creator.trim()) count += 1;
  if (overrides.copyright && overrides.copyright.trim()) count += 1;
  if (overrides.caption && overrides.caption.trim()) count += 1;
  if (overrides.dateTaken && overrides.dateTaken.trim()) count += 1;
  if (overrides.keywords && overrides.keywords.some(k => k.trim().length > 0)) count += 1;
  return count;
}

export function hasAuthoredMetadataOverrides(overrides?: UserMetadataOverrides | null): boolean {
  return countAuthoredMetadataTags(overrides) > 0;
}

function computeOverridesBytes(overrides?: UserMetadataOverrides): number {
  if (!overrides) return 0;
  return textEncoder.encode(JSON.stringify(overrides)).byteLength;
}

export function applyMetadataOverrides(
  metadata: ExtractedMetadata | null,
  overrides: UserMetadataOverrides | undefined,
  sourceFormat = "image/png"
): ExtractedMetadata | null {
  const normalized = normalizeMetadataOverrides(overrides);
  const hasValues = hasAuthoredMetadataOverrides(normalized);

  if (!metadata && !hasValues) {
    return null;
  }

  const base: ExtractedMetadata = metadata ?? {
    sourceFormat,
    summary: {
      hasGps: false,
      hasExif: false,
      hasIptc: false,
      hasIcc: false,
      hasXmp: false
    },
    totalBytes: 0
  };

  // Recompute base summary from raw source payloads so clearing an override restores source tags if present
  const rebuiltBase = buildSummary({
    exif: base.exif,
    iptc: base.iptc,
    xmp: base.xmp,
    icc: base.icc,
    iccName: base.iccName,
    pngTextChunks: base.pngTextChunks
  }).summary;

  const effectiveCreator =
    normalized?.creator !== undefined
      ? normalized.creator || undefined
      : rebuiltBase.creator;
  const effectiveCopyright =
    normalized?.copyright !== undefined
      ? normalized.copyright || undefined
      : rebuiltBase.copyright;
  const effectiveCaption =
    normalized?.caption !== undefined
      ? normalized.caption || undefined
      : rebuiltBase.caption;
  const effectiveDateTaken =
    normalized?.dateTaken !== undefined
      ? normalized.dateTaken || undefined
      : rebuiltBase.dateTaken;
  const effectiveKeywords =
    normalized?.keywords !== undefined
      ? normalized.keywords.length > 0
        ? normalized.keywords
        : undefined
      : rebuiltBase.keywords;

  const nextSummary: MetadataSummary = {
    ...rebuiltBase,
    creator: effectiveCreator,
    copyright: effectiveCopyright,
    caption: effectiveCaption,
    dateTaken: effectiveDateTaken,
    keywords: effectiveKeywords,
    attribution: formatAttributionSummary(effectiveCreator, effectiveCopyright)
  };

  const nextOverrides = normalized;
  const totalBytes = computeTotalBytes({
    exif: base.exif,
    iptc: base.iptc,
    xmp: base.xmp,
    icc: base.icc,
    pngTextChunks: base.pngTextChunks,
    overrides: nextOverrides
  });

  return {
    ...base,
    overrides: nextOverrides,
    summary: nextSummary,
    totalBytes
  };
}

function computeTotalBytes(meta: {
  exif?: Uint8Array;
  iptc?: Uint8Array;
  xmp?: Uint8Array;
  icc?: Uint8Array;
  pngTextChunks?: PngTextChunk[];
  overrides?: UserMetadataOverrides;
}): number {
  let total = 0;
  if (meta.exif) total += meta.exif.byteLength;
  if (meta.iptc) total += meta.iptc.byteLength;
  if (meta.xmp) total += meta.xmp.byteLength;
  if (meta.icc) total += meta.icc.byteLength;
  if (meta.pngTextChunks) {
    for (const c of meta.pngTextChunks) {
      total += c.keyword.length + c.text.length + 12;
    }
  }
  if (meta.overrides) {
    total += computeOverridesBytes(meta.overrides);
  }
  return total;
}

// ============================================================================
// Format-Specific Extraction (JPEG, PNG, WebP)
// ============================================================================

function detectFormatFromBytes(bytes: Uint8Array, mimeType?: string): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return "image/jpeg";
  }
  if (bytes.length >= 8 && startsWithBytes(bytes, PNG_SIGNATURE, 0)) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === "RIFF" &&
    readAscii(bytes, 8, 4) === "WEBP"
  ) {
    return "image/webp";
  }
  if (readTiffHeader(bytes) !== null) {
    return "image/tiff";
  }
  return mimeType || "application/octet-stream";
}

function extractJpegMetadata(bytes: Uint8Array): ExtractedMetadata {
  let exif: Uint8Array | undefined;
  let iptc: Uint8Array | undefined;
  let xmp: Uint8Array | undefined;
  const iccChunks = new Map<number, Uint8Array>();
  let iccExpectedCount = 0;
  let malformed = false;

  let pos = 2; // Skip SOI (FF D8)
  while (pos + 2 <= bytes.length) {
    // Skip any 0xFF fill bytes
    if (bytes[pos] !== 0xff) {
      malformed = true;
      break;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) break;

    const marker = bytes[pos++];
    // Standalone markers without length
    if (marker === 0xd9 || marker === 0xda) {
      // EOI or SOS (image scan data starts here)
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }

    if (pos + 2 > bytes.length) {
      malformed = true;
      break;
    }
    const segLen = readU16BE(bytes, pos);
    if (segLen < 2 || pos + segLen > bytes.length) {
      malformed = true;
      break;
    }

    const payload = bytes.subarray(pos + 2, pos + segLen);
    if (marker === 0xe1) {
      // APP1: EXIF or XMP
      if (!exif && startsWithBytes(payload, EXIF_HEADER, 0)) {
        exif = payload.slice(EXIF_HEADER.length);
      } else if (!xmp && startsWithBytes(payload, XMP_JPEG_HEADER, 0)) {
        xmp = payload.slice(XMP_JPEG_HEADER.length);
      }
    } else if (marker === 0xe2) {
      // APP2: ICC_PROFILE
      if (startsWithBytes(payload, ICC_JPEG_HEADER, 0) && payload.length >= ICC_JPEG_HEADER.length + 2) {
        const seqNo = payload[ICC_JPEG_HEADER.length];
        const totalChunks = payload[ICC_JPEG_HEADER.length + 1];
        if (seqNo >= 1 && totalChunks >= 1 && seqNo <= totalChunks && !iccChunks.has(seqNo)) {
          if (iccExpectedCount === 0) iccExpectedCount = totalChunks;
          if (totalChunks === iccExpectedCount) {
            iccChunks.set(seqNo, payload.slice(ICC_JPEG_HEADER.length + 2));
          }
        }
      }
    } else if (marker === 0xed) {
      // APP13: Photoshop IPTC
      if (!iptc && startsWithBytes(payload, PHOTOSHOP_HEADER, 0)) {
        iptc = payload.slice();
      }
    }

    pos += segLen;
  }

  let icc: Uint8Array | undefined;
  if (iccExpectedCount > 0 && iccChunks.size === iccExpectedCount) {
    const ordered: Uint8Array[] = [];
    let complete = true;
    for (let i = 1; i <= iccExpectedCount; i++) {
      const part = iccChunks.get(i);
      if (!part) {
        complete = false;
        break;
      }
      ordered.push(part);
    }
    if (complete) {
      icc = concatUint8Arrays(ordered);
    }
  }

  const built = buildSummary({ exif, iptc, xmp, icc });
  return {
    sourceFormat: "image/jpeg",
    exif,
    iptc,
    xmp,
    icc,
    summary: built.summary,
    totalBytes: computeTotalBytes({ exif, iptc, xmp, icc }),
    malformed: malformed || built.malformed || undefined
  };
}

async function extractPngMetadata(bytes: Uint8Array): Promise<ExtractedMetadata> {
  let exif: Uint8Array | undefined;
  let xmp: Uint8Array | undefined;
  let icc: Uint8Array | undefined;
  let iccName: string | undefined;
  const pngTextChunks: PngTextChunk[] = [];
  let malformed = false;
  let remainingInflateBytes = MAX_PNG_ZLIB_INFLATE_BYTES;

  let pos = 8; // Skip PNG signature
  while (pos + 12 <= bytes.length) {
    const length = readU32BE(bytes, pos);
    const type = readAscii(bytes, pos + 4, 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) {
      malformed = true;
      break;
    }
    const data = bytes.subarray(dataStart, dataEnd);

    if (type === "eXIf" && !exif) {
      // Strip optional "Exif\0\0" if non-standard encoder added it
      exif = startsWithBytes(data, EXIF_HEADER, 0)
        ? data.slice(EXIF_HEADER.length)
        : data.slice();
    } else if (type === "iCCP" && !icc) {
      const nulIdx = data.indexOf(0);
      if (nulIdx > 0 && nulIdx + 2 <= data.length) {
        const parsedIccName = sanitizeCleanText(readAscii(data, 0, nulIdx));
        const compressionMethod = data[nulIdx + 1];
        if (compressionMethod === 0) {
          const inflated = await zlibInflate(data.subarray(nulIdx + 2), remainingInflateBytes);
          if (inflated && inflated.length > 0) {
            remainingInflateBytes -= inflated.length;
            icc = inflated;
            iccName = parsedIccName;
          } else {
            malformed = true;
          }
        }
      }
    } else if (type === "tEXt") {
      const nulIdx = data.indexOf(0);
      if (nulIdx > 0) {
        const keyword = sanitizeCleanText(readAscii(data, 0, nulIdx));
        const text = sanitizeCleanText(readAscii(data, nulIdx + 1, data.length - nulIdx - 1));
        if (keyword && text) {
          pngTextChunks.push({ keyword, text, type: "tEXt" });
        }
      }
    } else if (type === "iTXt") {
      const nul1 = data.indexOf(0);
      if (nul1 > 0 && nul1 + 3 <= data.length) {
        const keyword = sanitizeCleanText(readAscii(data, 0, nul1));
        const compFlag = data[nul1 + 1];
        const compMethod = data[nul1 + 2];
        const nul2 = data.indexOf(0, nul1 + 3);
        if (nul2 >= 0) {
          const nul3 = data.indexOf(0, nul2 + 1);
          if (nul3 >= 0) {
            let textBytes: Uint8Array | null = data.subarray(nul3 + 1);
            if (compFlag === 1 && compMethod === 0) {
              textBytes = await zlibInflate(textBytes, remainingInflateBytes);
              if (textBytes === null) {
                malformed = true;
              } else {
                remainingInflateBytes -= textBytes.length;
              }
            }
            if (textBytes && textBytes.length > 0) {
              if (keyword.toLowerCase() === "xml:com.adobe.xmp") {
                if (!xmp) {
                  xmp = textBytes.slice();
                }
                // Discard duplicate XML:com.adobe.xmp chunks instead of storing in pngTextChunks
              } else {
                const text = sanitizeCleanText(textDecoderUtf8.decode(textBytes));
                if (keyword && text) {
                  pngTextChunks.push({ keyword, text, type: "iTXt" });
                }
              }
            }
          }
        }
      }
    } else if (type === "IEND") {
      break;
    }

    pos = dataEnd + 4;
  }

  const keptTextChunks = pngTextChunks.length > 0 ? pngTextChunks : undefined;
  const built = buildSummary({ exif, xmp, icc, iccName, pngTextChunks: keptTextChunks });
  return {
    sourceFormat: "image/png",
    exif,
    xmp,
    icc,
    iccName,
    pngTextChunks: keptTextChunks,
    summary: built.summary,
    totalBytes: computeTotalBytes({ exif, xmp, icc, pngTextChunks: keptTextChunks }),
    malformed: malformed || built.malformed || undefined
  };
}

function extractWebpMetadata(bytes: Uint8Array): ExtractedMetadata {
  let exif: Uint8Array | undefined;
  let xmp: Uint8Array | undefined;
  let icc: Uint8Array | undefined;
  let malformed = false;

  const riffSize = readU32LE(bytes, 4);
  const limit = Math.min(bytes.length, 8 + riffSize);
  let pos = 12; // Skip "RIFF" + size + "WEBP"

  while (pos + 8 <= limit) {
    const fourcc = readAscii(bytes, pos, 4);
    const chunkSize = readU32LE(bytes, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > bytes.length) {
      malformed = true;
      break;
    }

    const data = bytes.subarray(dataStart, dataEnd);
    if (fourcc === "EXIF" && !exif) {
      exif = startsWithBytes(data, EXIF_HEADER, 0)
        ? data.slice(EXIF_HEADER.length)
        : data.slice();
    } else if (fourcc === "ICCP" && !icc) {
      icc = data.slice();
    } else if (fourcc === "XMP " && !xmp) {
      xmp = data.slice();
    }

    pos = dataEnd + (chunkSize & 1);
  }

  const built = buildSummary({ exif, xmp, icc });
  return {
    sourceFormat: "image/webp",
    exif,
    xmp,
    icc,
    summary: built.summary,
    totalBytes: computeTotalBytes({ exif, xmp, icc }),
    malformed: malformed || built.malformed || undefined
  };
}

// Tags stripped when extracting compact EXIF from standalone TIFF / TIFF-based RAW files
const TIFF_IMAGE_DATA_TAGS = new Set([
  0x0111, // StripOffsets
  0x0117, // StripByteCounts
  0x0120, // FreeOffsets
  0x0121, // FreeByteCounts
  0x0144, // TileOffsets
  0x0145, // TileByteCounts
  0x014a, // SubIFDs
  0x0201, // JPEGInterchangeFormat
  0x0202, // JPEGInterchangeFormatLength
  0x02bc, // XMLPacket (XMP - stored separately)
  0x83bb, // IPTC/NAA (stored separately)
  0x8773 // InterColorProfile (ICC - stored separately)
]);

const MAX_TIFF_EXIF_TAG_BYTES = 64 * 1024;

function extractTiffMetadata(bytes: Uint8Array, sourceFormat: string): ExtractedMetadata | null {
  const header = readTiffHeader(bytes);
  if (!header) return null;

  const budget = createExifParseBudget(bytes.length);
  const traversalState: IfdTraversalState = {
    visitedOffsets: new Set<number>([header.ifd0Offset]),
    nodeCount: 1,
    maxNodes: MAX_IFD_NODES,
    budget
  };

  const ifd0 = parseIfdEntries(bytes, header.ifd0Offset, header.le, {
    budget,
    copyValues: true
  });
  if (!ifd0) {
    if (budget.exceeded) {
      return {
        sourceFormat,
        summary: {
          hasGps: false,
          hasExif: false,
          hasIptc: false,
          hasIcc: false,
          hasXmp: false
        },
        totalBytes: 0,
        malformed: true
      };
    }
    return null;
  }

  let icc: Uint8Array | undefined;
  let iptc: Uint8Array | undefined;
  let xmp: Uint8Array | undefined;
  let malformed = false;
  let hasExifSubIfd = false;
  let hasGpsSubIfd = false;
  const rootEntries: BuiltIfdNode["entries"] = [];

  for (const entry of ifd0.entries) {
    if (entry.tag === 0x8773) {
      if (entry.valueBytes.length > 0) {
        icc = entry.valueBytes.slice();
      }
      continue;
    }
    if (entry.tag === 0x83bb) {
      if (entry.valueBytes.length > 0) {
        iptc = entry.valueBytes.slice();
      }
      continue;
    }
    if (entry.tag === 0x02bc) {
      if (entry.valueBytes.length > 0) {
        xmp = entry.valueBytes.slice();
      }
      continue;
    }
    if (entry.tag === 0x8769) {
      if (hasExifSubIfd) {
        continue;
      }
      hasExifSubIfd = true;
      const exifOffset = readEntryU32(entry, header.le);
      if (exifOffset !== undefined) {
        const exifNode = buildSubIfdNode(bytes, exifOffset, header.le, traversalState, 1, true);
        if (budget.exceeded) {
          malformed = true;
          break;
        }
        if (exifNode && exifNode.entries.length > 0) {
          rootEntries.push({ kind: "subifd", tag: 0x8769, child: exifNode });
        }
      }
      continue;
    }
    if (entry.tag === 0x8825) {
      if (hasGpsSubIfd) {
        continue;
      }
      hasGpsSubIfd = true;
      const gpsOffset = readEntryU32(entry, header.le);
      if (gpsOffset !== undefined) {
        const gpsNode = buildSubIfdNode(bytes, gpsOffset, header.le, traversalState, 1, false);
        if (budget.exceeded) {
          malformed = true;
          break;
        }
        if (gpsNode && gpsNode.entries.length > 0) {
          rootEntries.push({ kind: "subifd", tag: 0x8825, child: gpsNode });
        }
      }
      continue;
    }
    if (TIFF_IMAGE_DATA_TAGS.has(entry.tag)) {
      continue;
    }
    if (entry.valueBytes.byteLength > MAX_TIFF_EXIF_TAG_BYTES) {
      continue;
    }

    rootEntries.push({
      kind: "data",
      tag: entry.tag,
      type: entry.type,
      count: entry.count,
      valueBytes: entry.valueBytes
    });
  }

  let exif: Uint8Array | undefined;
  if (!malformed && rootEntries.length > 0) {
    rootEntries.sort((a, b) => a.tag - b.tag);
    try {
      exif = serializeIfdTree({ entries: rootEntries }, header.le);
    } catch {
      malformed = true;
    }
  }

  const built = buildSummary({ exif, iptc, xmp, icc });
  return {
    sourceFormat,
    exif,
    iptc,
    xmp,
    icc,
    summary: built.summary,
    totalBytes: computeTotalBytes({ exif, iptc, xmp, icc }),
    malformed: malformed || built.malformed || undefined
  };
}

export async function extractImageMetadata(
  input: Blob | ArrayBuffer | Uint8Array,
  mimeType?: string
): Promise<ExtractedMetadata | null> {
  let bytes: Uint8Array;
  let resolvedMime = mimeType;
  if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    if (!resolvedMime && input.type) resolvedMime = input.type;
    bytes = new Uint8Array(await input.arrayBuffer());
  }

  if (bytes.length < 4) return null;

  const format = detectFormatFromBytes(bytes, resolvedMime);
  if (format === "image/jpeg") {
    return extractJpegMetadata(bytes);
  }
  if (format === "image/png") {
    return extractPngMetadata(bytes);
  }
  if (format === "image/webp") {
    return extractWebpMetadata(bytes);
  }
  if (format === "image/tiff") {
    return extractTiffMetadata(bytes, resolvedMime || format);
  }

  return null;
}

// ============================================================================
// Persistence Compaction & Serialization (.kroma / IndexedDB)
// ============================================================================

export function compactMetadataForPersistence(
  meta: ExtractedMetadata,
  maxBytes: number = MAX_PERSISTED_METADATA_BYTES
): ExtractedMetadata {
  let exif = meta.exif;
  let iptc = meta.iptc;
  let xmp = meta.xmp;
  let icc = meta.icc;
  let pngTextChunks = meta.pngTextChunks ? [...meta.pngTextChunks] : undefined;
  const overrides = normalizeMetadataOverrides(meta.overrides);
  let truncated = Boolean(meta.truncated);

  let total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });

  // Step 1: If over budget and EXIF is present, rebuild EXIF without IFD1 embedded thumbnail
  if (total > maxBytes && exif) {
    try {
      const compactedExif = sanitizeExifTiff(exif, {
        stripGps: false,
        resetOrientation: false
      });
      if (compactedExif.byteLength < exif.byteLength) {
        exif = compactedExif;
        total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
      }
    } catch {
      // Keep original if malformed
    }
  }

  // Step 2: If still over budget, drop largest optional payloads in priority order (preserving user overrides)
  if (total > maxBytes && pngTextChunks) {
    pngTextChunks = undefined;
    truncated = true;
    total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
  }
  if (total > maxBytes && xmp) {
    xmp = undefined;
    truncated = true;
    total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
  }
  if (total > maxBytes && iptc) {
    iptc = undefined;
    truncated = true;
    total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
  }
  if (total > maxBytes && icc) {
    icc = undefined;
    truncated = true;
    total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
  }
  if (total > maxBytes && exif) {
    exif = undefined;
    truncated = true;
    total = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
  }

  return {
    ...meta,
    exif,
    iptc,
    xmp,
    icc,
    pngTextChunks,
    overrides,
    totalBytes: total,
    truncated: truncated || undefined
  };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function serializeExtractedMetadata(
  meta: ExtractedMetadata
): SerializedExtractedMetadata {
  const compact = compactMetadataForPersistence(meta);
  return {
    sourceFormat: compact.sourceFormat,
    exifBase64: compact.exif ? uint8ToBase64(compact.exif) : undefined,
    iptcBase64: compact.iptc ? uint8ToBase64(compact.iptc) : undefined,
    xmpBase64: compact.xmp ? uint8ToBase64(compact.xmp) : undefined,
    iccBase64: compact.icc ? uint8ToBase64(compact.icc) : undefined,
    iccName: compact.iccName,
    pngTextChunks: compact.pngTextChunks,
    overrides: compact.overrides,
    summary: { ...compact.summary },
    totalBytes: compact.totalBytes,
    truncated: compact.truncated,
    malformed: compact.malformed
  };
}

export function deserializeExtractedMetadata(raw: unknown): ExtractedMetadata | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Partial<SerializedExtractedMetadata>;
  if (typeof obj.sourceFormat !== "string" || !obj.summary || typeof obj.summary !== "object") {
    return undefined;
  }

  try {
    const pngTextChunks = Array.isArray(obj.pngTextChunks)
      ? obj.pngTextChunks.filter(
          (c): c is PngTextChunk =>
            Boolean(c) &&
            typeof c.keyword === "string" &&
            typeof c.text === "string" &&
            (c.type === "tEXt" || c.type === "iTXt")
        )
      : undefined;

    const maxMetadataBytes = MAX_PERSISTED_METADATA_BYTES * 2;
    let pngTextBytes = 0;
    if (pngTextChunks) {
      for (const c of pngTextChunks) {
        pngTextBytes += c.keyword.length + c.text.length + 12;
        if (pngTextBytes > maxMetadataBytes) {
          return undefined;
        }
      }
    }

    const totalBase64Chars =
      (typeof obj.exifBase64 === "string" ? obj.exifBase64.length : 0) +
      (typeof obj.iptcBase64 === "string" ? obj.iptcBase64.length : 0) +
      (typeof obj.xmpBase64 === "string" ? obj.xmpBase64.length : 0) +
      (typeof obj.iccBase64 === "string" ? obj.iccBase64.length : 0);

    const remainingBytesForBase64 = maxMetadataBytes - pngTextBytes;
    const maxAllowedBase64Chars = Math.ceil((remainingBytesForBase64 * 4) / 3) + 16;
    if (totalBase64Chars > maxAllowedBase64Chars) {
      return undefined;
    }

    const exif = typeof obj.exifBase64 === "string" ? base64ToUint8(obj.exifBase64) : undefined;
    const iptc = typeof obj.iptcBase64 === "string" ? base64ToUint8(obj.iptcBase64) : undefined;
    const xmp = typeof obj.xmpBase64 === "string" ? base64ToUint8(obj.xmpBase64) : undefined;
    const icc = typeof obj.iccBase64 === "string" ? base64ToUint8(obj.iccBase64) : undefined;
    const overrides = normalizeMetadataOverrides(obj.overrides);

    const totalBytes = computeTotalBytes({ exif, iptc, xmp, icc, pngTextChunks, overrides });
    if (totalBytes > maxMetadataBytes) {
      return undefined;
    }

    const summaryKeywords = Array.isArray(obj.summary.keywords)
      ? obj.summary.keywords.filter((k): k is string => typeof k === "string" && k.trim().length > 0)
      : undefined;

    return {
      sourceFormat: obj.sourceFormat,
      exif,
      iptc,
      xmp,
      icc,
      iccName: typeof obj.iccName === "string" ? obj.iccName : undefined,
      pngTextChunks: pngTextChunks && pngTextChunks.length > 0 ? pngTextChunks : undefined,
      overrides,
      summary: {
        camera: typeof obj.summary.camera === "string" ? obj.summary.camera : undefined,
        dateTaken: typeof obj.summary.dateTaken === "string" ? obj.summary.dateTaken : undefined,
        colorProfile:
          typeof obj.summary.colorProfile === "string" ? obj.summary.colorProfile : undefined,
        attribution:
          typeof obj.summary.attribution === "string" ? obj.summary.attribution : undefined,
        creator: typeof obj.summary.creator === "string" ? obj.summary.creator : undefined,
        copyright: typeof obj.summary.copyright === "string" ? obj.summary.copyright : undefined,
        caption: typeof obj.summary.caption === "string" ? obj.summary.caption : undefined,
        keywords: summaryKeywords && summaryKeywords.length > 0 ? summaryKeywords : undefined,
        hasGps: Boolean(obj.summary.hasGps),
        hasExif: Boolean(obj.summary.hasExif),
        hasIptc: Boolean(obj.summary.hasIptc),
        hasIcc: Boolean(obj.summary.hasIcc),
        hasXmp: Boolean(obj.summary.hasXmp),
        orientation:
          typeof obj.summary.orientation === "number" ? obj.summary.orientation : undefined
      },
      totalBytes,
      truncated: obj.truncated ? true : undefined,
      malformed: obj.malformed ? true : undefined
    };
  } catch {
    return undefined;
  }
}

// ============================================================================
// Payload Preparation & Binary Injection (JPEG, PNG, WebP)
// ============================================================================

interface PreparedPayloads {
  exif?: Uint8Array;
  iptc?: Uint8Array;
  xmp?: Uint8Array;
  icc?: Uint8Array;
  iccName?: string;
  pngTextChunks?: PngTextChunk[];
  dpi?: number;
  fallbackNotice?: string;
}

export interface InjectMetadataOptions {
  dpi?: number;
  stampAuthoredOnStripAll?: boolean;
}

const JFIF_HEADER = new Uint8Array([0x4a, 0x46, 0x49, 0x46, 0x00]); // "JFIF\0"

function normalizeDpiOption(dpi?: number): number | undefined {
  if (dpi === undefined || !Number.isFinite(dpi) || dpi <= 0) return undefined;
  return Math.max(1, Math.min(65535, Math.round(dpi)));
}

function mergeAuthoredPngTextChunks(
  baseChunks: PngTextChunk[] | undefined,
  overrides: UserMetadataOverrides | undefined
): PngTextChunk[] | undefined {
  if (!overrides) return baseChunks;

  const authoredMap = new Map<string, { keyword: string; text: string }>();
  const clearedKeywords = new Set<string>();

  const register = (keyword: string, value: string | undefined) => {
    if (value === undefined) return;
    const lower = keyword.toLowerCase();
    const clean = value.trim();
    if (clean) {
      authoredMap.set(lower, { keyword, text: clean });
    } else {
      clearedKeywords.add(lower);
    }
  };

  register("Author", overrides.creator);
  register("Copyright", overrides.copyright);
  register("Description", overrides.caption);
  register("Creation Time", overrides.dateTaken);
  if (overrides.keywords !== undefined) {
    const joined = overrides.keywords
      .map(k => k.trim())
      .filter(Boolean)
      .join(", ");
    register("Keywords", joined);
  }

  const merged: PngTextChunk[] = [];
  if (baseChunks) {
    for (const chunk of baseChunks) {
      const lower = chunk.keyword.trim().toLowerCase();
      if (authoredMap.has(lower) || clearedKeywords.has(lower)) {
        continue;
      }
      merged.push(chunk);
    }
  }

  for (const { keyword, text } of authoredMap.values()) {
    merged.push({ keyword, text, type: "iTXt" });
  }

  return merged.length > 0 ? merged : undefined;
}

function preparePayloadsForPolicy(
  metadata: ExtractedMetadata,
  policy: MetadataPolicy,
  dpi?: number,
  stampAuthoredOnStripAll?: boolean
): PreparedPayloads {
  const validDpi = normalizeDpiOption(dpi);
  const overrides = normalizeMetadataOverrides(metadata.overrides);
  const hasAuthored = hasAuthoredMetadataOverrides(overrides);

  if (policy === "strip_all") {
    if (stampAuthoredOnStripAll && hasAuthored && overrides) {
      const exif = buildSynthesizedExifTiff({
        overrides,
        dpi: validDpi,
        resetOrientation: true
      });
      const xmp = buildSynthesizedXmpPacket(overrides);
      const pngTextChunks = mergeAuthoredPngTextChunks(undefined, overrides);
      return {
        exif,
        xmp,
        pngTextChunks,
        dpi: validDpi
      };
    }
    return validDpi !== undefined ? { dpi: validDpi } : {};
  }

  const stripGps = policy === "strip_gps";
  let exif: Uint8Array | undefined;
  let fallbackNotice: string | undefined;

  if (metadata.exif && metadata.exif.length > 0) {
    try {
      exif = sanitizeExifTiff(metadata.exif, {
        stripGps,
        resetOrientation: true,
        dpi: validDpi,
        overrides
      });
    } catch {
      if (hasAuthored && overrides) {
        exif = buildSynthesizedExifTiff({
          overrides,
          dpi: validDpi,
          resetOrientation: true
        });
        fallbackNotice =
          "Source EXIF metadata was malformed and replaced with clean authored metadata.";
      } else {
        fallbackNotice =
          "Source EXIF metadata was malformed and could not be re-injected; exported clean image.";
      }
    }
  } else if (hasAuthored && overrides) {
    exif = buildSynthesizedExifTiff({
      overrides,
      dpi: validDpi,
      resetOrientation: true
    });
  }

  let xmp: Uint8Array | undefined;
  if (metadata.xmp && metadata.xmp.length > 0) {
    if (stripGps) {
      xmp = scrubXmpGps(metadata.xmp);
      if (!xmp && !fallbackNotice && !hasAuthored) {
        fallbackNotice =
          "Source XMP metadata was malformed or could not be safely scrubbed of GPS data and was omitted.";
      }
    } else {
      xmp = metadata.xmp;
    }
  }

  if (overrides) {
    if (xmp) {
      const patchedXml = patchXmpXmlWithOverrides(textDecoderUtf8.decode(xmp), overrides);
      if (patchedXml !== null) {
        xmp = textEncoder.encode(patchedXml);
      } else if (hasAuthored) {
        xmp = buildSynthesizedXmpPacket(overrides);
      }
    } else if (hasAuthored) {
      xmp = buildSynthesizedXmpPacket(overrides);
    }
  }

  const basePngTextChunks = stripGps
    ? filterSafePngTextChunks(metadata.pngTextChunks)
    : metadata.pngTextChunks;
  const pngTextChunks = mergeAuthoredPngTextChunks(basePngTextChunks, overrides);

  return {
    exif,
    iptc: metadata.iptc && metadata.iptc.length > 0 ? metadata.iptc : undefined,
    xmp,
    icc: metadata.icc && metadata.icc.length > 0 ? metadata.icc : undefined,
    iccName: metadata.iccName,
    pngTextChunks,
    dpi: validDpi,
    fallbackNotice
  };
}

function buildJpegAppSegment(markerByte: number, payload: Uint8Array): Uint8Array {
  const length = payload.length + 2;
  const seg = new Uint8Array(2 + length);
  seg[0] = 0xff;
  seg[1] = markerByte;
  writeU16BE(seg, 2, length);
  seg.set(payload, 4);
  return seg;
}

function buildJpegMetadataSegments(prepared: PreparedPayloads): Uint8Array[] {
  const segments: Uint8Array[] = [];

  if (prepared.exif && prepared.exif.length + EXIF_HEADER.length + 2 <= 65535) {
    segments.push(buildJpegAppSegment(0xe1, concatUint8Arrays([EXIF_HEADER, prepared.exif])));
  }

  if (prepared.xmp && prepared.xmp.length + XMP_JPEG_HEADER.length + 2 <= 65535) {
    segments.push(buildJpegAppSegment(0xe1, concatUint8Arrays([XMP_JPEG_HEADER, prepared.xmp])));
  }

  if (prepared.icc && prepared.icc.length > 0) {
    const maxChunkData = 65533 - ICC_JPEG_HEADER.length - 2;
    const totalChunks = Math.ceil(prepared.icc.length / maxChunkData);
    if (totalChunks <= 255) {
      for (let i = 0; i < totalChunks; i++) {
        const start = i * maxChunkData;
        const slice = prepared.icc.subarray(start, Math.min(prepared.icc.length, start + maxChunkData));
        const header = new Uint8Array(ICC_JPEG_HEADER.length + 2);
        header.set(ICC_JPEG_HEADER, 0);
        header[ICC_JPEG_HEADER.length] = i + 1;
        header[ICC_JPEG_HEADER.length + 1] = totalChunks;
        segments.push(buildJpegAppSegment(0xe2, concatUint8Arrays([header, slice])));
      }
    }
  }

  if (prepared.iptc && prepared.iptc.length + 2 <= 65535) {
    segments.push(buildJpegAppSegment(0xed, prepared.iptc));
  }

  return segments;
}

function buildJfifApp0Segment(dpi: number, existingPayload?: Uint8Array): Uint8Array {
  if (existingPayload && startsWithBytes(existingPayload, JFIF_HEADER, 0) && existingPayload.length >= 14) {
    const patched = existingPayload.slice();
    patched[7] = 1; // units = 1 (dots per inch)
    writeU16BE(patched, 8, dpi);
    writeU16BE(patched, 10, dpi);
    return buildJpegAppSegment(0xe0, patched);
  }
  const payload = new Uint8Array(14);
  payload.set(JFIF_HEADER, 0);
  payload[5] = 1; // JFIF major version 1
  payload[6] = 1; // JFIF minor version 01
  payload[7] = 1; // units = 1 (dots per inch)
  writeU16BE(payload, 8, dpi);
  writeU16BE(payload, 10, dpi);
  return buildJpegAppSegment(0xe0, payload);
}

function injectJpegBytes(jpeg: Uint8Array, prepared: PreparedPayloads): Uint8Array {
  if (jpeg.length < 4 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    throw new Error("Encoded JPEG is missing SOI marker.");
  }

  const metaSegments = buildJpegMetadataSegments(prepared);
  const dpi = prepared.dpi;
  if (metaSegments.length === 0 && dpi === undefined) return jpeg;

  // Walk leading segments up to SOS so we preserve/patch APP0 (JFIF) and strip any canvas-emitted
  // APP1 (EXIF/XMP), APP2 (ICC_PROFILE), or APP13 (IPTC) that would conflict with injected metadata.
  const leadingKept: Uint8Array[] = [jpeg.subarray(0, 2)]; // SOI
  const trailingKept: Uint8Array[] = [];
  let pos = 2;
  let insertedMeta = false;
  let wroteJfif = false;

  while (pos + 2 <= jpeg.length && jpeg[pos] === 0xff) {
    const segStart = pos;
    while (pos < jpeg.length && jpeg[pos] === 0xff) pos++;
    if (pos >= jpeg.length) break;
    const marker = jpeg[pos++];

    if (marker === 0xda || marker === 0xd9) {
      // SOS or EOI: keep rest of stream verbatim
      trailingKept.push(jpeg.subarray(segStart));
      pos = jpeg.length;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      trailingKept.push(jpeg.subarray(segStart, pos));
      continue;
    }
    if (pos + 2 > jpeg.length) break;
    const segLen = readU16BE(jpeg, pos);
    const segEnd = pos + segLen;
    if (segLen < 2 || segEnd > jpeg.length) {
      trailingKept.push(jpeg.subarray(segStart));
      pos = jpeg.length;
      break;
    }
    const payload = jpeg.subarray(pos + 2, segEnd);

    if (marker === 0xe0 && !insertedMeta) {
      // Keep or patch APP0 (JFIF) before injected metadata
      if (dpi !== undefined && startsWithBytes(payload, JFIF_HEADER, 0) && payload.length >= 14) {
        leadingKept.push(buildJfifApp0Segment(dpi, payload));
        wroteJfif = true;
      } else {
        leadingKept.push(jpeg.subarray(segStart, segEnd));
        if (startsWithBytes(payload, JFIF_HEADER, 0)) {
          wroteJfif = true;
        }
      }
      pos = segEnd;
      continue;
    }

    const isConflictingMeta =
      metaSegments.length > 0 &&
      ((marker === 0xe1 &&
        (startsWithBytes(payload, EXIF_HEADER, 0) ||
          startsWithBytes(payload, XMP_JPEG_HEADER, 0))) ||
        (marker === 0xe2 && startsWithBytes(payload, ICC_JPEG_HEADER, 0)) ||
        (marker === 0xed && startsWithBytes(payload, PHOTOSHOP_HEADER, 0)));

    if (!isConflictingMeta) {
      insertedMeta = true;
      trailingKept.push(jpeg.subarray(segStart, segEnd));
    }
    pos = segEnd;
  }

  if (pos < jpeg.length) {
    trailingKept.push(jpeg.subarray(pos));
  }

  if (dpi !== undefined && !wroteJfif) {
    leadingKept.splice(1, 0, buildJfifApp0Segment(dpi));
  }

  return concatUint8Arrays([...leadingKept, ...metaSegments, ...trailingKept]);
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  writeU32BE(out, 0, data.length);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crc = computeCrc32(out, 4, 8 + data.length);
  writeU32BE(out, 8 + data.length, crc);
  return out;
}

function sanitizePngProfileName(name?: string): string {
  const cleaned = (name || "ICC Profile")
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, 79);
  return cleaned || "ICC Profile";
}

function stripPngChunkType(png: Uint8Array, startPos: number, typeToStrip: string): Uint8Array {
  const kept: Uint8Array[] = [];
  let pos = startPos;
  let stripped = false;
  while (pos + 12 <= png.length) {
    const chunkLen = readU32BE(png, pos);
    const chunkEnd = pos + 12 + chunkLen;
    if (chunkEnd > png.length) {
      kept.push(png.subarray(pos));
      return stripped ? concatUint8Arrays(kept) : png.subarray(startPos);
    }
    const chunkType = readAscii(png, pos + 4, 4);
    if (chunkType === typeToStrip) {
      stripped = true;
    } else {
      kept.push(png.subarray(pos, chunkEnd));
    }
    pos = chunkEnd;
    if (chunkType === "IEND") {
      if (pos < png.length) kept.push(png.subarray(pos));
      break;
    }
  }
  return stripped ? concatUint8Arrays(kept) : png.subarray(startPos);
}

async function injectPngBytes(png: Uint8Array, prepared: PreparedPayloads): Promise<Uint8Array> {
  if (png.length < 33 || !startsWithBytes(png, PNG_SIGNATURE, 0)) {
    throw new Error("Encoded PNG is missing signature.");
  }

  // Locate end of IHDR chunk
  const ihdrLen = readU32BE(png, 8);
  const ihdrType = readAscii(png, 12, 4);
  if (ihdrType !== "IHDR" || 8 + 12 + ihdrLen > png.length) {
    throw new Error("Encoded PNG is missing valid IHDR chunk.");
  }
  const insertPos = 8 + 12 + ihdrLen;

  const chunks: Uint8Array[] = [];

  if (prepared.dpi !== undefined) {
    const pixelsPerMeter = Math.round(prepared.dpi / 0.0254);
    const physData = new Uint8Array(9);
    writeU32BE(physData, 0, pixelsPerMeter);
    writeU32BE(physData, 4, pixelsPerMeter);
    physData[8] = 1; // unit = 1 (meter)
    chunks.push(buildPngChunk("pHYs", physData));
  }

  if (prepared.icc && prepared.icc.length > 0) {
    const profileNameBytes = textEncoder.encode(sanitizePngProfileName(prepared.iccName));
    const compressed = await zlibDeflate(prepared.icc);
    const iccpData = new Uint8Array(profileNameBytes.length + 2 + compressed.length);
    iccpData.set(profileNameBytes, 0);
    iccpData[profileNameBytes.length] = 0; // null terminator
    iccpData[profileNameBytes.length + 1] = 0; // deflate compression method
    iccpData.set(compressed, profileNameBytes.length + 2);
    chunks.push(buildPngChunk("iCCP", iccpData));
  }

  if (prepared.exif && prepared.exif.length > 0) {
    chunks.push(buildPngChunk("eXIf", prepared.exif));
  }

  if (prepared.xmp && prepared.xmp.length > 0) {
    const kw = textEncoder.encode("XML:com.adobe.xmp");
    const itxtData = new Uint8Array(kw.length + 5 + prepared.xmp.length);
    itxtData.set(kw, 0);
    // \0, compFlag=0, compMethod=0, langTag="", \0, translatedKw="", \0
    itxtData.set(prepared.xmp, kw.length + 5);
    chunks.push(buildPngChunk("iTXt", itxtData));
  }

  if (prepared.pngTextChunks && prepared.pngTextChunks.length > 0) {
    for (const item of prepared.pngTextChunks) {
      const kw = textEncoder.encode(item.keyword.slice(0, 79));
      const txt = textEncoder.encode(item.text);
      if (item.type === "iTXt") {
        const data = new Uint8Array(kw.length + 5 + txt.length);
        data.set(kw, 0);
        // \0, compFlag=0, compMethod=0, langTag="", \0, translatedKw="", \0
        data.set(txt, kw.length + 5);
        chunks.push(buildPngChunk("iTXt", data));
      } else {
        const data = new Uint8Array(kw.length + 1 + txt.length);
        data.set(kw, 0);
        data[kw.length] = 0;
        data.set(txt, kw.length + 1);
        chunks.push(buildPngChunk("tEXt", data));
      }
    }
  } else if (prepared.iptc) {
    // Carry IPTC attribution into PNG tEXt chunks when exporting cross-format JPEG -> PNG
    const parsedIptc = parseIptcApp13(prepared.iptc);
    if (parsedIptc.byline) {
      const kw = textEncoder.encode("Author");
      const txt = textEncoder.encode(parsedIptc.byline);
      const data = new Uint8Array(kw.length + 1 + txt.length);
      data.set(kw, 0);
      data.set(txt, kw.length + 1);
      chunks.push(buildPngChunk("tEXt", data));
    }
    if (parsedIptc.copyright) {
      const kw = textEncoder.encode("Copyright");
      const txt = textEncoder.encode(parsedIptc.copyright);
      const data = new Uint8Array(kw.length + 1 + txt.length);
      data.set(kw, 0);
      data.set(txt, kw.length + 1);
      chunks.push(buildPngChunk("tEXt", data));
    }
  }

  if (chunks.length === 0) return png;

  const remainder =
    prepared.dpi !== undefined
      ? stripPngChunkType(png, insertPos, "pHYs")
      : png.subarray(insertPos);

  return concatUint8Arrays([png.subarray(0, insertPos), ...chunks, remainder]);
}

function buildWebpChunk(fourcc: string, data: Uint8Array): Uint8Array {
  const pad = data.length & 1;
  const out = new Uint8Array(8 + data.length + pad);
  out[0] = fourcc.charCodeAt(0);
  out[1] = fourcc.charCodeAt(1);
  out[2] = fourcc.charCodeAt(2);
  out[3] = fourcc.charCodeAt(3);
  writeU32LE(out, 4, data.length);
  out.set(data, 8);
  return out;
}

function parseWebpDimensions(
  fourcc: string,
  data: Uint8Array
): { width: number; height: number; hasAlpha: boolean } | null {
  if (fourcc === "VP8 " && data.length >= 10) {
    // VP8 keyframe: bit 0 of frame tag is 0, bytes 3..5 are 0x9d 0x01 0x2a
    if ((data[0] & 1) === 0 && data[3] === 0x9d && data[4] === 0x01 && data[5] === 0x2a) {
      const width = readU16LE(data, 6) & 0x3fff;
      const height = readU16LE(data, 8) & 0x3fff;
      return { width, height, hasAlpha: false };
    }
  } else if (fourcc === "VP8L" && data.length >= 5) {
    if (data[0] === 0x2f) {
      const bits = readU32LE(data, 1);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      const hasAlpha = ((bits >>> 28) & 1) === 1;
      return { width, height, hasAlpha };
    }
  } else if (fourcc === "VP8X" && data.length >= 10) {
    const flags = data[0];
    const width = (data[4] | (data[5] << 8) | (data[6] << 16)) + 1;
    const height = (data[7] | (data[8] << 8) | (data[9] << 16)) + 1;
    const hasAlpha = (flags & 0x10) !== 0;
    return { width, height, hasAlpha };
  }
  return null;
}

function injectWebpBytes(webp: Uint8Array, prepared: PreparedPayloads): Uint8Array {
  if (
    webp.length < 16 ||
    readAscii(webp, 0, 4) !== "RIFF" ||
    readAscii(webp, 8, 4) !== "WEBP"
  ) {
    throw new Error("Encoded WebP is missing RIFF/WEBP header.");
  }

  const hasIcc = Boolean(prepared.icc && prepared.icc.length > 0);
  const hasExif = Boolean(prepared.exif && prepared.exif.length > 0);
  const hasXmp = Boolean(prepared.xmp && prepared.xmp.length > 0);
  if (!hasIcc && !hasExif && !hasXmp) return webp;

  const riffSize = readU32LE(webp, 4);
  const limit = Math.min(webp.length, 8 + riffSize);

  let existingVp8x: Uint8Array | null = null;
  const imageChunks: Uint8Array[] = [];
  let dims: { width: number; height: number; hasAlpha: boolean } | null = null;
  let hasAlphChunk = false;

  let pos = 12;
  while (pos + 8 <= limit) {
    const fourcc = readAscii(webp, pos, 4);
    const chunkSize = readU32LE(webp, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + chunkSize;
    if (dataEnd > webp.length) {
      throw new Error("Encoded WebP contains truncated chunk.");
    }
    const paddedEnd = Math.min(webp.length, dataEnd + (chunkSize & 1));
    const data = webp.subarray(dataStart, dataEnd);

    if (fourcc === "VP8X") {
      existingVp8x = data.slice();
      dims = parseWebpDimensions("VP8X", data);
    } else if (fourcc === "ICCP" || fourcc === "EXIF" || fourcc === "XMP ") {
      // Drop existing metadata chunks so we write our freshly sanitized ones
    } else {
      if (fourcc === "ALPH") hasAlphChunk = true;
      if (!dims && (fourcc === "VP8 " || fourcc === "VP8L")) {
        dims = parseWebpDimensions(fourcc, data);
      }
      imageChunks.push(webp.subarray(pos, paddedEnd));
    }

    pos = paddedEnd;
  }

  if (!dims || dims.width <= 0 || dims.height <= 0) {
    throw new Error("Could not determine WebP canvas dimensions for VP8X header.");
  }

  const vp8xPayload = existingVp8x && existingVp8x.length >= 10
    ? existingVp8x.slice(0, 10)
    : new Uint8Array(10);

  let flags = vp8xPayload[0];
  // Clear ICCP (0x20), EXIF (0x08), XMP (0x04), set according to prepared payloads
  flags &= ~(0x20 | 0x08 | 0x04);
  if (hasIcc) flags |= 0x20;
  if (dims.hasAlpha || hasAlphChunk) flags |= 0x10;
  if (hasExif) flags |= 0x08;
  if (hasXmp) flags |= 0x04;
  vp8xPayload[0] = flags;

  const wMinus1 = dims.width - 1;
  const hMinus1 = dims.height - 1;
  vp8xPayload[4] = wMinus1 & 0xff;
  vp8xPayload[5] = (wMinus1 >>> 8) & 0xff;
  vp8xPayload[6] = (wMinus1 >>> 16) & 0xff;
  vp8xPayload[7] = hMinus1 & 0xff;
  vp8xPayload[8] = (hMinus1 >>> 8) & 0xff;
  vp8xPayload[9] = (hMinus1 >>> 16) & 0xff;

  const outChunks: Uint8Array[] = [buildWebpChunk("VP8X", vp8xPayload)];
  if (hasIcc && prepared.icc) {
    outChunks.push(buildWebpChunk("ICCP", prepared.icc));
  }
  outChunks.push(...imageChunks);
  if (hasExif && prepared.exif) {
    outChunks.push(buildWebpChunk("EXIF", prepared.exif));
  }
  if (hasXmp && prepared.xmp) {
    outChunks.push(buildWebpChunk("XMP ", prepared.xmp));
  }

  const body = concatUint8Arrays(outChunks);
  const out = new Uint8Array(12 + body.length);
  out.set(textEncoder.encode("RIFF"), 0);
  writeU32LE(out, 4, 4 + body.length);
  out.set(textEncoder.encode("WEBP"), 8);
  out.set(body, 12);
  return out;
}

export function estimateMetadataOverheadBytes(
  metadata: ExtractedMetadata | null | undefined,
  format: ExportFormat,
  policy: MetadataPolicy,
  dpi?: number,
  stampAuthoredOnStripAll?: boolean
): number {
  const validDpi = normalizeDpiOption(dpi);
  const allowStripAllStamp = Boolean(
    policy === "strip_all" &&
      stampAuthoredOnStripAll &&
      metadata &&
      hasAuthoredMetadataOverrides(metadata.overrides)
  );
  if ((!metadata || (policy === "strip_all" && !allowStripAllStamp)) && validDpi === undefined) {
    return 0;
  }
  const prepared: PreparedPayloads =
    metadata && (policy !== "strip_all" || allowStripAllStamp)
      ? preparePayloadsForPolicy(metadata, policy, validDpi, stampAuthoredOnStripAll)
      : { dpi: validDpi };

  if (format === "image/jpeg") {
    const segs = buildJpegMetadataSegments(prepared);
    let total = 0;
    for (const s of segs) total += s.byteLength;
    // Synthesized APP0 JFIF segment is at most 18 bytes if absent
    if (prepared.dpi !== undefined) total += 18;
    return total;
  }

  if (format === "image/webp") {
    const hasIcc = Boolean(prepared.icc && prepared.icc.length > 0);
    const hasExif = Boolean(prepared.exif && prepared.exif.length > 0);
    const hasXmp = Boolean(prepared.xmp && prepared.xmp.length > 0);
    if (!hasIcc && !hasExif && !hasXmp) return 0;
    // VP8X chunk (18 bytes) + ICCP + EXIF + XMP (8-byte header + padded length each)
    let total = 18;
    if (prepared.icc) total += 8 + prepared.icc.byteLength + (prepared.icc.byteLength & 1);
    if (prepared.exif) total += 8 + prepared.exif.byteLength + (prepared.exif.byteLength & 1);
    if (prepared.xmp) total += 8 + prepared.xmp.byteLength + (prepared.xmp.byteLength & 1);
    return total;
  }

  if (format === "image/png") {
    let total = 0;
    if (prepared.dpi !== undefined) total += 21; // 12-byte chunk framing + 9-byte pHYs data
    if (prepared.icc) total += 12 + sanitizePngProfileName(prepared.iccName).length + 2 + prepared.icc.byteLength;
    if (prepared.exif) total += 12 + prepared.exif.byteLength;
    if (prepared.xmp) total += 12 + "XML:com.adobe.xmp".length + 5 + prepared.xmp.byteLength;
    return total;
  }

  return 0;
}

export async function injectImageMetadata(
  blob: Blob,
  format: ExportFormat,
  metadata: ExtractedMetadata | null | undefined,
  policy: MetadataPolicy,
  options?: InjectMetadataOptions
): Promise<InjectMetadataResult> {
  const validDpi = normalizeDpiOption(options?.dpi);
  const stampAuthoredOnStripAll = Boolean(options?.stampAuthoredOnStripAll);
  const allowStripAllStamp = Boolean(
    policy === "strip_all" &&
      stampAuthoredOnStripAll &&
      metadata &&
      hasAuthoredMetadataOverrides(metadata.overrides)
  );
  if ((!metadata || (policy === "strip_all" && !allowStripAllStamp)) && validDpi === undefined) {
    return { blob, injected: false };
  }

  const prepared: PreparedPayloads =
    metadata && (policy !== "strip_all" || allowStripAllStamp)
      ? preparePayloadsForPolicy(metadata, policy, validDpi, stampAuthoredOnStripAll)
      : { dpi: validDpi };

  const hasAny = Boolean(
    prepared.exif ||
      prepared.iptc ||
      prepared.xmp ||
      prepared.icc ||
      (prepared.pngTextChunks && prepared.pngTextChunks.length > 0) ||
      (prepared.dpi !== undefined && (format === "image/jpeg" || format === "image/png"))
  );

  if (!hasAny) {
    return {
      blob,
      injected: false,
      fallbackNotice: prepared.fallbackNotice
    };
  }

  try {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let outputBytes: Uint8Array;
    if (format === "image/jpeg") {
      outputBytes = injectJpegBytes(bytes, prepared);
    } else if (format === "image/png") {
      outputBytes = await injectPngBytes(bytes, prepared);
    } else if (format === "image/webp") {
      outputBytes = injectWebpBytes(bytes, prepared);
    } else {
      return { blob, injected: false };
    }

    return {
      blob: new Blob([toArrayBufferSlice(outputBytes)], { type: format }),
      injected: outputBytes !== bytes,
      fallbackNotice: prepared.fallbackNotice
    };
  } catch {
    return {
      blob,
      injected: false,
      fallbackNotice:
        prepared.fallbackNotice ??
        "Source metadata could not be re-injected into this output; exported clean image."
    };
  }
}

// ============================================================================
// UI Status & Policy Copy Helpers
// ============================================================================

export function formatMetadataPolicyLabel(policy: MetadataPolicy): string {
  if (policy === "preserve_all") return "Preserve All Metadata";
  if (policy === "strip_all") return "Strip All Metadata";
  return "Strip GPS / Preserve Safe";
}

export function formatMetadataPolicyShortLabel(policy: MetadataPolicy): string {
  if (policy === "preserve_all") return "Preserve All";
  if (policy === "strip_all") return "Strip All";
  return "Strip GPS";
}

export function formatMetadataPolicyDescription(
  policy: MetadataPolicy,
  format?: ExportFormat
): string {
  if (format === "image/avif") {
    return "AVIF exports clean pixels without re-injected EXIF or IPTC metadata.";
  }
  if (policy === "preserve_all") {
    return "Preserves all source EXIF, IPTC, XMP, ICC profile, and GPS coordinates for JPEG, PNG, and WebP.";
  }
  if (policy === "strip_all") {
    return "Removes all EXIF, IPTC, XMP, ICC profile, and GPS metadata for maximum privacy.";
  }
  return "Preserves EXIF dates, IPTC, and ICC profile for JPEG, PNG, and WebP. Strips GPS coordinates.";
}

export function formatMetadataPolicyStatus(
  metadata: ExtractedMetadata | null | undefined,
  policy: MetadataPolicy,
  format?: ExportFormat,
  stampAuthoredOnStripAll?: boolean
): string {
  if (format === "image/avif") {
    return "AVIF output · clean pixels without embedded metadata.";
  }
  const authoredCount = countAuthoredMetadataTags(metadata?.overrides);
  const authoredLabel =
    authoredCount === 1
      ? "1 authored EXIF/XMP tag"
      : `${authoredCount} authored EXIF/XMP tags`;

  if (policy === "strip_all") {
    if (authoredCount > 0 && stampAuthoredOnStripAll) {
      return `${authoredLabel} will be embedded · Source metadata stripped.`;
    }
    if (authoredCount > 0) {
      return `Strip All active · ${authoredCount} authored ${authoredCount === 1 ? "tag" : "tags"} suppressed.`;
    }
    return "Stripping all EXIF, IPTC, XMP & ICC metadata.";
  }

  if (authoredCount > 0) {
    if (policy === "preserve_all") {
      return metadata?.summary.hasGps
        ? `${authoredLabel} will be embedded · Source EXIF & GPS preserved.`
        : `${authoredLabel} will be embedded · Preserve All active.`;
    }
    return `${authoredLabel} will be embedded · GPS stripping active.`;
  }

  const summary = metadata?.summary;
  const kept: string[] = [];
  if (summary?.hasExif) kept.push("EXIF");
  if (summary?.hasIptc && (!format || format === "image/jpeg" || format === "image/png")) {
    kept.push("IPTC");
  }
  if (summary?.hasIcc) {
    const iccLabel = summary.colorProfile
      ? summary.colorProfile.replace(/\s*\(ICC\)\s*$/i, "") + " ICC"
      : "ICC";
    kept.push(iccLabel);
  } else if (summary?.hasXmp) {
    kept.push("XMP");
  }

  const listText =
    kept.length === 0
      ? ""
      : kept.length === 1
      ? kept[0]
      : `${kept.slice(0, -1).join(", ")} & ${kept[kept.length - 1]}`;

  if (policy === "preserve_all") {
    if (!listText) {
      return "Preserve All active · No embedded metadata in source.";
    }
    return summary?.hasGps
      ? `Preserving ${listText} & GPS coordinates.`
      : `Preserving ${listText} · No GPS in source.`;
  }

  // strip_gps (default)
  if (!listText) {
    return "No embedded metadata in source · GPS stripping active.";
  }
  return summary?.hasGps
    ? `Preserving ${listText} · GPS stripped.`
    : `Preserving ${listText} · No GPS detected.`;
}

export function formatStudioFooterMetadataStatus(policy: MetadataPolicy): string {
  if (policy === "preserve_all") {
    return "Export metadata: Preserve All (EXIF, IPTC, ICC & GPS kept).";
  }
  if (policy === "strip_all") {
    return "Export metadata: Strip All (EXIF, IPTC, XMP & ICC removed).";
  }
  return "Export metadata: Strip GPS / Preserve Safe (EXIF, IPTC & ICC kept; GPS removed).";
}

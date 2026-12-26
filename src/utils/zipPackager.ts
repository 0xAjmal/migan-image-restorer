import type { ExportFormat } from "./exportImage";
import { extensionForFormat } from "./exportImage";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const CRC32_INITIAL = 0xffffffff;
export const CRC_CHUNK_SIZE = 512 * 1024;
export const YIELD_BUDGET_MS = 8;

type YieldScheduler = {
  yield?: () => Promise<void>;
};

export interface YieldState {
  lastYieldAt: number;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function createYieldState(): YieldState {
  return { lastYieldAt: nowMs() };
}

async function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: YieldScheduler }).scheduler;
  if (typeof scheduler?.yield === "function") {
    await scheduler.yield();
    return;
  }
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

export async function maybeYield(state: YieldState): Promise<void> {
  if (nowMs() - state.lastYieldAt >= YIELD_BUDGET_MS) {
    await yieldToMainThread();
    state.lastYieldAt = nowMs();
  }
}

export function crc32Update(crc: number, data: Uint8Array): number {
  let next = crc >>> 0;
  for (let i = 0; i < data.length; i++) {
    next = CRC32_TABLE[(next ^ data[i]) & 0xff] ^ (next >>> 8);
  }
  return next >>> 0;
}

export function crc32Finalize(crc: number): number {
  return (crc ^ 0xffffffff) >>> 0;
}

export function crc32(data: Uint8Array): number {
  return crc32Finalize(crc32Update(CRC32_INITIAL, data));
}

async function hashUint8ArrayChunked(
  crc: number,
  data: Uint8Array,
  state: YieldState
): Promise<number> {
  let nextCrc = crc;
  for (let offset = 0; offset < data.byteLength; offset += CRC_CHUNK_SIZE) {
    const end = Math.min(offset + CRC_CHUNK_SIZE, data.byteLength);
    nextCrc = crc32Update(nextCrc, data.subarray(offset, end));
    await maybeYield(state);
  }
  return nextCrc;
}

async function hashBlobEntry(
  blob: Blob,
  state: YieldState
): Promise<{ checksum: number; size: number; part: BlobPart }> {
  const isRealBlob = typeof Blob !== "undefined" && blob instanceof Blob;

  if (!isRealBlob) {
    const payload = new Uint8Array(await blob.arrayBuffer());
    const crc = await hashUint8ArrayChunked(CRC32_INITIAL, payload, state);
    return {
      checksum: crc32Finalize(crc),
      size: payload.byteLength,
      part: payload
    };
  }

  let crc = CRC32_INITIAL;
  let size = 0;

  if (typeof blob.stream === "function") {
    const reader = blob.stream().getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          crc = await hashUint8ArrayChunked(crc, value, state);
          size += value.byteLength;
        }
      }
    } finally {
      reader.releaseLock();
    }
    return {
      checksum: crc32Finalize(crc),
      size,
      part: blob
    };
  }

  if (typeof blob.slice === "function") {
    for (let pos = 0; pos < blob.size; pos += CRC_CHUNK_SIZE) {
      const end = Math.min(pos + CRC_CHUNK_SIZE, blob.size);
      const chunk = new Uint8Array(await blob.slice(pos, end).arrayBuffer());
      crc = crc32Update(crc, chunk);
      size += chunk.byteLength;
      await maybeYield(state);
    }
    return {
      checksum: crc32Finalize(crc),
      size,
      part: blob
    };
  }

  const payload = new Uint8Array(await blob.arrayBuffer());
  crc = await hashUint8ArrayChunked(crc, payload, state);
  return {
    checksum: crc32Finalize(crc),
    size: payload.byteLength,
    part: blob
  };
}

export const MAX_ZIP_PATH_DEPTH = 4;
export const MAX_ZIP_PATH_LENGTH = 200;
export const MAX_NAMING_TEMPLATE_LENGTH = 160;
export const DEFAULT_NAMING_TEMPLATE = "{name}-restored";

export interface OutputPathTemplateContext {
  originalName: string;
  template: string;
  format: ExportFormat;
  queueIndex: number;
  sequenceStart?: number;
  sequencePad?: number;
  date?: Date;
  presetName?: string;
  width?: number;
  height?: number;
}

function formatLocalDateYmd(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Sanitizes a single POSIX path segment (folder name or filename leaf).
 * Strips control characters, reserved OS characters, leading/trailing whitespace and dots,
 * and rejects `.` / `..` traversal segments by returning an empty string.
 */
export function sanitizePathSegment(segment: string): string {
  const cleaned = segment
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return "";
  }
  return cleaned;
}

function sanitizePresetSlug(presetName?: string): string {
  if (!presetName) return "custom";
  const slug = presetName
    .trim()
    .toLowerCase()
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[.-]+|[.-]+$/g, "");
  return sanitizePathSegment(slug) || "custom";
}

function sanitizeSourceBaseName(originalName: string): string {
  const stripped = originalName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "");
  return sanitizePathSegment(stripped) || "image";
}

function fitPathToMaxLength(folders: string[], leaf: string, maxLength: number): string {
  const dotIdx = leaf.lastIndexOf(".");
  const hasExt = dotIdx > 0;
  let stem = hasExt ? leaf.slice(0, dotIdx) : leaf;
  const ext = hasExt ? leaf.slice(dotIdx) : "";

  const currentFolders = [...folders];
  const joinPath = (dirs: string[], leafStem: string): string => {
    const cleanStem = sanitizePathSegment(leafStem) || "image";
    const fullLeaf = `${cleanStem}${ext}`;
    return dirs.length > 0 ? `${dirs.join("/")}/${fullLeaf}` : fullLeaf;
  };

  let candidate = joinPath(currentFolders, stem);
  if (candidate.length <= maxLength) {
    return candidate;
  }

  // First try trimming the leaf stem while preserving at least 8 chars (or full stem if shorter)
  const dirPrefixLen = currentFolders.length > 0 ? currentFolders.join("/").length + 1 : 0;
  const minStemLen = Math.min(stem.length, 8);
  const availForStem = maxLength - dirPrefixLen - ext.length;
  if (availForStem >= minStemLen) {
    stem = sanitizePathSegment(stem.slice(0, availForStem)) || "image";
    candidate = joinPath(currentFolders, stem);
    if (candidate.length <= maxLength) {
      return candidate;
    }
  }

  // Trim folder segments from the right if directories consume too much budget
  const reservedLeafLen = Math.max(1, minStemLen) + ext.length;
  while (currentFolders.length > 0) {
    const foldersLen = currentFolders.join("/").length + 1;
    if (foldersLen + reservedLeafLen <= maxLength) break;
    const excess = foldersLen + reservedLeafLen - maxLength;
    const lastIdx = currentFolders.length - 1;
    const last = currentFolders[lastIdx];
    if (last.length > excess + 1) {
      const trimmed = sanitizePathSegment(last.slice(0, last.length - excess));
      if (trimmed) {
        currentFolders[lastIdx] = trimmed;
      } else {
        currentFolders.pop();
      }
    } else {
      currentFolders.pop();
    }
  }

  const finalDirLen = currentFolders.length > 0 ? currentFolders.join("/").length + 1 : 0;
  const maxStemLen = Math.max(1, maxLength - finalDirLen - ext.length);
  if (stem.length > maxStemLen) {
    stem = sanitizePathSegment(stem.slice(0, maxStemLen)) || "image".slice(0, maxStemLen);
  }
  candidate = joinPath(currentFolders, stem);
  if (candidate.length <= maxLength) {
    return candidate;
  }
  return candidate.slice(0, maxLength);
}

/**
 * Sanitizes an arbitrary relative path into a safe POSIX ZIP entry path:
 * - normalizes backslashes to `/`
 * - strips leading `/` and drops empty, `.`, and `..` segments
 * - sanitizes every folder and leaf segment independently
 * - caps nesting depth at MAX_ZIP_PATH_DEPTH (4 subfolder levels)
 * - falls back to `fallbackLeaf` if the leaf segment is empty
 * - caps total path length at MAX_ZIP_PATH_LENGTH (200 characters)
 */
export function sanitizeZipEntryPath(rawPath: string, fallbackLeaf = "image"): string {
  const normalized = rawPath.replace(/\\/g, "/");
  const rawParts = normalized.split("/");
  const rawLeaf = rawParts.length > 0 ? rawParts[rawParts.length - 1] : "";
  const rawFolders = rawParts.slice(0, -1);

  const folders: string[] = [];
  for (const part of rawFolders) {
    const clean = sanitizePathSegment(part);
    if (clean) {
      folders.push(clean);
      if (folders.length >= MAX_ZIP_PATH_DEPTH) {
        break;
      }
    }
  }

  const cleanLeaf = sanitizePathSegment(rawLeaf) || sanitizePathSegment(fallbackLeaf) || "image";
  return fitPathToMaxLength(folders, cleanLeaf, MAX_ZIP_PATH_LENGTH);
}

/**
 * Extracts only the sanitized leaf filename from a relative POSIX or Windows path.
 * Used for single-file browser downloads so folder prefixes never leak into the filename.
 */
export function extractLeafFilename(path: string, fallback = "image"): string {
  const normalized = path.replace(/\\/g, "/");
  const lastSlash = normalized.lastIndexOf("/");
  const rawLeaf = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
  return sanitizePathSegment(rawLeaf) || sanitizePathSegment(fallback) || "image";
}

/**
 * Resolves a dynamic naming template (with optional `/` ZIP subfolder segments)
 * into a sanitized relative POSIX path with the appropriate format extension.
 */
export function buildTemplatedOutputPath(ctx: OutputPathTemplateContext): string {
  const ext = extensionForFormat(ctx.format);
  const safeName = sanitizeSourceBaseName(ctx.originalName);
  const safePreset = sanitizePresetSlug(ctx.presetName);
  const seqStart = Number.isFinite(ctx.sequenceStart)
    ? Math.max(0, Math.floor(ctx.sequenceStart as number))
    : 1;
  const seqPad = Number.isFinite(ctx.sequencePad)
    ? Math.max(1, Math.min(6, Math.round(ctx.sequencePad as number)))
    : 3;
  const seqValue = String(seqStart + Math.max(0, Math.floor(ctx.queueIndex))).padStart(seqPad, "0");
  const dateStr = formatLocalDateYmd(ctx.date ?? new Date());
  const wStr = String(Math.max(0, Math.round(ctx.width ?? 0)));
  const hStr = String(Math.max(0, Math.round(ctx.height ?? 0)));

  const rawTemplate = (ctx.template ?? "").slice(0, MAX_NAMING_TEMPLATE_LENGTH);
  const replaced = rawTemplate.replace(/\{(name|seq|date|preset|format|w|h)\}/g, (_match, token: string) => {
    switch (token) {
      case "name":
        return safeName;
      case "seq":
        return seqValue;
      case "date":
        return dateStr;
      case "preset":
        return safePreset;
      case "format":
        return ext;
      case "w":
        return wStr;
      case "h":
        return hStr;
      default:
        return "";
    }
  });

  const normalized = replaced.replace(/\\/g, "/");
  const rawParts = normalized.split("/");
  const rawLeaf = rawParts.length > 0 ? rawParts[rawParts.length - 1] : "";
  const rawFolders = rawParts.slice(0, -1);

  const folders: string[] = [];
  for (const part of rawFolders) {
    const clean = sanitizePathSegment(part);
    if (clean) {
      folders.push(clean);
      if (folders.length >= MAX_ZIP_PATH_DEPTH) {
        break;
      }
    }
  }

  let leaf = sanitizePathSegment(rawLeaf) || "image";
  const extSuffix = `.${ext}`;
  if (!leaf.toLowerCase().endsWith(extSuffix.toLowerCase())) {
    leaf = `${leaf}${extSuffix}`;
  }

  return fitPathToMaxLength(folders, leaf, MAX_ZIP_PATH_LENGTH);
}

/**
 * Produces a deterministic output filename given the original filename, optional suffix, and export format.
 */
export function buildDeterministicOutputName(
  originalName: string,
  suffix: string,
  format: ExportFormat
): string {
  const cleanedBase = originalName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .trim();
  const base = cleanedBase || "image";
  const cleanedSuffix = suffix.replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_");
  const ext = extensionForFormat(format);
  return `${base}${cleanedSuffix}.${ext}`;
}

/**
 * Ensures all filenames (or relative POSIX paths) in a list are unique in a deterministic order.
 * Duplicate paths are matched case-insensitively across the full relative path, and `-2`, `-3`, etc.
 * are inserted before the file extension inside the leaf filename.
 */
export function deduplicateFilenames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map(raw => {
    const key = raw.toLowerCase();
    const count = seen.get(key) ?? 0;
    if (count === 0) {
      seen.set(key, 1);
      return raw;
    }
    const lastSlash = raw.lastIndexOf("/");
    const dir = lastSlash >= 0 ? raw.slice(0, lastSlash + 1) : "";
    const leaf = lastSlash >= 0 ? raw.slice(lastSlash + 1) : raw;
    const dotIdx = leaf.lastIndexOf(".");
    const stem = dotIdx > 0 ? leaf.slice(0, dotIdx) : leaf;
    const ext = dotIdx > 0 ? leaf.slice(dotIdx) : "";
    let nextNum = count + 1;
    const buildCandidate = (num: number): string => {
      const suffix = `-${num}`;
      const maxStemLen = MAX_ZIP_PATH_LENGTH - dir.length - suffix.length - ext.length;
      const trimmedStem =
        maxStemLen > 0 && stem.length > maxStemLen
          ? sanitizePathSegment(stem.slice(0, maxStemLen)) || "image"
          : stem;
      return `${dir}${trimmedStem}${suffix}${ext}`;
    };
    let candidate = buildCandidate(nextNum);
    while (seen.has(candidate.toLowerCase())) {
      nextNum += 1;
      candidate = buildCandidate(nextNum);
    }
    seen.set(key, nextNum);
    seen.set(candidate.toLowerCase(), 1);
    return candidate;
  });
}

function toDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((date.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

export interface ZipEntryInput {
  name: string;
  blob: Blob;
}

/**
 * Packages multiple Blobs into a valid, uncompressed (STORE) ZIP archive locally in the browser.
 * STORE (method 0) is ideal for already-compressed image formats (WebP, JPEG, PNG).
 */
export async function createZipBlob(entries: ZipEntryInput[], timestamp = new Date()): Promise<Blob> {
  const encoder = new TextEncoder();
  const { dosTime, dosDate } = toDosTimeDate(timestamp);
  const uniqueNames = deduplicateFilenames(entries.map(e => sanitizeZipEntryPath(e.name)));

  const localParts: BlobPart[] = [];
  const centralParts: Uint8Array[] = [];
  const yieldState: YieldState = { lastYieldAt: nowMs() };
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encoder.encode(uniqueNames[i]);
    const { checksum, size, part } = await hashBlobEntry(entries[i].blob, yieldState);

    // Local file header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed to extract (2.0)
    lv.setUint16(6, 0x0800, true); // General purpose bit flag (UTF-8)
    lv.setUint16(8, 0, true); // Compression method: 0 = STORE
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, size, true); // Compressed size
    lv.setUint32(22, size, true); // Uncompressed size
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true); // Extra field length
    localHeader.set(nameBytes, 30);

    // Central directory file header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed to extract
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Compression method: STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // Extra field length
    cv.setUint16(32, 0, true); // Comment length
    cv.setUint16(34, 0, true); // Disk number start
    cv.setUint16(36, 0, true); // Internal file attributes
    cv.setUint32(38, 0, true); // External file attributes
    cv.setUint32(42, offset, true); // Relative offset of local header
    centralHeader.set(nameBytes, 46);

    localParts.push(localHeader, part);
    centralParts.push(centralHeader);
    offset += localHeader.byteLength + size;
    await maybeYield(yieldState);
  }

  let centralSize = 0;
  for (const part of centralParts) {
    centralSize += part.byteLength;
  }

  // End of Central Directory record (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // EOCD signature
  ev.setUint16(4, 0, true); // Number of this disk
  ev.setUint16(6, 0, true); // Disk where central directory starts
  ev.setUint16(8, entries.length, true); // Entries on this disk
  ev.setUint16(10, entries.length, true); // Total entries
  ev.setUint32(12, centralSize, true); // Size of central directory
  ev.setUint32(16, offset, true); // Offset of start of central directory
  ev.setUint16(20, 0, true); // ZIP file comment length

  return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIR_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const MAX_EOCD_TAIL_BYTES = 22 + 65535;

export const MAX_ZIP_ENTRIES = 1024;
export const MAX_ZIP_TOTAL_EXTRACTED_BYTES = 512 * 1024 * 1024; // 512 MiB

export interface ReadZipOptions {
  maxEntries?: number;
  maxTotalExtractedBytes?: number;
}

interface ParsedEocd {
  eocdOffset: number;
  totalEntries: number;
  cdSize: number;
  cdOffset: number;
}

function parseEocd(view: DataView, baseOffset: number, totalLen: number): ParsedEocd {
  if (totalLen < 22 || view.byteLength < 22) {
    throw new Error("Invalid archive: file is too small to be a valid ZIP archive.");
  }

  // Locate End of Central Directory (EOCD) scanning backwards (max comment length 65535)
  const minLocalPos = Math.max(0, view.byteLength - MAX_EOCD_TAIL_BYTES);
  let eocdOffset = -1;
  let eocdLocalPos = -1;
  for (let pos = view.byteLength - 22; pos >= minLocalPos; pos--) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(pos + 20, true);
      if (baseOffset + pos + 22 + commentLen === totalLen) {
        eocdOffset = baseOffset + pos;
        eocdLocalPos = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new Error("Invalid archive: missing ZIP end-of-central-directory record.");
  }

  const diskNum = view.getUint16(eocdLocalPos + 4, true);
  const cdStartDisk = view.getUint16(eocdLocalPos + 6, true);
  if (diskNum !== 0 || cdStartDisk !== 0) {
    throw new Error("Unsupported archive: multi-disk ZIP archives are not supported.");
  }

  const totalEntries = view.getUint16(eocdLocalPos + 10, true);
  const cdSize = view.getUint32(eocdLocalPos + 12, true);
  const cdOffset = view.getUint32(eocdLocalPos + 16, true);

  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Corrupted archive: central directory extends past end of file.");
  }

  return { eocdOffset, totalEntries, cdSize, cdOffset };
}

interface ParsedCentralDirEntry {
  name: string;
  expectedCrc: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  nextPtr: number;
}

interface ResolvedZipEntry {
  name: string;
  expectedCrc: number;
  localHeaderOffset: number;
  payloadStart: number;
  payloadEnd: number;
}

function parseCentralDirEntry(
  cdView: DataView,
  cdBytes: Uint8Array,
  cdSize: number,
  ptr: number,
  decoder: TextDecoder
): ParsedCentralDirEntry {
  if (ptr + 46 > cdSize) {
    throw new Error("Corrupted archive: truncated central directory header.");
  }
  if (cdView.getUint32(ptr, true) !== CENTRAL_DIR_SIGNATURE) {
    throw new Error("Corrupted archive: invalid central directory signature.");
  }

  const compressionMethod = cdView.getUint16(ptr + 10, true);
  if (compressionMethod !== 0) {
    throw new Error(
      `Unsupported archive compression method (${compressionMethod}); only uncompressed STORE archives are supported.`
    );
  }

  const expectedCrc = cdView.getUint32(ptr + 16, true);
  const compressedSize = cdView.getUint32(ptr + 20, true);
  const uncompressedSize = cdView.getUint32(ptr + 24, true);
  if (compressedSize !== uncompressedSize) {
    throw new Error("Corrupted archive: STORE entry size mismatch.");
  }

  const nameLen = cdView.getUint16(ptr + 28, true);
  const extraLen = cdView.getUint16(ptr + 30, true);
  const commentLen = cdView.getUint16(ptr + 32, true);
  const localHeaderOffset = cdView.getUint32(ptr + 42, true);

  if (ptr + 46 + nameLen + extraLen + commentLen > cdSize) {
    throw new Error("Corrupted archive: central directory entry exceeds directory bounds.");
  }

  const name = decoder.decode(cdBytes.subarray(ptr + 46, ptr + 46 + nameLen));
  return {
    name,
    expectedCrc,
    uncompressedSize,
    localHeaderOffset,
    nextPtr: ptr + 46 + nameLen + extraLen + commentLen
  };
}

function parseCentralDirectory(
  cdView: DataView,
  cdBytes: Uint8Array,
  cdSize: number,
  totalEntries: number,
  cdOffset: number,
  maxTotalExtractedBytes: number,
  decoder: TextDecoder
): ParsedCentralDirEntry[] {
  const parsed: ParsedCentralDirEntry[] = [];
  const seenNames = new Set<string>();
  let totalExtractedBytes = 0;
  let ptr = 0;

  for (let i = 0; i < totalEntries; i++) {
    const entry = parseCentralDirEntry(cdView, cdBytes, cdSize, ptr, decoder);
    const { name, uncompressedSize, localHeaderOffset } = entry;

    if (seenNames.has(name)) {
      throw new Error(`Corrupted archive: duplicate entry name "${name}".`);
    }
    seenNames.add(name);

    totalExtractedBytes += uncompressedSize;
    if (totalExtractedBytes > cdOffset) {
      throw new Error("Corrupted archive: total extracted size exceeds archive data bounds.");
    }
    if (totalExtractedBytes > maxTotalExtractedBytes) {
      throw new Error(
        `Archive exceeds maximum total extracted size limit (${maxTotalExtractedBytes} bytes).`
      );
    }

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`Corrupted archive: local header for "${name}" is out of bounds.`);
    }

    parsed.push(entry);
    ptr = entry.nextPtr;
  }

  return parsed;
}

function assertNoOverlappingRanges(entries: readonly ResolvedZipEntry[]): void {
  if (entries.length < 2) return;
  const sorted = [...entries].sort(
    (a, b) => a.localHeaderOffset - b.localHeaderOffset || a.payloadEnd - b.payloadEnd
  );
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    if (curr.localHeaderOffset < prev.payloadEnd) {
      throw new Error(
        `Corrupted archive: overlapping local entry byte ranges for "${prev.name}" and "${curr.name}".`
      );
    }
  }
}

/**
 * Reads an uncompressed (STORE, method 0) ZIP archive from a Blob using slice-based reads
 * and streaming CRC-32 verification to avoid loading the full archive into RAM or blocking
 * the main thread. Returns a Map from entry filename to its sliced Blob payload.
 */
export async function readZipBlobEntries(
  blob: Blob,
  options?: ReadZipOptions
): Promise<Map<string, Blob>> {
  const maxEntries = options?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxTotalExtractedBytes = options?.maxTotalExtractedBytes ?? MAX_ZIP_TOTAL_EXTRACTED_BYTES;
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const yieldState = createYieldState();
  const entries = new Map<string, Blob>();

  if (typeof blob.slice === "function" && typeof blob.size === "number") {
    const len = blob.size;
    if (len < 22) {
      throw new Error("Invalid archive: file is too small to be a valid ZIP archive.");
    }

    const tailStart = Math.max(0, len - MAX_EOCD_TAIL_BYTES);
    const tailBuf = await blob.slice(tailStart, len).arrayBuffer();
    const { totalEntries, cdSize, cdOffset } = parseEocd(new DataView(tailBuf), tailStart, len);

    if (totalEntries > maxEntries) {
      throw new Error(
        `Archive exceeds maximum entry count limit (${totalEntries} > ${maxEntries}).`
      );
    }

    const cdBuf = await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
    const cdView = new DataView(cdBuf);
    const cdBytes = new Uint8Array(cdBuf);
    const cdEntries = parseCentralDirectory(
      cdView,
      cdBytes,
      cdBuf.byteLength,
      totalEntries,
      cdOffset,
      maxTotalExtractedBytes,
      decoder
    );

    const resolvedEntries: ResolvedZipEntry[] = [];
    for (const entry of cdEntries) {
      const { name, expectedCrc, uncompressedSize, localHeaderOffset } = entry;
      const lhBuf = await blob.slice(localHeaderOffset, localHeaderOffset + 30).arrayBuffer();
      const lhView = new DataView(lhBuf);
      if (lhBuf.byteLength < 30 || lhView.getUint32(0, true) !== LOCAL_HEADER_SIGNATURE) {
        throw new Error(`Corrupted archive: invalid local header signature for "${name}".`);
      }

      const localNameLen = lhView.getUint16(26, true);
      const localExtraLen = lhView.getUint16(28, true);
      const payloadStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const payloadEnd = payloadStart + uncompressedSize;

      if (payloadEnd > cdOffset) {
        throw new Error(`Corrupted archive: payload for "${name}" extends past central directory.`);
      }

      resolvedEntries.push({ name, expectedCrc, localHeaderOffset, payloadStart, payloadEnd });
      await maybeYield(yieldState);
    }

    assertNoOverlappingRanges(resolvedEntries);

    for (const entry of resolvedEntries) {
      const entryBlob = blob.slice(entry.payloadStart, entry.payloadEnd);
      const { checksum } = await hashBlobEntry(entryBlob, yieldState);
      if (checksum !== entry.expectedCrc) {
        throw new Error(`Corrupted archive: CRC-32 checksum mismatch for "${entry.name}".`);
      }

      entries.set(entry.name, entryBlob);
      await maybeYield(yieldState);
    }

    return entries;
  }

  // Fallback for mock Blob objects without slice()
  const buf = await blob.arrayBuffer();
  const len = buf.byteLength;
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const { totalEntries, cdSize, cdOffset } = parseEocd(view, 0, len);

  if (totalEntries > maxEntries) {
    throw new Error(
      `Archive exceeds maximum entry count limit (${totalEntries} > ${maxEntries}).`
    );
  }

  const cdView = new DataView(buf, cdOffset, cdSize);
  const cdBytes = new Uint8Array(buf, cdOffset, cdSize);
  const cdEntries = parseCentralDirectory(
    cdView,
    cdBytes,
    cdSize,
    totalEntries,
    cdOffset,
    maxTotalExtractedBytes,
    decoder
  );

  const resolvedEntries: ResolvedZipEntry[] = [];
  for (const entry of cdEntries) {
    const { name, expectedCrc, uncompressedSize, localHeaderOffset } = entry;
    if (view.getUint32(localHeaderOffset, true) !== LOCAL_HEADER_SIGNATURE) {
      throw new Error(`Corrupted archive: invalid local header signature for "${name}".`);
    }

    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const payloadStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const payloadEnd = payloadStart + uncompressedSize;

    if (payloadEnd > cdOffset) {
      throw new Error(`Corrupted archive: payload for "${name}" extends past central directory.`);
    }

    resolvedEntries.push({ name, expectedCrc, localHeaderOffset, payloadStart, payloadEnd });
    await maybeYield(yieldState);
  }

  assertNoOverlappingRanges(resolvedEntries);

  for (const entry of resolvedEntries) {
    const payloadView = bytes.subarray(entry.payloadStart, entry.payloadEnd);
    const actualCrc = crc32Finalize(
      await hashUint8ArrayChunked(CRC32_INITIAL, payloadView, yieldState)
    );
    if (actualCrc !== entry.expectedCrc) {
      throw new Error(`Corrupted archive: CRC-32 checksum mismatch for "${entry.name}".`);
    }

    entries.set(entry.name, new Blob([payloadView]));
    await maybeYield(yieldState);
  }

  return entries;
}

/**
 * Reads an uncompressed (STORE, method 0) ZIP archive from a Blob and verifies CRC-32 checksums.
 * Returns a Map from entry filename to its raw Uint8Array payload.
 */
export async function readZipBlob(
  blob: Blob,
  options?: ReadZipOptions
): Promise<Map<string, Uint8Array>> {
  const blobEntries = await readZipBlobEntries(blob, options);
  const entries = new Map<string, Uint8Array>();
  const yieldState = createYieldState();
  for (const [name, entryBlob] of blobEntries) {
    entries.set(name, new Uint8Array(await entryBlob.arrayBuffer()));
    await maybeYield(yieldState);
  }
  return entries;
}

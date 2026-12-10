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
const CRC_CHUNK_SIZE = 512 * 1024;
const YIELD_BUDGET_MS = 8;

type YieldScheduler = {
  yield?: () => Promise<void>;
};

interface YieldState {
  lastYieldAt: number;
}

function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

async function yieldToMainThread(): Promise<void> {
  const scheduler = (globalThis as typeof globalThis & { scheduler?: YieldScheduler }).scheduler;
  if (typeof scheduler?.yield === "function") {
    await scheduler.yield();
    return;
  }
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

async function maybeYield(state: YieldState): Promise<void> {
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
 * Ensures all filenames in a list are unique in a deterministic order.
 * Duplicate names receive `-2`, `-3`, etc. before the file extension.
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
    const dotIdx = raw.lastIndexOf(".");
    const stem = dotIdx > 0 ? raw.slice(0, dotIdx) : raw;
    const ext = dotIdx > 0 ? raw.slice(dotIdx) : "";
    let nextNum = count + 1;
    let candidate = `${stem}-${nextNum}${ext}`;
    while (seen.has(candidate.toLowerCase())) {
      nextNum += 1;
      candidate = `${stem}-${nextNum}${ext}`;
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
  const uniqueNames = deduplicateFilenames(entries.map(e => e.name));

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

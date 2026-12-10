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

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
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
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encoder.encode(uniqueNames[i]);
    const payload = new Uint8Array(await entries[i].blob.arrayBuffer());
    const checksum = crc32(payload);
    const size = payload.byteLength;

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

    localParts.push(localHeader, payload);
    centralParts.push(centralHeader);
    offset += localHeader.byteLength + size;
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

/**
 * Reads an uncompressed (STORE, method 0) ZIP archive from a Blob and verifies CRC-32 checksums.
 * Returns a Map from entry filename to its raw Uint8Array payload.
 */
export async function readZipBlob(blob: Blob): Promise<Map<string, Uint8Array>> {
  const buf = await blob.arrayBuffer();
  const len = buf.byteLength;
  if (len < 22) {
    throw new Error("Invalid archive: file is too small to be a valid ZIP archive.");
  }

  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const decoder = new TextDecoder("utf-8", { fatal: false });

  // Locate End of Central Directory (EOCD) scanning backwards (max comment length 65535)
  const minEocdOffset = Math.max(0, len - 22 - 65535);
  let eocdOffset = -1;
  for (let pos = len - 22; pos >= minEocdOffset; pos--) {
    if (view.getUint32(pos, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(pos + 20, true);
      if (pos + 22 + commentLen === len) {
        eocdOffset = pos;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    throw new Error("Invalid archive: missing ZIP end-of-central-directory record.");
  }

  const diskNum = view.getUint16(eocdOffset + 4, true);
  const cdStartDisk = view.getUint16(eocdOffset + 6, true);
  if (diskNum !== 0 || cdStartDisk !== 0) {
    throw new Error("Unsupported archive: multi-disk ZIP archives are not supported.");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("Corrupted archive: central directory extends past end of file.");
  }

  const entries = new Map<string, Uint8Array>();
  let ptr = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (ptr + 46 > cdOffset + cdSize) {
      throw new Error("Corrupted archive: truncated central directory header.");
    }
    if (view.getUint32(ptr, true) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error("Corrupted archive: invalid central directory signature.");
    }

    const compressionMethod = view.getUint16(ptr + 10, true);
    if (compressionMethod !== 0) {
      throw new Error(
        `Unsupported archive compression method (${compressionMethod}); only uncompressed STORE archives are supported.`
      );
    }

    const expectedCrc = view.getUint32(ptr + 16, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const uncompressedSize = view.getUint32(ptr + 24, true);
    if (compressedSize !== uncompressedSize) {
      throw new Error("Corrupted archive: STORE entry size mismatch.");
    }

    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);

    if (ptr + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
      throw new Error("Corrupted archive: central directory entry exceeds directory bounds.");
    }

    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));

    if (localHeaderOffset + 30 > cdOffset) {
      throw new Error(`Corrupted archive: local header for "${name}" is out of bounds.`);
    }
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

    const payload = bytes.slice(payloadStart, payloadEnd);
    const actualCrc = crc32(payload);
    if (actualCrc !== expectedCrc) {
      throw new Error(`Corrupted archive: CRC-32 checksum mismatch for "${name}".`);
    }

    entries.set(name, payload);
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  return entries;
}

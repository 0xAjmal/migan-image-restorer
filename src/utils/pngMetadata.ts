const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_CHUNK_TYPE = new Uint8Array([0x74, 0x45, 0x58, 0x74]); // "tEXt"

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

/**
 * Pure TypeScript IEEE 802.3 CRC-32 checksum used by PNG chunks.
 */
export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function isValidPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

/**
 * Sanitizes a PNG tEXt keyword to printable Latin-1 (1..79 bytes, no NUL, no leading/trailing spaces).
 */
export function sanitizePngTextKeyword(keyword: string): string {
  let out = "";
  for (let i = 0; i < keyword.length; i++) {
    const code = keyword.charCodeAt(i);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa1 && code <= 0xff)) {
      out += keyword[i];
    }
  }
  return out.trim().replace(/\s{2,}/g, " ").slice(0, 79);
}

/**
 * Sanitizes a PNG tEXt value to Latin-1 (0x01..0xFF), stripping NUL bytes and replacing
 * non-Latin-1 code points with "?".
 */
export function sanitizePngTextValue(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0) continue;
    if (code <= 0xff) {
      out += ch;
    } else if (code === 0x2013 || code === 0x2014) {
      out += "-";
    } else if (code === 0x2018 || code === 0x2019) {
      out += "'";
    } else if (code === 0x201c || code === 0x201d) {
      out += '"';
    } else {
      out += "?";
    }
  }
  return out;
}

function encodeLatin1(str: string): Uint8Array {
  const bytes = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    bytes[i] = str.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function buildTextChunk(keyword: string, text: string): Uint8Array | null {
  const cleanKey = sanitizePngTextKeyword(keyword);
  if (!cleanKey) return null;
  const cleanVal = sanitizePngTextValue(text);
  const keyBytes = encodeLatin1(cleanKey);
  const valBytes = encodeLatin1(cleanVal);
  const dataLen = keyBytes.length + 1 + valBytes.length;

  const chunk = new Uint8Array(12 + dataLen);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, dataLen, false);
  chunk.set(TEXT_CHUNK_TYPE, 4);
  chunk.set(keyBytes, 8);
  chunk[8 + keyBytes.length] = 0x00;
  chunk.set(valBytes, 8 + keyBytes.length + 1);

  const checksum = crc32(chunk, 4, 8 + dataLen);
  view.setUint32(8 + dataLen, checksum, false);
  return chunk;
}

/**
 * Inserts standard PNG `tEXt` chunks immediately before the `IEND` chunk.
 * Falls back to returning the original bytes unchanged if the input is not a valid PNG.
 */
export function embedPngTextChunks(
  pngBytes: Uint8Array,
  chunks: Record<string, string>
): Uint8Array {
  if (!isValidPngSignature(pngBytes)) {
    return pngBytes;
  }

  const encodedChunks: Uint8Array[] = [];
  for (const [keyword, value] of Object.entries(chunks)) {
    const built = buildTextChunk(keyword, value);
    if (built) encodedChunks.push(built);
  }
  if (encodedChunks.length === 0) {
    return pngBytes;
  }

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = PNG_SIGNATURE.length;
  let iendOffset = -1;

  while (offset + 12 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    if (length > 0x7fffffff || offset + 12 + length > pngBytes.length) {
      return pngBytes;
    }
    const type =
      String.fromCharCode(pngBytes[offset + 4]) +
      String.fromCharCode(pngBytes[offset + 5]) +
      String.fromCharCode(pngBytes[offset + 6]) +
      String.fromCharCode(pngBytes[offset + 7]);

    if (type === "IEND") {
      iendOffset = offset;
      break;
    }
    offset += 12 + length;
  }

  if (iendOffset < 0) {
    return pngBytes;
  }

  let extraBytes = 0;
  for (const c of encodedChunks) {
    extraBytes += c.length;
  }

  const output = new Uint8Array(pngBytes.length + extraBytes);
  output.set(pngBytes.subarray(0, iendOffset), 0);
  let cursor = iendOffset;
  for (const c of encodedChunks) {
    output.set(c, cursor);
    cursor += c.length;
  }
  output.set(pngBytes.subarray(iendOffset), cursor);
  return output;
}

/**
 * Reads all `tEXt` chunks from a PNG buffer into a keyword -> value map.
 */
export function readPngTextChunks(pngBytes: Uint8Array): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isValidPngSignature(pngBytes)) return result;

  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    if (length > 0x7fffffff || offset + 12 + length > pngBytes.length) break;

    const type =
      String.fromCharCode(pngBytes[offset + 4]) +
      String.fromCharCode(pngBytes[offset + 5]) +
      String.fromCharCode(pngBytes[offset + 6]) +
      String.fromCharCode(pngBytes[offset + 7]);

    if (type === "tEXt") {
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      let nulIdx = -1;
      for (let i = dataStart; i < dataEnd; i++) {
        if (pngBytes[i] === 0x00) {
          nulIdx = i;
          break;
        }
      }
      if (nulIdx > dataStart) {
        let key = "";
        for (let i = dataStart; i < nulIdx; i++) {
          key += String.fromCharCode(pngBytes[i]);
        }
        let val = "";
        for (let i = nulIdx + 1; i < dataEnd; i++) {
          val += String.fromCharCode(pngBytes[i]);
        }
        result[key] = val;
      }
    }

    if (type === "IEND") break;
    offset += 12 + length;
  }

  return result;
}

export interface GenerationPngMetadata {
  prompt: string;
  steps: number;
  seed: number;
  width: number;
  height: number;
  model: string;
}

/**
 * Formats generation parameters using Automatic1111-compatible PNG info syntax.
 */
export function formatAutomatic1111Parameters(meta: GenerationPngMetadata): string {
  const cleanPrompt = meta.prompt.trim().replace(/\r\n?/g, "\n");
  const details = [
    `Steps: ${meta.steps}`,
    `Seed: ${meta.seed}`,
    `Size: ${meta.width}x${meta.height}`,
    `Model: ${meta.model}`
  ].join(", ");
  return `${cleanPrompt}\n${details}`;
}

/**
 * Embeds Automatic1111-compatible `parameters` metadata into a PNG Blob.
 * Falls back to the original Blob if reading or embedding fails.
 */
export async function embedPngParametersBlob(
  blob: Blob,
  meta: GenerationPngMetadata
): Promise<Blob> {
  try {
    const raw = new Uint8Array(await blob.arrayBuffer());
    const withMeta = embedPngTextChunks(raw, {
      parameters: formatAutomatic1111Parameters(meta)
    });
    if (withMeta === raw) return blob;
    return new Blob([withMeta.buffer as ArrayBuffer], { type: "image/png" });
  } catch {
    return blob;
  }
}

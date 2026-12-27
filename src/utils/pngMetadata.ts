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

export function isValidPngSignature(bytes: Uint8Array): boolean {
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

export interface ParsedAutomatic1111Parameters {
  prompt?: string;
  negativePrompt?: string;
  steps?: number;
  seed?: number;
  width?: number;
  height?: number;
  model?: string;
  extras?: Record<string, string>;
}

const KNOWN_A1111_DETAIL_KEY_RE =
  /(?:^|,\s*)(?:Steps|Sampler|CFG scale|Seed|Size|Model|Model hash|Schedule type|Denoising strength|Clip skip)\s*:/i;

function splitParameterPairs(detailsLine: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < detailsLine.length; i++) {
    const ch = detailsLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.length > 0) {
    parts.push(current);
  }
  return parts;
}

function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

/**
 * Parses Automatic1111-compatible `parameters` PNG tEXt metadata produced by
 * `formatAutomatic1111Parameters` or standard Automatic1111 WebUI exports.
 * Returns `null` if the text does not contain recognizable generation parameters.
 */
export function parseAutomatic1111Parameters(
  raw: string
): ParsedAutomatic1111Parameters | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return null;

  const lines = normalized.split("\n");
  let detailsLineIdx = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = lines[i].trim();
    if (!candidate) continue;
    if (KNOWN_A1111_DETAIL_KEY_RE.test(candidate)) {
      detailsLineIdx = i;
    }
    break;
  }

  if (detailsLineIdx === -1) {
    return null;
  }

  const detailsLine = lines[detailsLineIdx].trim();
  const promptSectionLines = lines.slice(0, detailsLineIdx);

  let prompt: string | undefined;
  let negativePrompt: string | undefined;

  if (promptSectionLines.length > 0) {
    const negIdx = promptSectionLines.findIndex(line => /^Negative prompt:/i.test(line.trimStart()));
    if (negIdx === -1) {
      const joined = promptSectionLines.join("\n").trim();
      if (joined) prompt = joined;
    } else {
      const posJoined = promptSectionLines.slice(0, negIdx).join("\n").trim();
      if (posJoined) prompt = posJoined;

      const firstNeg = promptSectionLines[negIdx].replace(/^\s*Negative prompt:\s*/i, "");
      const negJoined = [firstNeg, ...promptSectionLines.slice(negIdx + 1)].join("\n").trim();
      if (negJoined) negativePrompt = negJoined;
    }
  }

  const parsed: ParsedAutomatic1111Parameters = {};
  if (prompt !== undefined) parsed.prompt = prompt;
  if (negativePrompt !== undefined) parsed.negativePrompt = negativePrompt;

  const extras: Record<string, string> = {};
  let hasDetailField = false;

  for (const rawPair of splitParameterPairs(detailsLine)) {
    const colonIdx = rawPair.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = rawPair.slice(0, colonIdx).trim();
    const value = stripSurroundingQuotes(rawPair.slice(colonIdx + 1));
    if (!key || !value) continue;

    const lowerKey = key.toLowerCase();
    if (lowerKey === "steps") {
      if (/^\d+$/.test(value)) {
        const steps = Number.parseInt(value, 10);
        if (steps > 0) {
          parsed.steps = steps;
          hasDetailField = true;
        }
      }
    } else if (lowerKey === "seed") {
      if (/^-?\d+$/.test(value)) {
        const seed = Number.parseInt(value, 10);
        if (Number.isSafeInteger(seed) && seed >= 0) {
          parsed.seed = seed;
          hasDetailField = true;
        }
      }
    } else if (lowerKey === "size") {
      const sizeMatch = value.match(/^(\d+)\s*[x×]\s*(\d+)$/i);
      if (sizeMatch) {
        const width = Number.parseInt(sizeMatch[1], 10);
        const height = Number.parseInt(sizeMatch[2], 10);
        if (width > 0 && height > 0) {
          parsed.width = width;
          parsed.height = height;
          hasDetailField = true;
        }
      }
    } else if (lowerKey === "model") {
      parsed.model = value;
      hasDetailField = true;
    } else {
      extras[key] = value;
      hasDetailField = true;
    }
  }

  if (Object.keys(extras).length > 0) {
    parsed.extras = extras;
  }

  if (
    !hasDetailField &&
    parsed.prompt === undefined &&
    parsed.negativePrompt === undefined
  ) {
    return null;
  }

  return parsed;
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

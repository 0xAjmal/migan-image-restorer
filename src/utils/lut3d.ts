import { applyPixelAdjustments, type AdjustmentValues } from "./imageOps";

export type Lut3DSize = 17 | 33 | 65;

export const SUPPORTED_LUT_3D_SIZES: readonly Lut3DSize[] = [17, 33, 65];
export const MAX_CUBE_LUT_FILE_BYTES = 16 * 1024 * 1024;
export const MAX_LUT_3D_ROWS = 65 * 65 * 65;

/**
 * Compact 3D LUT reference stored inside AdjustmentValues / localStorage / BatchRecipe.
 * Raw Float32Array LUT payloads are NEVER stored here — they live in IndexedDB + memory cache.
 */
export interface LutReference {
  id: string;
  name: string;
  contentHash: string;
  intensity: number; // 0..100
}

export interface Lut3DTable {
  size: Lut3DSize;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  data: Float32Array;
}

export interface ParsedLut3D extends Lut3DTable {
  name: string;
  title?: string;
  contentHash: string;
}

export interface EmbeddedLutPayload {
  id: string;
  name: string;
  size: Lut3DSize;
  domainMin: [number, number, number];
  domainMax: [number, number, number];
  contentHash: string;
  dataBase64: string;
}

export function isSupportedLut3DSize(value: unknown): value is Lut3DSize {
  return value === 17 || value === 33 || value === 65;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/**
 * Fast, synchronous, deterministic 16-char hex digest of a 3D LUT payload and domain.
 */
export function computeLutContentHash(
  size: Lut3DSize,
  domainMin: readonly [number, number, number],
  domainMax: readonly [number, number, number],
  data: Float32Array
): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;

  const mixInt = (v: number, idx: number) => {
    h1 ^= v & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h1 ^= (v >>> 8) & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h1 ^= (v >>> 16) & 0xff;
    h1 = Math.imul(h1, 0x01000193);
    h1 ^= (v >>> 24) & 0xff;
    h1 = Math.imul(h1, 0x01000193);

    h2 ^= v + ((idx & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b);
  };

  mixInt(size, 0);
  const f32Tmp = new Float32Array(6);
  f32Tmp[0] = domainMin[0] === 0 ? 0 : domainMin[0];
  f32Tmp[1] = domainMin[1] === 0 ? 0 : domainMin[1];
  f32Tmp[2] = domainMin[2] === 0 ? 0 : domainMin[2];
  f32Tmp[3] = domainMax[0] === 0 ? 0 : domainMax[0];
  f32Tmp[4] = domainMax[1] === 0 ? 0 : domainMax[1];
  f32Tmp[5] = domainMax[2] === 0 ? 0 : domainMax[2];
  const u32Meta = new Uint32Array(f32Tmp.buffer);
  for (let i = 0; i < u32Meta.length; i++) {
    mixInt(u32Meta[i], i + 1);
  }

  const u32Data = new Uint32Array(data.buffer, data.byteOffset, data.length);
  for (let i = 0; i < u32Data.length; i++) {
    // Normalize -0.0 (0x80000000) to +0.0 (0x00000000) for cross-engine determinism
    const bits = u32Data[i] === 0x80000000 ? 0 : u32Data[i];
    mixInt(bits, i + 7);
  }

  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

function parseTripleNumbers(parts: string[], label: string, lineNum: number): [number, number, number] {
  if (parts.length !== 3) {
    throw new Error(`Invalid ${label} on line ${lineNum}: expected 3 numeric values.`);
  }
  const a = Number(parts[0]);
  const b = Number(parts[1]);
  const c = Number(parts[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) {
    throw new Error(`Invalid ${label} on line ${lineNum}: non-numeric value.`);
  }
  return [a, b, c];
}

function stripTitleQuotes(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function deriveLutName(title: string | undefined, fallbackName?: string): string {
  const cleanTitle = title?.trim();
  if (cleanTitle) return cleanTitle.slice(0, 80);
  const cleanFallback = fallbackName
    ?.trim()
    .replace(/\.cube$/i, "")
    .trim();
  if (cleanFallback) return cleanFallback.slice(0, 80);
  return "Imported 3D LUT";
}

const POW10 = [
  1,
  1e1,
  1e2,
  1e3,
  1e4,
  1e5,
  1e6,
  1e7,
  1e8,
  1e9,
  1e10,
  1e11,
  1e12,
  1e13,
  1e14,
  1e15
];

function isInlineWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 11 || code === 12 || code === 0xa0 || code === 0xfeff;
}

function isWhitespaceAt(text: string, idx: number): boolean {
  const code = text.charCodeAt(idx);
  if (code <= 32) {
    return code === 32 || (code >= 9 && code <= 13);
  }
  if (code < 128) return false;
  if (code === 0xa0 || code === 0xfeff) return true;
  return text[idx].trim().length === 0;
}

function isNumericRowStart(code: number): boolean {
  return (code >= 48 && code <= 57) || code === 46 || code === 43 || code === 45;
}

/**
 * Fallback RGB row parser for scientific notation, >15-digit floats, Unicode whitespace, or malformed rows.
 */
function parseNumericRowSlow(
  text: string,
  lineStart: number,
  lineEnd: number,
  lineNum: number
): [number, number, number] {
  let raw = text.slice(lineStart, lineEnd);
  const hashIdx = raw.indexOf("#");
  if (hashIdx >= 0) {
    raw = raw.slice(0, hashIdx);
  }
  const trimmed = raw.trim();
  const tokens = trimmed.split(/\s+/);
  if (tokens.length !== 3) {
    throw new Error(`Malformed .cube RGB row on line ${lineNum}: expected 3 values, found ${tokens.length}.`);
  }
  const r = Number(tokens[0]);
  const g = Number(tokens[1]);
  const b = Number(tokens[2]);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    throw new Error(`Malformed .cube RGB row on line ${lineNum}: non-numeric value.`);
  }
  return [r, g, b];
}

/**
 * Parses an Adobe/Resolve .cube 3D LUT file into a typed Float32Array payload.
 * Supports LUT_3D_SIZE 17, 33, and 65, TITLE, DOMAIN_MIN, DOMAIN_MAX, comments, and CRLF/LF/CR endings.
 */
export function parseCubeLut(text: string, fallbackName?: string): ParsedLut3D {
  if (typeof text !== "string") {
    throw new Error("The .cube file is empty.");
  }
  if (text.length > MAX_CUBE_LUT_FILE_BYTES) {
    throw new Error(
      `The .cube file is too large (${(text.length / (1024 * 1024)).toFixed(1)} MB). Maximum supported size is ${MAX_CUBE_LUT_FILE_BYTES / (1024 * 1024)} MB.`
    );
  }

  const len = text.length;
  let hasNonWhitespace = false;
  for (let i = 0; i < len; i++) {
    if (!isWhitespaceAt(text, i)) {
      hasNonWhitespace = true;
      break;
    }
  }
  if (!hasNonWhitespace) {
    throw new Error("The .cube file is empty.");
  }

  let title: string | undefined;
  let size: Lut3DSize | null = null;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];

  let data: Float32Array | null = null;
  const pendingRows: number[] = [];
  let rowCount = 0;

  let pos = 0;
  let lineNum = 0;

  while (pos < len) {
    lineNum += 1;

    // Skip leading horizontal whitespace
    let ch = text.charCodeAt(pos);
    while (ch === 32 || ch === 9 || (ch > 9 && isInlineWhitespaceCode(ch))) {
      pos++;
      if (pos >= len) break;
      ch = text.charCodeAt(pos);
    }
    if (pos >= len) break;

    // Empty line
    if (ch === 10) {
      pos++;
      continue;
    }
    if (ch === 13) {
      pos++;
      if (pos < len && text.charCodeAt(pos) === 10) pos++;
      continue;
    }

    // Comment line
    if (ch === 35) {
      pos++;
      while (pos < len) {
        const c = text.charCodeAt(pos);
        if (c === 10 || c === 13) break;
        pos++;
      }
      if (pos < len) {
        if (text.charCodeAt(pos) === 13) {
          pos++;
          if (pos < len && text.charCodeAt(pos) === 10) pos++;
        } else {
          pos++;
        }
      }
      continue;
    }

    const rowStart = pos;

    if (isNumericRowStart(ch)) {
      // Single-pass inline decimal scanner for 3 RGB values (exact IEEE 754 for <= 15 digits, no exponent)
      let r = 0;
      let g = 0;
      let b = 0;
      let fastOk = true;

      for (let k = 0; k < 3; k++) {
        if (pos >= len) {
          fastOk = false;
          break;
        }
        ch = text.charCodeAt(pos);
        let neg = false;
        if (ch === 45) {
          neg = true;
          pos++;
          ch = pos < len ? text.charCodeAt(pos) : 10;
        } else if (ch === 43) {
          pos++;
          ch = pos < len ? text.charCodeAt(pos) : 10;
        }

        let mant = 0;
        let digits = 0;
        let frac = 0;

        while (ch >= 48 && ch <= 57) {
          mant = mant * 10 + (ch - 48);
          digits++;
          pos++;
          ch = pos < len ? text.charCodeAt(pos) : 10;
        }

        if (ch === 46) {
          pos++;
          ch = pos < len ? text.charCodeAt(pos) : 10;
          while (ch >= 48 && ch <= 57) {
            mant = mant * 10 + (ch - 48);
            digits++;
            frac++;
            pos++;
            ch = pos < len ? text.charCodeAt(pos) : 10;
          }
        }

        if (digits === 0 || digits > 15) {
          fastOk = false;
          break;
        }

        // Token must end on space, tab, newline, '#', or EOF
        if (ch !== 32 && ch !== 9 && ch !== 10 && ch !== 13 && ch !== 35) {
          fastOk = false;
          break;
        }

        const val = frac === 0 ? mant : mant / POW10[frac];
        const signed = neg ? -val : val;
        if (k === 0) r = signed;
        else if (k === 1) g = signed;
        else b = signed;

        // Skip spaces/tabs after token
        while (ch === 32 || ch === 9) {
          pos++;
          ch = pos < len ? text.charCodeAt(pos) : 10;
        }

        if (k < 2 && (ch === 10 || ch === 13 || ch === 35)) {
          fastOk = false;
          break;
        }
      }

      if (fastOk) {
        if (pos >= len) {
          // EOF after 3rd token
        } else if (ch === 10) {
          pos++;
        } else if (ch === 13) {
          pos++;
          if (pos < len && text.charCodeAt(pos) === 10) pos++;
        } else if (ch === 35) {
          // Inline '#' comment: skip to end of line
          pos++;
          while (pos < len) {
            const c = text.charCodeAt(pos);
            if (c === 10 || c === 13) break;
            pos++;
          }
          if (pos < len) {
            if (text.charCodeAt(pos) === 13) {
              pos++;
              if (pos < len && text.charCodeAt(pos) === 10) pos++;
            } else {
              pos++;
            }
          }
        } else {
          fastOk = false;
        }
      }

      if (!fastOk) {
        // Advance to end of line and run slow fallback (handles scientific notation, long floats, errors)
        while (pos < len) {
          const c = text.charCodeAt(pos);
          if (c === 10 || c === 13) break;
          pos++;
        }
        const lineEnd = pos;
        if (pos < len) {
          if (text.charCodeAt(pos) === 13) {
            pos++;
            if (pos < len && text.charCodeAt(pos) === 10) pos++;
          } else {
            pos++;
          }
        }
        [r, g, b] = parseNumericRowSlow(text, rowStart, lineEnd, lineNum);
      }

      if (data && size !== null) {
        const expectedRows = size * size * size;
        if (rowCount >= expectedRows) {
          throw new Error(
            `Row count mismatch: expected ${expectedRows} RGB entries for ${size}×${size}×${size} LUT, found more.`
          );
        }
        const offset = rowCount * 3;
        data[offset] = r;
        data[offset + 1] = g;
        data[offset + 2] = b;
        rowCount += 1;
      } else {
        if (rowCount >= MAX_LUT_3D_ROWS) {
          throw new Error(
            `Row limit exceeded: .cube file has more than ${MAX_LUT_3D_ROWS} RGB rows before LUT_3D_SIZE was declared.`
          );
        }
        pendingRows.push(r, g, b);
        rowCount += 1;
      }
      continue;
    }

    // Directive or non-numeric line: scan to end of line and slice only this line
    while (pos < len) {
      const c = text.charCodeAt(pos);
      if (c === 10 || c === 13) break;
      pos++;
    }
    const lineEnd = pos;
    if (pos < len) {
      if (text.charCodeAt(pos) === 13) {
        pos++;
        if (pos < len && text.charCodeAt(pos) === 10) pos++;
      } else {
        pos++;
      }
    }

    let line = text.slice(rowStart, lineEnd).trim();
    if (!line || line.startsWith("#")) continue;

    // Handle TITLE before stripping inline '#' so titles containing '#' are preserved when quoted
    if (/^TITLE(?:\s|$)/i.test(line)) {
      const rest = line.slice(5).trim();
      title = stripTitleQuotes(rest);
      continue;
    }

    const hashIdx = line.indexOf("#");
    if (hashIdx >= 0) {
      line = line.slice(0, hashIdx).trim();
      if (!line) continue;
    }

    const tokens = line.split(/\s+/);
    const keyword = tokens[0].toUpperCase();

    if (keyword === "LUT_1D_SIZE") {
      throw new Error(
        "Unsupported 1D LUT (LUT_1D_SIZE). Only 3D .cube LUTs with size 17, 33, or 65 are supported."
      );
    }

    if (keyword === "LUT_3D_SIZE") {
      if (tokens.length !== 2) {
        throw new Error(`Invalid LUT_3D_SIZE directive on line ${lineNum}.`);
      }
      const parsedSize = Number(tokens[1]);
      if (!Number.isInteger(parsedSize) || !isSupportedLut3DSize(parsedSize)) {
        throw new Error(
          `Unsupported LUT_3D_SIZE "${tokens[1]}" on line ${lineNum}. Supported sizes are 17, 33, and 65.`
        );
      }
      if (size !== null && size !== parsedSize) {
        throw new Error(`Duplicate conflicting LUT_3D_SIZE directive on line ${lineNum}.`);
      }
      size = parsedSize;
      if (!data) {
        data = new Float32Array(size * size * size * 3);
        if (pendingRows.length > 0) {
          if (pendingRows.length > data.length) {
            throw new Error(
              `Row count mismatch: expected ${size * size * size} RGB entries for ${size}×${size}×${size} LUT, found more.`
            );
          }
          data.set(pendingRows);
          rowCount = pendingRows.length / 3;
          pendingRows.length = 0;
        }
      }
      continue;
    }

    if (keyword === "DOMAIN_MIN") {
      domainMin = parseTripleNumbers(tokens.slice(1), "DOMAIN_MIN", lineNum);
      continue;
    }

    if (keyword === "DOMAIN_MAX") {
      domainMax = parseTripleNumbers(tokens.slice(1), "DOMAIN_MAX", lineNum);
      continue;
    }

    if (keyword === "LUT_3D_INPUT_RANGE") {
      // Optional Resolve/IRIDAS range hint; ignore safely if valid
      continue;
    }

    if (/^[A-Z_]/i.test(tokens[0])) {
      throw new Error(`Unsupported .cube directive "${tokens[0]}" on line ${lineNum}.`);
    }

    if (tokens.length !== 3) {
      throw new Error(`Malformed .cube RGB row on line ${lineNum}: expected 3 values, found ${tokens.length}.`);
    }

    const r = Number(tokens[0]);
    const g = Number(tokens[1]);
    const b = Number(tokens[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
      throw new Error(`Malformed .cube RGB row on line ${lineNum}: non-numeric value.`);
    }

    if (data && size !== null) {
      const expectedRows = size * size * size;
      if (rowCount >= expectedRows) {
        throw new Error(
          `Row count mismatch: expected ${expectedRows} RGB entries for ${size}×${size}×${size} LUT, found more.`
        );
      }
      const offset = rowCount * 3;
      data[offset] = r;
      data[offset + 1] = g;
      data[offset + 2] = b;
      rowCount += 1;
    } else {
      if (rowCount >= MAX_LUT_3D_ROWS) {
        throw new Error(
          `Row limit exceeded: .cube file has more than ${MAX_LUT_3D_ROWS} RGB rows before LUT_3D_SIZE was declared.`
        );
      }
      pendingRows.push(r, g, b);
      rowCount += 1;
    }
  }

  if (size === null || !data) {
    throw new Error("Missing LUT_3D_SIZE header in .cube file.");
  }

  for (let c = 0; c < 3; c++) {
    if (domainMax[c] <= domainMin[c]) {
      throw new Error("Invalid DOMAIN_MIN / DOMAIN_MAX: DOMAIN_MAX must be greater than DOMAIN_MIN.");
    }
  }

  const expectedRows = size * size * size;
  if (rowCount !== expectedRows) {
    throw new Error(
      `Row count mismatch: expected ${expectedRows} RGB entries for ${size}×${size}×${size} LUT, found ${rowCount}.`
    );
  }

  const contentHash = computeLutContentHash(size, domainMin, domainMax, data);
  const name = deriveLutName(title, fallbackName);

  return {
    name,
    title,
    size,
    domainMin,
    domainMax,
    data,
    contentHash
  };
}

/**
 * Zero-allocation tetrahedral 3D LUT interpolation (Kasson/Sakamoto 6-tetrahedra decomposition).
 * Input r, g, b are normalized [0, 1]; output is written into `out` [r, g, b] in [0, 1].
 * Standard .cube indexing: R changes fastest, then G, then B.
 */
export function sampleLut3DTetrahedral(
  lut: Lut3DTable,
  r: number,
  g: number,
  b: number,
  out: [number, number, number] = [0, 0, 0]
): [number, number, number] {
  const s = lut.size;
  const s2 = s * s;
  const maxIdx = s - 1;
  const data = lut.data;

  const dMinR = lut.domainMin[0];
  const dMinG = lut.domainMin[1];
  const dMinB = lut.domainMin[2];
  const rn = clamp01((r - dMinR) / (lut.domainMax[0] - dMinR));
  const gn = clamp01((g - dMinG) / (lut.domainMax[1] - dMinG));
  const bn = clamp01((b - dMinB) / (lut.domainMax[2] - dMinB));

  const rs = rn * maxIdx;
  const gs = gn * maxIdx;
  const bs = bn * maxIdx;

  const r0 = Math.floor(rs);
  const g0 = Math.floor(gs);
  const b0 = Math.floor(bs);
  const r1 = r0 < maxIdx ? r0 + 1 : maxIdx;
  const g1 = g0 < maxIdx ? g0 + 1 : maxIdx;
  const b1 = b0 < maxIdx ? b0 + 1 : maxIdx;

  const fr = rs - r0;
  const fg = gs - g0;
  const fb = bs - b0;

  const i000 = (b0 * s2 + g0 * s + r0) * 3;
  const i111 = (b1 * s2 + g1 * s + r1) * 3;

  const c000r = data[i000];
  const c000g = data[i000 + 1];
  const c000b = data[i000 + 2];

  const c111r = data[i111];
  const c111g = data[i111 + 1];
  const c111b = data[i111 + 2];

  if (fr >= fg) {
    if (fg >= fb) {
      // Tetrahedron 1: fr >= fg >= fb
      const i100 = (b0 * s2 + g0 * s + r1) * 3;
      const i110 = (b0 * s2 + g1 * s + r1) * 3;
      out[0] = clamp01(c000r + fr * (data[i100] - c000r) + fg * (data[i110] - data[i100]) + fb * (c111r - data[i110]));
      out[1] = clamp01(c000g + fr * (data[i100 + 1] - c000g) + fg * (data[i110 + 1] - data[i100 + 1]) + fb * (c111g - data[i110 + 1]));
      out[2] = clamp01(c000b + fr * (data[i100 + 2] - c000b) + fg * (data[i110 + 2] - data[i100 + 2]) + fb * (c111b - data[i110 + 2]));
    } else if (fr >= fb) {
      // Tetrahedron 2: fr >= fb > fg
      const i100 = (b0 * s2 + g0 * s + r1) * 3;
      const i101 = (b1 * s2 + g0 * s + r1) * 3;
      out[0] = clamp01(c000r + fr * (data[i100] - c000r) + fb * (data[i101] - data[i100]) + fg * (c111r - data[i101]));
      out[1] = clamp01(c000g + fr * (data[i100 + 1] - c000g) + fb * (data[i101 + 1] - data[i100 + 1]) + fg * (c111g - data[i101 + 1]));
      out[2] = clamp01(c000b + fr * (data[i100 + 2] - c000b) + fb * (data[i101 + 2] - data[i100 + 2]) + fg * (c111b - data[i101 + 2]));
    } else {
      // Tetrahedron 3: fb > fr >= fg
      const i001 = (b1 * s2 + g0 * s + r0) * 3;
      const i101 = (b1 * s2 + g0 * s + r1) * 3;
      out[0] = clamp01(c000r + fb * (data[i001] - c000r) + fr * (data[i101] - data[i001]) + fg * (c111r - data[i101]));
      out[1] = clamp01(c000g + fb * (data[i001 + 1] - c000g) + fr * (data[i101 + 1] - data[i001 + 1]) + fg * (c111g - data[i101 + 1]));
      out[2] = clamp01(c000b + fb * (data[i001 + 2] - c000b) + fr * (data[i101 + 2] - data[i001 + 2]) + fg * (c111b - data[i101 + 2]));
    }
  } else {
    if (fb >= fg) {
      // Tetrahedron 4: fb >= fg > fr
      const i001 = (b1 * s2 + g0 * s + r0) * 3;
      const i011 = (b1 * s2 + g1 * s + r0) * 3;
      out[0] = clamp01(c000r + fb * (data[i001] - c000r) + fg * (data[i011] - data[i001]) + fr * (c111r - data[i011]));
      out[1] = clamp01(c000g + fb * (data[i001 + 1] - c000g) + fg * (data[i011 + 1] - data[i001 + 1]) + fr * (c111g - data[i011 + 1]));
      out[2] = clamp01(c000b + fb * (data[i001 + 2] - c000b) + fg * (data[i011 + 2] - data[i001 + 2]) + fr * (c111b - data[i011 + 2]));
    } else if (fb >= fr) {
      // Tetrahedron 5: fg > fb >= fr
      const i010 = (b0 * s2 + g1 * s + r0) * 3;
      const i011 = (b1 * s2 + g1 * s + r0) * 3;
      out[0] = clamp01(c000r + fg * (data[i010] - c000r) + fb * (data[i011] - data[i010]) + fr * (c111r - data[i011]));
      out[1] = clamp01(c000g + fg * (data[i010 + 1] - c000g) + fb * (data[i011 + 1] - data[i010 + 1]) + fr * (c111g - data[i011 + 1]));
      out[2] = clamp01(c000b + fg * (data[i010 + 2] - c000b) + fb * (data[i011 + 2] - data[i010 + 2]) + fr * (c111b - data[i011 + 2]));
    } else {
      // Tetrahedron 6: fg > fr > fb
      const i010 = (b0 * s2 + g1 * s + r0) * 3;
      const i110 = (b0 * s2 + g1 * s + r1) * 3;
      out[0] = clamp01(c000r + fg * (data[i010] - c000r) + fr * (data[i110] - data[i010]) + fb * (c111r - data[i110]));
      out[1] = clamp01(c000g + fg * (data[i010 + 1] - c000g) + fr * (data[i110 + 1] - data[i010 + 1]) + fb * (c111g - data[i110 + 1]));
      out[2] = clamp01(c000b + fg * (data[i010 + 2] - c000b) + fr * (data[i110 + 2] - data[i010 + 2]) + fb * (c111b - data[i110 + 2]));
    }
  }

  return out;
}

/**
 * Formats a 3D LUT table as standards-compliant .cube text.
 */
export function serializeCubeLut(
  lut: Lut3DTable,
  title = "Kroma Studio Grade"
): string {
  const safeTitle = title.replace(/[\r\n"]/g, " ").trim() || "Kroma Studio Grade";
  const lines: string[] = [
    "# Exported by Kroma Studio",
    `TITLE "${safeTitle}"`,
    `LUT_3D_SIZE ${lut.size}`,
    `DOMAIN_MIN ${lut.domainMin[0].toFixed(6)} ${lut.domainMin[1].toFixed(6)} ${lut.domainMin[2].toFixed(6)}`,
    `DOMAIN_MAX ${lut.domainMax[0].toFixed(6)} ${lut.domainMax[1].toFixed(6)} ${lut.domainMax[2].toFixed(6)}`,
    ""
  ];

  const data = lut.data;
  const total = lut.size * lut.size * lut.size;
  for (let i = 0; i < total; i++) {
    const o = i * 3;
    lines.push(`${data[o].toFixed(6)} ${data[o + 1].toFixed(6)} ${data[o + 2].toFixed(6)}`);
  }

  return `${lines.join("\n")}\n`;
}

/**
 * Bakes the active Color & Tone adjustment pipeline onto an identity RGB lattice (default 33×33×33),
 * excluding spatial effects (blur, pixelate, vignette), and serializes as standard .cube text.
 */
export function exportAdjustmentsToCubeLut(
  adj: AdjustmentValues,
  options?: { title?: string; size?: Lut3DSize }
): string {
  const size: Lut3DSize = options?.size ?? 33;
  const total = size * size * size;
  const maxIdx = size - 1;
  const latticeRgba = new Uint8ClampedArray(total * 4);

  let p = 0;
  for (let b = 0; b < size; b++) {
    const bv = Math.round((b / maxIdx) * 255);
    for (let g = 0; g < size; g++) {
      const gv = Math.round((g / maxIdx) * 255);
      for (let r = 0; r < size; r++) {
        latticeRgba[p] = Math.round((r / maxIdx) * 255);
        latticeRgba[p + 1] = gv;
        latticeRgba[p + 2] = bv;
        latticeRgba[p + 3] = 255;
        p += 4;
      }
    }
  }

  // Strip spatial effects so the baked 3D LUT is purely color/tonal
  const colorOnlyAdj: AdjustmentValues = {
    ...adj,
    clarity: 0,
    dehaze: 0,
    blur: 0,
    pixelate: 1,
    vignette: 0
  };

  const gradedRgba = applyPixelAdjustments(latticeRgba, size * size, size, colorOnlyAdj);
  const data = new Float32Array(total * 3);
  for (let i = 0; i < total; i++) {
    const src = i * 4;
    const dst = i * 3;
    data[dst] = gradedRgba[src] / 255;
    data[dst + 1] = gradedRgba[src + 1] / 255;
    data[dst + 2] = gradedRgba[src + 2] / 255;
  }

  return serializeCubeLut(
    {
      size,
      domainMin: [0, 0, 0],
      domainMax: [1, 1, 1],
      data
    },
    options?.title ?? "Kroma Studio Grade"
  );
}

/**
 * Encodes a Float32Array to base64 in chunks (safe for 65^3 LUTs without call-stack overflow).
 */
export function encodeLutDataBase64(data: Float32Array): string {
  const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof btoa !== "function") {
    return Buffer.from(bytes).toString("base64");
  }
  const chunkSize = 0x2000;
  const parts: string[] = new Array(Math.ceil(bytes.length / chunkSize));
  for (let i = 0, p = 0; i < bytes.length; i += chunkSize, p++) {
    const end = Math.min(bytes.length, i + chunkSize);
    parts[p] = String.fromCharCode.apply(null, bytes.subarray(i, end) as unknown as number[]);
  }
  return btoa(parts.join(""));
}

/**
 * Decodes a base64-encoded Float32Array and validates expected float length.
 */
export function decodeLutDataBase64(base64: string, expectedFloatLength: number): Float32Array {
  if (typeof base64 !== "string") {
    throw new Error("Invalid embedded LUT payload: expected base64 string.");
  }
  if (!Number.isInteger(expectedFloatLength) || expectedFloatLength <= 0) {
    throw new Error("Invalid embedded LUT payload: expected positive integer float length.");
  }

  const expectedByteLength = expectedFloatLength * 4;
  const expectedBase64Length = Math.ceil(expectedByteLength / 3) * 4;

  // Guard raw string length before scanning/stripping whitespace or invoking atob()/Buffer.from()
  if (base64.length < expectedBase64Length || base64.length > expectedBase64Length * 2) {
    throw new Error(
      `Invalid embedded LUT payload size: expected ${expectedBase64Length} base64 characters for ${expectedByteLength} bytes, got ${base64.length}.`
    );
  }

  const normalized = /\s/.test(base64) ? base64.replace(/\s+/g, "") : base64;
  if (normalized.length !== expectedBase64Length) {
    throw new Error(
      `Invalid embedded LUT payload size: expected ${expectedBase64Length} base64 characters for ${expectedByteLength} bytes, got ${normalized.length}.`
    );
  }

  let bytes: Uint8Array;
  if (typeof atob === "function") {
    const binary = atob(normalized);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
  } else {
    const buf = Buffer.from(normalized, "base64");
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  if (bytes.byteLength !== expectedByteLength) {
    throw new Error(
      `Invalid embedded LUT payload size: expected ${expectedByteLength} bytes, got ${bytes.byteLength}.`
    );
  }

  const aligned = new ArrayBuffer(expectedByteLength);
  new Uint8Array(aligned).set(bytes);
  return new Float32Array(aligned);
}

import { NITRO_SEQ_LEN } from "./nitroConfig";

export interface NitroLutVocab {
  format: string;
  bosIndex: number;
  padIndex: number;
  tokenToIndex: Record<string, number>;
  wordToIndex: Record<string, number>;
  tokenizerRepo?: string;
  bosTokenId?: number;
  eosTokenId?: number;
}

export interface NitroLutData {
  k: number;
  d: number;
  r: number;
  mean: Float32Array; // length D
  vk: Float32Array; // length R * D (row-major)
  scales: Float32Array; // length K
  z: Int8Array; // length K * R (row-major)
}

export interface EncodedPromptResult {
  embeddings: Float32Array; // [1, seqLen, D]
  matchedTokens: number;
  matchedWholeWords: number;
  unmatchedWords: string[];
  tokenCount: number;
}

/**
 * Pure-JS IEEE-754 binary16 (float16) to float32 decoder.
 */
export function float16ToFloat32(h: number): number {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) {
    return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  }
  if (e === 31) {
    return f ? NaN : (s ? -Infinity : Infinity);
  }
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

/**
 * Parses the NEL1 binary SVD-256 INT8 lookup table format:
 *   - 4 bytes ASCII magic: "NEL1"
 *   - 12 bytes uint32 LE: K, D, R
 *   - mean_f16: D * 2 bytes
 *   - Vk_f16: R * D * 2 bytes
 *   - scales_f16: K * 2 bytes
 *   - Z_i8: K * R bytes
 */
export function parseNel1Lut(buffer: ArrayBuffer): NitroLutData {
  if (buffer.byteLength < 16) {
    throw new Error(`Invalid NEL1 LUT: buffer too short (${buffer.byteLength} bytes)`);
  }
  const view = new DataView(buffer);
  const magic =
    String.fromCharCode(view.getUint8(0)) +
    String.fromCharCode(view.getUint8(1)) +
    String.fromCharCode(view.getUint8(2)) +
    String.fromCharCode(view.getUint8(3));
  if (magic !== "NEL1") {
    throw new Error(`Invalid NEL1 LUT magic: expected "NEL1", got "${magic}"`);
  }

  const k = view.getUint32(4, true);
  const d = view.getUint32(8, true);
  const r = view.getUint32(12, true);
  if (k === 0 || d === 0 || r === 0) {
    throw new Error(`Invalid NEL1 dimensions: K=${k}, D=${d}, R=${r}`);
  }

  const expectedBytes = 16 + d * 2 + r * d * 2 + k * 2 + k * r;
  if (buffer.byteLength !== expectedBytes) {
    throw new Error(
      `Invalid NEL1 LUT size: expected ${expectedBytes} bytes (K=${k}, D=${d}, R=${r}), got ${buffer.byteLength}`
    );
  }

  let offset = 16;
  const mean = new Float32Array(d);
  for (let i = 0; i < d; i++) {
    const val = float16ToFloat32(view.getUint16(offset, true));
    if (!Number.isFinite(val)) {
      throw new Error(`Invalid NEL1 LUT: non-finite float16 value in mean at index ${i}`);
    }
    mean[i] = val;
    offset += 2;
  }

  const vkLen = r * d;
  const vk = new Float32Array(vkLen);
  for (let i = 0; i < vkLen; i++) {
    const val = float16ToFloat32(view.getUint16(offset, true));
    if (!Number.isFinite(val)) {
      throw new Error(`Invalid NEL1 LUT: non-finite float16 value in vk at index ${i}`);
    }
    vk[i] = val;
    offset += 2;
  }

  const scales = new Float32Array(k);
  for (let i = 0; i < k; i++) {
    const val = float16ToFloat32(view.getUint16(offset, true));
    if (!Number.isFinite(val)) {
      throw new Error(`Invalid NEL1 LUT: non-finite float16 value in scales at index ${i}`);
    }
    scales[i] = val;
    offset += 2;
  }

  const z = new Int8Array(buffer, offset, k * r);
  return { k, d, r, mean, vk, scales, z };
}

/**
 * Extracts only the `model.vocab` string->tokenId mapping from a Hugging Face tokenizer.json.
 */
export function extractTokenizerVocab(tokenizerJson: unknown): Record<string, number> {
  if (!tokenizerJson || typeof tokenizerJson !== "object") {
    throw new Error("Invalid tokenizer.json payload");
  }
  const model = (tokenizerJson as { model?: { vocab?: Record<string, number> } }).model;
  if (!model || !model.vocab || typeof model.vocab !== "object") {
    throw new Error("tokenizer.json is missing model.vocab");
  }
  return model.vocab;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function greedySubwordTokenIds(
  piece: string,
  tokenizerVocab: Record<string, number>
): number[] {
  const ids: number[] = [];
  let pos = 0;
  while (pos < piece.length) {
    let matchedLen = 0;
    let matchedId: number | undefined;
    const maxLen = Math.min(piece.length - pos, 24);
    for (let len = maxLen; len >= 1; len--) {
      const end = pos + len;
      // Avoid slicing in the middle of a UTF-16 surrogate pair
      if (
        end < piece.length &&
        isHighSurrogate(piece.charCodeAt(end - 1)) &&
        isLowSurrogate(piece.charCodeAt(end))
      ) {
        continue;
      }
      const sub = piece.slice(pos, end);
      const id = tokenizerVocab[sub];
      if (id !== undefined) {
        matchedLen = len;
        matchedId = id;
        break;
      }
    }
    if (matchedId !== undefined && matchedLen > 0) {
      ids.push(matchedId);
      pos += matchedLen;
    } else {
      const cp = piece.codePointAt(pos) ?? 0;
      pos += cp > 0xffff ? 2 : 1;
    }
  }
  return ids;
}

/**
 * Reconstructs one embedding row `rowIdx` from the compressed SVD-256 INT8 LUT:
 *   row[d] = mean[d] + scale[rowIdx] * sum_r(z[rowIdx, r] * vk[r, d])
 */
export function reconstructLutRow(
  lut: NitroLutData,
  rowIdx: number,
  target: Float32Array,
  targetOffset = 0
): void {
  const { d, r, mean, vk, scales, z } = lut;
  if (rowIdx < 0 || rowIdx >= lut.k) {
    throw new RangeError(`LUT row index out of range: ${rowIdx} (K=${lut.k})`);
  }
  const scale = scales[rowIdx];
  const zBase = rowIdx * r;

  for (let col = 0; col < d; col++) {
    target[targetOffset + col] = mean[col];
  }

  for (let kIdx = 0; kIdx < r; kIdx++) {
    const q = z[zBase + kIdx];
    if (q === 0) continue;
    const coeff = scale * q;
    const vkBase = kIdx * d;
    for (let col = 0; col < d; col++) {
      target[targetOffset + col] += coeff * vk[vkBase + col];
    }
  }
}

export const NITRO_PROMPT_CHUNK_REGEX =
  /[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)?|[^\s\p{L}\p{N}]+/gu;

export interface PromptTokenEstimate {
  count: number;
  maxTokens: number;
  truncated: boolean;
}

export interface PromptValidationResult {
  unmatchedWords: string[];
  matchedTokens: number;
  matchedWholeWords: number;
  tokenCount: number;
}

/**
 * Estimates prompt token count using the same word/punctuation chunking as LUT encoding.
 */
export function estimatePromptTokens(
  prompt: string,
  maxTokens = NITRO_SEQ_LEN
): PromptTokenEstimate {
  const trimmed = prompt.trim();
  if (!trimmed) {
    return { count: 0, maxTokens, truncated: false };
  }
  const chunks = trimmed.match(NITRO_PROMPT_CHUNK_REGEX) ?? [];
  const count = chunks.length;
  return {
    count,
    maxTokens,
    truncated: count > maxTokens
  };
}

function matchPromptToLutRows(
  prompt: string,
  vocab: NitroLutVocab,
  tokenizerVocab?: Record<string, number>,
  seqLen = NITRO_SEQ_LEN
): {
  rowIndices: number[];
  matchedTokens: number;
  matchedWholeWords: number;
  unmatchedWords: string[];
} {
  const rowIndices: number[] = [vocab.bosIndex];
  const unmatchedWords: string[] = [];
  let matchedWholeWords = 0;
  let matchedTokens = 0;

  // Split into words and punctuation while preserving word boundaries
  const chunks = prompt.trim().match(NITRO_PROMPT_CHUNK_REGEX) ?? [];

  for (let i = 0; i < chunks.length && rowIndices.length < seqLen; i++) {
    const raw = chunks[i];
    const lower = raw.toLowerCase();

    // 1) Whole-word averaged embedding priority (arXiv:2606.03715 rule #1)
    const wholeIdx = vocab.wordToIndex[lower];
    if (wholeIdx !== undefined) {
      rowIndices.push(wholeIdx);
      matchedWholeWords += 1;
      matchedTokens += 1;
      continue;
    }

    const isWord = /[\p{L}\p{N}]/u.test(raw);
    if (!tokenizerVocab) {
      if (isWord) {
        unmatchedWords.push(raw);
      }
      continue;
    }

    // 2) Try Llama-3.2 token ID with leading space ("Ġ") when not first token
    const candidates = isWord && i > 0 ? [`Ġ${lower}`, `Ġ${raw}`, lower, raw] : [lower, raw];
    let matched = false;
    for (const cand of candidates) {
      const tokId = tokenizerVocab[cand];
      if (tokId !== undefined) {
        const lutIdx = vocab.tokenToIndex[String(tokId)];
        if (lutIdx !== undefined) {
          rowIndices.push(lutIdx);
          matchedTokens += 1;
          matched = true;
          break;
        }
      }
    }
    if (matched) continue;

    // 3) Greedy subword fallback via Llama-3.2 vocab
    const subPiece = isWord && i > 0 ? `Ġ${lower}` : lower;
    const subIds = greedySubwordTokenIds(subPiece, tokenizerVocab);
    let subMatched = 0;
    for (const id of subIds) {
      if (rowIndices.length >= seqLen) break;
      const lutIdx = vocab.tokenToIndex[String(id)];
      if (lutIdx !== undefined) {
        rowIndices.push(lutIdx);
        matchedTokens += 1;
        subMatched += 1;
      }
    }
    if (subMatched === 0 && isWord) {
      unmatchedWords.push(raw);
    }
  }

  return { rowIndices, matchedTokens, matchedWholeWords, unmatchedWords };
}

/**
 * Lightweight pre-run prompt validation against cached LUT/tokenizer vocabularies
 * without reconstructing embedding rows.
 */
export function findUnmatchedPromptWords(
  prompt: string,
  vocab: NitroLutVocab,
  tokenizerVocab?: Record<string, number>,
  seqLen = NITRO_SEQ_LEN
): PromptValidationResult {
  const { rowIndices, matchedTokens, matchedWholeWords, unmatchedWords } = matchPromptToLutRows(
    prompt,
    vocab,
    tokenizerVocab,
    seqLen
  );
  return {
    unmatchedWords,
    matchedTokens,
    matchedWholeWords,
    tokenCount: Math.min(rowIndices.length, seqLen)
  };
}

/**
 * Maps a raw text prompt into [1, seqLen, D] embeddings using the NEL1 LUT.
 * Whole-word entries (`wordToIndex`) take priority over subword token IDs (`tokenToIndex`).
 */
export function encodePromptFromLut(
  prompt: string,
  lut: NitroLutData,
  vocab: NitroLutVocab,
  tokenizerVocab?: Record<string, number>,
  seqLen = NITRO_SEQ_LEN
): EncodedPromptResult {
  const { rowIndices, matchedTokens, matchedWholeWords, unmatchedWords } = matchPromptToLutRows(
    prompt,
    vocab,
    tokenizerVocab,
    seqLen
  );

  const d = lut.d;
  const embeddings = new Float32Array(seqLen * d);
  const rowCache = new Map<number, Float32Array>();

  const getRow = (idx: number): Float32Array => {
    let cached = rowCache.get(idx);
    if (!cached) {
      cached = new Float32Array(d);
      reconstructLutRow(lut, idx, cached, 0);
      rowCache.set(idx, cached);
    }
    return cached;
  };

  for (let t = 0; t < seqLen; t++) {
    const idx = t < rowIndices.length ? rowIndices[t] : vocab.padIndex;
    embeddings.set(getRow(idx), t * d);
  }

  return {
    embeddings,
    matchedTokens,
    matchedWholeWords,
    unmatchedWords,
    tokenCount: Math.min(rowIndices.length, seqLen)
  };
}

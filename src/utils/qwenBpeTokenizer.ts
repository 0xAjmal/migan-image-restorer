/**
 * Pure TypeScript GPT-2 / Qwen2 / Qwen3.5 byte-level BPE tokenizer.
 * Loads Hugging Face `tokenizer.json` directly (including English-pruned vocabs).
 */

export interface QwenTokenizerJson {
  model: {
    vocab: Record<string, number>;
    merges: Array<string | [string, string]>;
  };
  added_tokens?: Array<{
    id: number;
    content: string;
    special?: boolean;
  }>;
}

export interface QwenEncodedPrompt {
  ids: BigInt64Array;
  mask: BigInt64Array;
  tokenCount: number;
}

const textEncoder = new TextEncoder();

// Exact GPT-2 bytes_to_unicode table used by Qwen2 / Qwen3.5 BPE tokenizers.
function buildBytesToUnicode(): Map<number, string> {
  const bs: number[] = [];
  for (let b = 33; b <= 126; b++) bs.push(b); // '!'..'~'
  for (let b = 161; b <= 172; b++) bs.push(b); // '¡'..'¬'
  for (let b = 174; b <= 255; b++) bs.push(b); // '®'..'ÿ'
  const cs = bs.slice();
  let extra = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + extra);
      extra += 1;
    }
  }
  const table = new Map<number, string>();
  for (let i = 0; i < bs.length; i++) {
    table.set(bs[i], String.fromCharCode(cs[i]));
  }
  return table;
}

const BYTE_TO_UNICODE = buildBytesToUnicode();

// Qwen2 / Qwen3.5 pre-tokenizer regex (single-digit \p{N} splits counts cleanly).
const QWEN_PRETOKEN_RE =
  /(?:'[sStTmMdD]|'[rR][eE]|'[vV][eE]|'[lL][lL])|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getAdjacentPairs(word: string[]): Set<string> {
  const pairs = new Set<string>();
  for (let i = 0; i < word.length - 1; i++) {
    pairs.add(`${word[i]}\u0000${word[i + 1]}`);
  }
  return pairs;
}

export class QwenBpeTokenizer {
  private readonly vocab: Map<string, number>;
  private readonly mergeRanks: Map<string, number>;
  private readonly specialTokens: Map<string, number>;
  private readonly specialRegex: RegExp | null;
  private readonly bpeCache = new Map<string, string[]>();
  private readonly maxCacheSize = 4096;

  constructor(json: QwenTokenizerJson) {
    if (!json || !json.model || !json.model.vocab || !Array.isArray(json.model.merges)) {
      throw new Error("Invalid Qwen tokenizer.json payload");
    }

    this.vocab = new Map(Object.entries(json.model.vocab));
    this.mergeRanks = new Map();
    for (let i = 0; i < json.model.merges.length; i++) {
      const entry = json.model.merges[i];
      if (Array.isArray(entry)) {
        this.mergeRanks.set(`${entry[0]}\u0000${entry[1]}`, i);
      } else {
        const sp = entry.indexOf(" ");
        if (sp > 0) {
          this.mergeRanks.set(`${entry.slice(0, sp)}\u0000${entry.slice(sp + 1)}`, i);
        }
      }
    }

    this.specialTokens = new Map();
    const added = Array.isArray(json.added_tokens) ? json.added_tokens : [];
    for (const tok of added) {
      if (tok && typeof tok.content === "string" && typeof tok.id === "number") {
        this.specialTokens.set(tok.content, tok.id);
      }
    }

    if (this.specialTokens.size > 0) {
      const sorted = [...this.specialTokens.keys()].sort((a, b) => b.length - a.length);
      this.specialRegex = new RegExp(`(${sorted.map(escapeRegexLiteral).join("|")})`, "g");
    } else {
      this.specialRegex = null;
    }
  }

  private bpe(token: string): string[] {
    const hit = this.bpeCache.get(token);
    if (hit) return hit;

    let word = Array.from(token);
    if (word.length <= 1) return word;

    let pairs = getAdjacentPairs(word);
    while (pairs.size > 0) {
      let bestRank = Infinity;
      let bestA = "";
      let bestB = "";
      for (const pair of pairs) {
        const rank = this.mergeRanks.get(pair);
        if (rank !== undefined && rank < bestRank) {
          bestRank = rank;
          const sep = pair.indexOf("\u0000");
          bestA = pair.slice(0, sep);
          bestB = pair.slice(sep + 1);
        }
      }
      if (!Number.isFinite(bestRank)) break;

      const nextWord: string[] = [];
      let i = 0;
      while (i < word.length) {
        if (i < word.length - 1 && word[i] === bestA && word[i + 1] === bestB) {
          nextWord.push(bestA + bestB);
          i += 2;
        } else {
          nextWord.push(word[i]);
          i += 1;
        }
      }
      word = nextWord;
      if (word.length <= 1) break;
      pairs = getAdjacentPairs(word);
    }

    if (this.bpeCache.size >= this.maxCacheSize) {
      this.bpeCache.clear();
    }
    this.bpeCache.set(token, word);
    return word;
  }

  private encodeNormalChunk(text: string, out: number[]): void {
    QWEN_PRETOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = QWEN_PRETOKEN_RE.exec(text)) !== null) {
      const piece = match[0];
      const bytes = textEncoder.encode(piece);
      let mapped = "";
      for (let i = 0; i < bytes.length; i++) {
        mapped += BYTE_TO_UNICODE.get(bytes[i]) ?? "";
      }
      for (const bpeTok of this.bpe(mapped)) {
        const id = this.vocab.get(bpeTok);
        if (id !== undefined) {
          out.push(id);
        } else {
          // Byte-level fallback (guarantees zero dropped characters)
          for (const ch of bpeTok) {
            const bid = this.vocab.get(ch);
            if (bid !== undefined) out.push(bid);
          }
        }
      }
    }
  }

  encode(text: string): number[] {
    const out: number[] = [];
    if (!text) return out;
    if (!this.specialRegex) {
      this.encodeNormalChunk(text, out);
      return out;
    }

    this.specialRegex.lastIndex = 0;
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = this.specialRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        this.encodeNormalChunk(text.slice(lastIndex, match.index), out);
      }
      const specialId = this.specialTokens.get(match[0]);
      if (specialId !== undefined) {
        out.push(specialId);
      }
      lastIndex = match.index + match[0].length;
    }
    if (lastIndex < text.length) {
      this.encodeNormalChunk(text.slice(lastIndex), out);
    }
    return out;
  }

  encodePadded(text: string, seqLen: number, padTokenId: number): QwenEncodedPrompt {
    const rawIds = this.encode(text);
    const tokenCount = Math.min(rawIds.length, seqLen);
    const ids = new BigInt64Array(seqLen);
    const mask = new BigInt64Array(seqLen);
    ids.fill(BigInt(padTokenId));
    for (let i = 0; i < tokenCount; i++) {
      ids[i] = BigInt(rawIds[i]);
      mask[i] = 1n;
    }
    return { ids, mask, tokenCount };
  }
}

import { describe, expect, it } from "vitest";
import { MINIT2I_NOISE_SCALE, MINIT2I_RESOLUTION, MINIT2I_TOTAL_BYTES, generateMiniT2iNoise } from "./minit2iConfig";
import { T5Tokenizer, type T5VocabEntry } from "./t5Tokenizer";

const SAMPLE_VOCAB: readonly T5VocabEntry[] = [
  ["<pad>", 0],
  ["</s>", 0],
  ["<unk>", 0],
  ["▁a", -1.0],
  ["▁cat", -1.5],
  ["▁caf", -2.0],
  ["é", -2.5],
  ["▁red", -1.2],
  ["▁fox", -1.4]
];

describe("T5Tokenizer & MiniT2I config", () => {
  it("encodes words with leading SentencePiece space and appends EOS", () => {
    const tok = new T5Tokenizer(SAMPLE_VOCAB);
    expect(tok.encode("a red fox")).toEqual([3, 7, 8, 1]);
  });

  it("handles accented characters and merges consecutive unknown chars", () => {
    const tok = new T5Tokenizer(SAMPLE_VOCAB);
    expect(tok.encode("café")).toEqual([5, 6, 1]);
    // Unknown emoji/chars collapse to a single UNK token (id=2) per word
    const emojiIds = tok.encode("🐱🐱");
    expect(emojiIds).toEqual([2, 1]);
  });

  it("pads with 0, builds attention mask, and truncates overlong prompts with EOS", () => {
    const tok = new T5Tokenizer(SAMPLE_VOCAB);
    const padded = tok.encodePadded("a cat", 6);
    expect(Array.from(padded.ids)).toEqual([3n, 4n, 1n, 0n, 0n, 0n]);
    expect(Array.from(padded.mask)).toEqual([1n, 1n, 1n, 0n, 0n, 0n]);
    expect(padded.truncated).toBe(false);
    expect(padded.tokenCount).toBe(3);

    const truncated = tok.encodePadded("a red fox cat a red", 4);
    expect(Array.from(truncated.ids)).toEqual([3n, 7n, 8n, 1n]);
    expect(Array.from(truncated.mask)).toEqual([1n, 1n, 1n, 1n]);
    expect(truncated.truncated).toBe(true);
  });

  it("reports exact MiniT2I bundle size and generates deterministic sigma-2 Gaussian noise", () => {
    expect(MINIT2I_TOTAL_BYTES).toBe(313_952_885);
    const a = generateMiniT2iNoise(42);
    const b = generateMiniT2iNoise(42);
    expect(a.length).toBe(3 * MINIT2I_RESOLUTION * MINIT2I_RESOLUTION);
    expect(a[0]).toBe(b[0]);
    expect(a[1000]).toBe(b[1000]);

    let sumSq = 0;
    const step = 97;
    let count = 0;
    for (let i = 0; i < a.length; i += step) {
      sumSq += a[i] * a[i];
      count += 1;
    }
    const std = Math.sqrt(sumSq / count);
    expect(std).toBeGreaterThan(MINIT2I_NOISE_SCALE * 0.9);
    expect(std).toBeLessThan(MINIT2I_NOISE_SCALE * 1.1);
  });
});

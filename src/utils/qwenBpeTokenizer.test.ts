import { describe, expect, it } from "vitest";
import { QwenBpeTokenizer, type QwenTokenizerJson } from "./qwenBpeTokenizer";
import {
  DL2_DIT_SEQ_LEN,
  DL2_DROP_INDEX,
  DL2_HIDDEN_DIM,
  DL2_TE_SEQ_LEN,
  sliceAndPadDl2Embeddings
} from "./dreamlite2Config";

const MINI_QWEN_TOK: QwenTokenizerJson = {
  model: {
    vocab: {
      a: 0,
      b: 1,
      c: 2,
      d: 3,
      e: 4,
      h: 5,
      i: 6,
      l: 7,
      n: 8,
      o: 9,
      p: 10,
      r: 11,
      s: 12,
      t: 13,
      "Ġ": 14,
      "Ċ": 15,
      "2": 16,
      "he": 17,
      "ll": 18,
      "hello": 19,
      "Ġcat": 20,
      "Ġa": 21,
      "Ġat": 22,
      "Ġca": 23,
      "Ġc": 24,
      "hel": 25,
      "hell": 26
    },
    merges: [
      "h e",
      ["he", "l"],
      ["hel", "l"],
      ["hell", "o"],
      "l l",
      "Ġ c",
      "Ġc a",
      "Ġca t",
      "Ġ a",
      "Ġa t"
    ]
  },
  added_tokens: [
    { id: 100, content: "<|endoftext|>", special: true },
    { id: 101, content: "<|im_start|>", special: true },
    { id: 102, content: "<|im_end|>", special: true }
  ]
};

describe("QwenBpeTokenizer", () => {
  it("tokenizes special tokens, BPE merges (string & tuple), newlines, and single digits", () => {
    const tok = new QwenBpeTokenizer(MINI_QWEN_TOK);
    expect(tok.encode("<|im_start|>hello cat\n2<|im_end|>")).toEqual([
      101,
      19,
      20,
      15,
      16,
      102
    ]);
  });

  it("pads right with padTokenId and produces matching int64 attention mask", () => {
    const tok = new QwenBpeTokenizer(MINI_QWEN_TOK);
    const out = tok.encodePadded("<|im_start|>hello cat", 6, 100);
    expect(out.tokenCount).toBe(3);
    expect(Array.from(out.ids)).toEqual([101n, 19n, 20n, 100n, 100n, 100n]);
    expect(Array.from(out.mask)).toEqual([1n, 1n, 1n, 0n, 0n, 0n]);
  });

  it("truncates cleanly when prompt exceeds seqLen", () => {
    const tok = new QwenBpeTokenizer(MINI_QWEN_TOK);
    const out = tok.encodePadded("<|im_start|>hello cat\n2<|im_end|>", 4, 100);
    expect(out.tokenCount).toBe(4);
    expect(Array.from(out.ids)).toEqual([101n, 19n, 20n, 15n]);
    expect(Array.from(out.mask)).toEqual([1n, 1n, 1n, 1n]);
  });
});

describe("sliceAndPadDl2Embeddings", () => {
  it("drops the fixed system prefix and right-pads into [1, ditSeqLen, hiddenDim]", () => {
    const teSeq = DL2_TE_SEQ_LEN;
    const ditSeq = DL2_DIT_SEQ_LEN;
    const dim = DL2_HIDDEN_DIM;
    const hs = new Float32Array(teSeq * dim);
    hs[DL2_DROP_INDEX * dim] = 42.5;
    hs[(DL2_DROP_INDEX + 1) * dim + 3] = -7.25;

    const result = sliceAndPadDl2Embeddings(hs, DL2_DROP_INDEX + 5);
    expect(result.promptTokenCount).toBe(5);
    expect(result.embeddings.length).toBe(ditSeq * dim);
    expect(result.embeddings[0]).toBe(42.5);
    expect(result.embeddings[dim + 3]).toBe(-7.25);
    expect(result.embeddings[5 * dim]).toBe(0);
    expect(result.mask.slice(0, 6)).toEqual(new BigInt64Array([1n, 1n, 1n, 1n, 1n, 0n]));
  });
});

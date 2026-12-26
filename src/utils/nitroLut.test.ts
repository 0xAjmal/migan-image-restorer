import { describe, expect, it } from "vitest";
import {
  encodePromptFromLut,
  estimatePromptTokens,
  findUnmatchedPromptWords,
  float16ToFloat32,
  parseNel1Lut,
  reconstructLutRow,
  type NitroLutVocab
} from "./nitroLut";

function encodeFloat16(val: number): number {
  const f32 = new Float32Array([val]);
  const i32 = new Int32Array(f32.buffer)[0];
  const sign = (i32 >>> 16) & 0x8000;
  const exp = ((i32 >>> 23) & 0xff) - 127 + 15;
  const mant = i32 & 0x007fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | (mant >>> 13);
}

function buildSyntheticNel1(): ArrayBuffer {
  // K=4 (0=bos, 1=pad, 2=corgi whole word, 3=apple token), D=4, R=2
  const k = 4;
  const d = 4;
  const r = 2;
  const size = 16 + d * 2 + r * d * 2 + k * 2 + k * r;
  const buf = new ArrayBuffer(size);
  const view = new DataView(buf);
  view.setUint8(0, "N".charCodeAt(0));
  view.setUint8(1, "E".charCodeAt(0));
  view.setUint8(2, "L".charCodeAt(0));
  view.setUint8(3, "1".charCodeAt(0));
  view.setUint32(4, k, true);
  view.setUint32(8, d, true);
  view.setUint32(12, r, true);

  let off = 16;
  const mean = [1, 2, 3, 4];
  for (const m of mean) {
    view.setUint16(off, encodeFloat16(m), true);
    off += 2;
  }
  const vk = [
    1, 0, 0, 0,
    0, 1, 0, 0
  ];
  for (const v of vk) {
    view.setUint16(off, encodeFloat16(v), true);
    off += 2;
  }
  const scales = [0.5, 0.25, 1.0, 2.0];
  for (const s of scales) {
    view.setUint16(off, encodeFloat16(s), true);
    off += 2;
  }
  const z = new Int8Array(buf, off, k * r);
  z.set([
    2, 0,   // row 0 (bos): mean + [1, 0, 0, 0]
    0, 4,   // row 1 (pad): mean + [0, 1, 0, 0]
    3, -1,  // row 2 (corgi): mean + [3, -1, 0, 0]
    -1, 2   // row 3 (apple): mean + [-2, 4, 0, 0]
  ]);
  return buf;
}

describe("nitroLut", () => {
  it("decodes float16 values accurately", () => {
    expect(float16ToFloat32(encodeFloat16(0))).toBe(0);
    expect(float16ToFloat32(encodeFloat16(1.5))).toBeCloseTo(1.5, 3);
    expect(float16ToFloat32(encodeFloat16(-0.25))).toBeCloseTo(-0.25, 3);
  });

  it("parses valid NEL1 binary and rejects bad magic", () => {
    const buf = buildSyntheticNel1();
    const lut = parseNel1Lut(buf);
    expect(lut.k).toBe(4);
    expect(lut.d).toBe(4);
    expect(lut.r).toBe(2);

    const bad = buf.slice(0);
    new Uint8Array(bad)[0] = "X".charCodeAt(0);
    expect(() => parseNel1Lut(bad)).toThrow(/magic/i);
  });

  it("reconstructs exact SVD-256 INT8 rows", () => {
    const lut = parseNel1Lut(buildSyntheticNel1());
    const out = new Float32Array(4);
    reconstructLutRow(lut, 2, out);
    expect(Array.from(out)).toEqual([4, 1, 3, 4]);
    reconstructLutRow(lut, 3, out);
    expect(Array.from(out)).toEqual([-1, 6, 3, 4]);
  });

  it("prioritizes whole words over subword token IDs and pads with padIndex", () => {
    const lut = parseNel1Lut(buildSyntheticNel1());
    const vocab: NitroLutVocab = {
      format: "NEL1-SVD256-INT8",
      bosIndex: 0,
      padIndex: 1,
      tokenToIndex: { "101": 3 },
      wordToIndex: { corgi: 2 }
    };
    const tokVocab = { "Ġapple": 101, apple: 101 };
    const encoded = encodePromptFromLut("corgi apple unknownword", lut, vocab, tokVocab, 5);

    expect(encoded.matchedWholeWords).toBe(1);
    expect(encoded.matchedTokens).toBe(2);
    expect(encoded.unmatchedWords).toEqual(["unknownword"]);
    expect(encoded.tokenCount).toBe(3);

    // t=0: BOS -> [2, 2, 3, 4]
    expect(Array.from(encoded.embeddings.subarray(0, 4))).toEqual([2, 2, 3, 4]);
    // t=1: corgi -> [4, 1, 3, 4]
    expect(Array.from(encoded.embeddings.subarray(4, 8))).toEqual([4, 1, 3, 4]);
    // t=2: apple -> [-1, 6, 3, 4]
    expect(Array.from(encoded.embeddings.subarray(8, 12))).toEqual([-1, 6, 3, 4]);
    // t=3,4: PAD -> [1, 3, 3, 4]
    expect(Array.from(encoded.embeddings.subarray(12, 16))).toEqual([1, 3, 3, 4]);
    expect(Array.from(encoded.embeddings.subarray(16, 20))).toEqual([1, 3, 3, 4]);
  });

  it("estimates prompt token counts and flags truncation above 128 tokens", () => {
    expect(estimatePromptTokens("")).toEqual({ count: 0, maxTokens: 128, truncated: false });
    expect(estimatePromptTokens("   ")).toEqual({ count: 0, maxTokens: 128, truncated: false });

    const short = estimatePromptTokens("a misty pine forest, photorealistic");
    expect(short).toEqual({ count: 6, maxTokens: 128, truncated: false });

    const exact = estimatePromptTokens(Array.from({ length: 128 }, () => "word").join(" "));
    expect(exact).toEqual({ count: 128, maxTokens: 128, truncated: false });

    const over = estimatePromptTokens(Array.from({ length: 129 }, () => "word").join(" "));
    expect(over).toEqual({ count: 129, maxTokens: 128, truncated: true });
  });

  it("detects unmatched OOV words without reconstructing LUT embeddings", () => {
    const vocab: NitroLutVocab = {
      format: "NEL1-SVD256-INT8",
      bosIndex: 0,
      padIndex: 1,
      tokenToIndex: { "101": 3 },
      wordToIndex: { corgi: 2 }
    };
    const tokVocab = { "Ġapple": 101, apple: 101 };
    const result = findUnmatchedPromptWords("corgi apple zzzunknown", vocab, tokVocab, 16);

    expect(result.matchedWholeWords).toBe(1);
    expect(result.matchedTokens).toBe(2);
    expect(result.unmatchedWords).toEqual(["zzzunknown"]);
    expect(result.tokenCount).toBe(3);
  });

  it("rejects non-finite float16 values (NaN, Infinity, -Infinity) in NEL1 mean, vk, and scales", () => {
    const k = 4;
    const d = 4;
    const r = 2;

    const meanBuf = buildSyntheticNel1();
    new DataView(meanBuf).setUint16(16, 0x7e00, true); // NaN in mean[0]
    expect(() => parseNel1Lut(meanBuf)).toThrow(/non-finite.*mean/i);

    const vkBuf = buildSyntheticNel1();
    const vkOffset = 16 + d * 2;
    new DataView(vkBuf).setUint16(vkOffset, 0x7c00, true); // +Infinity in vk[0]
    expect(() => parseNel1Lut(vkBuf)).toThrow(/non-finite.*vk/i);

    const scaleBuf = buildSyntheticNel1();
    const scalesOffset = 16 + d * 2 + r * d * 2;
    new DataView(scaleBuf).setUint16(scalesOffset, 0xfc00, true); // -Infinity in scales[0]
    expect(() => parseNel1Lut(scaleBuf)).toThrow(/non-finite.*scales/i);
  });

  it("handles Unicode accented words and multi-codepoint emoji without splitting surrogate pairs", () => {
    const vocab: NitroLutVocab = {
      format: "NEL1-SVD256-INT8",
      bosIndex: 0,
      padIndex: 1,
      tokenToIndex: { "201": 2, "202": 3 },
      wordToIndex: { "café": 2 }
    };
    const tokVocab: Record<string, number> = {
      "Ġcat": 201,
      "🐱": 202
    };

    const est = estimatePromptTokens("café 🐱 👨‍👩‍👧‍👦");
    expect(est.count).toBe(3);
    expect(est.truncated).toBe(false);

    const res = findUnmatchedPromptWords("café 🐱 👨‍👩‍👧‍👦 unknown", vocab, tokVocab, 16);
    expect(res.matchedWholeWords).toBe(1);
    expect(res.matchedTokens).toBeGreaterThanOrEqual(1);
    expect(res.unmatchedWords).toEqual(["unknown"]);
  });
});

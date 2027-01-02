import { describe, expect, it } from "vitest";
import {
  CRC32_INITIAL,
  crc32,
  crc32Finalize,
  crc32Update,
  uint8ToBase64
} from "./binaryEncoding";

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

describe("binaryEncoding", () => {
  describe("CRC-32", () => {
    it("matches standard IEEE 802.3 test vector and empty inputs", () => {
      const sample = new TextEncoder().encode("123456789");
      expect(CRC32_INITIAL).toBe(0xffffffff);
      expect(crc32(sample)).toBe(0xcbf43926);
      expect(crc32(new Uint8Array(0))).toBe(0x00000000);
    });

    it("computes checksums over explicit slice bounds and zero-length ranges", () => {
      const payload = new TextEncoder().encode("prefix-123456789-suffix");
      expect(crc32(payload, 7, 16)).toBe(0xcbf43926);
      expect(crc32(payload, 7, 7)).toBe(0x00000000);
      expect(crc32(payload, payload.length, payload.length)).toBe(0x00000000);
    });

    it("leaves state unchanged for empty buffers or zero-length ranges in crc32Update", () => {
      const sample = new TextEncoder().encode("hello");
      const midState = crc32Update(CRC32_INITIAL, sample, 0, 2);

      expect(crc32Update(CRC32_INITIAL, new Uint8Array(0))).toBe(CRC32_INITIAL);
      expect(crc32Update(midState, new Uint8Array(0))).toBe(midState);
      expect(crc32Update(midState, sample, 2, 2)).toBe(midState);
      expect(crc32Finalize(crc32Update(CRC32_INITIAL, new Uint8Array(0)))).toBe(0x00000000);
    });

    it("matches single-pass crc32 when updated incrementally across chunks and slice bounds", () => {
      const payload = new Uint8Array(4096);
      for (let i = 0; i < payload.length; i++) {
        payload[i] = (i * 37 + 13) & 0xff;
      }
      const expected = crc32(payload);

      const boundaries = [0, 1, 1, 7, 255, 1024, 2048, 4095, 4096];
      let subarrayState = CRC32_INITIAL;
      let rangeState = CRC32_INITIAL;
      for (let i = 0; i < boundaries.length - 1; i++) {
        const start = boundaries[i];
        const end = boundaries[i + 1];
        subarrayState = crc32Update(subarrayState, payload.subarray(start, end));
        rangeState = crc32Update(rangeState, payload, start, end);
      }

      expect(crc32Finalize(subarrayState)).toBe(expected);
      expect(crc32Finalize(rangeState)).toBe(expected);
    });

    it("masks signed 32-bit inputs and outputs to unsigned 32-bit values", () => {
      const sample = new TextEncoder().encode("123456789");
      const updatedFromSigned = crc32Update(-1, sample);
      expect(updatedFromSigned).toBeGreaterThanOrEqual(0);
      expect(updatedFromSigned).toBe(crc32Update(CRC32_INITIAL, sample));
      expect(crc32Finalize(updatedFromSigned)).toBe(0xcbf43926);
      expect(crc32Finalize(-1)).toBe(0x00000000);
    });
  });

  describe("uint8ToBase64", () => {
    it("encodes empty buffers to an empty string", () => {
      expect(uint8ToBase64(new Uint8Array(0))).toBe("");
    });

    it("encodes ASCII and all 256 byte values accurately", () => {
      expect(uint8ToBase64(new TextEncoder().encode("Man"))).toBe("TWFu");
      expect(uint8ToBase64(new TextEncoder().encode("Ma"))).toBe("TWE=");
      expect(uint8ToBase64(new TextEncoder().encode("M"))).toBe("TQ==");

      const allBytes = new Uint8Array(256);
      for (let i = 0; i < 256; i++) {
        allBytes[i] = i;
      }
      const encoded = uint8ToBase64(allBytes);
      expect(base64ToUint8(encoded)).toEqual(allBytes);
    });

    it("encodes payloads larger than the 0x8000 chunk boundary without overflow", () => {
      const largeSize = 0x8000 * 2 + 137;
      const large = new Uint8Array(largeSize);
      for (let i = 0; i < largeSize; i++) {
        large[i] = (i * 131 + 17) & 0xff;
      }

      const encoded = uint8ToBase64(large);
      expect(encoded.length).toBe(Math.ceil(largeSize / 3) * 4);
      expect(base64ToUint8(encoded)).toEqual(large);
    });
  });
});

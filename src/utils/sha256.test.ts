import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { sha256Hex, sha256HexSync, verifyIntegrity } from "./sha256";

const encoder = new TextEncoder();

describe("sha256HexSync", () => {
  it("matches NIST/FIPS 180-4 test vectors", () => {
    // Empty string
    expect(sha256HexSync(new Uint8Array(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    // "abc"
    expect(sha256HexSync(encoder.encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    // 56-byte multi-block vector
    expect(
      sha256HexSync(encoder.encode("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"))
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
    // 112-byte multi-block vector
    expect(
      sha256HexSync(
        encoder.encode(
          "abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu"
        )
      )
    ).toBe("cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1");
  });

  it("matches node:crypto across block-size boundaries and subarrays", () => {
    const lengths = [1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 129, 1024, 65537];
    for (const len of lengths) {
      const buf = new Uint8Array(len + 13);
      for (let i = 0; i < buf.length; i++) {
        buf[i] = (i * 31 + 17) & 0xff;
      }
      // Exercise non-zero byteOffset and shorter byteLength
      const slice = buf.subarray(5, 5 + len);
      const expected = createHash("sha256").update(slice).digest("hex");
      expect(sha256HexSync(slice)).toBe(expected);
    }
  });
});

describe("sha256Hex and verifyIntegrity", () => {
  const originalCryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");

  afterEach(() => {
    if (originalCryptoDescriptor) {
      Object.defineProperty(globalThis, "crypto", originalCryptoDescriptor);
    } else {
      delete (globalThis as { crypto?: unknown }).crypto;
    }
  });

  it("uses SubtleCrypto when available and handles subarray views", async () => {
    const full = encoder.encode("prefix-hello world-suffix");
    const slice = full.subarray(7, 18); // "hello world"
    const expected = createHash("sha256").update(slice).digest("hex");

    expect(await sha256Hex(slice)).toBe(expected);
    expect(await verifyIntegrity(slice, expected, "test model")).toBe(true);
  });

  it("passes ArrayBuffer-backed views directly to SubtleCrypto without cloning", async () => {
    const realDigest = globalThis.crypto.subtle.digest.bind(globalThis.crypto.subtle);
    const seenSources: BufferSource[] = [];
    Object.defineProperty(globalThis, "crypto", {
      value: {
        subtle: {
          digest: async (algo: AlgorithmIdentifier, data: BufferSource) => {
            seenSources.push(data);
            return realDigest(algo, data);
          }
        }
      },
      configurable: true,
      writable: true
    });

    const full = encoder.encode("prefix-hello world-suffix");
    const slice = full.subarray(7, 18);
    expect(await sha256Hex(full)).toBe(createHash("sha256").update(full).digest("hex"));
    expect(await sha256Hex(slice)).toBe(createHash("sha256").update(slice).digest("hex"));
    expect(seenSources[0]).toBe(full);
    expect(seenSources[1]).toBe(slice);
  });

  it("falls back to pure-JS SHA-256 when crypto.subtle is undefined", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: {},
      configurable: true,
      writable: true
    });

    const data = encoder.encode("migan-model-bytes");
    const expected = createHash("sha256").update(data).digest("hex");

    expect(await sha256Hex(data)).toBe(expected);
    expect(await verifyIntegrity(data, expected, "MI-GAN model")).toBe(true);
  });

  it("falls back to pure-JS SHA-256 when crypto itself is undefined", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
      writable: true
    });

    const data = encoder.encode("span-model-bytes");
    const expected = createHash("sha256").update(data).digest("hex");

    expect(await sha256Hex(data)).toBe(expected);
    expect(await verifyIntegrity(data, expected, "SPAN model")).toBe(true);
  });

  it("fails closed when crypto.subtle is undefined and bytes do not match", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: {},
      configurable: true,
      writable: true
    });

    const tampered = encoder.encode("corrupted-or-malicious-onnx-bytes");
    const expectedSha256 = "6f1f3530a1a2324b19752018ce756088b07973cda8d7d890034ace5c8a48c40b";

    await expect(verifyIntegrity(tampered, expectedSha256, "MI-GAN model (~28 MB)")).rejects.toThrow(
      "Integrity check failed for MI-GAN model (~28 MB) (SHA-256 mismatch)"
    );
  });

  it("fails closed when crypto.subtle.digest rejects", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: {
        subtle: {
          digest: async () => {
            throw new Error("SubtleCrypto failure");
          }
        }
      },
      configurable: true,
      writable: true
    });

    const data = encoder.encode("some-bytes");
    const expected = createHash("sha256").update(data).digest("hex");

    await expect(verifyIntegrity(data, expected, "MI-GAN model")).rejects.toThrow(
      "SubtleCrypto failure"
    );
  });
});

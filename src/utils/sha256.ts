// Pure-JS FIPS 180-4 SHA-256 implementation with SubtleCrypto fast path.

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

function compressBlock(
  data: Uint8Array,
  offset: number,
  w: Int32Array,
  state: Int32Array
): void {
  for (let i = 0; i < 16; i++) {
    const j = offset + i * 4;
    w[i] = (data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3];
  }
  for (let i = 16; i < 64; i++) {
    const w15 = w[i - 15];
    const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
    const w2 = w[i - 2];
    const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
    w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
  }

  let a = state[0];
  let b = state[1];
  let c = state[2];
  let d = state[3];
  let e = state[4];
  let f = state[5];
  let g = state[6];
  let h = state[7];

  for (let i = 0; i < 64; i++) {
    const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
    const ch = (e & f) ^ (~e & g);
    const temp1 = (h + S1 + ch + K[i] + w[i]) | 0;
    const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
    const maj = (a & b) ^ (a & c) ^ (b & c);
    const temp2 = (S0 + maj) | 0;

    h = g;
    g = f;
    f = e;
    e = (d + temp1) | 0;
    d = c;
    c = b;
    b = a;
    a = (temp1 + temp2) | 0;
  }

  state[0] = (state[0] + a) | 0;
  state[1] = (state[1] + b) | 0;
  state[2] = (state[2] + c) | 0;
  state[3] = (state[3] + d) | 0;
  state[4] = (state[4] + e) | 0;
  state[5] = (state[5] + f) | 0;
  state[6] = (state[6] + g) | 0;
  state[7] = (state[7] + h) | 0;
}

/**
 * Pure-JavaScript SHA-256 returning a 64-character lowercase hex digest.
 * Processes full 64-byte blocks directly from the input buffer with O(1) extra memory.
 */
export function sha256HexSync(bytes: Uint8Array): string {
  const state = new Int32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const w = new Int32Array(64);

  const len = bytes.length;
  const fullBlocksEnd = len - (len % 64);
  for (let offset = 0; offset < fullBlocksEnd; offset += 64) {
    compressBlock(bytes, offset, w, state);
  }

  const rem = len - fullBlocksEnd;
  const tailLen = rem < 56 ? 64 : 128;
  const tail = new Uint8Array(tailLen);
  if (rem > 0) {
    tail.set(bytes.subarray(fullBlocksEnd), 0);
  }
  tail[rem] = 0x80;

  // 64-bit big-endian bit length (exact up to 2^53 - 1 bytes)
  const bitLenHigh = Math.floor(len / 0x20000000);
  const bitLenLow = (len << 3) >>> 0;
  tail[tailLen - 8] = (bitLenHigh >>> 24) & 0xff;
  tail[tailLen - 7] = (bitLenHigh >>> 16) & 0xff;
  tail[tailLen - 6] = (bitLenHigh >>> 8) & 0xff;
  tail[tailLen - 5] = bitLenHigh & 0xff;
  tail[tailLen - 4] = (bitLenLow >>> 24) & 0xff;
  tail[tailLen - 3] = (bitLenLow >>> 16) & 0xff;
  tail[tailLen - 2] = (bitLenLow >>> 8) & 0xff;
  tail[tailLen - 1] = bitLenLow & 0xff;

  compressBlock(tail, 0, w, state);
  if (tailLen === 128) {
    compressBlock(tail, 64, w, state);
  }

  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += (state[i] >>> 0).toString(16).padStart(8, "0");
  }
  return hex;
}

/**
 * Computes the SHA-256 hex digest using SubtleCrypto when available,
 * falling back to the pure-JavaScript implementation in non-secure contexts.
 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== "undefined" && typeof crypto.subtle?.digest === "function") {
    let buffer: ArrayBuffer;
    if (
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
    ) {
      buffer = bytes.buffer;
    } else {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      buffer = copy.buffer;
    }
    const digest = await crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return sha256HexSync(bytes);
}

/**
 * Verifies that `bytes` matches `expectedSha256` (lowercase hex).
 * Always fails closed on mismatch or hashing error.
 */
export async function verifyIntegrity(
  bytes: Uint8Array,
  expectedSha256: string,
  label: string
): Promise<boolean> {
  const actual = await sha256Hex(bytes);
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(`Integrity check failed for ${label} (SHA-256 mismatch)`);
  }
  return true;
}

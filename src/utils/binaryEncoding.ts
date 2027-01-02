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

export const CRC32_INITIAL = 0xffffffff;

/**
 * Updates a running IEEE 802.3 CRC-32 state over `bytes[start..end)`.
 */
export function crc32Update(
  crc: number,
  bytes: Uint8Array,
  start = 0,
  end = bytes.length
): number {
  let next = crc >>> 0;
  for (let i = start; i < end; i++) {
    next = CRC32_TABLE[(next ^ bytes[i]) & 0xff] ^ (next >>> 8);
  }
  return next >>> 0;
}

/**
 * Finalizes a running IEEE 802.3 CRC-32 state into an unsigned 32-bit checksum.
 */
export function crc32Finalize(crc: number): number {
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Pure TypeScript IEEE 802.3 CRC-32 checksum over `bytes[start..end)`.
 */
export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  return crc32Finalize(crc32Update(CRC32_INITIAL, bytes, start, end));
}

/**
 * Encodes a Uint8Array to Base64 using 32 KiB chunks to avoid exceeding
 * `String.fromCharCode` argument limits on large buffers.
 */
export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

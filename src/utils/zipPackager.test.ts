import { describe, expect, it, vi } from "vitest";
import {
  buildDeterministicOutputName,
  CRC_CHUNK_SIZE,
  crc32,
  crc32Finalize,
  crc32Update,
  createZipBlob,
  deduplicateFilenames,
  readZipBlob,
  readZipBlobEntries,
  YIELD_BUDGET_MS
} from "./zipPackager";

function withDeterministicYieldSpy<T>(fn: (yieldSpy: ReturnType<typeof vi.fn<() => Promise<void>>>) => Promise<T>): Promise<T> {
  const globalWithScheduler = globalThis as typeof globalThis & {
    scheduler?: { yield?: () => Promise<void> };
  };
  const originalScheduler = globalWithScheduler.scheduler;
  const yieldSpy = vi.fn<() => Promise<void>>(async () => {});
  globalWithScheduler.scheduler = { yield: yieldSpy };
  let fakeNow = 0;
  const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => {
    fakeNow += YIELD_BUDGET_MS;
    return fakeNow;
  });

  return fn(yieldSpy).finally(() => {
    nowSpy.mockRestore();
    if (originalScheduler === undefined) {
      delete globalWithScheduler.scheduler;
    } else {
      globalWithScheduler.scheduler = originalScheduler;
    }
  });
}

async function parseZipArchive(zipBlob: Blob) {
  const buf = await zipBlob.arrayBuffer();
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const decoder = new TextDecoder();

  const eocdOffset = bytes.byteLength - 22;
  expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  expect(entriesOnDisk).toBe(totalEntries);
  expect(cdOffset + cdSize).toBe(eocdOffset);

  let ptr = cdOffset;
  const entries: { name: string; crc: number; size: number; data: Uint8Array }[] = [];
  for (let i = 0; i < totalEntries; i++) {
    expect(view.getUint32(ptr, true)).toBe(0x02014b50);
    const expectedCrc = view.getUint32(ptr + 16, true);
    const compressedSize = view.getUint32(ptr + 20, true);
    const uncompressedSize = view.getUint32(ptr + 24, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    expect(compressedSize).toBe(uncompressedSize);
    const name = decoder.decode(bytes.slice(ptr + 46, ptr + 46 + nameLen));

    expect(view.getUint32(localHeaderOffset, true)).toBe(0x04034b50);
    expect(view.getUint32(localHeaderOffset + 14, true)).toBe(expectedCrc);
    expect(view.getUint32(localHeaderOffset + 18, true)).toBe(compressedSize);
    expect(view.getUint32(localHeaderOffset + 22, true)).toBe(uncompressedSize);
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const payloadStart = localHeaderOffset + 30 + localNameLen;
    const payload = bytes.slice(payloadStart, payloadStart + compressedSize);
    expect(crc32(payload)).toBe(expectedCrc);

    entries.push({ name, crc: expectedCrc, size: compressedSize, data: payload });
    ptr += 46 + nameLen;
  }

  expect(ptr).toBe(eocdOffset);
  return { totalEntries, entries, byteLength: bytes.byteLength };
}

describe("zipPackager", () => {
  it("computes standard IEEE 802.3 CRC-32 checksums", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it("builds deterministic output filenames with suffix and format extension", () => {
    expect(buildDeterministicOutputName("shoe-front.jpg", "-restored", "image/webp")).toBe(
      "shoe-front-restored.webp"
    );
    expect(buildDeterministicOutputName("photo.png", "", "image/jpeg")).toBe("photo.jpg");
    expect(buildDeterministicOutputName("dir/nested/watch.bmp", "-2x", "image/png")).toBe(
      "watch-2x.png"
    );
  });

  it("deduplicates colliding filenames deterministically", () => {
    expect(
      deduplicateFilenames(["item.webp", "item.webp", "ITEM.webp", "other.webp"])
    ).toEqual(["item.webp", "item-2.webp", "ITEM-3.webp", "other.webp"]);
  });

  it("creates a valid ZIP archive containing all entries with matching CRC and payloads", async () => {
    const contentA = new TextEncoder().encode("fake-webp-bytes-alpha");
    const contentB = new TextEncoder().encode("fake-webp-bytes-beta-12345");
    const zipBlob = await createZipBlob([
      { name: "photo-a.webp", blob: new Blob([contentA], { type: "image/webp" }) },
      { name: "photo-a.webp", blob: new Blob([contentB], { type: "image/webp" }) }
    ]);

    expect(zipBlob.type).toBe("application/zip");
    const buf = await zipBlob.arrayBuffer();
    const view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    const decoder = new TextDecoder();

    // Parse End of Central Directory (last 22 bytes)
    const eocdOffset = bytes.byteLength - 22;
    expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
    const totalEntries = view.getUint16(eocdOffset + 10, true);
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    expect(totalEntries).toBe(2);

    // Parse Central Directory entries and verify local headers + payloads
    let ptr = cdOffset;
    const extracted: { name: string; data: Uint8Array }[] = [];
    for (let i = 0; i < totalEntries; i++) {
      expect(view.getUint32(ptr, true)).toBe(0x02014b50);
      const expectedCrc = view.getUint32(ptr + 16, true);
      const size = view.getUint32(ptr + 20, true);
      const nameLen = view.getUint16(ptr + 28, true);
      const localHeaderOffset = view.getUint32(ptr + 42, true);
      const name = decoder.decode(bytes.slice(ptr + 46, ptr + 46 + nameLen));

      // Verify local header
      expect(view.getUint32(localHeaderOffset, true)).toBe(0x04034b50);
      const localNameLen = view.getUint16(localHeaderOffset + 26, true);
      const payloadStart = localHeaderOffset + 30 + localNameLen;
      const payload = bytes.slice(payloadStart, payloadStart + size);
      expect(crc32(payload)).toBe(expectedCrc);

      extracted.push({ name, data: payload });
      ptr += 46 + nameLen;
    }

    expect(extracted.map(e => e.name)).toEqual(["photo-a.webp", "photo-a-2.webp"]);
    expect(Array.from(extracted[0].data)).toEqual(Array.from(contentA));
    expect(Array.from(extracted[1].data)).toEqual(Array.from(contentB));
  });

  it("matches full-buffer crc32 when updated incrementally across arbitrary chunk sizes", () => {
    const payload = new Uint8Array(1024 * 1024 + 137);
    for (let i = 0; i < payload.length; i++) {
      payload[i] = (i * 31 + 17) & 0xff;
    }
    const expected = crc32(payload);

    // Split across uneven chunk boundaries including empty slices
    const boundaries = [0, 1, 7, 4096, 512 * 1024, 512 * 1024, 900_000, payload.length];
    let state = 0xffffffff;
    for (let i = 0; i < boundaries.length - 1; i++) {
      state = crc32Update(state, payload.subarray(boundaries[i], boundaries[i + 1]));
    }
    expect(crc32Finalize(state)).toBe(expected);
    expect(crc32Finalize(crc32Update(0xffffffff, new Uint8Array(0)))).toBe(0);
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it("produces a valid archive for multi-megabyte entries spanning multiple 512 KB chunks", async () => {
    const sizeA = 2 * 1024 * 1024 + 333;
    const sizeB = 1.5 * 1024 * 1024 + 77;
    const dataA = new Uint8Array(sizeA);
    const dataB = new Uint8Array(sizeB);
    for (let i = 0; i < sizeA; i += 257) dataA[i] = (i * 13) & 0xff;
    for (let i = 0; i < sizeB; i += 193) dataB[i] = (i * 29 + 5) & 0xff;

    const zipBlob = await createZipBlob([
      { name: "large-a.webp", blob: new Blob([dataA], { type: "image/webp" }) },
      { name: "large-b.webp", blob: new Blob([dataB], { type: "image/webp" }) }
    ]);

    const parsed = await parseZipArchive(zipBlob);
    expect(parsed.totalEntries).toBe(2);
    expect(parsed.entries[0].name).toBe("large-a.webp");
    expect(parsed.entries[0].size).toBe(sizeA);
    expect(parsed.entries[0].crc).toBe(crc32(dataA));
    expect(parsed.entries[0].data[0]).toBe(dataA[0]);
    expect(parsed.entries[0].data[sizeA - 1]).toBe(dataA[sizeA - 1]);

    expect(parsed.entries[1].name).toBe("large-b.webp");
    expect(parsed.entries[1].size).toBe(sizeB);
    expect(parsed.entries[1].crc).toBe(crc32(dataB));
    expect(parsed.entries[1].data[0]).toBe(dataB[0]);
    expect(parsed.entries[1].data[sizeB - 1]).toBe(dataB[sizeB - 1]);
  });

  it("handles empty entry lists and 0-byte Blobs with valid EOCD and CRC-32 of 0", async () => {
    const emptyArchive = await createZipBlob([]);
    expect(emptyArchive.type).toBe("application/zip");
    const parsedEmpty = await parseZipArchive(emptyArchive);
    expect(parsedEmpty.totalEntries).toBe(0);
    expect(parsedEmpty.byteLength).toBe(22);

    const zeroEntryArchive = await createZipBlob([
      { name: "empty.webp", blob: new Blob([], { type: "image/webp" }) }
    ]);
    const parsedZero = await parseZipArchive(zeroEntryArchive);
    expect(parsedZero.totalEntries).toBe(1);
    expect(parsedZero.entries[0].name).toBe("empty.webp");
    expect(parsedZero.entries[0].size).toBe(0);
    expect(parsedZero.entries[0].crc).toBe(0);
    expect(parsedZero.entries[0].data.byteLength).toBe(0);
  });

  it("falls back to blob.slice() when stream() is unavailable and arrayBuffer() for non-Blob mocks", async () => {
    const sliceBytes = new Uint8Array(600 * 1024);
    for (let i = 0; i < sliceBytes.length; i += 101) sliceBytes[i] = i & 0xff;
    const blobWithoutStream = new Blob([sliceBytes], { type: "image/webp" });
    Object.defineProperty(blobWithoutStream, "stream", { value: undefined });

    const mockBytes = new TextEncoder().encode("mock-entry-payload");
    const mockBlob = {
      size: mockBytes.byteLength,
      type: "image/webp",
      arrayBuffer: async () => mockBytes.buffer.slice(mockBytes.byteOffset, mockBytes.byteOffset + mockBytes.byteLength)
    } as unknown as Blob;

    const zipBlob = await createZipBlob([
      { name: "sliced.webp", blob: blobWithoutStream },
      { name: "mocked.webp", blob: mockBlob }
    ]);

    const parsed = await parseZipArchive(zipBlob);
    expect(parsed.totalEntries).toBe(2);
    expect(parsed.entries[0].name).toBe("sliced.webp");
    expect(parsed.entries[0].size).toBe(sliceBytes.byteLength);
    expect(parsed.entries[0].crc).toBe(crc32(sliceBytes));

    expect(parsed.entries[1].name).toBe("mocked.webp");
    expect(parsed.entries[1].size).toBe(mockBytes.byteLength);
    expect(parsed.entries[1].crc).toBe(crc32(mockBytes));
    expect(Array.from(parsed.entries[1].data)).toEqual(Array.from(mockBytes));
  });

  it("cooperatively yields across CRC_CHUNK_SIZE chunks while packaging a large batch", async () => {
    const entryBytes = 2 * 1024 * 1024;
    const entries = Array.from({ length: 20 }, (_, i) => {
      const buf = new Uint8Array(entryBytes);
      buf[0] = i;
      buf[buf.length - 1] = 255 - i;
      return {
        name: `batch-${i}.webp`,
        blob: new Blob([buf], { type: "image/webp" })
      };
    });

    await withDeterministicYieldSpy(async yieldSpy => {
      const zipBlob = await createZipBlob(entries);
      expect(zipBlob.size).toBeGreaterThan(entries.length * entryBytes);
      const minExpectedYields = entries.length * Math.ceil(entryBytes / CRC_CHUNK_SIZE);
      expect(yieldSpy.mock.calls.length).toBeGreaterThanOrEqual(minExpectedYields);
    });
  });

  it("reads STORE ZIP archives via readZipBlob and preserves UTF-8 entry names and payloads", async () => {
    const manifest = new TextEncoder().encode(JSON.stringify({ ok: true }));
    const payload = new Uint8Array([0, 1, 2, 3, 255, 128, 42]);
    const zipBlob = await createZipBlob([
      { name: "manifest.json", blob: new Blob([manifest], { type: "application/json" }) },
      { name: "states/café-0.png", blob: new Blob([payload], { type: "image/png" }) }
    ]);

    const entries = await readZipBlob(zipBlob);
    expect(entries.size).toBe(2);
    expect(new TextDecoder().decode(entries.get("manifest.json"))).toBe('{"ok":true}');
    expect(Array.from(entries.get("states/café-0.png") ?? [])).toEqual(Array.from(payload));
  });

  it("rejects corrupted ZIP archives with CRC-32 mismatch or invalid signatures", async () => {
    const payload = new TextEncoder().encode("hello-world-kroma");
    const zipBlob = await createZipBlob([
      { name: "data.txt", blob: new Blob([payload]) }
    ]);
    const tampered = new Uint8Array(await zipBlob.arrayBuffer());
    // Flip a byte inside the local file payload (local header is 30 + 8 = 38 bytes)
    tampered[38] ^= 0xff;
    await expect(readZipBlob(new Blob([tampered]))).rejects.toThrow(/CRC-32/i);

    await expect(readZipBlob(new Blob([new Uint8Array([1, 2, 3, 4])]))).rejects.toThrow(
      /too small/i
    );
  });

  it("rejects non-STORE compression methods in readZipBlob", async () => {
    const zipBlob = await createZipBlob([
      { name: "a.txt", blob: new Blob([new TextEncoder().encode("abc")]) }
    ]);
    const mutated = new Uint8Array(await zipBlob.arrayBuffer());
    const view = new DataView(mutated.buffer);
    // Find EOCD and set central directory compression method to 8 (DEFLATE)
    const eocdOffset = mutated.byteLength - 22;
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    view.setUint16(cdOffset + 10, 8, true);

    await expect(readZipBlob(new Blob([mutated]))).rejects.toThrow(/compression method/i);
    await expect(readZipBlobEntries(new Blob([mutated]))).rejects.toThrow(/compression method/i);
  });

  it("reads sliced Blob entries via readZipBlobEntries including 0-byte entries, ZIP comments, and UTF-8 names", async () => {
    const textBytes = new TextEncoder().encode("slice-reader-payload");
    const zipBlob = await createZipBlob([
      { name: "dir/café.txt", blob: new Blob([textBytes]) },
      { name: "empty.bin", blob: new Blob([]) }
    ]);

    // Append a ZIP file comment and update EOCD comment length field
    const baseBytes = new Uint8Array(await zipBlob.arrayBuffer());
    const comment = new TextEncoder().encode("kroma-archive-comment-12345");
    const withComment = new Uint8Array(baseBytes.byteLength + comment.byteLength);
    withComment.set(baseBytes, 0);
    withComment.set(comment, baseBytes.byteLength);
    const view = new DataView(withComment.buffer);
    view.setUint16(baseBytes.byteLength - 2, comment.byteLength, true);

    const entries = await readZipBlobEntries(new Blob([withComment]));
    expect(entries.size).toBe(2);
    expect(entries.get("dir/café.txt")).toBeInstanceOf(Blob);
    expect(await entries.get("dir/café.txt")?.text()).toBe("slice-reader-payload");
    expect(entries.get("empty.bin")?.size).toBe(0);
  });

  it("handles non-slice mock Blob objects in readZipBlobEntries and readZipBlob", async () => {
    const payload = new TextEncoder().encode("mock-fallback-payload");
    const zipBlob = await createZipBlob([
      { name: "manifest.json", blob: new Blob([payload], { type: "application/json" }) }
    ]);
    const rawBuf = await zipBlob.arrayBuffer();
    const mockBlob = {
      size: rawBuf.byteLength,
      type: "application/zip",
      arrayBuffer: async () => rawBuf.slice(0)
    } as unknown as Blob;

    const blobEntries = await readZipBlobEntries(mockBlob);
    expect(blobEntries.size).toBe(1);
    expect(await blobEntries.get("manifest.json")?.text()).toBe("mock-fallback-payload");

    const byteEntries = await readZipBlob(mockBlob);
    expect(new TextDecoder().decode(byteEntries.get("manifest.json"))).toBe(
      "mock-fallback-payload"
    );
  });

  it("cooperatively yields across CRC_CHUNK_SIZE chunks while reading a 40 MB archive via readZipBlobEntries and readZipBlob", async () => {
    const entryBytes = 2 * 1024 * 1024;
    const inputs = Array.from({ length: 20 }, (_, i) => {
      const buf = new Uint8Array(entryBytes);
      buf[0] = i;
      buf[buf.length - 1] = 255 - i;
      return {
        name: `state-${i}.png`,
        blob: new Blob([buf], { type: "image/png" })
      };
    });
    const zipBlob = await createZipBlob(inputs);
    const minChunkYields = inputs.length * Math.ceil(entryBytes / CRC_CHUNK_SIZE);

    await withDeterministicYieldSpy(async yieldSpy => {
      const entries = await readZipBlobEntries(zipBlob);
      expect(entries.size).toBe(20);
      expect(entries.get("state-0.png")?.size).toBe(entryBytes);
      expect(yieldSpy.mock.calls.length).toBeGreaterThanOrEqual(minChunkYields);

      yieldSpy.mockClear();

      const byteEntries = await readZipBlob(zipBlob);
      expect(byteEntries.size).toBe(20);
      expect(byteEntries.get("state-19.png")?.[0]).toBe(19);
      expect(yieldSpy.mock.calls.length).toBeGreaterThanOrEqual(minChunkYields + inputs.length);
    });
  });
});

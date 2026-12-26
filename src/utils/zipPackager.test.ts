import { describe, expect, it, vi } from "vitest";
import {
  buildDeterministicOutputName,
  buildTemplatedOutputPath,
  CRC_CHUNK_SIZE,
  crc32,
  crc32Finalize,
  crc32Update,
  createZipBlob,
  deduplicateFilenames,
  extractLeafFilename,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_PATH_DEPTH,
  MAX_ZIP_PATH_LENGTH,
  readZipBlob,
  readZipBlobEntries,
  sanitizePathSegment,
  sanitizeZipEntryPath,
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

  function buildRawLocalEntry(name: string, payload: Uint8Array, crcOverride?: number): Uint8Array {
    const nameBytes = new TextEncoder().encode(name);
    const checksum = crcOverride ?? crc32(payload);
    const out = new Uint8Array(30 + nameBytes.length + payload.byteLength);
    const lv = new DataView(out.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, payload.byteLength, true);
    lv.setUint32(22, payload.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    out.set(nameBytes, 30);
    out.set(payload, 30 + nameBytes.length);
    return out;
  }

  function buildRawCentralHeader(
    name: string,
    payload: Uint8Array,
    localHeaderOffset: number,
    crcOverride?: number
  ): Uint8Array {
    const nameBytes = new TextEncoder().encode(name);
    const checksum = crcOverride ?? crc32(payload);
    const out = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(out.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, payload.byteLength, true);
    cv.setUint32(24, payload.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, localHeaderOffset, true);
    out.set(nameBytes, 46);
    return out;
  }

  function assembleRawZip(
    localParts: Uint8Array[],
    centralParts: Uint8Array[],
    totalEntriesOverride?: number
  ): Blob {
    const cdOffset = localParts.reduce((sum, p) => sum + p.byteLength, 0);
    const cdSize = centralParts.reduce((sum, p) => sum + p.byteLength, 0);
    const entryCount = totalEntriesOverride ?? centralParts.length;
    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entryCount, true);
    ev.setUint16(10, entryCount, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, cdOffset, true);
    return new Blob([...localParts, ...centralParts, eocd], { type: "application/zip" });
  }

  it("rejects overlapping localHeaderOffset ZIP bomb with 100 headers pointing to offset 0", async () => {
    const payload = new Uint8Array(1024).fill(0x41);
    const localEntry = buildRawLocalEntry("payload.bin", payload);
    const centralHeaders: Uint8Array[] = [];
    for (let i = 0; i < 100; i++) {
      centralHeaders.push(buildRawCentralHeader(`entry-${i}.bin`, payload, 0));
    }
    const overlapBlob = assembleRawZip([localEntry], centralHeaders);

    await expect(readZipBlob(overlapBlob)).rejects.toThrow(/exceeds archive data bounds|overlapping/i);
    await expect(readZipBlobEntries(overlapBlob)).rejects.toThrow(
      /exceeds archive data bounds|overlapping/i
    );
  });

  it("rejects overlapping local entry byte ranges even when cumulative size is within cdOffset", async () => {
    const payload = new TextEncoder().encode("short-payload");
    const localEntry = buildRawLocalEntry("a.txt", payload);
    // Add padding before central directory so cumulative uncompressed size <= cdOffset
    const padding = new Uint8Array(256);
    const centralHeaders = [
      buildRawCentralHeader("a.txt", payload, 0),
      buildRawCentralHeader("b.txt", payload, 0)
    ];
    const overlapBlob = assembleRawZip([localEntry, padding], centralHeaders);

    await expect(readZipBlob(overlapBlob)).rejects.toThrow(/overlapping/i);
    await expect(readZipBlobEntries(overlapBlob)).rejects.toThrow(/overlapping/i);

    // Also verify non-slice mock Blob fallback path
    const rawBuf = await overlapBlob.arrayBuffer();
    const mockBlob = {
      size: rawBuf.byteLength,
      type: "application/zip",
      arrayBuffer: async () => rawBuf.slice(0)
    } as unknown as Blob;
    await expect(readZipBlobEntries(mockBlob)).rejects.toThrow(/overlapping/i);
  });

  it("rejects two zero-length entries sharing the same local header offset but allows adjacent zero-length entries", async () => {
    const empty = new Uint8Array(0);
    const localA = buildRawLocalEntry("empty-a.bin", empty);
    const localB = buildRawLocalEntry("empty-b.bin", empty);

    const overlappingZeros = assembleRawZip(
      [localA],
      [
        buildRawCentralHeader("empty-a.bin", empty, 0),
        buildRawCentralHeader("empty-b.bin", empty, 0)
      ]
    );
    await expect(readZipBlob(overlappingZeros)).rejects.toThrow(/overlapping/i);

    const adjacentZeros = assembleRawZip(
      [localA, localB],
      [
        buildRawCentralHeader("empty-a.bin", empty, 0),
        buildRawCentralHeader("empty-b.bin", empty, localA.byteLength)
      ]
    );
    const entries = await readZipBlob(adjacentZeros);
    expect(entries.size).toBe(2);
    expect(entries.get("empty-a.bin")?.byteLength).toBe(0);
    expect(entries.get("empty-b.bin")?.byteLength).toBe(0);
  });

  it("accepts out-of-order but non-overlapping central directory entries", async () => {
    const payloadA = new TextEncoder().encode("first-local-entry");
    const payloadB = new TextEncoder().encode("second-local-entry");
    const localA = buildRawLocalEntry("first.txt", payloadA);
    const localB = buildRawLocalEntry("second.txt", payloadB);

    // Central directory lists second.txt before first.txt
    const reorderedZip = assembleRawZip(
      [localA, localB],
      [
        buildRawCentralHeader("second.txt", payloadB, localA.byteLength),
        buildRawCentralHeader("first.txt", payloadA, 0)
      ]
    );

    const entries = await readZipBlob(reorderedZip);
    expect(Array.from(entries.keys())).toEqual(["second.txt", "first.txt"]);
    expect(new TextDecoder().decode(entries.get("first.txt"))).toBe("first-local-entry");
    expect(new TextDecoder().decode(entries.get("second.txt"))).toBe("second-local-entry");
  });

  it("rejects duplicate entry names before CRC-32 verification or payload allocation", async () => {
    const payloadA = new TextEncoder().encode("alpha");
    const payloadB = new TextEncoder().encode("beta");
    const localA = buildRawLocalEntry("manifest.json", payloadA);
    const localB = buildRawLocalEntry("manifest.json", payloadB);

    // Give the second entry an intentionally wrong CRC to prove duplicate rejection fires first
    const duplicateZip = assembleRawZip(
      [localA, localB],
      [
        buildRawCentralHeader("manifest.json", payloadA, 0),
        buildRawCentralHeader("manifest.json", payloadB, localA.byteLength, 0xdeadbeef)
      ]
    );

    await expect(readZipBlob(duplicateZip)).rejects.toThrow(/duplicate entry name/i);
    await expect(readZipBlobEntries(duplicateZip)).rejects.toThrow(/duplicate entry name/i);
  });

  it("rejects archives exceeding the maximum entry count cap", async () => {
    const payload = new TextEncoder().encode("x");
    const localA = buildRawLocalEntry("a.txt", payload);
    const tooManyEntriesZip = assembleRawZip(
      [localA],
      [buildRawCentralHeader("a.txt", payload, 0)],
      MAX_ZIP_ENTRIES + 1
    );

    await expect(readZipBlob(tooManyEntriesZip)).rejects.toThrow(/maximum entry count/i);
    await expect(readZipBlobEntries(tooManyEntriesZip)).rejects.toThrow(/maximum entry count/i);
  });

  it("rejects archives exceeding the maximum total extracted size limit", async () => {
    const zipBlob = await createZipBlob([
      { name: "a.bin", blob: new Blob([new Uint8Array(600)]) },
      { name: "b.bin", blob: new Blob([new Uint8Array(600)]) }
    ]);

    await expect(readZipBlob(zipBlob, { maxTotalExtractedBytes: 1024 })).rejects.toThrow(
      /maximum total extracted size/i
    );
    await expect(readZipBlobEntries(zipBlob, { maxTotalExtractedBytes: 1024 })).rejects.toThrow(
      /maximum total extracted size/i
    );
  });

  it("sanitizes individual path segments and rejects traversal or empty segments", () => {
    expect(sanitizePathSegment("..")).toBe("");
    expect(sanitizePathSegment(".")).toBe("");
    expect(sanitizePathSegment("...leading-dots...")).toBe("leading-dots");
    expect(sanitizePathSegment("a<b>c:d\"e/f\\g|h?i*j\x00\x1f")).toBe("abcdefghij");
    expect(sanitizePathSegment("   ")).toBe("");
  });

  it("builds templated output paths with all dynamic tokens and nested subfolders", () => {
    const fixedDate = new Date(2026, 11, 13); // 2026-12-13 local
    expect(
      buildTemplatedOutputPath({
        originalName: "product-shot.jpg",
        template: "{date}/{preset}/{name}_{seq}_{w}x{h}",
        format: "image/webp",
        queueIndex: 0,
        sequenceStart: 1,
        sequencePad: 3,
        date: fixedDate,
        presetName: "E-commerce Cutout",
        width: 1080,
        height: 1080
      })
    ).toBe("2026-12-13/e-commerce-cutout/product-shot_001_1080x1080.webp");

    // Falls back to "custom" when no preset is active and respects {format} token
    expect(
      buildTemplatedOutputPath({
        originalName: "hero.png",
        template: "{preset}/{name}_{seq}.{format}",
        format: "image/jpeg",
        queueIndex: 4,
        sequenceStart: 10,
        sequencePad: 4,
        date: fixedDate,
        width: 800,
        height: 600
      })
    ).toBe("custom/hero_0014.jpg");
  });

  it("falls back to image when template resolves to an empty filename leaf", () => {
    expect(
      buildTemplatedOutputPath({
        originalName: "shot.png",
        template: "folder/",
        format: "image/webp",
        queueIndex: 0
      })
    ).toBe("folder/image.webp");

    expect(
      buildTemplatedOutputPath({
        originalName: "shot.png",
        template: "",
        format: "image/png",
        queueIndex: 0
      })
    ).toBe("image.png");
  });

  it("sanitizes malformed traversal paths, backslashes, excessive nesting depth, and path length", () => {
    expect(
      buildTemplatedOutputPath({
        originalName: "photo.png",
        template: "../../etc/{name}",
        format: "image/webp",
        queueIndex: 0
      })
    ).toBe("etc/photo.webp");

    expect(
      buildTemplatedOutputPath({
        originalName: "photo.png",
        template: "a//b\\c/{name}",
        format: "image/webp",
        queueIndex: 0
      })
    ).toBe("a/b/c/photo.webp");

    // Max subfolder depth capped at 4
    const deep = buildTemplatedOutputPath({
      originalName: "photo.png",
      template: "l1/l2/l3/l4/l5/l6/{name}",
      format: "image/webp",
      queueIndex: 0
    });
    expect(deep).toBe("l1/l2/l3/l4/photo.webp");
    expect(deep.split("/").length - 1).toBe(MAX_ZIP_PATH_DEPTH);

    // Max path length capped at 200 characters while preserving extension
    const longTemplate = `${"dir".repeat(20)}/${"sub".repeat(20)}/{name}_${"x".repeat(120)}`;
    const longPath = buildTemplatedOutputPath({
      originalName: "long-filename-sample.png",
      template: longTemplate,
      format: "image/webp",
      queueIndex: 0
    });
    expect(longPath.length).toBeLessThanOrEqual(MAX_ZIP_PATH_LENGTH);
    expect(longPath.endsWith(".webp")).toBe(true);
    expect(longPath.startsWith("/")).toBe(false);
    expect(longPath.includes("\\")).toBe(false);
  });

  it("deduplicates colliding subfolder paths case-insensitively inside the leaf filename", () => {
    expect(
      deduplicateFilenames([
        "2026-12-13/catalog/item.webp",
        "2026-12-13/catalog/item.webp",
        "2026-12-13/CATALOG/ITEM.webp",
        "2026-12-13/other/item.webp",
        "v1.2/noext",
        "v1.2/noext"
      ])
    ).toEqual([
      "2026-12-13/catalog/item.webp",
      "2026-12-13/catalog/item-2.webp",
      "2026-12-13/CATALOG/ITEM-3.webp",
      "2026-12-13/other/item.webp",
      "v1.2/noext",
      "v1.2/noext-2"
    ]);
  });

  it("extracts only the sanitized leaf filename for single-item downloads", () => {
    expect(extractLeafFilename("2026-12-13/ecommerce/product_001.webp")).toBe("product_001.webp");
    expect(extractLeafFilename("a\\b\\shot.png")).toBe("shot.png");
    expect(extractLeafFilename("folder/")).toBe("image");
    expect(extractLeafFilename("../..")).toBe("image");
  });

  it("sanitizes and preserves nested subfolder paths inside createZipBlob", async () => {
    const zipBlob = await createZipBlob([
      { name: "2026-12-13/preset/item_001.webp", blob: new Blob([new TextEncoder().encode("one")]) },
      { name: "2026-12-13/preset/item_001.webp", blob: new Blob([new TextEncoder().encode("two")]) },
      { name: "../../etc/passwd.webp", blob: new Blob([new TextEncoder().encode("three")]) }
    ]);

    const entries = await readZipBlob(zipBlob);
    expect(Array.from(entries.keys())).toEqual([
      "2026-12-13/preset/item_001.webp",
      "2026-12-13/preset/item_001-2.webp",
      "etc/passwd.webp"
    ]);
    expect(sanitizeZipEntryPath("/leading/slash/file.png")).toBe("leading/slash/file.png");
  });
});

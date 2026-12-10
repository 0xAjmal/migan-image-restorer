import { describe, expect, it } from "vitest";
import {
  buildDeterministicOutputName,
  crc32,
  createZipBlob,
  deduplicateFilenames,
  readZipBlob
} from "./zipPackager";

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
  });
});

import { describe, expect, it } from "vitest";
import {
  compactMetadataForPersistence,
  computeCrc32,
  deserializeExtractedMetadata,
  estimateMetadataOverheadBytes,
  extractImageMetadata,
  formatMetadataPolicyStatus,
  injectImageMetadata,
  MAX_PERSISTED_METADATA_BYTES,
  parseExifTiff,
  parseIccDescription,
  parseIptcApp13,
  sanitizeExifTiff,
  serializeExtractedMetadata
} from "./imageMetadata";

const enc = new TextEncoder();

function u16be(v: number): number[] {
  return [(v >>> 8) & 0xff, v & 0xff];
}
function u32be(v: number): number[] {
  return [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
}
function u32le(v: number): number[] {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

/**
 * Builds a valid little-endian or big-endian EXIF TIFF payload with IFD0, Exif Sub-IFD,
 * optional GPS Sub-IFD, and optional Orientation tag.
 */
function buildSyntheticExifTiff(options: {
  le?: boolean;
  make?: string;
  model?: string;
  dateTaken?: string;
  orientation?: number;
  artist?: string;
  copyright?: string;
  includeGps?: boolean;
  focalLength?: [number, number];
  fNumber?: [number, number];
}): Uint8Array {
  const le = options.le ?? true;
  const w16 = (buf: Uint8Array, off: number, val: number) => {
    if (le) {
      buf[off] = val & 0xff;
      buf[off + 1] = (val >>> 8) & 0xff;
    } else {
      buf[off] = (val >>> 8) & 0xff;
      buf[off + 1] = val & 0xff;
    }
  };
  const w32 = (buf: Uint8Array, off: number, val: number) => {
    if (le) {
      buf[off] = val & 0xff;
      buf[off + 1] = (val >>> 8) & 0xff;
      buf[off + 2] = (val >>> 16) & 0xff;
      buf[off + 3] = (val >>> 24) & 0xff;
    } else {
      buf[off] = (val >>> 24) & 0xff;
      buf[off + 1] = (val >>> 16) & 0xff;
      buf[off + 2] = (val >>> 8) & 0xff;
      buf[off + 3] = val & 0xff;
    }
  };

  interface EntrySpec {
    tag: number;
    type: number;
    count: number;
    data: Uint8Array;
  }

  const asciiEntry = (tag: number, str: string): EntrySpec => {
    const bytes = enc.encode(`${str}\0`);
    return { tag, type: 2, count: bytes.length, data: bytes };
  };
  const shortEntry = (tag: number, val: number): EntrySpec => {
    const b = new Uint8Array(2);
    w16(b, 0, val);
    return { tag, type: 3, count: 1, data: b };
  };
  const rationalEntry = (tag: number, num: number, den: number): EntrySpec => {
    const b = new Uint8Array(8);
    w32(b, 0, num);
    w32(b, 4, den);
    return { tag, type: 5, count: 1, data: b };
  };

  const exifSubEntries: EntrySpec[] = [];
  if (options.dateTaken) exifSubEntries.push(asciiEntry(0x9003, options.dateTaken));
  if (options.fNumber) exifSubEntries.push(rationalEntry(0x829d, options.fNumber[0], options.fNumber[1]));
  if (options.focalLength) {
    exifSubEntries.push(rationalEntry(0x920a, options.focalLength[0], options.focalLength[1]));
  }
  exifSubEntries.sort((a, b) => a.tag - b.tag);

  const gpsSubEntries: EntrySpec[] = [];
  if (options.includeGps) {
    gpsSubEntries.push(asciiEntry(0x0001, "N")); // GPSLatitudeRef
    const latBytes = new Uint8Array(24);
    w32(latBytes, 0, 37);
    w32(latBytes, 4, 1);
    w32(latBytes, 8, 46);
    w32(latBytes, 12, 1);
    w32(latBytes, 16, 29);
    w32(latBytes, 20, 1);
    gpsSubEntries.push({ tag: 0x0002, type: 5, count: 3, data: latBytes });
    gpsSubEntries.push(asciiEntry(0x0003, "W")); // GPSLongitudeRef
    gpsSubEntries.sort((a, b) => a.tag - b.tag);
  }

  const ifd0Entries: EntrySpec[] = [];
  if (options.make) ifd0Entries.push(asciiEntry(0x010f, options.make));
  if (options.model) ifd0Entries.push(asciiEntry(0x0110, options.model));
  if (options.orientation !== undefined) ifd0Entries.push(shortEntry(0x0112, options.orientation));
  if (options.artist) ifd0Entries.push(asciiEntry(0x013b, options.artist));
  if (options.copyright) ifd0Entries.push(asciiEntry(0x8298, options.copyright));
  // Placeholders for ExifIFD (0x8769) and GPSIFD (0x8825)
  const hasExifSub = exifSubEntries.length > 0;
  const hasGpsSub = gpsSubEntries.length > 0;
  if (hasExifSub) ifd0Entries.push({ tag: 0x8769, type: 4, count: 1, data: new Uint8Array(4) });
  if (hasGpsSub) ifd0Entries.push({ tag: 0x8825, type: 4, count: 1, data: new Uint8Array(4) });
  ifd0Entries.sort((a, b) => a.tag - b.tag);

  const out = new Uint8Array(4096);
  out[0] = le ? 0x49 : 0x4d;
  out[1] = le ? 0x49 : 0x4d;
  w16(out, 2, 42);
  w32(out, 4, 8);

  let cursor = 8;
  const writeIfd = (entries: EntrySpec[]): { start: number; pointerPositions: Map<number, number> } => {
    const start = cursor;
    const pointerPositions = new Map<number, number>();
    w16(out, cursor, entries.length);
    cursor += 2;
    const tableStart = cursor;
    cursor += entries.length * 12 + 4; // entries + nextIFD=0

    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const pos = tableStart + i * 12;
      w16(out, pos, e.tag);
      w16(out, pos + 2, e.type);
      w32(out, pos + 4, e.count);
      if (e.tag === 0x8769 || e.tag === 0x8825) {
        pointerPositions.set(e.tag, pos + 8);
      } else if (e.data.length <= 4) {
        out.set(e.data, pos + 8);
      } else {
        if ((cursor & 1) !== 0) cursor += 1;
        w32(out, pos + 8, cursor);
        out.set(e.data, cursor);
        cursor += e.data.length;
      }
    }
    return { start, pointerPositions };
  };

  const ifd0 = writeIfd(ifd0Entries);
  if (hasExifSub) {
    if ((cursor & 1) !== 0) cursor += 1;
    const sub = writeIfd(exifSubEntries);
    w32(out, ifd0.pointerPositions.get(0x8769)!, sub.start);
  }
  if (hasGpsSub) {
    if ((cursor & 1) !== 0) cursor += 1;
    const gps = writeIfd(gpsSubEntries);
    w32(out, ifd0.pointerPositions.get(0x8825)!, gps.start);
  }

  return out.slice(0, cursor);
}

/** Builds a minimal valid ICC v2 profile with a `'desc'` description tag. */
function buildSyntheticIccProfile(description: string, extraPaddingBytes = 0): Uint8Array {
  const descAscii = enc.encode(`${description}\0`);
  const descTagSize = 12 + descAscii.length + 12;
  const headerAndTableSize = 128 + 4 + 12; // header + tagCount + 1 tag entry
  const totalSize = headerAndTableSize + descTagSize + extraPaddingBytes;
  const icc = new Uint8Array(totalSize);
  // Size
  icc.set(u32be(totalSize), 0);
  // 'acsp' signature at offset 36
  icc.set(enc.encode("acsp"), 36);
  // Tag count = 1 at offset 128
  icc.set(u32be(1), 128);
  // Tag entry: 'desc', offset, size
  icc.set(enc.encode("desc"), 132);
  icc.set(u32be(headerAndTableSize), 136);
  icc.set(u32be(descTagSize), 140);
  // 'desc' tag payload
  icc.set(enc.encode("desc"), headerAndTableSize);
  icc.set(u32be(descAscii.length), headerAndTableSize + 8);
  icc.set(descAscii, headerAndTableSize + 12);
  return icc;
}

/** Builds a minimal Photoshop APP13 IPTC payload with By-line (2:80) and Copyright (2:116). */
function buildSyntheticIptcApp13(byline: string, copyright: string): Uint8Array {
  const mkDataset = (dataset: number, text: string) => {
    const b = enc.encode(text);
    return new Uint8Array([0x1c, 0x02, dataset, ...u16be(b.length), ...b]);
  };
  const iim = concatBytes(mkDataset(80, byline), mkDataset(116, copyright));
  const header = enc.encode("Photoshop 3.0\0");
  const bim = concatBytes(
    enc.encode("8BIM"),
    new Uint8Array([0x04, 0x04, 0x00, 0x00]), // resource ID 0x0404 + empty Pascal name (padded)
    new Uint8Array(u32be(iim.length)),
    iim,
    (iim.length & 1) !== 0 ? new Uint8Array([0]) : new Uint8Array(0)
  );
  return concatBytes(header, bim);
}

/** Builds a minimal valid JPEG byte stream (SOI + APP0 + SOS + EOI). */
function buildMinimalJpeg(): Uint8Array {
  const app0Payload = enc.encode("JFIF\0\x01\x01\x00\x00\x01\x00\x01\x00\x00");
  return concatBytes(
    new Uint8Array([0xff, 0xd8]),
    new Uint8Array([0xff, 0xe0, ...u16be(app0Payload.length + 2)]),
    app0Payload,
    new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9])
  );
}

/** Builds a minimal valid PNG byte stream (signature + IHDR + IDAT + IEND) with valid CRCs. */
function buildMinimalPng(): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const mkChunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    out.set(u32be(data.length), 0);
    out.set(enc.encode(type), 4);
    out.set(data, 8);
    out.set(u32be(computeCrc32(out, 4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = new Uint8Array([...u32be(16), ...u32be(12), 8, 2, 0, 0, 0]);
  const idat = new Uint8Array([0x78, 0x01, 0x01, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01]);
  return concatBytes(sig, mkChunk("IHDR", ihdr), mkChunk("IDAT", idat), mkChunk("IEND", new Uint8Array(0)));
}

/** Builds a minimal valid simple lossy WebP (`RIFF....WEBP` + `VP8 ` keyframe). */
function buildMinimalWebp(width = 320, height = 240): Uint8Array {
  const vp8Data = new Uint8Array(13); // odd length to also test RIFF even-byte padding!
  vp8Data[0] = 0x10; // keyframe (bit 0 = 0)
  vp8Data[3] = 0x9d;
  vp8Data[4] = 0x01;
  vp8Data[5] = 0x2a;
  vp8Data[6] = width & 0xff;
  vp8Data[7] = (width >>> 8) & 0x3f;
  vp8Data[8] = height & 0xff;
  vp8Data[9] = (height >>> 8) & 0x3f;

  const vp8Chunk = concatBytes(
    enc.encode("VP8 "),
    new Uint8Array(u32le(vp8Data.length)),
    vp8Data,
    new Uint8Array([0]) // pad odd length
  );
  return concatBytes(
    enc.encode("RIFF"),
    new Uint8Array(u32le(4 + vp8Chunk.length)),
    enc.encode("WEBP"),
    vp8Chunk
  );
}

describe("imageMetadata pipeline", () => {
  it("parses EXIF (LE & BE), ICC, IPTC, XMP and scrubs GPS while resetting Orientation to 1 on JPEG round-trip", async () => {
    for (const le of [true, false]) {
      const exif = buildSyntheticExifTiff({
        le,
        make: "Fujifilm",
        model: "X-T5",
        dateTaken: "2024:08:14 17:42:10",
        orientation: 6,
        focalLength: [35, 1],
        fNumber: [14, 10],
        includeGps: true
      });
      const icc = buildSyntheticIccProfile("Display P3");
      const iptc = buildSyntheticIptcApp13("A. Rivera", "CC BY-NC");
      const xmp = enc.encode(
        `<x:xmpmeta><rdf:RDF><rdf:Description exif:GPSLatitude="37,46.48N" exif:GPSLongitude="122,25.16W"><dc:creator><rdf:Seq><rdf:li>A. Rivera</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>`
      );

      // Inject into minimal JPEG with preserve_all to create our realistic source photo
      const seedMeta = await extractImageMetadata(buildMinimalJpeg(), "image/jpeg");
      expect(seedMeta).not.toBeNull();
      const sourceInjected = await injectImageMetadata(
        new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" }),
        "image/jpeg",
        {
          sourceFormat: "image/jpeg",
          exif,
          icc,
          iptc,
          xmp,
          summary: {
            hasGps: true,
            hasExif: true,
            hasIptc: true,
            hasIcc: true,
            hasXmp: true
          },
          totalBytes: exif.length + icc.length + iptc.length + xmp.length
        },
        "preserve_all"
      );
      expect(sourceInjected.injected).toBe(true);

      // 1. Extract from source JPEG
      const extracted = await extractImageMetadata(sourceInjected.blob, "image/jpeg");
      expect(extracted).not.toBeNull();
      expect(extracted!.summary.camera).toBe("Fujifilm X-T5 · 35mm f/1.4");
      expect(extracted!.summary.dateTaken).toBe("2024-08-14 17:42:10");
      expect(extracted!.summary.colorProfile).toBe("Display P3 (ICC)");
      expect(extracted!.summary.attribution).toBe("A. Rivera · CC BY-NC");
      expect(extracted!.summary.hasGps).toBe(true);
      expect(extracted!.summary.hasExif).toBe(true);
      expect(extracted!.summary.hasIptc).toBe(true);
      expect(extracted!.summary.hasIcc).toBe(true);

      // Verify raw EXIF orientation was 6 before sanitize (and became 1 after inject)
      expect(parseExifTiff(exif).orientation).toBe(6);
      expect(extracted!.summary.orientation).toBe(1);

      // 2. Re-inject under Strip GPS / Preserve Safe
      const safeOut = await injectImageMetadata(
        new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" }),
        "image/jpeg",
        { ...extracted!, exif }, // use original orientation=6 + GPS exif
        "strip_gps"
      );
      expect(safeOut.injected).toBe(true);
      expect(safeOut.fallbackNotice).toBeUndefined();

      const reExtractedSafe = await extractImageMetadata(safeOut.blob, "image/jpeg");
      expect(reExtractedSafe!.summary.camera).toBe("Fujifilm X-T5 · 35mm f/1.4");
      expect(reExtractedSafe!.summary.dateTaken).toBe("2024-08-14 17:42:10");
      expect(reExtractedSafe!.summary.colorProfile).toBe("Display P3 (ICC)");
      expect(reExtractedSafe!.summary.attribution).toBe("A. Rivera · CC BY-NC");
      expect(reExtractedSafe!.summary.hasGps).toBe(false);
      expect(reExtractedSafe!.summary.orientation).toBe(1);

      // Confirm GPS strings are completely absent from output bytes
      const safeText = new TextDecoder("latin1").decode(new Uint8Array(await safeOut.blob.arrayBuffer()));
      expect(safeText).not.toContain("GPSLatitude");
      expect(safeText).not.toContain("GPSLongitude");

      // 3. Re-inject under Strip All
      const cleanBlob = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });
      const strippedOut = await injectImageMetadata(cleanBlob, "image/jpeg", extracted!, "strip_all");
      expect(strippedOut.injected).toBe(false);
      expect(strippedOut.blob.size).toBe(cleanBlob.size);
    }
  });

  it("splits and reassembles large multi-chunk ICC profiles in JPEG APP2", async () => {
    const bigIcc = buildSyntheticIccProfile("Wide Gamut Pro", 70_000); // > 65519 bytes -> 2 APP2 chunks
    expect(parseIccDescription(bigIcc)).toBe("Wide Gamut Pro");

    const injected = await injectImageMetadata(
      new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" }),
      "image/jpeg",
      {
        sourceFormat: "image/jpeg",
        icc: bigIcc,
        summary: { hasGps: false, hasExif: false, hasIptc: false, hasIcc: true, hasXmp: false },
        totalBytes: bigIcc.length
      },
      "strip_gps"
    );
    expect(injected.injected).toBe(true);

    const extracted = await extractImageMetadata(injected.blob, "image/jpeg");
    expect(extracted?.icc?.byteLength).toBe(bigIcc.byteLength);
    expect(extracted?.summary.colorProfile).toBe("Wide Gamut Pro (ICC)");
  });

  it("injects and extracts PNG eXIf, iCCP, iTXt, and tEXt chunks with valid CRC-32 before IDAT", async () => {
    const exif = buildSyntheticExifTiff({
      make: "Sony",
      model: "ILCE-7M4",
      dateTaken: "2025:01:20 09:15:00",
      orientation: 8,
      includeGps: true
    });
    const icc = buildSyntheticIccProfile("Display P3");
    const xmp = enc.encode(
      `<x:xmpmeta><rdf:RDF><rdf:Description exif:GPSLatitude="40,0N"><dc:rights><rdf:Alt><rdf:li>Studio Archive</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>`
    );

    const injected = await injectImageMetadata(
      new Blob([buildMinimalPng().buffer as ArrayBuffer], { type: "image/png" }),
      "image/png",
      {
        sourceFormat: "image/png",
        exif,
        icc,
        iccName: "Display P3",
        xmp,
        pngTextChunks: [{ keyword: "Author", text: "M. Chen", type: "tEXt" }],
        summary: { hasGps: true, hasExif: true, hasIptc: false, hasIcc: true, hasXmp: true },
        totalBytes: exif.length + icc.length + xmp.length
      },
      "strip_gps"
    );
    expect(injected.injected).toBe(true);

    // Verify every PNG chunk CRC-32 and verify iCCP/eXIf precede IDAT
    const bytes = new Uint8Array(await injected.blob.arrayBuffer());
    const dv = new DataView(bytes.buffer);
    const chunkTypes: string[] = [];
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const len = dv.getUint32(pos, false);
      const type = new TextDecoder("latin1").decode(bytes.subarray(pos + 4, pos + 8));
      const storedCrc = dv.getUint32(pos + 8 + len, false);
      const actualCrc = computeCrc32(bytes, pos + 4, pos + 8 + len);
      expect(storedCrc).toBe(actualCrc);
      chunkTypes.push(type);
      pos += 12 + len;
    }
    expect(chunkTypes.indexOf("iCCP")).toBeGreaterThan(0);
    expect(chunkTypes.indexOf("iCCP")).toBeLessThan(chunkTypes.indexOf("IDAT"));
    expect(chunkTypes.indexOf("eXIf")).toBeLessThan(chunkTypes.indexOf("IDAT"));

    // Round-trip extraction
    const extracted = await extractImageMetadata(injected.blob, "image/png");
    expect(extracted?.summary.camera).toBe("Sony ILCE-7M4");
    expect(extracted?.summary.dateTaken).toBe("2025-01-20 09:15:00");
    expect(extracted?.summary.colorProfile).toBe("Display P3 (ICC)");
    expect(extracted?.summary.attribution).toBe("M. Chen · Studio Archive");
    expect(extracted?.summary.hasGps).toBe(false);
    expect(extracted?.summary.orientation).toBe(1);
  });

  it("upgrades simple WebP to VP8X with valid RIFF framing, padding, and metadata round-trip", async () => {
    const exif = buildSyntheticExifTiff({
      make: "Nikon",
      model: "Z8",
      dateTaken: "2025:05:11 14:22:00",
      orientation: 3,
      includeGps: true
    });
    const icc = buildSyntheticIccProfile("Adobe RGB (1998)");
    const xmp = enc.encode(`<x:xmpmeta><rdf:RDF><rdf:Description/></rdf:RDF></x:xmpmeta>`);

    const injected = await injectImageMetadata(
      new Blob([buildMinimalWebp(640, 480).buffer as ArrayBuffer], { type: "image/webp" }),
      "image/webp",
      {
        sourceFormat: "image/webp",
        exif,
        icc,
        xmp,
        summary: { hasGps: true, hasExif: true, hasIptc: false, hasIcc: true, hasXmp: true },
        totalBytes: exif.length + icc.length + xmp.length
      },
      "strip_gps"
    );
    expect(injected.injected).toBe(true);

    const bytes = new Uint8Array(await injected.blob.arrayBuffer());
    const dv = new DataView(bytes.buffer);
    expect(new TextDecoder("latin1").decode(bytes.subarray(0, 4))).toBe("RIFF");
    expect(dv.getUint32(4, true)).toBe(bytes.length - 8);
    expect(new TextDecoder("latin1").decode(bytes.subarray(8, 12))).toBe("WEBP");
    // First chunk must be VP8X with ICCP (0x20), EXIF (0x08), XMP (0x04) flags
    expect(new TextDecoder("latin1").decode(bytes.subarray(12, 16))).toBe("VP8X");
    expect(bytes[20] & (0x20 | 0x08 | 0x04)).toBe(0x20 | 0x08 | 0x04);
    const vp8xW = (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1;
    const vp8xH = (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1;
    expect(vp8xW).toBe(640);
    expect(vp8xH).toBe(480);

    // Round-trip extraction
    const extracted = await extractImageMetadata(injected.blob, "image/webp");
    expect(extracted?.summary.camera).toBe("Nikon Z8");
    expect(extracted?.summary.dateTaken).toBe("2025-05-11 14:22:00");
    expect(extracted?.summary.colorProfile).toBe("Adobe RGB (1998) (ICC)");
    expect(extracted?.summary.hasGps).toBe(false);
    expect(extracted?.summary.orientation).toBe(1);
  });

  it("compacts oversized metadata to stay within the 256 KB persistence budget and round-trips serialization", () => {
    const hugeXmp = new Uint8Array(300 * 1024);
    hugeXmp.fill(0x20);
    const exif = buildSyntheticExifTiff({ make: "Leica", model: "Q3", orientation: 1 });
    const compacted = compactMetadataForPersistence({
      sourceFormat: "image/jpeg",
      exif,
      xmp: hugeXmp,
      summary: { camera: "Leica Q3", hasGps: false, hasExif: true, hasIptc: false, hasIcc: false, hasXmp: true },
      totalBytes: exif.length + hugeXmp.length
    });

    expect(compacted.totalBytes).toBeLessThanOrEqual(MAX_PERSISTED_METADATA_BYTES);
    expect(compacted.truncated).toBe(true);
    expect(compacted.exif).toBeDefined();
    expect(compacted.xmp).toBeUndefined();

    const serialized = serializeExtractedMetadata(compacted);
    const restored = deserializeExtractedMetadata(serialized);
    expect(restored).toBeDefined();
    expect(restored!.summary.camera).toBe("Leica Q3");
    expect(restored!.exif?.byteLength).toBe(exif.byteLength);
  });

  it("falls back safely to the clean canvas blob with an inline notice when metadata is malformed", async () => {
    const badExif = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe]);
    expect(() => sanitizeExifTiff(badExif, { stripGps: true, resetOrientation: true })).toThrow();

    const cleanBlob = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });
    const res = await injectImageMetadata(
      cleanBlob,
      "image/jpeg",
      {
        sourceFormat: "image/jpeg",
        exif: badExif,
        summary: { hasGps: false, hasExif: false, hasIptc: false, hasIcc: false, hasXmp: false },
        totalBytes: badExif.length,
        malformed: true
      },
      "strip_gps"
    );

    expect(res.injected).toBe(false);
    expect(res.blob).toBe(cleanBlob);
    expect(res.fallbackNotice).toContain("malformed");
  });

  it("estimates metadata overhead accurately and formats dynamic policy status text", () => {
    const exif = buildSyntheticExifTiff({ make: "Canon", model: "R5", includeGps: true });
    const icc = buildSyntheticIccProfile("Display P3");
    const meta = {
      sourceFormat: "image/jpeg",
      exif,
      icc,
      summary: {
        camera: "Canon R5",
        colorProfile: "Display P3 (ICC)",
        hasGps: true,
        hasExif: true,
        hasIptc: false,
        hasIcc: true,
        hasXmp: false
      },
      totalBytes: exif.length + icc.length
    };

    expect(estimateMetadataOverheadBytes(meta, "image/jpeg", "strip_all")).toBe(0);
    expect(estimateMetadataOverheadBytes(meta, "image/jpeg", "strip_gps")).toBeGreaterThan(0);
    expect(estimateMetadataOverheadBytes(meta, "image/webp", "strip_gps")).toBeGreaterThan(0);

    expect(formatMetadataPolicyStatus(meta, "strip_gps", "image/jpeg")).toBe(
      "Preserving EXIF & Display P3 ICC · GPS stripped."
    );
    expect(formatMetadataPolicyStatus(meta, "preserve_all", "image/jpeg")).toBe(
      "Preserving EXIF & Display P3 ICC & GPS coordinates."
    );
    expect(formatMetadataPolicyStatus(meta, "strip_all", "image/jpeg")).toBe(
      "Stripping all EXIF, IPTC, XMP & ICC metadata."
    );
  });

  it("patches existing JPEG APP0 JFIF density to 300 DPI even when source metadata is absent or policy is strip_all", async () => {
    const jpeg = buildMinimalJpeg();
    const res = await injectImageMetadata(
      new Blob([jpeg.buffer as ArrayBuffer], { type: "image/jpeg" }),
      "image/jpeg",
      null,
      "strip_all",
      { dpi: 300 }
    );

    expect(res.injected).toBe(true);
    const out = new Uint8Array(await res.blob.arrayBuffer());
    // SOI (0..1) + APP0 marker (2..3) + length (4..5) + "JFIF\0" (6..10) + ver (11..12) + units (13) + Xdensity (14..15) + Ydensity (16..17)
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(out[2]).toBe(0xff);
    expect(out[3]).toBe(0xe0);
    expect(out[13]).toBe(1); // units = dots per inch
    expect((out[14] << 8) | out[15]).toBe(300); // Xdensity
    expect((out[16] << 8) | out[17]).toBe(300); // Ydensity

    // Ensure no EXIF/APP1 was injected under strip_all
    const extracted = await extractImageMetadata(out, "image/jpeg");
    expect(extracted?.summary.hasExif).toBe(false);
    expect(extracted?.summary.hasGps).toBe(false);
  });

  it("synthesizes a valid JPEG APP0 JFIF segment when absent and updates EXIF resolution tags when EXIF is preserved", async () => {
    // Minimal JPEG without APP0 (SOI + SOS + EOI)
    const noApp0Jpeg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00,
      0xff, 0xd9
    ]);

    const exifWithGps = buildSyntheticExifTiff({
      le: true,
      make: "Nikon",
      model: "Z8",
      includeGps: true
    });

    // Under strip_all: synthesizes JFIF 300 DPI and strips all EXIF/GPS
    const stripped = await injectImageMetadata(
      new Blob([noApp0Jpeg.buffer as ArrayBuffer], { type: "image/jpeg" }),
      "image/jpeg",
      {
        sourceFormat: "image/jpeg",
        exif: exifWithGps,
        summary: { camera: "Nikon Z8", hasGps: true, hasExif: true, hasIptc: false, hasIcc: false, hasXmp: false },
        totalBytes: exifWithGps.length
      },
      "strip_all",
      { dpi: 300 }
    );
    const strippedOut = new Uint8Array(await stripped.blob.arrayBuffer());
    expect(strippedOut[2]).toBe(0xff);
    expect(strippedOut[3]).toBe(0xe0);
    expect(strippedOut[13]).toBe(1);
    expect((strippedOut[14] << 8) | strippedOut[15]).toBe(300);
    expect((strippedOut[16] << 8) | strippedOut[17]).toBe(300);
    const strippedMeta = await extractImageMetadata(strippedOut, "image/jpeg");
    expect(strippedMeta?.summary.hasExif).toBe(false);
    expect(strippedMeta?.summary.hasGps).toBe(false);

    // Under strip_gps: synthesizes JFIF 300 DPI, preserves camera, strips GPS, and writes EXIF resolution tags
    const safe = await injectImageMetadata(
      new Blob([noApp0Jpeg.buffer as ArrayBuffer], { type: "image/jpeg" }),
      "image/jpeg",
      {
        sourceFormat: "image/jpeg",
        exif: exifWithGps,
        summary: { camera: "Nikon Z8", hasGps: true, hasExif: true, hasIptc: false, hasIcc: false, hasXmp: false },
        totalBytes: exifWithGps.length
      },
      "strip_gps",
      { dpi: 300 }
    );
    const safeOut = new Uint8Array(await safe.blob.arrayBuffer());
    expect(safeOut[2]).toBe(0xff);
    expect(safeOut[3]).toBe(0xe0);
    expect((safeOut[14] << 8) | safeOut[15]).toBe(300);

    const safeMeta = await extractImageMetadata(safeOut, "image/jpeg");
    expect(safeMeta?.summary.camera).toBe("Nikon Z8");
    expect(safeMeta?.summary.hasGps).toBe(false);
    expect(safeMeta?.exif).toBeDefined();

    // Verify EXIF IFD0 contains XResolution (0x011a)=300/1, YResolution (0x011b)=300/1, ResolutionUnit (0x0128)=2
    const tiff = safeMeta!.exif!;
    const le = tiff[0] === 0x49 && tiff[1] === 0x49;
    expect(le).toBe(true);
    const ifd0Off = tiff[4] | (tiff[5] << 8) | (tiff[6] << 16) | (tiff[7] << 24);
    const entryCount = tiff[ifd0Off] | (tiff[ifd0Off + 1] << 8);
    const foundTags = new Map<number, { type: number; valOrOff: number }>();
    for (let i = 0; i < entryCount; i++) {
      const p = ifd0Off + 2 + i * 12;
      const tag = tiff[p] | (tiff[p + 1] << 8);
      const type = tiff[p + 2] | (tiff[p + 3] << 8);
      const valOrOff = tiff[p + 8] | (tiff[p + 9] << 8) | (tiff[p + 10] << 16) | (tiff[p + 11] << 24);
      foundTags.set(tag, { type, valOrOff });
    }
    expect(foundTags.has(0x011a)).toBe(true);
    expect(foundTags.has(0x011b)).toBe(true);
    expect((foundTags.get(0x0128)?.valOrOff ?? 0) & 0xffff).toBe(2);
    const xOff = foundTags.get(0x011a)!.valOrOff;
    const xNum = tiff[xOff] | (tiff[xOff + 1] << 8) | (tiff[xOff + 2] << 16) | (tiff[xOff + 3] << 24);
    const xDen = tiff[xOff + 4] | (tiff[xOff + 5] << 8) | (tiff[xOff + 6] << 16) | (tiff[xOff + 7] << 24);
    expect(xNum).toBe(300);
    expect(xDen).toBe(1);
  });

  it("writes a valid PNG pHYs chunk with 11811 px/m at 300 DPI even under strip_all and replaces any existing pHYs chunk", async () => {
    const png = buildMinimalPng();
    const res = await injectImageMetadata(
      new Blob([png.buffer as ArrayBuffer], { type: "image/png" }),
      "image/png",
      null,
      "strip_all",
      { dpi: 300 }
    );
    expect(res.injected).toBe(true);
    const out = new Uint8Array(await res.blob.arrayBuffer());

    // Walk chunks to find pHYs and validate CRC
    const findPhysChunks = (bytes: Uint8Array) => {
      const found: Array<{ xPpm: number; yPpm: number; unit: number; crcValid: boolean }> = [];
      let pos = 8;
      while (pos + 12 <= bytes.length) {
        const len =
          ((bytes[pos] << 24) | (bytes[pos + 1] << 16) | (bytes[pos + 2] << 8) | bytes[pos + 3]) >>> 0;
        const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
        const dataStart = pos + 8;
        const dataEnd = dataStart + len;
        if (type === "pHYs" && len === 9) {
          const xPpm =
            ((bytes[dataStart] << 24) |
              (bytes[dataStart + 1] << 16) |
              (bytes[dataStart + 2] << 8) |
              bytes[dataStart + 3]) >>> 0;
          const yPpm =
            ((bytes[dataStart + 4] << 24) |
              (bytes[dataStart + 5] << 16) |
              (bytes[dataStart + 6] << 8) |
              bytes[dataStart + 7]) >>> 0;
          const unit = bytes[dataStart + 8];
          const storedCrc =
            ((bytes[dataEnd] << 24) |
              (bytes[dataEnd + 1] << 16) |
              (bytes[dataEnd + 2] << 8) |
              bytes[dataEnd + 3]) >>> 0;
          const computedCrc = computeCrc32(bytes, pos + 4, dataEnd);
          found.push({ xPpm, yPpm, unit, crcValid: storedCrc === computedCrc });
        }
        pos = dataEnd + 4;
      }
      return found;
    };

    const chunks300 = findPhysChunks(out);
    expect(chunks300).toEqual([{ xPpm: 11811, yPpm: 11811, unit: 1, crcValid: true }]);

    // Re-injecting at 600 DPI replaces the existing pHYs chunk rather than duplicating it
    const res600 = await injectImageMetadata(
      res.blob,
      "image/png",
      null,
      "strip_all",
      { dpi: 600 }
    );
    const out600 = new Uint8Array(await res600.blob.arrayBuffer());
    const chunks600 = findPhysChunks(out600);
    expect(chunks600).toEqual([{ xPpm: 23622, yPpm: 23622, unit: 1, crcValid: true }]);
  });

  it("rejects malformed extended IPTC lengths (bit 31 set and zero-byte extended length) without hanging and preserves valid extended datasets", async () => {
    const wrapIimInApp13 = (iim: Uint8Array): Uint8Array =>
      concatBytes(
        enc.encode("Photoshop 3.0\0"),
        enc.encode("8BIM"),
        new Uint8Array([0x04, 0x04, 0x00, 0x00]),
        new Uint8Array(u32be(iim.length)),
        iim,
        (iim.length & 1) !== 0 ? new Uint8Array([0]) : new Uint8Array(0)
      );

    const wrapApp13InJpeg = (app13: Uint8Array): Uint8Array =>
      concatBytes(
        new Uint8Array([0xff, 0xd8]),
        new Uint8Array([0xff, 0xed, ...u16be(app13.length + 2)]),
        app13,
        new Uint8Array([0xff, 0xd9])
      );

    // 1. 4-byte extended length with bit 31 set (0xFFFFFFF7 -> signed -9 previously caused an infinite loop)
    const negativeSignedExtIptc = new Uint8Array([0x1c, 0x02, 0x50, 0x80, 0x04, 0xff, 0xff, 0xff, 0xf7]);
    const negativeApp13 = wrapIimInApp13(negativeSignedExtIptc);
    expect(parseIptcApp13(negativeApp13)).toEqual({});

    const maliciousJpeg = wrapApp13InJpeg(negativeApp13);
    const maliciousMeta = await extractImageMetadata(maliciousJpeg, "image/jpeg");
    expect(maliciousMeta).not.toBeNull();
    expect(maliciousMeta!.summary.hasIptc).toBe(true);
    expect(maliciousMeta!.summary.attribution).toBeUndefined();

    // 2. Zero-byte extended length (0x8000 -> lenBytes === 0) must be rejected cleanly
    const trailingByline = enc.encode("ShouldNotParse");
    const zeroLenBytesIptc = concatBytes(
      new Uint8Array([0x1c, 0x02, 0x50, 0x80, 0x00]),
      new Uint8Array([0x1c, 0x02, 0x50, ...u16be(trailingByline.length)]),
      trailingByline
    );
    expect(parseIptcApp13(wrapIimInApp13(zeroLenBytesIptc))).toEqual({});

    // 3. Valid extended-length IPTC datasets (both 1-byte and 4-byte extended lengths) continue parsing
    const bylineBytes = enc.encode("Extended Byline");
    const creditBytes = enc.encode("Extended Credit");
    const copyrightBytes = enc.encode("Extended Copyright");
    const validExtendedIptc = concatBytes(
      new Uint8Array([0x1c, 0x02, 0x50, 0x80, 0x01, bylineBytes.length]),
      bylineBytes,
      new Uint8Array([0x1c, 0x02, 0x6e, 0x80, 0x04, ...u32be(creditBytes.length)]),
      creditBytes,
      new Uint8Array([0x1c, 0x02, 0x74, 0x80, 0x02, ...u16be(copyrightBytes.length)]),
      copyrightBytes
    );
    expect(parseIptcApp13(wrapIimInApp13(validExtendedIptc))).toEqual({
      byline: "Extended Byline",
      credit: "Extended Credit",
      copyright: "Extended Copyright"
    });

    // 4. Benign IPTC data in minimal JPEG extracts summary.attribution === "Test"
    const testByline = enc.encode("Test");
    const benignIptc = concatBytes(
      new Uint8Array([0x1c, 0x02, 0x50, ...u16be(testByline.length)]),
      testByline
    );
    const benignJpeg = wrapApp13InJpeg(wrapIimInApp13(benignIptc));
    const benignMeta = await extractImageMetadata(benignJpeg, "image/jpeg");
    expect(benignMeta?.summary.attribution).toBe("Test");
  });
});

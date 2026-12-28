import { describe, expect, it, vi } from "vitest";
import {
  applyMetadataOverrides,
  compactMetadataForPersistence,
  computeCrc32,
  countAuthoredMetadataTags,
  DEFAULT_METADATA_POLICY,
  deserializeExtractedMetadata,
  estimateMetadataOverheadBytes,
  extractImageMetadata,
  formatMetadataPolicyDescription,
  formatMetadataPolicyStatus,
  injectImageMetadata,
  MAX_PERSISTED_METADATA_BYTES,
  MAX_PNG_ZLIB_INFLATE_BYTES,
  parseExifTiff,
  parseIccDescription,
  parseIptcApp13,
  sanitizeExifTiff,
  scrubXmpGps,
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

/** Builds a single PNG chunk with valid CRC-32. */
function buildPngChunkForTest(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  out.set(u32be(data.length), 0);
  out.set(enc.encode(type), 4);
  out.set(data, 8);
  out.set(u32be(computeCrc32(out, 4, 8 + data.length)), 8 + data.length);
  return out;
}

/** Builds a minimal valid PNG byte stream (signature + IHDR + optional extra chunks + IDAT + IEND) with valid CRCs. */
function buildMinimalPng(extraChunks: Uint8Array[] = []): Uint8Array {
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = new Uint8Array([...u32be(16), ...u32be(12), 8, 2, 0, 0, 0]);
  const idat = new Uint8Array([0x78, 0x01, 0x01, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01]);
  return concatBytes(
    sig,
    buildPngChunkForTest("IHDR", ihdr),
    ...extraChunks,
    buildPngChunkForTest("IDAT", idat),
    buildPngChunkForTest("IEND", new Uint8Array(0))
  );
}

function buildPngTextChunk(keyword: string, text: string): Uint8Array {
  const kw = enc.encode(keyword);
  const txt = enc.encode(text);
  const data = new Uint8Array(kw.length + 1 + txt.length);
  data.set(kw, 0);
  data[kw.length] = 0;
  data.set(txt, kw.length + 1);
  return buildPngChunkForTest("tEXt", data);
}

function buildPngItxtChunk(keyword: string, text: string): Uint8Array {
  const kw = enc.encode(keyword);
  const txt = enc.encode(text);
  const data = new Uint8Array(kw.length + 5 + txt.length);
  data.set(kw, 0);
  // \0, compFlag=0, compMethod=0, langTag="", \0, translatedKw="", \0
  data.set(txt, kw.length + 5);
  return buildPngChunkForTest("iTXt", data);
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
    expect(formatMetadataPolicyDescription("strip_gps", "image/avif")).toBe(
      "AVIF exports clean pixels without re-injected EXIF or IPTC metadata."
    );
    expect(formatMetadataPolicyDescription("preserve_all", "image/avif")).toBe(
      "AVIF exports clean pixels without re-injected EXIF or IPTC metadata."
    );
    expect(formatMetadataPolicyStatus(meta, "strip_gps", "image/avif")).toBe(
      "AVIF output · clean pixels without embedded metadata."
    );
    expect(formatMetadataPolicyStatus(meta, "preserve_all", "image/avif")).toBe(
      "AVIF output · clean pixels without embedded metadata."
    );
    expect(estimateMetadataOverheadBytes(meta, "image/avif", "preserve_all")).toBe(0);
  });

  it("extracts EXIF, camera, lens, and ICC metadata from standalone TIFF and TIFF-based RAW files", async () => {
    const rawTiff = buildSyntheticExifTiff({
      le: true,
      make: "Sony",
      model: "ILCE-7RM5",
      dateTaken: "2025:06:12 14:30:00",
      focalLength: [50, 1],
      fNumber: [18, 10],
      artist: "Ansel",
      copyright: "Studio",
      includeGps: true
    });

    const extractedTiff = await extractImageMetadata(rawTiff, "image/tiff");
    expect(extractedTiff).not.toBeNull();
    expect(extractedTiff!.sourceFormat).toBe("image/tiff");
    expect(extractedTiff!.summary.hasExif).toBe(true);
    expect(extractedTiff!.summary.camera).toContain("Sony ILCE-7RM5");
    expect(extractedTiff!.summary.camera).toContain("50mm");
    expect(extractedTiff!.summary.camera).toContain("f/1.8");
    expect(extractedTiff!.summary.hasGps).toBe(true);
    expect(extractedTiff!.summary.attribution).toContain("Ansel");

    // TIFF-based RAW (e.g. Sony ARW / Adobe DNG / Canon CR2 / Nikon NEF)
    const extractedRaw = await extractImageMetadata(rawTiff, "image/x-sony-arw");
    expect(extractedRaw).not.toBeNull();
    expect(extractedRaw!.sourceFormat).toBe("image/x-sony-arw");
    expect(extractedRaw!.summary.camera).toContain("Sony ILCE-7RM5");
    expect(extractedRaw!.exif).toBeDefined();

    // Extracted EXIF survives JPEG export injection with GPS stripped
    const minimalJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    const jpegBlob = new Blob([minimalJpeg], { type: "image/jpeg" });
    const injected = await injectImageMetadata(jpegBlob, "image/jpeg", extractedRaw!, "strip_gps");
    expect(injected.injected).toBe(true);
    const reExtracted = await extractImageMetadata(injected.blob, "image/jpeg");
    expect(reExtracted?.summary.camera).toContain("Sony ILCE-7RM5");
    expect(reExtracted?.summary.hasGps).toBe(false);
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

  async function deflateBytes(raw: Uint8Array): Promise<Uint8Array> {
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    const stream = new Blob([copy.buffer]).stream().pipeThrough(new CompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
    const out = new Uint8Array(12 + data.length);
    out.set(u32be(data.length), 0);
    out.set(enc.encode(type), 4);
    out.set(data, 8);
    out.set(u32be(computeCrc32(out, 4, 8 + data.length)), 8 + data.length);
    return out;
  }

  function build1x1PngWithChunks(extraChunks: Uint8Array[]): Uint8Array {
    const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = new Uint8Array([...u32be(1), ...u32be(1), 8, 2, 0, 0, 0]);
    const idat = new Uint8Array([0x78, 0x01, 0x01, 0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x01]);
    return concatBytes(
      sig,
      buildPngChunk("IHDR", ihdr),
      ...extraChunks,
      buildPngChunk("IDAT", idat),
      buildPngChunk("IEND", new Uint8Array(0))
    );
  }

  function buildIccpChunk(profileName: string, compressedPayload: Uint8Array): Uint8Array {
    return buildPngChunk(
      "iCCP",
      concatBytes(enc.encode(profileName), new Uint8Array([0, 0]), compressedPayload)
    );
  }

  function buildCompressedItxtChunk(keyword: string, compressedPayload: Uint8Array): Uint8Array {
    return buildPngChunk(
      "iTXt",
      concatBytes(enc.encode(keyword), new Uint8Array([0, 1, 0, 0, 0]), compressedPayload)
    );
  }

  it("parses valid compressed PNG iCCP and iTXt chunks within the decompression limit", async () => {
    const icc = buildSyntheticIccProfile("Wide Gamut CMYK", 512 * 1024);
    const xmpXml = `<x:xmpmeta><rdf:RDF><rdf:Description dc:title="Archive"/></rdf:RDF></x:xmpmeta>`;
    const xmpBytes = enc.encode(xmpXml);
    const noteBytes = enc.encode("Restored archive scan");

    const [compressedIcc, compressedXmp, compressedNote] = await Promise.all([
      deflateBytes(icc),
      deflateBytes(xmpBytes),
      deflateBytes(noteBytes)
    ]);

    const png = build1x1PngWithChunks([
      buildIccpChunk("Wide Gamut CMYK", compressedIcc),
      buildCompressedItxtChunk("XML:com.adobe.xmp", compressedXmp),
      buildCompressedItxtChunk("Description", compressedNote)
    ]);

    const meta = await extractImageMetadata(png, "image/png");
    expect(meta).not.toBeNull();
    expect(meta?.malformed).toBeUndefined();
    expect(meta?.icc?.byteLength).toBe(icc.byteLength);
    expect(meta?.iccName).toBe("Wide Gamut CMYK");
    expect(meta?.summary.colorProfile).toBe("Wide Gamut CMYK (ICC)");
    expect(new TextDecoder("utf-8").decode(meta?.xmp)).toBe(xmpXml);
    expect(meta?.pngTextChunks).toEqual([
      { keyword: "Description", text: "Restored archive scan", type: "iTXt" }
    ]);
  });

  it("rejects oversized compressed PNG iCCP and iTXt payloads exceeding MAX_PNG_ZLIB_INFLATE_BYTES", async () => {
    const bombPayload = new Uint8Array(10 * 1024 * 1024);
    bombPayload.fill(0x41);
    const compressed = await deflateBytes(bombPayload);
    expect(compressed.byteLength).toBeLessThan(64 * 1024);

    const iccpPng = build1x1PngWithChunks([buildIccpChunk("Bomb Profile", compressed)]);
    const itxtPng = build1x1PngWithChunks([
      buildCompressedItxtChunk("XML:com.adobe.xmp", compressed)
    ]);

    const iccpMeta = await extractImageMetadata(iccpPng, "image/png");
    expect(iccpMeta).not.toBeNull();
    expect(iccpMeta?.icc).toBeUndefined();
    expect(iccpMeta?.iccName).toBeUndefined();
    expect(iccpMeta?.malformed).toBe(true);

    const itxtMeta = await extractImageMetadata(itxtPng, "image/png");
    expect(itxtMeta).not.toBeNull();
    expect(itxtMeta?.xmp).toBeUndefined();
    expect(itxtMeta?.malformed).toBe(true);
  });

  it("enforces a cumulative decompression budget across multiple compressed PNG iTXt chunks", async () => {
    const perChunkSize = Math.floor(MAX_PNG_ZLIB_INFLATE_BYTES * 0.45);
    expect(perChunkSize * 2).toBeLessThanOrEqual(MAX_PNG_ZLIB_INFLATE_BYTES);
    expect(perChunkSize * 3).toBeGreaterThan(MAX_PNG_ZLIB_INFLATE_BYTES);

    const makeChunkBytes = (fillByte: number) => {
      const buf = new Uint8Array(perChunkSize);
      buf.fill(fillByte);
      return buf;
    };

    const [c1, c2, c3] = await Promise.all([
      deflateBytes(makeChunkBytes(0x61)),
      deflateBytes(makeChunkBytes(0x62)),
      deflateBytes(makeChunkBytes(0x63))
    ]);

    const png = build1x1PngWithChunks([
      buildCompressedItxtChunk("Comment1", c1),
      buildCompressedItxtChunk("Comment2", c2),
      buildCompressedItxtChunk("Comment3", c3)
    ]);

    const meta = await extractImageMetadata(png, "image/png");
    expect(meta).not.toBeNull();
    expect(meta?.malformed).toBe(true);
    expect(meta?.pngTextChunks?.map(chunk => chunk.keyword)).toEqual(["Comment1", "Comment2"]);
  });

  it("rejects overlapping IFD entry slices (Vector A) in parseExifTiff, sanitizeExifTiff, and injectImageMetadata", async () => {
    // Vector A: 100 IFD0 entries all pointing to offset=8, size=tiff.length-8 (1214B -> 120608B before fix)
    const entryCount = 100;
    const totalLen = 8 + 2 + entryCount * 12 + 4; // 1214 bytes
    const overlapTiff = new Uint8Array(totalLen);
    const dv = new DataView(overlapTiff.buffer);
    overlapTiff[0] = 0x49;
    overlapTiff[1] = 0x49;
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);
    dv.setUint16(8, entryCount, true);

    const payloadLen = totalLen - 8;
    for (let i = 0; i < entryCount; i++) {
      const off = 10 + i * 12;
      dv.setUint16(off, 0x010e + i, true); // ImageDescription and custom tags
      dv.setUint16(off + 2, 7, true); // UNDEFINED (1 byte/elem)
      dv.setUint32(off + 4, payloadLen, true);
      dv.setUint32(off + 8, 8, true); // all alias offset 8
    }

    const parsed = parseExifTiff(overlapTiff);
    expect(parsed.valid).toBe(false);

    expect(() =>
      sanitizeExifTiff(overlapTiff, { stripGps: true, resetOrientation: true })
    ).toThrow(/safety budget/i);

    const cleanBlob = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });
    const res = await injectImageMetadata(
      cleanBlob,
      "image/jpeg",
      {
        sourceFormat: "image/jpeg",
        exif: overlapTiff,
        summary: { hasGps: false, hasExif: true, hasIptc: false, hasIcc: false, hasXmp: false },
        totalBytes: overlapTiff.length
      },
      "strip_gps"
    );
    expect(res.injected).toBe(false);
    expect(res.blob).toBe(cleanBlob);
    expect(res.fallbackNotice).toContain("malformed");
  });

  it("bounds cyclic and duplicate 0x8769/0xa005 sub-IFD pointers (Vector B) without amplification", async () => {
    // Vector B: 10x 0x8769 pointers in IFD0 -> sub-IFD with 10x self-referencing 0xa005 pointers (272B -> 33326B before fix)
    const ifd0Count = 10;
    const subCount = 10;
    const subOffset = 8 + 2 + ifd0Count * 12 + 4; // 134
    const totalLen = subOffset + 2 + subCount * 12 + 4; // 260 (plus 12B padding -> 272B)
    const cyclicTiff = new Uint8Array(totalLen + 12);
    const dv = new DataView(cyclicTiff.buffer);
    cyclicTiff[0] = 0x49;
    cyclicTiff[1] = 0x49;
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);

    // IFD0: 10 duplicate 0x8769 pointers all pointing to subOffset
    dv.setUint16(8, ifd0Count, true);
    for (let i = 0; i < ifd0Count; i++) {
      const off = 10 + i * 12;
      dv.setUint16(off, 0x8769, true);
      dv.setUint16(off + 2, 4, true); // LONG
      dv.setUint32(off + 4, 1, true);
      dv.setUint32(off + 8, subOffset, true);
    }

    // Sub-IFD: 10 self-referencing 0xa005 pointers pointing back to subOffset
    dv.setUint16(subOffset, subCount, true);
    for (let i = 0; i < subCount; i++) {
      const off = subOffset + 2 + i * 12;
      dv.setUint16(off, 0xa005, true);
      dv.setUint16(off + 2, 4, true); // LONG
      dv.setUint32(off + 4, 1, true);
      dv.setUint32(off + 8, subOffset, true);
    }

    const parsed = parseExifTiff(cyclicTiff);
    expect(parsed.valid).toBe(true);

    const sanitized = sanitizeExifTiff(cyclicTiff, { stripGps: true, resetOrientation: true });
    expect(sanitized.byteLength).toBeLessThan(cyclicTiff.byteLength * 2);

    const cleanBlob = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });
    const res = await injectImageMetadata(
      cleanBlob,
      "image/jpeg",
      {
        sourceFormat: "image/jpeg",
        exif: cyclicTiff,
        summary: { hasGps: false, hasExif: true, hasIptc: false, hasIcc: false, hasXmp: false },
        totalBytes: cyclicTiff.length
      },
      "strip_gps"
    );
    expect(res.blob.size).toBeLessThan(cleanBlob.size + cyclicTiff.byteLength * 4);
  });

  it("rejects IFD tables exceeding the entry count cap and payloads exceeding the serialized output cap", () => {
    // 1. Excessive entry count (> 512)
    const excessiveCount = 600;
    const hugeIfd = new Uint8Array(8 + 2 + excessiveCount * 12 + 4);
    const dv = new DataView(hugeIfd.buffer);
    hugeIfd[0] = 0x49;
    hugeIfd[1] = 0x49;
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);
    dv.setUint16(8, excessiveCount, true);

    expect(parseExifTiff(hugeIfd).valid).toBe(false);
    expect(() =>
      sanitizeExifTiff(hugeIfd, { stripGps: true, resetOrientation: true })
    ).toThrow(/safety budget/i);

    // 2. Output size cap (> 512 KiB): 300 KiB TIFF with 2 aliased 270 KiB entries (540 KiB <= 600 KiB parse budget, > 512 KiB serialize cap)
    const tiffSize = 300 * 1024;
    const blobLen = 270 * 1024;
    const capTiff = new Uint8Array(tiffSize);
    const capDv = new DataView(capTiff.buffer);
    capTiff[0] = 0x49;
    capTiff[1] = 0x49;
    capDv.setUint16(2, 42, true);
    capDv.setUint32(4, 8, true);
    capDv.setUint16(8, 2, true);
    for (let i = 0; i < 2; i++) {
      const off = 10 + i * 12;
      capDv.setUint16(off, 0x927c + i, true);
      capDv.setUint16(off + 2, 7, true); // UNDEFINED
      capDv.setUint32(off + 4, blobLen, true);
      capDv.setUint32(off + 8, 64, true);
    }

    expect(() =>
      sanitizeExifTiff(capTiff, { stripGps: true, resetOrientation: true })
    ).toThrow(/maximum output size/i);
  });

  it("preserves legitimate IFD0, Exif, Interop (0xa005), and GPS sub-IFDs without regression", () => {
    // Build a valid LE TIFF with IFD0 (Make + 0x8769 + 0x8825), Exif (DateTimeOriginal + 0xa005),
    // Interop (0x0001 "R98\0"), and GPS (0x0001 "N\0").
    const buf = new Uint8Array(1024);
    const dv = new DataView(buf.buffer);
    buf[0] = 0x49;
    buf[1] = 0x49;
    dv.setUint16(2, 42, true);
    dv.setUint32(4, 8, true);

    // IFD0 at 8: 3 entries (Make=0x010f, ExifIFD=0x8769, GPSIFD=0x8825)
    const ifd0End = 8 + 2 + 3 * 12 + 4; // 50
    const makeBytes = enc.encode("Canon\0");
    const makeOff = ifd0End; // 50
    buf.set(makeBytes, makeOff);

    const exifOff = 60;
    const interopOff = 120;
    const gpsOff = 160;

    dv.setUint16(8, 3, true);
    // Entry 0: Make
    dv.setUint16(10, 0x010f, true);
    dv.setUint16(12, 2, true);
    dv.setUint32(14, makeBytes.length, true);
    dv.setUint32(18, makeOff, true);
    // Entry 1: ExifIFD
    dv.setUint16(22, 0x8769, true);
    dv.setUint16(24, 4, true);
    dv.setUint32(26, 1, true);
    dv.setUint32(30, exifOff, true);
    // Entry 2: GPSIFD
    dv.setUint16(34, 0x8825, true);
    dv.setUint16(36, 4, true);
    dv.setUint32(38, 1, true);
    dv.setUint32(42, gpsOff, true);

    // Exif sub-IFD at 60: 2 entries (DateTimeOriginal=0x9003, InteropIFD=0xa005)
    const dateBytes = enc.encode("2025:06:01 12:00:00\0");
    const dateOff = 92;
    buf.set(dateBytes, dateOff);
    dv.setUint16(exifOff, 2, true);
    dv.setUint16(exifOff + 2, 0x9003, true);
    dv.setUint16(exifOff + 4, 2, true);
    dv.setUint32(exifOff + 6, dateBytes.length, true);
    dv.setUint32(exifOff + 10, dateOff, true);
    dv.setUint16(exifOff + 14, 0xa005, true);
    dv.setUint16(exifOff + 16, 4, true);
    dv.setUint32(exifOff + 18, 1, true);
    dv.setUint32(exifOff + 22, interopOff, true);

    // Interop sub-IFD at 120: 1 entry (InteropIndex=0x0001 "R98\0")
    dv.setUint16(interopOff, 1, true);
    dv.setUint16(interopOff + 2, 0x0001, true);
    dv.setUint16(interopOff + 4, 2, true);
    dv.setUint32(interopOff + 6, 4, true);
    buf.set(enc.encode("R98\0"), interopOff + 10);

    // GPS sub-IFD at 160: 1 entry (GPSLatitudeRef=0x0001 "N\0")
    dv.setUint16(gpsOff, 1, true);
    dv.setUint16(gpsOff + 2, 0x0001, true);
    dv.setUint16(gpsOff + 4, 2, true);
    dv.setUint32(gpsOff + 6, 2, true);
    buf.set(enc.encode("N\0"), gpsOff + 10);

    const validTiff = buf.slice(0, 190);
    const parsedBefore = parseExifTiff(validTiff);
    expect(parsedBefore.valid).toBe(true);
    expect(parsedBefore.make).toBe("Canon");
    expect(parsedBefore.dateTaken).toBe("2025-06-01 12:00:00");
    expect(parsedBefore.hasGps).toBe(true);

    const stripped = sanitizeExifTiff(validTiff, { stripGps: true, resetOrientation: true });
    const parsedStripped = parseExifTiff(stripped);
    expect(parsedStripped.valid).toBe(true);
    expect(parsedStripped.make).toBe("Canon");
    expect(parsedStripped.dateTaken).toBe("2025-06-01 12:00:00");
    expect(parsedStripped.hasGps).toBe(false);
    expect(parsedStripped.orientation).toBe(1);
    expect(new TextDecoder("latin1").decode(stripped)).toContain("R98");

    const preserved = sanitizeExifTiff(validTiff, { stripGps: false, resetOrientation: false });
    const parsedPreserved = parseExifTiff(preserved);
    expect(parsedPreserved.valid).toBe(true);
    expect(parsedPreserved.hasGps).toBe(true);
    expect(new TextDecoder("latin1").decode(preserved)).toContain("R98");
  });

  it("rejects oversized metadata base64 fields before invoking atob()", () => {
    const oversizedBytes = new Uint8Array(MAX_PERSISTED_METADATA_BYTES * 2 + 4096).fill(0x42);
    const oversizedBase64 = Buffer.from(oversizedBytes).toString("base64");
    const atobSpy = vi.spyOn(globalThis, "atob");

    try {
      const result = deserializeExtractedMetadata({
        sourceFormat: "image/jpeg",
        exifBase64: oversizedBase64,
        summary: {
          hasGps: false,
          hasExif: true,
          hasIptc: false,
          hasIcc: false,
          hasXmp: false
        },
        totalBytes: oversizedBytes.byteLength
      });

      expect(result).toBeUndefined();
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });

  it("rejects combined pngTextChunks and base64 fields exceeding 2x MAX_PERSISTED_METADATA_BYTES before invoking atob()", () => {
    const halfPlusBytes = new Uint8Array(MAX_PERSISTED_METADATA_BYTES + 2048).fill(0x43);
    const halfPlusBase64 = Buffer.from(halfPlusBytes).toString("base64");
    const atobSpy = vi.spyOn(globalThis, "atob");

    try {
      const result = deserializeExtractedMetadata({
        sourceFormat: "image/png",
        iccBase64: halfPlusBase64,
        pngTextChunks: [
          {
            type: "tEXt",
            keyword: "Comment",
            text: "x".repeat(MAX_PERSISTED_METADATA_BYTES + 2048)
          }
        ],
        summary: {
          hasGps: false,
          hasExif: false,
          hasIptc: false,
          hasIcc: true,
          hasXmp: false
        },
        totalBytes: MAX_PERSISTED_METADATA_BYTES * 2 + 4096
      });

      expect(result).toBeUndefined();
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });

  it("scrubs single-quoted, spaced-equals, and alternate-namespace XMP GPS while preserving non-GPS fields", async () => {
    const cases: Array<{ name: string; xmp: string }> = [
      {
        name: "single-quoted XMP attr",
        xmp: `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" exif:GPSLatitude='0,0.0N' photoshop:Credit='Studio Alpha' xmp:CreateDate='2025-03-10T12:00:00Z'><dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator><dc:rights><rdf:Alt><rdf:li>All Rights Reserved</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>`
      },
      {
        name: "spaced equals XMP attr",
        xmp: `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" exif:GPSLatitude = "0,0.0N" photoshop:Credit = "Studio Alpha" xmp:CreateDate = "2025-03-10T12:00:00Z"><dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator><dc:rights><rdf:Alt><rdf:li>All Rights Reserved</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>`
      },
      {
        name: "alternate EXIF namespace prefix element and attribute",
        xmp: `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description e:GPSLongitude = '122,25.16W' xmlns:e="http://ns.adobe.com/exif/1.0/" xmlns:a="http://ns.adobe.com/exif/1.0/aux/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" photoshop:Credit="Studio Alpha" xmp:CreateDate="2025-03-10T12:00:00Z"><e:GPSLatitude>0,0.0N</e:GPSLatitude><a:GPSAltitude>42/1</a:GPSAltitude><dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator><dc:rights><rdf:Alt><rdf:li>All Rights Reserved</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>`
      },
      {
        name: "default EXIF namespace element",
        xmp: `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" photoshop:Credit="Studio Alpha" xmp:CreateDate="2025-03-10T12:00:00Z"><GPSLatitude>0,0.0N</GPSLatitude><dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator><dc:rights><rdf:Alt><rdf:li>All Rights Reserved</rdf:li></rdf:Alt></dc:rights></rdf:Description></rdf:RDF></x:xmpmeta>`
      }
    ];

    for (const testCase of cases) {
      const srcPng = buildMinimalPng([buildPngItxtChunk("XML:com.adobe.xmp", testCase.xmp)]);
      const srcBlob = new Blob([srcPng.buffer as ArrayBuffer], { type: "image/png" });
      const cleanBlob = new Blob([buildMinimalPng().buffer as ArrayBuffer], { type: "image/png" });

      const extracted = await extractImageMetadata(srcBlob, "image/png");
      expect(extracted, testCase.name).not.toBeNull();
      expect(extracted!.summary.hasGps, testCase.name).toBe(true);

      const injected = await injectImageMetadata(
        cleanBlob,
        "image/png",
        extracted,
        DEFAULT_METADATA_POLICY
      );
      expect(injected.injected, testCase.name).toBe(true);
      expect(injected.fallbackNotice, testCase.name).toBeUndefined();

      const outText = new TextDecoder().decode(new Uint8Array(await injected.blob.arrayBuffer()));
      expect(outText, testCase.name).not.toContain("0,0.0N");
      expect(outText, testCase.name).not.toContain("122,25.16W");
      expect(outText, testCase.name).not.toContain("GPSLatitude");
      expect(outText, testCase.name).not.toContain("GPSLongitude");
      expect(outText, testCase.name).not.toContain("GPSAltitude");

      // Non-GPS XMP fields must remain intact
      const reExtracted = await extractImageMetadata(injected.blob, "image/png");
      expect(reExtracted?.summary.hasGps, testCase.name).toBe(false);
      expect(reExtracted?.summary.hasXmp, testCase.name).toBe(true);
      expect(reExtracted?.summary.attribution, testCase.name).toBe("Jane Doe · All Rights Reserved");
      expect(reExtracted?.summary.dateTaken, testCase.name).toBe("2025-03-10 12:00:00");
      expect(outText, testCase.name).toContain("Studio Alpha");
    }
  });

  it("filters sensitive PNG tEXt chunks and discards duplicate XML:com.adobe.xmp iTXt chunks under strip_gps", async () => {
    const primaryXmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator><rdf:Seq><rdf:li>M. Lin</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>`;
    const duplicateXmpWithGps = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:e="http://ns.adobe.com/exif/1.0/" e:GPSLatitude='0,0.0N'/></rdf:RDF></x:xmpmeta>`;

    const srcPng = buildMinimalPng([
      buildPngTextChunk("Author", "M. Lin"),
      buildPngTextChunk("Copyright", "2025 Studio"),
      buildPngTextChunk("Software", "Kroma"),
      buildPngTextChunk("exif:GPSLatitude", "0,0.0N"),
      buildPngTextChunk("GPSPosition", "37.7749 N, 122.4194 W"),
      buildPngTextChunk("Raw profile type exif", "\nexif\n   12\n457869660000"),
      buildPngTextChunk("Raw profile type xmp", "\nxmp\n   12\n3c783a786d70"),
      buildPngItxtChunk("XML:com.adobe.xmp", primaryXmp),
      buildPngItxtChunk("XML:com.adobe.xmp", duplicateXmpWithGps)
    ]);

    const srcBlob = new Blob([srcPng.buffer as ArrayBuffer], { type: "image/png" });
    const cleanBlob = new Blob([buildMinimalPng().buffer as ArrayBuffer], { type: "image/png" });

    const extracted = await extractImageMetadata(srcBlob, "image/png");
    expect(extracted).not.toBeNull();
    // Duplicate XML:com.adobe.xmp must not be stored in pngTextChunks
    expect(
      extracted!.pngTextChunks?.some((c) => c.keyword.toLowerCase() === "xml:com.adobe.xmp")
    ).toBe(false);
    // PNG text GPS / raw EXIF profile must set summary.hasGps === true
    expect(extracted!.summary.hasGps).toBe(true);

    // Under strip_gps, sensitive PNG text chunks and duplicate XMP GPS are removed
    const stripped = await injectImageMetadata(cleanBlob, "image/png", extracted, "strip_gps");
    expect(stripped.injected).toBe(true);
    const outText = new TextDecoder().decode(new Uint8Array(await stripped.blob.arrayBuffer()));
    expect(outText).not.toContain("0,0.0N");
    expect(outText).not.toContain("GPSLatitude");
    expect(outText).not.toContain("GPSPosition");
    expect(outText).not.toContain("Raw profile type exif");
    expect(outText).not.toContain("Raw profile type xmp");

    // Safe PNG text chunks remain intact
    const reExtracted = await extractImageMetadata(stripped.blob, "image/png");
    expect(reExtracted?.summary.hasGps).toBe(false);
    expect(reExtracted?.summary.attribution).toBe("M. Lin · 2025 Studio");
    expect(reExtracted?.pngTextChunks?.map((c) => c.keyword)).toEqual([
      "Author",
      "Copyright",
      "Software"
    ]);

    // Under preserve_all, raw tEXt chunks (other than discarded duplicate XMP iTXt) are preserved
    const preserved = await injectImageMetadata(cleanBlob, "image/png", extracted, "preserve_all");
    expect(preserved.injected).toBe(true);
    const preservedText = new TextDecoder().decode(
      new Uint8Array(await preserved.blob.arrayBuffer())
    );
    expect(preservedText).toContain("Raw profile type exif");
    expect(preservedText).toContain("exif:GPSLatitude");
  });

  it("fails closed and drops malformed or unscrubbable XMP under strip_gps while keeping safe EXIF/ICC", async () => {
    const malformedCases = [
      `<x:xmpmeta><rdf:RDF><rdf:Description exif:GPSLatitude="0,0.0N"`, // unclosed tag
      `<x:xmpmeta><rdf:RDF><rdf:Description exif:GPSLatitude="0,0.0N></rdf:RDF></x:xmpmeta>`, // unclosed quote
      `<x:xmpmeta><rdf:RDF></x:xmpmeta>`, // mismatched tags
      `<!DOCTYPE foo [<!ENTITY xxe "0,0.0N">]><x:xmpmeta/>`, // disallowed DOCTYPE
      `<x:xmpmeta><rdf:RDF><rdf:Description custom:GPSLatitude="0,0.0N"/></rdf:RDF></x:xmpmeta>` // unknown prefix residual GPS token
    ];

    for (const badXml of malformedCases) {
      expect(scrubXmpGps(enc.encode(badXml))).toBeUndefined();
    }

    // Inject with malformed XMP + valid ICC under strip_gps: XMP is dropped, ICC is preserved
    const icc = buildSyntheticIccProfile("Display P3");
    const badXmp = enc.encode(`<x:xmpmeta><rdf:RDF><rdf:Description exif:GPSLatitude="0,0.0N"`);
    const cleanBlob = new Blob([buildMinimalPng().buffer as ArrayBuffer], { type: "image/png" });
    const injected = await injectImageMetadata(
      cleanBlob,
      "image/png",
      {
        sourceFormat: "image/png",
        xmp: badXmp,
        icc,
        iccName: "Display P3",
        summary: { hasGps: true, hasExif: false, hasIptc: false, hasIcc: true, hasXmp: true },
        totalBytes: badXmp.length + icc.length
      },
      "strip_gps"
    );

    expect(injected.injected).toBe(true);
    expect(injected.fallbackNotice).toContain("XMP");
    const outText = new TextDecoder().decode(new Uint8Array(await injected.blob.arrayBuffer()));
    expect(outText).not.toContain("0,0.0N");
    expect(outText).not.toContain("GPSLatitude");

    const reExtracted = await extractImageMetadata(injected.blob, "image/png");
    expect(reExtracted?.summary.hasXmp).toBe(false);
    expect(reExtracted?.summary.hasIcc).toBe(true);
    expect(reExtracted?.summary.colorProfile).toBe("Display P3 (ICC)");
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

  it("embeds authored tags into JPEG, PNG (iTXt), and WebP and round-trips through extractImageMetadata", async () => {
    const overrides = {
      creator: "Maya Lin Studio",
      copyright: "© 2026 Maya Lin Studio",
      caption: "Restored neon street scan",
      dateTaken: "1998-06-14 15:30",
      keywords: ["archival", "neon", "street"]
    };

    // Start from a scanned photo with NO source EXIF/XMP at all
    const authoredMeta = applyMetadataOverrides(null, overrides, "image/png");
    expect(authoredMeta).not.toBeNull();
    expect(countAuthoredMetadataTags(authoredMeta?.overrides)).toBe(5);
    expect(authoredMeta?.summary.creator).toBe("Maya Lin Studio");
    expect(authoredMeta?.summary.copyright).toBe("© 2026 Maya Lin Studio");
    expect(authoredMeta?.summary.caption).toBe("Restored neon street scan");
    expect(authoredMeta?.summary.dateTaken).toBe("1998-06-14 15:30");
    expect(authoredMeta?.summary.keywords).toEqual(["archival", "neon", "street"]);

    const cases: Array<{ format: "image/jpeg" | "image/png" | "image/webp"; bytes: Uint8Array }> = [
      { format: "image/jpeg", bytes: buildMinimalJpeg() },
      { format: "image/png", bytes: buildMinimalPng() },
      { format: "image/webp", bytes: buildMinimalWebp(320, 240) }
    ];

    for (const { format, bytes } of cases) {
      const cleanBlob = new Blob([bytes.buffer as ArrayBuffer], { type: format });
      const res = await injectImageMetadata(cleanBlob, format, authoredMeta, "strip_gps");
      expect(res.injected).toBe(true);
      expect(res.fallbackNotice).toBeUndefined();

      const extracted = await extractImageMetadata(res.blob, format);
      expect(extracted).not.toBeNull();
      expect(extracted?.summary.creator).toBe("Maya Lin Studio");
      expect(extracted?.summary.copyright).toBe("© 2026 Maya Lin Studio");
      expect(extracted?.summary.caption).toBe("Restored neon street scan");
      expect(extracted?.summary.dateTaken).toContain("1998-06-14 15:30");
      expect(extracted?.summary.keywords).toEqual(["archival", "neon", "street"]);
      expect(extracted?.summary.hasExif).toBe(true);
      expect(extracted?.summary.hasXmp).toBe(true);
      expect(extracted?.summary.hasGps).toBe(false);

      if (format === "image/png") {
        const itxtAuthor = extracted?.pngTextChunks?.find(
          c => c.keyword === "Author" && c.type === "iTXt"
        );
        const itxtCopyright = extracted?.pngTextChunks?.find(
          c => c.keyword === "Copyright" && c.type === "iTXt"
        );
        const itxtDesc = extracted?.pngTextChunks?.find(
          c => c.keyword === "Description" && c.type === "iTXt"
        );
        const itxtKeywords = extracted?.pngTextChunks?.find(
          c => c.keyword === "Keywords" && c.type === "iTXt"
        );
        expect(itxtAuthor?.text).toBe("Maya Lin Studio");
        expect(itxtCopyright?.text).toBe("© 2026 Maya Lin Studio");
        expect(itxtDesc?.text).toBe("Restored neon street scan");
        expect(itxtKeywords?.text).toBe("archival, neon, street");
      }
    }
  });

  it("preserves untouched camera EXIF tags and ICC color profile while stripping GPS under strip_gps", async () => {
    const sourceExif = buildSyntheticExifTiff({
      make: "Fujifilm",
      model: "X-T5",
      dateTaken: "2024:05:10 09:15:00",
      artist: "Original Artist",
      includeGps: true
    });
    const sourceIcc = buildSyntheticIccProfile("Display P3");
    const sourceXmp = enc.encode(
      `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:exif="http://ns.adobe.com/exif/1.0/"><exif:GPSLatitude>37,46.49N</exif:GPSLatitude></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>`
    );

    const baseMeta = applyMetadataOverrides(
      {
        sourceFormat: "image/jpeg",
        exif: sourceExif,
        icc: sourceIcc,
        xmp: sourceXmp,
        summary: {
          camera: "Fujifilm X-T5",
          dateTaken: "2024-05-10 09:15:00",
          colorProfile: "Display P3 (ICC)",
          attribution: "Original Artist",
          hasGps: true,
          hasExif: true,
          hasIptc: false,
          hasIcc: true,
          hasXmp: true
        },
        totalBytes: sourceExif.byteLength + sourceIcc.byteLength + sourceXmp.byteLength
      },
      {
        creator: "Updated Studio",
        copyright: "© 2026 Updated Studio",
        caption: "Edited caption"
      }
    );

    const cleanJpeg = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });
    const res = await injectImageMetadata(cleanJpeg, "image/jpeg", baseMeta, "strip_gps");
    expect(res.injected).toBe(true);

    const extracted = await extractImageMetadata(res.blob, "image/jpeg");
    expect(extracted?.summary.camera).toContain("Fujifilm X-T5");
    expect(extracted?.summary.colorProfile).toContain("Display P3");
    expect(extracted?.summary.hasGps).toBe(false);
    expect(extracted?.summary.creator).toBe("Updated Studio");
    expect(extracted?.summary.copyright).toBe("© 2026 Updated Studio");
    expect(extracted?.summary.caption).toBe("Edited caption");
    expect(extracted?.summary.dateTaken).toContain("2024-05-10 09:15");
  });

  it("falls back safely to clean synthesized EXIF and XMP when source EXIF is malformed", async () => {
    const malformedExif = new Uint8Array([0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    const meta = applyMetadataOverrides(
      {
        sourceFormat: "image/jpeg",
        exif: malformedExif,
        summary: {
          hasGps: false,
          hasExif: false,
          hasIptc: false,
          hasIcc: false,
          hasXmp: false
        },
        totalBytes: malformedExif.byteLength,
        malformed: true
      },
      {
        creator: "Archive Lab",
        copyright: "© 2026 Archive Lab",
        caption: "Recovered scan"
      }
    );

    const cleanJpeg = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });
    const res = await injectImageMetadata(cleanJpeg, "image/jpeg", meta, "strip_gps");
    expect(res.injected).toBe(true);
    expect(res.fallbackNotice).toContain("malformed");

    const extracted = await extractImageMetadata(res.blob, "image/jpeg");
    expect(extracted?.summary.creator).toBe("Archive Lab");
    expect(extracted?.summary.copyright).toBe("© 2026 Archive Lab");
    expect(extracted?.summary.caption).toBe("Recovered scan");
    expect(extracted?.summary.hasExif).toBe(true);
    expect(extracted?.summary.hasXmp).toBe(true);
  });

  it("suppresses authored tags on strip_all by default and stamps authored-only when stampAuthoredOnStripAll is true", async () => {
    const sourceExif = buildSyntheticExifTiff({
      make: "Nikon",
      model: "Z8",
      includeGps: true
    });
    const sourceIcc = buildSyntheticIccProfile("Adobe RGB");
    const meta = applyMetadataOverrides(
      {
        sourceFormat: "image/jpeg",
        exif: sourceExif,
        icc: sourceIcc,
        summary: {
          camera: "Nikon Z8",
          colorProfile: "Adobe RGB (ICC)",
          hasGps: true,
          hasExif: true,
          hasIptc: false,
          hasIcc: true,
          hasXmp: false
        },
        totalBytes: sourceExif.byteLength + sourceIcc.byteLength
      },
      {
        creator: "Privacy Studio",
        copyright: "© 2026 Privacy Studio"
      }
    );

    const cleanJpeg = new Blob([buildMinimalJpeg().buffer as ArrayBuffer], { type: "image/jpeg" });

    // Default strip_all: strips everything including authored tags
    const suppressed = await injectImageMetadata(cleanJpeg, "image/jpeg", meta, "strip_all");
    expect(suppressed.injected).toBe(false);
    expect(formatMetadataPolicyStatus(meta, "strip_all", "image/jpeg", false)).toContain("suppressed");

    // Opt-in stampAuthoredOnStripAll: strips camera/ICC/GPS, stamps ONLY authored tags
    const stamped = await injectImageMetadata(cleanJpeg, "image/jpeg", meta, "strip_all", {
      stampAuthoredOnStripAll: true
    });
    expect(stamped.injected).toBe(true);
    expect(formatMetadataPolicyStatus(meta, "strip_all", "image/jpeg", true)).toContain(
      "Source metadata stripped"
    );

    const extracted = await extractImageMetadata(stamped.blob, "image/jpeg");
    expect(extracted?.summary.camera).toBeUndefined();
    expect(extracted?.summary.hasIcc).toBe(false);
    expect(extracted?.summary.hasGps).toBe(false);
    expect(extracted?.summary.creator).toBe("Privacy Studio");
    expect(extracted?.summary.copyright).toBe("© 2026 Privacy Studio");
  });

  it("serializes and deserializes metadata overrides within the 256 KB project storage budget", () => {
    const largeIcc = buildSyntheticIccProfile("Huge Profile", MAX_PERSISTED_METADATA_BYTES + 4096);
    const meta = applyMetadataOverrides(
      {
        sourceFormat: "image/png",
        icc: largeIcc,
        summary: {
          hasGps: false,
          hasExif: false,
          hasIptc: false,
          hasIcc: true,
          hasXmp: false
        },
        totalBytes: largeIcc.byteLength
      },
      {
        creator: "Archivist",
        copyright: "© 2026 Archive",
        caption: "Preserved across compaction",
        dateTaken: "1995-03-21 12:00",
        keywords: ["film", "restored"]
      }
    )!;

    const compacted = compactMetadataForPersistence(meta, MAX_PERSISTED_METADATA_BYTES);
    expect(compacted.totalBytes).toBeLessThanOrEqual(MAX_PERSISTED_METADATA_BYTES);
    expect(compacted.truncated).toBe(true);
    expect(compacted.overrides?.creator).toBe("Archivist");

    const serialized = serializeExtractedMetadata(meta);
    const restored = deserializeExtractedMetadata(serialized);
    expect(restored?.overrides).toEqual({
      creator: "Archivist",
      copyright: "© 2026 Archive",
      caption: "Preserved across compaction",
      dateTaken: "1995-03-21 12:00",
      keywords: ["film", "restored"]
    });
    expect(restored?.summary.creator).toBe("Archivist");
    expect(restored?.summary.keywords).toEqual(["film", "restored"]);
  });
});

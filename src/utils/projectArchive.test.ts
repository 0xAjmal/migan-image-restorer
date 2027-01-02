import { describe, expect, it, vi } from "vitest";
import {
  MAX_MASK_COMMANDS,
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type MaskCommand,
  type PersistedSession
} from "../types/document";
import {
  BASE64_CHAR_CHUNK_SIZE,
  buildKromaFileName,
  deserializeProjectArchive,
  isKromaArchiveFile,
  isSafeRasterMimeType,
  KROMA_ARCHIVE_FORMAT,
  KROMA_MANIFEST_NAME,
  MAX_ARCHIVE_EDIT_STATES,
  MAX_ARCHIVE_MANIFEST_BYTES,
  MAX_ARCHIVE_MASK_PATCH_BYTES,
  MAX_MASK_COMMAND_POINTS,
  parseImageHeaderDimensions,
  ProjectArchiveError,
  readImageBlobDimensions,
  SAFE_RASTER_MIME_TYPES,
  serializeProjectArchive
} from "./projectArchive";
import { MAX_PERSISTED_METADATA_BYTES } from "./imageMetadata";
import { CRC_CHUNK_SIZE, crc32, createZipBlob, MAX_ZIP_ENTRIES, readZipBlobEntries, YIELD_BUDGET_MS } from "./zipPackager";

function makeBytes(label: string): Uint8Array {
  return new TextEncoder().encode(label);
}

function makePngHeaderBytes(width: number, height: number, tag?: string): Uint8Array {
  const extra = tag ? makeBytes(tag) : new Uint8Array(0);
  const buf = new Uint8Array(25 + extra.byteLength);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // PNG signature
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8; // bit depth
  if (extra.byteLength > 0) {
    buf.set(extra, 25);
  }
  return buf;
}

function makeWebpHeaderBytes(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(30);
  buf.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  buf.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  buf.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
  const wMinus1 = width - 1;
  const hMinus1 = height - 1;
  buf[24] = wMinus1 & 0xff;
  buf[25] = (wMinus1 >> 8) & 0xff;
  buf[26] = (wMinus1 >> 16) & 0xff;
  buf[27] = hMinus1 & 0xff;
  buf[28] = (hMinus1 >> 8) & 0xff;
  buf[29] = (hMinus1 >> 16) & 0xff;
  return buf;
}

function makeJpegHeaderBytes(
  width: number,
  height: number,
  options: {
    sofMarker?: number;
    paddingSegments?: Array<{ marker: number; segmentLength: number }>;
    fillBytesBeforeSof?: number;
    standaloneMarkersBeforeSof?: number[];
    tag?: string;
  } = {}
): Uint8Array {
  const {
    sofMarker = 0xc0,
    paddingSegments = [],
    fillBytesBeforeSof = 0,
    standaloneMarkersBeforeSof = [],
    tag
  } = options;
  const tagBytes = tag ? makeBytes(tag) : new Uint8Array(0);
  const paddingTotal = paddingSegments.reduce((sum, seg) => sum + 2 + seg.segmentLength, 0);
  const standaloneTotal = standaloneMarkersBeforeSof.length * 2;
  // SOI (2) + padding + standalone + fill + SOF (2 + 11) + EOI (2) + tag
  const totalLen = 2 + paddingTotal + standaloneTotal + fillBytesBeforeSof + 13 + 2 + tagBytes.byteLength;
  const buf = new Uint8Array(totalLen);
  let pos = 0;

  // SOI
  buf[pos++] = 0xff;
  buf[pos++] = 0xd8;

  for (const seg of paddingSegments) {
    buf[pos++] = 0xff;
    buf[pos++] = seg.marker;
    buf[pos++] = (seg.segmentLength >> 8) & 0xff;
    buf[pos++] = seg.segmentLength & 0xff;
    pos += seg.segmentLength - 2;
  }

  for (const sm of standaloneMarkersBeforeSof) {
    buf[pos++] = 0xff;
    buf[pos++] = sm;
  }

  for (let i = 0; i < fillBytesBeforeSof; i++) {
    buf[pos++] = 0xff;
  }

  // SOF* (length = 11: 2 len + 1 precision + 2 height + 2 width + 1 components + 3 component spec)
  buf[pos++] = 0xff;
  buf[pos++] = sofMarker;
  buf[pos++] = 0x00;
  buf[pos++] = 0x0b;
  buf[pos++] = 0x08; // precision
  buf[pos++] = (height >> 8) & 0xff;
  buf[pos++] = height & 0xff;
  buf[pos++] = (width >> 8) & 0xff;
  buf[pos++] = width & 0xff;
  buf[pos++] = 0x01; // 1 component
  buf[pos++] = 0x01;
  buf[pos++] = 0x11;
  buf[pos++] = 0x00;

  // EOI
  buf[pos++] = 0xff;
  buf[pos++] = 0xd9;

  if (tagBytes.byteLength > 0) {
    buf.set(tagBytes, pos);
  }
  return buf;
}

const FULL_SESSION_CHECKPOINT_BYTES = makePngHeaderBytes(2048, 1536, "mask-checkpoint-png");
const FULL_SESSION_STATE0_BYTES = makePngHeaderBytes(2048, 1536, "state-0-image");
const FULL_SESSION_STATE1_BYTES = makePngHeaderBytes(2048, 1536, "state-1-image");
const FULL_SESSION_RESULT_BYTES = makePngHeaderBytes(2048, 1536, "result-image");
const FULL_SESSION_THUMB_BYTES = makeJpegHeaderBytes(96, 72, { tag: "thumb-jpeg" });

function makeFullSession(): PersistedSession {
  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: "original-project-id",
    savedAt: 1_700_000_000_000,
    workspace: "edit",
    document: {
      id: "original-project-id",
      original: {
        fileName: "portrait-scan.png",
        width: 2048,
        height: 1536,
        format: "image/png"
      },
      working: { width: 2048, height: 1536 },
      operations: [{ id: "op-1", kind: "restore", label: "Restore 2 regions", regions: 2 }],
      mask: {
        commands: [
          {
            kind: "stroke",
            eraser: false,
            brush: 32,
            hardness: 85,
            opacity: 100,
            points: [
              { x: 12, y: 20 },
              { x: 48, y: 64 }
            ]
          },
          {
            kind: "patch",
            rect: { x: 10, y: 10, w: 2, h: 2 },
            data: new Uint8Array([0, 128, 255, 64]),
            mode: "add"
          }
        ],
        commandIdx: 2,
        checkpointBlob: new Blob([FULL_SESSION_CHECKPOINT_BYTES], { type: "image/png" })
      }
    },
    editStates: [
      {
        imageBlob: new Blob([FULL_SESSION_STATE0_BYTES], { type: "image/png" }),
        width: 2048,
        height: 1536
      },
      {
        imageBlob: new Blob([FULL_SESSION_STATE1_BYTES], { type: "image/png" }),
        width: 2048,
        height: 1536,
        op: { id: "op-1", kind: "restore", label: "Restore 2 regions", regions: 2 }
      }
    ],
    editStateIdx: 1,
    result: {
      blob: new Blob([FULL_SESSION_RESULT_BYTES], { type: "image/png" }),
      width: 2048,
      height: 1536,
      showResult: true
    },
    thumbnailBlob: new Blob([FULL_SESSION_THUMB_BYTES], { type: "image/jpeg" }),
    imgInfo: "PNG · 1.20 MB · 2048×1536"
  };
}

describe("projectArchive", () => {
  it("detects .kroma filenames and builds sanitized archive names", () => {
    expect(isKromaArchiveFile({ name: "portrait.kroma" })).toBe(true);
    expect(isKromaArchiveFile({ name: "PORTRAIT.KROMA" })).toBe(true);
    expect(isKromaArchiveFile({ name: "portrait.png" })).toBe(false);

    expect(buildKromaFileName("portrait-scan.png")).toBe("portrait-scan.kroma");
    expect(buildKromaFileName("dir/vintage:photo?.jpg")).toBe("vintage_photo_.kroma");
  });

  it("round-trips a full project session including edit states, patch Uint8Array masks, checkpoint, result, and thumbnail", async () => {
    const original = makeFullSession();
    const archiveBlob = await serializeProjectArchive(original);
    const restored = await deserializeProjectArchive(archiveBlob);

    // Assigns a fresh project ID so importing never overwrites an existing project
    expect(restored.id).not.toBe(original.id);
    expect(restored.document.id).toBe(restored.id);
    expect(restored.schemaVersion).toBe(SESSION_SCHEMA_VERSION);
    expect(restored.workspace).toBe("edit");
    expect(restored.document.original.fileName).toBe("portrait-scan.png");
    expect(restored.document.working).toEqual({ width: 2048, height: 1536 });
    expect(restored.document.operations).toEqual(original.document.operations);
    expect(restored.editStateIdx).toBe(1);
    expect(restored.editStates.length).toBe(2);

    const state0Bytes = new Uint8Array(await restored.editStates[0].imageBlob.arrayBuffer());
    const state1Bytes = new Uint8Array(await restored.editStates[1].imageBlob.arrayBuffer());
    expect(state0Bytes).toEqual(FULL_SESSION_STATE0_BYTES);
    expect(state1Bytes).toEqual(FULL_SESSION_STATE1_BYTES);

    expect(restored.document.mask.commandIdx).toBe(2);
    expect(restored.document.mask.commands.length).toBe(2);
    const patchCmd = restored.document.mask.commands[1];
    expect(patchCmd.kind).toBe("patch");
    if (patchCmd.kind === "patch") {
      expect(patchCmd.data).toBeInstanceOf(Uint8Array);
      expect(Array.from(patchCmd.data)).toEqual([0, 128, 255, 64]);
    }

    expect(new Uint8Array(await restored.document.mask.checkpointBlob!.arrayBuffer())).toEqual(
      FULL_SESSION_CHECKPOINT_BYTES
    );
    expect(new Uint8Array(await restored.result!.blob.arrayBuffer())).toEqual(
      FULL_SESSION_RESULT_BYTES
    );
    expect(restored.result?.showResult).toBe(true);
    expect(new Uint8Array(await restored.thumbnailBlob!.arrayBuffer())).toEqual(
      FULL_SESSION_THUMB_BYTES
    );
  });

  it("rejects corrupted or non-ZIP files with ProjectArchiveError", async () => {
    const bogus = new Blob([makeBytes("not a zip archive at all")]);
    await expect(deserializeProjectArchive(bogus)).rejects.toThrow(ProjectArchiveError);
  });

  it("rejects archives with unsupported schemaVersion", async () => {
    const badManifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: 99,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "a.png", width: 100, height: 100, format: "image/png" },
        working: { width: 100, height: 100 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [{ file: "states/state-0.png", mimeType: "image/png", width: 100, height: 100 }],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(badManifest)]) },
      { name: "states/state-0.png", blob: new Blob([makeBytes("img")]) }
    ]);

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/schema version/i);
  });

  it("rejects archives whose image dimensions exceed MAX_SOURCE_PIXELS", async () => {
    const hugeManifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "huge.png", width: 10000, height: 10000, format: "image/png" },
        working: { width: 10000, height: 10000 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 10000, height: 10000 }
      ],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(hugeManifest)]) },
      { name: "states/state-0.png", blob: new Blob([makeBytes("img")]) }
    ]);

    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      /memory limit/i
    );
  });

  it("rejects archives missing referenced image payloads", async () => {
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "missing.png", width: 100, height: 100, format: "image/png" },
        working: { width: 100, height: 100 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 100, height: 100 }
      ],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) }
    ]);

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/missing image payload/i);
  });

  it("rejects archives with CRC-32 mismatch or non-STORE compression with ProjectArchiveError", async () => {
    const archiveBlob = await serializeProjectArchive(makeFullSession());

    // Tamper with payload byte to trigger CRC-32 mismatch
    const tampered = new Uint8Array(await archiveBlob.arrayBuffer());
    tampered[60] ^= 0xff;
    await expect(deserializeProjectArchive(new Blob([tampered]))).rejects.toThrow(/CRC-32/i);

    // Mutate central directory compression method to DEFLATE (8)
    const nonStore = new Uint8Array(await archiveBlob.arrayBuffer());
    const view = new DataView(nonStore.buffer);
    const eocdOffset = nonStore.byteLength - 22;
    const cdOffset = view.getUint32(eocdOffset + 16, true);
    view.setUint16(cdOffset + 10, 8, true);
    await expect(deserializeProjectArchive(new Blob([nonStore]))).rejects.toThrow(
      /compression method/i
    );
  });

  it("rejects corrupted Base64 mask patch data with ProjectArchiveError", async () => {
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "bad-mask.png", width: 100, height: 100, format: "image/png" },
        working: { width: 100, height: 100 },
        operations: [],
        mask: {
          commands: [
            {
              kind: "patch",
              rect: { x: 0, y: 0, w: 2, h: 2 },
              dataBase64: "!!!not-valid-base64!!!",
              mode: "add"
            }
          ],
          commandIdx: 1
        }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 100, height: 100 }
      ],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      { name: "states/state-0.png", blob: new Blob([makeBytes("img")]) }
    ]);

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/corrupted patch data/i);
  });

  it("deserializes archives from non-slice mock Blob objects", async () => {
    const original = makeFullSession();
    const archiveBlob = await serializeProjectArchive(original);
    const rawBuf = await archiveBlob.arrayBuffer();
    const mockBlob = {
      size: rawBuf.byteLength,
      type: "application/zip",
      arrayBuffer: async () => rawBuf.slice(0)
    } as unknown as Blob;

    const restored = await deserializeProjectArchive(mockBlob);
    expect(restored.editStates.length).toBe(2);
    expect(restored.editStates[0].imageBlob.type).toBe("image/png");
    expect(new Uint8Array(await restored.editStates[0].imageBlob.arrayBuffer())).toEqual(
      FULL_SESSION_STATE0_BYTES
    );
    expect(new Uint8Array(await restored.result!.blob.arrayBuffer())).toEqual(
      FULL_SESSION_RESULT_BYTES
    );
  });

  it("cooperatively yields across ZIP and base64 chunks when deserializing a large multi-state archive with mask patches", async () => {
    const stateSize = 4 * 1024 * 1024;
    const patchSize = 1024 * 1024 + 333;
    const patchData = new Uint8Array(patchSize);
    for (let i = 0; i < patchSize; i += 197) {
      patchData[i] = (i * 17 + 3) & 0xff;
    }

    const session: PersistedSession = {
      schemaVersion: SESSION_SCHEMA_VERSION,
      id: "large-project",
      savedAt: 1_700_000_000_000,
      workspace: "edit",
      document: {
        id: "large-project",
        original: {
          fileName: "large-scan.png",
          width: 2048,
          height: 1536,
          format: "image/png"
        },
        working: { width: 2048, height: 1536 },
        operations: [],
        mask: {
          commands: [
            {
              kind: "patch",
              rect: { x: 0, y: 0, w: 1025, h: 1024 },
              data: patchData,
              mode: "add"
            }
          ],
          commandIdx: 1,
          checkpointBlob: (() => {
            const bytes = new Uint8Array(512 * 1024);
            bytes.set(makePngHeaderBytes(2048, 1536), 0);
            return new Blob([bytes], { type: "image/png" });
          })()
        }
      },
      editStates: Array.from({ length: 8 }, (_, idx) => {
        const bytes = new Uint8Array(stateSize);
        bytes.set(makePngHeaderBytes(2048, 1536), 0);
        bytes[25] = idx;
        bytes[stateSize - 1] = 255 - idx;
        return {
          imageBlob: new Blob([bytes], { type: "image/png" }),
          width: 2048,
          height: 1536
        };
      }),
      editStateIdx: 7,
      result: {
        blob: (() => {
          const bytes = new Uint8Array(stateSize);
          bytes.set(makeWebpHeaderBytes(2048, 1536), 0);
          return new Blob([bytes], { type: "image/webp" });
        })(),
        width: 2048,
        height: 1536,
        showResult: true
      },
      thumbnailBlob: (() => {
        const bytes = new Uint8Array(64 * 1024);
        bytes.set(makeJpegHeaderBytes(96, 72), 0);
        return new Blob([bytes], { type: "image/jpeg" });
      })(),
      imgInfo: "PNG · 2048×1536"
    };

    const archiveBlob = await serializeProjectArchive(session);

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

    try {
      await readZipBlobEntries(archiveBlob);
      const zipReadYields = yieldSpy.mock.calls.length;
      const minExpectedZipChunks = 8 * Math.ceil(stateSize / CRC_CHUNK_SIZE);
      expect(zipReadYields).toBeGreaterThanOrEqual(minExpectedZipChunks);

      yieldSpy.mockClear();

      const restored = await deserializeProjectArchive(archiveBlob);
      const totalArchiveYields = yieldSpy.mock.calls.length;
      const base64DecodeYields = totalArchiveYields - zipReadYields;
      const expectedBase64Chars = Math.ceil(patchSize / 3) * 4;
      const minExpectedBase64Chunks = Math.ceil(expectedBase64Chars / BASE64_CHAR_CHUNK_SIZE);
      expect(base64DecodeYields).toBeGreaterThanOrEqual(minExpectedBase64Chunks);

      expect(restored.editStates.length).toBe(8);
      expect(restored.editStates[0].imageBlob.type).toBe("image/png");
      expect(restored.editStates[0].imageBlob.size).toBe(stateSize);
      expect(restored.result?.blob.type).toBe("image/webp");
      expect(restored.thumbnailBlob?.type).toBe("image/jpeg");

      const patchCmd = restored.document.mask.commands[0];
      expect(patchCmd.kind).toBe("patch");
      if (patchCmd.kind === "patch") {
        expect(patchCmd.data.byteLength).toBe(patchSize);
        expect(patchCmd.data[0]).toBe(patchData[0]);
        expect(patchCmd.data[patchSize - 1]).toBe(patchData[patchSize - 1]);
      }
    } finally {
      nowSpy.mockRestore();
      if (originalScheduler === undefined) {
        delete globalWithScheduler.scheduler;
      } else {
        globalWithScheduler.scheduler = originalScheduler;
      }
    }
  });

  it("preserves extracted original metadata across .kroma serialize/deserialize round-trips", async () => {
    const iccBytes = new Uint8Array([0x00, 0x00, 0x00, 0x80, 0x61, 0x63, 0x73, 0x70]);
    const session = makeFullSession();
    session.document.original.metadata = {
      sourceFormat: "image/jpeg",
      icc: iccBytes,
      summary: {
        camera: "Fujifilm X-T5 · 35mm f/1.4",
        dateTaken: "2024-08-14 17:42:10",
        colorProfile: "Display P3 (ICC)",
        attribution: "A. Rivera",
        hasGps: true,
        hasExif: true,
        hasIptc: true,
        hasIcc: true,
        hasXmp: false
      },
      totalBytes: iccBytes.byteLength
    };

    const archiveBlob = await serializeProjectArchive(session);
    const restored = await deserializeProjectArchive(archiveBlob);

    expect(restored.document.original.metadata).toBeDefined();
    expect(restored.document.original.metadata?.summary.camera).toBe("Fujifilm X-T5 · 35mm f/1.4");
    expect(restored.document.original.metadata?.summary.hasGps).toBe(true);
    expect(restored.document.original.metadata?.icc).toEqual(iccBytes);
  });

  describe("MIME type allowlist", () => {
    function buildManifest(overrides: {
      stateMimeType?: unknown;
      checkpointMimeType?: unknown;
      resultMimeType?: unknown;
      thumbnailMimeType?: unknown;
      resultOverride?: unknown;
      thumbnailOverride?: unknown;
    } = {}) {
      const state: Record<string, unknown> = {
        file: "states/state-0.png",
        width: 100,
        height: 100
      };
      if ("stateMimeType" in overrides) {
        if (overrides.stateMimeType !== undefined) {
          state.mimeType = overrides.stateMimeType;
        }
      } else {
        state.mimeType = "image/png";
      }

      const mask: Record<string, unknown> = {
        commands: [],
        commandIdx: 0,
        checkpointFile: "mask/checkpoint.png"
      };
      if ("checkpointMimeType" in overrides) {
        if (overrides.checkpointMimeType !== undefined) {
          mask.checkpointMimeType = overrides.checkpointMimeType;
        }
      } else {
        mask.checkpointMimeType = "image/png";
      }

      const result: unknown =
        "resultOverride" in overrides
          ? overrides.resultOverride
          : (() => {
              const r: Record<string, unknown> = {
                file: "result.png",
                width: 100,
                height: 100,
                showResult: true
              };
              if ("resultMimeType" in overrides) {
                if (overrides.resultMimeType !== undefined) {
                  r.mimeType = overrides.resultMimeType;
                }
              } else {
                r.mimeType = "image/png";
              }
              return r;
            })();

      const thumbnail: unknown =
        "thumbnailOverride" in overrides
          ? overrides.thumbnailOverride
          : (() => {
              const t: Record<string, unknown> = {
                file: "thumbnail.jpg"
              };
              if ("thumbnailMimeType" in overrides) {
                if (overrides.thumbnailMimeType !== undefined) {
                  t.mimeType = overrides.thumbnailMimeType;
                }
              } else {
                t.mimeType = "image/jpeg";
              }
              return t;
            })();

      return {
        format: KROMA_ARCHIVE_FORMAT,
        schemaVersion: SESSION_SCHEMA_VERSION,
        workspace: "restore",
        document: {
          id: "1",
          original: { fileName: "sample.png", width: 100, height: 100, format: "image/png" },
          working: { width: 100, height: 100 },
          operations: [],
          mask
        },
        editStates: [state],
        editStateIdx: 0,
        result,
        thumbnail
      };
    }

    async function packManifest(manifest: unknown): Promise<Blob> {
      return createZipBlob([
        { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
        { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(100, 100)]) },
        { name: "mask/checkpoint.png", blob: new Blob([makePngHeaderBytes(100, 100)]) },
        { name: "result.png", blob: new Blob([makePngHeaderBytes(100, 100)]) },
        { name: "thumbnail.jpg", blob: new Blob([makeJpegHeaderBytes(96, 96)]) }
      ]);
    }

    it("rejects image/svg+xml, text/html, parameterized unsafe types, and non-string MIME values across all blob paths", async () => {
      const badValues: unknown[] = [
        "image/svg+xml",
        "text/html",
        "image/svg+xml; charset=utf-8",
        "TEXT/HTML; charset=utf-8",
        "application/javascript",
        "; charset=utf-8",
        null,
        123,
        { type: "image/png" },
        ["image/png"]
      ];

      for (const bad of badValues) {
        await expect(
          deserializeProjectArchive(await packManifest(buildManifest({ stateMimeType: bad })))
        ).rejects.toThrow(ProjectArchiveError);

        await expect(
          deserializeProjectArchive(await packManifest(buildManifest({ checkpointMimeType: bad })))
        ).rejects.toThrow(ProjectArchiveError);

        await expect(
          deserializeProjectArchive(await packManifest(buildManifest({ resultMimeType: bad })))
        ).rejects.toThrow(ProjectArchiveError);

        await expect(
          deserializeProjectArchive(await packManifest(buildManifest({ thumbnailMimeType: bad })))
        ).rejects.toThrow(ProjectArchiveError);
      }
    });

    it("rejects malformed result and thumbnail manifest entries", async () => {
      for (const malformed of [null, "result.png", 42, {}, { file: 123 }]) {
        await expect(
          deserializeProjectArchive(await packManifest(buildManifest({ resultOverride: malformed })))
        ).rejects.toThrow(ProjectArchiveError);

        await expect(
          deserializeProjectArchive(
            await packManifest(buildManifest({ thumbnailOverride: malformed }))
          )
        ).rejects.toThrow(ProjectArchiveError);
      }
    });

    it("accepts and normalizes valid image/png, image/jpeg, and image/webp MIME types including uppercase and parameters", async () => {
      const zip = await packManifest(
        buildManifest({
          stateMimeType: "  IMAGE/PNG  ",
          checkpointMimeType: "image/webp; charset=binary",
          resultMimeType: "Image/Jpeg; quality=90",
          thumbnailMimeType: "IMAGE/WEBP"
        })
      );

      const session = await deserializeProjectArchive(zip);
      expect(session.editStates[0].imageBlob.type).toBe("image/png");
      expect(session.document.mask.checkpointBlob?.type).toBe("image/webp");
      expect(session.result?.blob.type).toBe("image/jpeg");
      expect(session.thumbnailBlob?.type).toBe("image/webp");

      for (const observed of [
        session.editStates[0].imageBlob.type,
        session.document.mask.checkpointBlob?.type ?? "",
        session.result?.blob.type ?? "",
        session.thumbnailBlob?.type ?? ""
      ]) {
        expect(SAFE_RASTER_MIME_TYPES.has(observed)).toBe(true);
      }
    });

    it("falls back to safe defaults when mimeType fields are omitted or empty", async () => {
      const omittedZip = await packManifest(
        buildManifest({
          stateMimeType: undefined,
          checkpointMimeType: undefined,
          resultMimeType: undefined,
          thumbnailMimeType: undefined
        })
      );
      const omittedSession = await deserializeProjectArchive(omittedZip);
      expect(omittedSession.editStates[0].imageBlob.type).toBe("image/png");
      expect(omittedSession.document.mask.checkpointBlob?.type).toBe("image/png");
      expect(omittedSession.result?.blob.type).toBe("image/png");
      expect(omittedSession.thumbnailBlob?.type).toBe("image/jpeg");

      const emptyZip = await packManifest(
        buildManifest({
          stateMimeType: "",
          checkpointMimeType: "   ",
          resultMimeType: "",
          thumbnailMimeType: "  "
        })
      );
      const emptySession = await deserializeProjectArchive(emptyZip);
      expect(emptySession.editStates[0].imageBlob.type).toBe("image/png");
      expect(emptySession.document.mask.checkpointBlob?.type).toBe("image/png");
      expect(emptySession.result?.blob.type).toBe("image/png");
      expect(emptySession.thumbnailBlob?.type).toBe("image/jpeg");
    });

    it("exposes isSafeRasterMimeType for UI blob URL guards", () => {
      expect(isSafeRasterMimeType("image/png")).toBe(true);
      expect(isSafeRasterMimeType("IMAGE/JPEG")).toBe(true);
      expect(isSafeRasterMimeType("image/webp; charset=utf-8")).toBe(true);
      expect(isSafeRasterMimeType("image/svg+xml")).toBe(false);
      expect(isSafeRasterMimeType("text/html")).toBe(false);
      expect(isSafeRasterMimeType("")).toBe(false);
      expect(isSafeRasterMimeType(undefined)).toBe(false);
    });
  });

  it("rejects overlapping-range, duplicate-name, and excessive-entry-count ZIPs with ProjectArchiveError before manifest checks", async () => {
    const encoder = new TextEncoder();

    const makeLocal = (name: string, payload: Uint8Array): Uint8Array => {
      const nameBytes = encoder.encode(name);
      const checksum = crc32(payload);
      const out = new Uint8Array(30 + nameBytes.length + payload.byteLength);
      const lv = new DataView(out.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, payload.byteLength, true);
      lv.setUint32(22, payload.byteLength, true);
      lv.setUint16(26, nameBytes.length, true);
      out.set(nameBytes, 30);
      out.set(payload, 30 + nameBytes.length);
      return out;
    };

    const makeCentral = (name: string, payload: Uint8Array, offset: number): Uint8Array => {
      const nameBytes = encoder.encode(name);
      const checksum = crc32(payload);
      const out = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(out.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, payload.byteLength, true);
      cv.setUint32(24, payload.byteLength, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      out.set(nameBytes, 46);
      return out;
    };

    const makeZip = (
      locals: Uint8Array[],
      centrals: Uint8Array[],
      entryCountOverride?: number
    ): Blob => {
      const cdOffset = locals.reduce((s, p) => s + p.byteLength, 0);
      const cdSize = centrals.reduce((s, p) => s + p.byteLength, 0);
      const count = entryCountOverride ?? centrals.length;
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, count, true);
      ev.setUint16(10, count, true);
      ev.setUint32(12, cdSize, true);
      ev.setUint32(16, cdOffset, true);
      return new Blob([...locals, ...centrals, eocd], { type: "application/zip" });
    };

    // 1. 100 central directory entries pointing to localHeaderOffset = 0 (1,024-byte payload)
    const payload = new Uint8Array(1024).fill(0x55);
    const local0 = makeLocal("payload.bin", payload);
    const overlapHeaders = Array.from({ length: 100 }, (_, i) =>
      makeCentral(`entry-${i}.bin`, payload, 0)
    );
    const overlapZip = makeZip([local0], overlapHeaders);
    await expect(deserializeProjectArchive(overlapZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(overlapZip)).rejects.toThrow(
      /exceeds archive data bounds|overlapping/i
    );

    // 2. Duplicate entry names
    const dupA = makeLocal(KROMA_MANIFEST_NAME, makeBytes("{}"));
    const dupB = makeLocal(KROMA_MANIFEST_NAME, makeBytes("{}"));
    const dupZip = makeZip(
      [dupA, dupB],
      [
        makeCentral(KROMA_MANIFEST_NAME, makeBytes("{}"), 0),
        makeCentral(KROMA_MANIFEST_NAME, makeBytes("{}"), dupA.byteLength)
      ]
    );
    await expect(deserializeProjectArchive(dupZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(dupZip)).rejects.toThrow(/duplicate entry name/i);

    // 3. Excessive entry count
    const tooManyZip = makeZip([dupA], [makeCentral(KROMA_MANIFEST_NAME, makeBytes("{}"), 0)], MAX_ZIP_ENTRIES + 1);
    await expect(deserializeProjectArchive(tooManyZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(tooManyZip)).rejects.toThrow(/maximum entry count/i);
  });

  async function buildArchiveWithRawMask(
    maskSection: unknown,
    width = 1,
    height = 1,
    rawManifestJson?: string
  ): Promise<Blob> {
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "tiny.png", width, height, format: "image/png" },
        working: { width, height },
        operations: [],
        mask: maskSection
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width, height }
      ],
      editStateIdx: 0
    };
    const json = rawManifestJson ?? JSON.stringify(manifest);
    return createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([json], { type: "application/json" }) },
      {
        name: "states/state-0.png",
        blob: new Blob([makePngHeaderBytes(width, height)], { type: "image/png" })
      }
    ]);
  }

  it("rejects .kroma archives with extreme stroke coordinates on a 1x1 canvas", async () => {
    const zip = await buildArchiveWithRawMask(
      {
        commands: [
          {
            kind: "stroke",
            eraser: false,
            brush: 2,
            hardness: 50,
            opacity: 100,
            points: [
              { x: 0, y: 0 },
              { x: 200000, y: 0 }
            ]
          }
        ],
        commandIdx: 1
      },
      1,
      1
    );

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/out of bounds/i);
  });

  it("rejects .kroma archives with NaN or Infinity coordinates", async () => {
    // 1e309 parses as Infinity in JSON.parse
    const rawInfinityJson = JSON.stringify({
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "tiny.png", width: 100, height: 100, format: "image/png" },
        working: { width: 100, height: 100 },
        operations: [],
        mask: {
          commands: [
            {
              kind: "stroke",
              eraser: false,
              brush: 8,
              hardness: 50,
              opacity: 100,
              points: [{ x: 0, y: 0 }, { x: "__INF__", y: 10 }]
            }
          ],
          commandIdx: 1
        }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 100, height: 100 }
      ],
      editStateIdx: 0
    }).replace('"__INF__"', "1e309");

    const infZip = await buildArchiveWithRawMask(null, 100, 100, rawInfinityJson);
    await expect(deserializeProjectArchive(infZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(infZip)).rejects.toThrow(/non-finite/i);

    const nanLikeZip = await buildArchiveWithRawMask(
      {
        commands: [
          {
            kind: "stroke",
            eraser: false,
            brush: 8,
            hardness: 50,
            opacity: 100,
            points: [{ x: null, y: 10 }]
          }
        ],
        commandIdx: 1
      },
      100,
      100
    );
    await expect(deserializeProjectArchive(nanLikeZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(nanLikeZip)).rejects.toThrow(/non-finite/i);
  });

  it("rejects .kroma archives with unknown command kinds", async () => {
    const zip = await buildArchiveWithRawMask(
      {
        commands: [{ kind: "executeScript", payload: "bad" }],
        commandIdx: 1
      },
      100,
      100
    );

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/unknown mask command kind/i);
  });

  it("rejects .kroma archives with oversized command arrays or point arrays", async () => {
    const tooManyCommands = Array.from({ length: MAX_MASK_COMMANDS + 1 }, () => ({
      kind: "clear"
    }));
    const oversizedCmdZip = await buildArchiveWithRawMask(
      { commands: tooManyCommands, commandIdx: tooManyCommands.length },
      100,
      100
    );
    await expect(deserializeProjectArchive(oversizedCmdZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(oversizedCmdZip)).rejects.toThrow(/exceeds maximum/i);

    const tooManyPoints = Array.from({ length: MAX_MASK_COMMAND_POINTS + 1 }, () => ({
      x: 1,
      y: 1
    }));
    const oversizedPtsZip = await buildArchiveWithRawMask(
      {
        commands: [
          {
            kind: "stroke",
            eraser: false,
            brush: 8,
            hardness: 50,
            opacity: 100,
            points: tooManyPoints
          }
        ],
        commandIdx: 1
      },
      100,
      100
    );
    await expect(deserializeProjectArchive(oversizedPtsZip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(oversizedPtsZip)).rejects.toThrow(/point count/i);
  });

  it("rejects out-of-range brush, hardness, opacity, morph radius, and out-of-bounds box/lasso/patch commands", async () => {
    const badCases: unknown[] = [
      { kind: "stroke", eraser: false, brush: 0, hardness: 50, opacity: 100, points: [{ x: 1, y: 1 }] },
      { kind: "stroke", eraser: false, brush: 1000, hardness: 50, opacity: 100, points: [{ x: 1, y: 1 }] },
      { kind: "stroke", eraser: false, brush: 10, hardness: 150, opacity: 100, points: [{ x: 1, y: 1 }] },
      { kind: "stroke", eraser: false, brush: 10, hardness: 50, opacity: -5, points: [{ x: 1, y: 1 }] },
      { kind: "morph", op: "grow", radius: 0 },
      { kind: "morph", op: "grow", radius: 500 },
      { kind: "morph", op: "explode", radius: 2 },
      { kind: "box", rect: { x: 0, y: 0, w: 200000, h: 10 } },
      { kind: "lasso", points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 50000, y: 10 }] },
      { kind: "patch", rect: { x: -500, y: 0, w: 2, h: 2 }, dataBase64: "AAAA", mode: "add" }
    ];

    for (const badCmd of badCases) {
      const zip = await buildArchiveWithRawMask({ commands: [badCmd], commandIdx: 1 }, 100, 100);
      await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
    }
  });

  it("accepts legitimate edge strokes within brush margin and up to MAX_MASK_COMMANDS commands", async () => {
    const commands: MaskCommand[] = [
      {
        kind: "stroke",
        eraser: false,
        brush: 20,
        hardness: 50,
        opacity: 80,
        points: [
          { x: -15, y: -10 },
          { x: 115, y: 110 }
        ]
      },
      { kind: "box", rect: { x: 5, y: 5, w: 20, h: 20 } },
      {
        kind: "lasso",
        points: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 25, y: 50 }
        ]
      },
      { kind: "morph", op: "grow", radius: 4 },
      { kind: "invert" },
      { kind: "selectAll" },
      { kind: "clear" }
    ];
    while (commands.length < MAX_MASK_COMMANDS) {
      commands.push({ kind: "clear" });
    }

    const zip = await buildArchiveWithRawMask(
      { commands, commandIdx: MAX_MASK_COMMANDS },
      100,
      100
    );
    const restored = await deserializeProjectArchive(zip);
    expect(restored.document.mask.commands).toHaveLength(MAX_MASK_COMMANDS);
    expect(restored.document.mask.commandIdx).toBe(MAX_MASK_COMMANDS);
  });

  it("rejects archives exceeding MAX_ARCHIVE_EDIT_STATES", async () => {
    const count = MAX_ARCHIVE_EDIT_STATES + 1;
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "many-states.png", width: 16, height: 16, format: "image/png" },
        working: { width: 16, height: 16 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: Array.from({ length: count }, (_, idx) => ({
        file: `states/state-${idx}.png`,
        mimeType: "image/png",
        width: 16,
        height: 16
      })),
      editStateIdx: 0
    };
    const entries = [
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      ...Array.from({ length: count }, (_, idx) => ({
        name: `states/state-${idx}.png`,
        blob: new Blob([makePngHeaderBytes(16, 16)], { type: "image/png" })
      }))
    ];
    const zip = await createZipBlob(entries);

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/edit states/i);
  });

  it("rejects archives with duplicate editStates file references", async () => {
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "dup-states.png", width: 16, height: 16, format: "image/png" },
        working: { width: 16, height: 16 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 16, height: 16 },
        { file: "states/state-0.png", mimeType: "image/png", width: 16, height: 16 }
      ],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(16, 16)], { type: "image/png" }) }
    ]);

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/duplicate/i);
  });

  it("rejects oversized result.png with spoofed 16x16 manifest dimensions", async () => {
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "spoofed-result.png", width: 16, height: 16, format: "image/png" },
        working: { width: 16, height: 16 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 16, height: 16 }
      ],
      editStateIdx: 0,
      result: {
        file: "result.png",
        mimeType: "image/png",
        width: 16,
        height: 16,
        showResult: true
      }
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(16, 16)], { type: "image/png" }) },
      { name: "result.png", blob: new Blob([makePngHeaderBytes(8001, 8000)], { type: "image/png" }) }
    ]);

    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      ProjectArchiveError
    );
    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      /result image.*memory limit/i
    );
  });

  it("rejects oversized mask checkpoint PNG with spoofed 16x16 manifest dimensions", async () => {
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "spoofed-cp.png", width: 16, height: 16, format: "image/png" },
        working: { width: 16, height: 16 },
        operations: [],
        mask: {
          commands: [],
          commandIdx: 0,
          checkpointFile: "mask/checkpoint.png",
          checkpointMimeType: "image/png"
        }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 16, height: 16 }
      ],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(16, 16)], { type: "image/png" }) },
      {
        name: "mask/checkpoint.png",
        blob: new Blob([makePngHeaderBytes(8001, 8000)], { type: "image/png" })
      }
    ]);

    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      ProjectArchiveError
    );
    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      /mask checkpoint.*memory limit/i
    );
  });

  it("rejects archives whose total pixels across images exceed the archive pixel budget", async () => {
    // 5 distinct edit states of 8000x8000 (64 MP each = 320 MP > 256 MP total budget)
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "total-budget.png", width: 8000, height: 8000, format: "image/png" },
        working: { width: 8000, height: 8000 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: Array.from({ length: 5 }, (_, idx) => ({
        file: `states/state-${idx}.png`,
        mimeType: "image/png",
        width: 8000,
        height: 8000
      })),
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      ...Array.from({ length: 5 }, (_, idx) => ({
        name: `states/state-${idx}.png`,
        blob: new Blob([makePngHeaderBytes(8000, 8000)], { type: "image/png" })
      }))
    ]);

    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      ProjectArchiveError
    );
    await expect(deserializeProjectArchive(zip, MAX_SOURCE_PIXELS)).rejects.toThrow(
      /total image pixels/i
    );
  });

  it("parses PNG, JPEG, WebP, GIF, and BMP header dimensions accurately", () => {
    expect(parseImageHeaderDimensions(makePngHeaderBytes(8001, 8000))).toEqual({
      width: 8001,
      height: 8000
    });

    // Minimal JPEG with SOF0 marker (width=1920, height=1080)
    const jpeg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, // SOF0
      0x00, 0x0b, // length = 11
      0x08, // precision
      0x04, 0x38, // height = 1080
      0x07, 0x80, // width = 1920
      0x03, 0x01, 0x11, 0x00
    ]);
    expect(parseImageHeaderDimensions(jpeg)).toEqual({ width: 1920, height: 1080 });

    // Minimal WebP VP8X header (width=4096, height=2048 -> stored as w-1, h-1)
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    webp.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    webp.set([0x56, 0x50, 0x38, 0x58], 12); // VP8X
    const wMinus1 = 4096 - 1;
    const hMinus1 = 2048 - 1;
    webp[24] = wMinus1 & 0xff;
    webp[25] = (wMinus1 >> 8) & 0xff;
    webp[26] = (wMinus1 >> 16) & 0xff;
    webp[27] = hMinus1 & 0xff;
    webp[28] = (hMinus1 >> 8) & 0xff;
    webp[29] = (hMinus1 >> 16) & 0xff;
    expect(parseImageHeaderDimensions(webp)).toEqual({ width: 4096, height: 2048 });

    // Minimal GIF89a header (width=640, height=480)
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x80, 0x02, 0xe0, 0x01]);
    expect(parseImageHeaderDimensions(gif)).toEqual({ width: 640, height: 480 });

    // Non-image payload returns null
    expect(parseImageHeaderDimensions(makeBytes("not-an-image"))).toBeNull();
  });

  it("round-trips named snapshots with pin flags, notes, thumbnails, and metadata in .kroma archives", async () => {
    const snap1ImageBytes = makePngHeaderBytes(2048, 1536, "snapshot-1-image");
    const snap1ThumbBytes = makeJpegHeaderBytes(96, 72, { tag: "snapshot-1-thumb" });
    const snap2ImageBytes = makePngHeaderBytes(2048, 1536, "snapshot-2-image");
    const session: PersistedSession = {
      ...makeFullSession(),
      snapshots: [
        {
          id: "snap-1",
          name: "Clean sign removal",
          createdAt: 1_700_000_100_000,
          pinned: true,
          note: "Before color grade",
          width: 2048,
          height: 1536,
          opLabel: "Restore 2 regions",
          imageBlob: new Blob([snap1ImageBytes], { type: "image/png" }),
          thumbnailBlob: new Blob([snap1ThumbBytes], { type: "image/jpeg" })
        },
        {
          id: "snap-2",
          name: "Warm neon grade",
          createdAt: 1_700_000_200_000,
          pinned: false,
          width: 2048,
          height: 1536,
          imageBlob: new Blob([snap2ImageBytes], { type: "image/png" })
        }
      ]
    };

    const archiveBlob = await serializeProjectArchive(session);
    const restored = await deserializeProjectArchive(archiveBlob);

    expect(restored.snapshots).toHaveLength(2);
    expect(restored.snapshots?.[0].id).toBe("snap-1");
    expect(restored.snapshots?.[0].name).toBe("Clean sign removal");
    expect(restored.snapshots?.[0].pinned).toBe(true);
    expect(restored.snapshots?.[0].note).toBe("Before color grade");
    expect(restored.snapshots?.[0].opLabel).toBe("Restore 2 regions");
    expect(new Uint8Array(await restored.snapshots![0].imageBlob.arrayBuffer())).toEqual(snap1ImageBytes);
    expect(new Uint8Array(await restored.snapshots![0].thumbnailBlob!.arrayBuffer())).toEqual(snap1ThumbBytes);

    expect(restored.snapshots?.[1].id).toBe("snap-2");
    expect(restored.snapshots?.[1].pinned).toBe(false);
    expect(restored.snapshots?.[1].thumbnailBlob).toBeUndefined();
    expect(new Uint8Array(await restored.snapshots![1].imageBlob.arrayBuffer())).toEqual(snap2ImageBytes);
  });

  it("imports legacy v1 .kroma archives that omit snapshots cleanly", async () => {
    const legacy = makeFullSession();
    delete legacy.snapshots;
    const archiveBlob = await serializeProjectArchive(legacy);
    const restored = await deserializeProjectArchive(archiveBlob);

    expect(restored.snapshots).toBeUndefined();
    expect(restored.editStates).toHaveLength(2);
  });

  it("rejects .kroma archives exceeding the maximum snapshot limit", async () => {
    const manySnapshots = Array.from({ length: 13 }, (_, idx) => ({
      id: `snap-${idx}`,
      name: `Checkpoint ${idx + 1}`,
      createdAt: 1_700_000_000_000 + idx,
      pinned: false,
      file: `snapshots/snapshot-${idx}.png`,
      mimeType: "image/png",
      width: 100,
      height: 100
    }));
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: { fileName: "a.png", width: 100, height: 100, format: "image/png" },
        working: { width: 100, height: 100 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [{ file: "states/state-0.png", mimeType: "image/png", width: 100, height: 100 }],
      editStateIdx: 0,
      snapshots: manySnapshots
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
      { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(100, 100)], { type: "image/png" }) }
    ]);

    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/exceeding the maximum/i);
  });

  it("rejects manifest.json larger than MAX_ARCHIVE_MANIFEST_BYTES before calling JSON.parse", async () => {
    const oversizedBytes = new Uint8Array(MAX_ARCHIVE_MANIFEST_BYTES + 1024 * 1024);
    oversizedBytes.fill(0x20); // spaces (would fail JSON.parse if parsed)
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([oversizedBytes], { type: "application/json" }) },
      { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(100, 100)], { type: "image/png" }) }
    ]);

    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(zip)).rejects.toThrow(/manifest size limit/i);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }
  });

  it("rejects a 1x1 mask patch carrying 10,000 bytes in dataBase64 before calling atob", async () => {
    const oversizedPayload = new Uint8Array(10_000).fill(1);
    const oversizedBase64 = Buffer.from(oversizedPayload).toString("base64");
    const zip = await buildArchiveWithRawMask(
      {
        commands: [
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 1, h: 1 },
            dataBase64: oversizedBase64,
            mode: "add"
          }
        ],
        commandIdx: 1
      },
      100,
      100
    );

    const atobSpy = vi.spyOn(globalThis, "atob");
    try {
      await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(zip)).rejects.toThrow(/rect bounds/i);
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });

  it("rejects cumulative mask patch bytes exceeding MAX_ARCHIVE_MASK_PATCH_BYTES", async () => {
    // 3 patches of 3 MiB each = 9 MiB decoded (> 8 MiB MAX_ARCHIVE_MASK_PATCH_BYTES),
    // while total manifest JSON (~12 MiB) remains below MAX_ARCHIVE_MANIFEST_BYTES (16 MiB).
    const patchW = 2048;
    const patchH = 1536; // 3,145,728 bytes (3 MiB)
    const singlePatchBase64 = "A".repeat(Math.ceil((patchW * patchH) / 3) * 4);
    const zip = await buildArchiveWithRawMask(
      {
        commands: [
          { kind: "patch", rect: { x: 0, y: 0, w: patchW, h: patchH }, dataBase64: singlePatchBase64, mode: "add" },
          { kind: "patch", rect: { x: 0, y: 0, w: patchW, h: patchH }, dataBase64: singlePatchBase64, mode: "add" },
          { kind: "patch", rect: { x: 0, y: 0, w: patchW, h: patchH }, dataBase64: singlePatchBase64, mode: "add" }
        ],
        commandIdx: 3
      },
      patchW,
      patchH
    );

    expect(MAX_ARCHIVE_MASK_PATCH_BYTES).toBeLessThan(patchW * patchH * 3);
    await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
    await expect(deserializeProjectArchive(zip)).rejects.toThrow(/mask patch bytes/i);
  });

  it("deserializes empty mask patches (w=0 or h=0 with empty dataBase64) cleanly", async () => {
    const zip = await buildArchiveWithRawMask(
      {
        commands: [
          { kind: "patch", rect: { x: 0, y: 0, w: 0, h: 10 }, dataBase64: "", mode: "add" },
          { kind: "patch", rect: { x: 0, y: 0, w: 10, h: 0 }, dataBase64: "   ", mode: "subtract" }
        ],
        commandIdx: 2
      },
      100,
      100
    );

    const restored = await deserializeProjectArchive(zip);
    expect(restored.document.mask.commands).toHaveLength(2);
    const first = restored.document.mask.commands[0];
    const second = restored.document.mask.commands[1];
    expect(first.kind).toBe("patch");
    expect(second.kind).toBe("patch");
    if (first.kind === "patch" && second.kind === "patch") {
      expect(first.data.byteLength).toBe(0);
      expect(second.data.byteLength).toBe(0);
    }
  });

  it("drops oversized metadata exifBase64 in .kroma import without calling atob on the oversized string", async () => {
    const oversizedExifBytes = new Uint8Array(MAX_PERSISTED_METADATA_BYTES * 2 + 4096).fill(0x41);
    const oversizedExifBase64 = Buffer.from(oversizedExifBytes).toString("base64");
    const manifest = {
      format: KROMA_ARCHIVE_FORMAT,
      schemaVersion: SESSION_SCHEMA_VERSION,
      workspace: "restore",
      document: {
        id: "1",
        original: {
          fileName: "oversized-meta.jpg",
          width: 100,
          height: 100,
          format: "image/jpeg",
          metadata: {
            sourceFormat: "image/jpeg",
            exifBase64: oversizedExifBase64,
            summary: {
              hasGps: false,
              hasExif: true,
              hasIptc: false,
              hasIcc: false,
              hasXmp: false
            },
            totalBytes: oversizedExifBytes.byteLength
          }
        },
        working: { width: 100, height: 100 },
        operations: [],
        mask: { commands: [], commandIdx: 0 }
      },
      editStates: [
        { file: "states/state-0.png", mimeType: "image/png", width: 100, height: 100 }
      ],
      editStateIdx: 0
    };
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)], { type: "application/json" }) },
      { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(100, 100)], { type: "image/png" }) }
    ]);

    const atobSpy = vi.spyOn(globalThis, "atob");
    try {
      const restored = await deserializeProjectArchive(zip);
      expect(restored.document.original.metadata).toBeUndefined();
      expect(atobSpy).not.toHaveBeenCalledWith(oversizedExifBase64);
      expect(atobSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });

  describe("streaming JPEG header scan and fail-closed validation", () => {
    function buildSingleStateManifest(
      file: string,
      mimeType: string,
      width: number,
      height: number,
      extra: {
        checkpointFile?: string;
        result?: { file: string; mimeType: string; width: number; height: number; showResult: boolean };
        thumbnail?: { file: string; mimeType: string };
      } = {}
    ) {
      return {
        format: KROMA_ARCHIVE_FORMAT,
        schemaVersion: SESSION_SCHEMA_VERSION,
        workspace: "restore",
        document: {
          id: "1",
          original: { fileName: "photo.jpg", width, height, format: mimeType },
          working: { width, height },
          operations: [],
          mask: {
            commands: [],
            commandIdx: 0,
            ...(extra.checkpointFile
              ? { checkpointFile: extra.checkpointFile, checkpointMimeType: "image/png" }
              : {})
          }
        },
        editStates: [{ file, mimeType, width, height }],
        editStateIdx: 0,
        ...(extra.result ? { result: extra.result } : {}),
        ...(extra.thumbnail ? { thumbnail: extra.thumbnail } : {})
      };
    }

    it("accepts a JPEG with >64 KB of COM and APP1 metadata segments before a valid SOF0", async () => {
      const paddedJpeg = makeJpegHeaderBytes(1920, 1080, {
        paddingSegments: [
          { marker: 0xe1, segmentLength: 40_000 }, // APP1 (EXIF/XMP)
          { marker: 0xfe, segmentLength: 33_000 } // COM
        ]
      });
      expect(paddedJpeg.byteLength).toBeGreaterThan(65_536);

      const manifest = buildSingleStateManifest("states/state-0.jpg", "image/jpeg", 1920, 1080);
      const zip = await createZipBlob([
        { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
        { name: "states/state-0.jpg", blob: new Blob([paddedJpeg], { type: "image/jpeg" }) }
      ]);

      const restored = await deserializeProjectArchive(zip, MAX_SOURCE_PIXELS);
      expect(restored.editStates).toHaveLength(1);
      expect(restored.editStates[0].width).toBe(1920);
      expect(restored.editStates[0].height).toBe(1080);
    });

    it("rejects a JPEG with >64 KB of COM segments before an 8001x8000 SOF0 and spoofed 1x1 manifest", async () => {
      // SOI + two 33,000-byte COM (0xFF 0xFE) segments (>65,536 bytes) + SOF0 (8001x8000) + EOI
      const paddedOversizedJpeg = makeJpegHeaderBytes(8001, 8000, {
        paddingSegments: [
          { marker: 0xfe, segmentLength: 33_000 },
          { marker: 0xfe, segmentLength: 33_000 }
        ]
      });
      expect(paddedOversizedJpeg.byteLength).toBeGreaterThan(65_536);

      const manifest = buildSingleStateManifest("states/state-0.jpg", "image/jpeg", 1, 1);
      const bypassArchive = await createZipBlob([
        { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
        { name: "states/state-0.jpg", blob: new Blob([paddedOversizedJpeg], { type: "image/jpeg" }) }
      ]);

      await expect(deserializeProjectArchive(bypassArchive, MAX_SOURCE_PIXELS)).rejects.toThrow(
        ProjectArchiveError
      );
      await expect(deserializeProjectArchive(bypassArchive, MAX_SOURCE_PIXELS)).rejects.toThrow(
        /memory limit/i
      );
    });

    it("fails closed with ProjectArchiveError when any archive slot contains an unrecognized non-image blob", async () => {
      const bogusBytes = makeBytes("not-a-valid-image-header-payload");
      const validPng = makePngHeaderBytes(64, 64);

      // 1. Unrecognized edit state
      const badStateZip = await createZipBlob([
        {
          name: KROMA_MANIFEST_NAME,
          blob: new Blob([
            JSON.stringify(buildSingleStateManifest("states/state-0.png", "image/png", 64, 64))
          ])
        },
        { name: "states/state-0.png", blob: new Blob([bogusBytes], { type: "image/png" }) }
      ]);
      await expect(deserializeProjectArchive(badStateZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(badStateZip)).rejects.toThrow(
        /unrecognized or corrupted image header.*edit state 0/i
      );

      // 2. Unrecognized mask checkpoint
      const badCheckpointZip = await createZipBlob([
        {
          name: KROMA_MANIFEST_NAME,
          blob: new Blob([
            JSON.stringify(
              buildSingleStateManifest("states/state-0.png", "image/png", 64, 64, {
                checkpointFile: "mask/checkpoint.png"
              })
            )
          ])
        },
        { name: "states/state-0.png", blob: new Blob([validPng], { type: "image/png" }) },
        { name: "mask/checkpoint.png", blob: new Blob([bogusBytes], { type: "image/png" }) }
      ]);
      await expect(deserializeProjectArchive(badCheckpointZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(badCheckpointZip)).rejects.toThrow(
        /unrecognized or corrupted image header.*mask checkpoint/i
      );

      // 3. Unrecognized result image
      const badResultZip = await createZipBlob([
        {
          name: KROMA_MANIFEST_NAME,
          blob: new Blob([
            JSON.stringify(
              buildSingleStateManifest("states/state-0.png", "image/png", 64, 64, {
                result: {
                  file: "result.png",
                  mimeType: "image/png",
                  width: 64,
                  height: 64,
                  showResult: true
                }
              })
            )
          ])
        },
        { name: "states/state-0.png", blob: new Blob([validPng], { type: "image/png" }) },
        { name: "result.png", blob: new Blob([bogusBytes], { type: "image/png" }) }
      ]);
      await expect(deserializeProjectArchive(badResultZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(badResultZip)).rejects.toThrow(
        /unrecognized or corrupted image header.*result image/i
      );

      // 4. Unrecognized thumbnail image
      const badThumbZip = await createZipBlob([
        {
          name: KROMA_MANIFEST_NAME,
          blob: new Blob([
            JSON.stringify(
              buildSingleStateManifest("states/state-0.png", "image/png", 64, 64, {
                thumbnail: { file: "thumbnail.jpg", mimeType: "image/jpeg" }
              })
            )
          ])
        },
        { name: "states/state-0.png", blob: new Blob([validPng], { type: "image/png" }) },
        { name: "thumbnail.jpg", blob: new Blob([bogusBytes], { type: "image/jpeg" }) }
      ]);
      await expect(deserializeProjectArchive(badThumbZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(badThumbZip)).rejects.toThrow(
        /unrecognized or corrupted image header.*thumbnail image/i
      );
    });

    it("counts thumbnail pixels toward the archive total pixel budget and rejects oversized padded JPEG thumbnails", async () => {
      // 4 states of 8000x8000 (256 MP) + 100x100 thumbnail exceeds the 256 MP archive budget
      const manifest = {
        format: KROMA_ARCHIVE_FORMAT,
        schemaVersion: SESSION_SCHEMA_VERSION,
        workspace: "restore",
        document: {
          id: "1",
          original: { fileName: "budget.png", width: 8000, height: 8000, format: "image/png" },
          working: { width: 8000, height: 8000 },
          operations: [],
          mask: { commands: [], commandIdx: 0 }
        },
        editStates: Array.from({ length: 4 }, (_, idx) => ({
          file: `states/state-${idx}.png`,
          mimeType: "image/png",
          width: 8000,
          height: 8000
        })),
        editStateIdx: 0,
        thumbnail: { file: "thumbnail.jpg", mimeType: "image/jpeg" }
      };
      const budgetZip = await createZipBlob([
        { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)]) },
        ...Array.from({ length: 4 }, (_, idx) => ({
          name: `states/state-${idx}.png`,
          blob: new Blob([makePngHeaderBytes(8000, 8000)], { type: "image/png" })
        })),
        {
          name: "thumbnail.jpg",
          blob: new Blob([makeJpegHeaderBytes(100, 100)], { type: "image/jpeg" })
        }
      ]);
      await expect(deserializeProjectArchive(budgetZip, MAX_SOURCE_PIXELS)).rejects.toThrow(
        /total image pixels/i
      );

      // Padded >64 KB JPEG thumbnail exceeding MAX_SOURCE_PIXELS
      const oversizedThumb = makeJpegHeaderBytes(8001, 8000, {
        paddingSegments: [
          { marker: 0xfe, segmentLength: 33_000 },
          { marker: 0xfe, segmentLength: 33_000 }
        ]
      });
      const thumbManifest = buildSingleStateManifest("states/state-0.png", "image/png", 64, 64, {
        thumbnail: { file: "thumbnail.jpg", mimeType: "image/jpeg" }
      });
      const oversizedThumbZip = await createZipBlob([
        { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(thumbManifest)]) },
        { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(64, 64)]) },
        { name: "thumbnail.jpg", blob: new Blob([oversizedThumb], { type: "image/jpeg" }) }
      ]);
      await expect(deserializeProjectArchive(oversizedThumbZip, MAX_SOURCE_PIXELS)).rejects.toThrow(
        /thumbnail image.*memory limit/i
      );
    });

    it("handles progressive SOF2, 0xFF fill bytes, standalone markers, and malformed JPEG edge cases in readImageBlobDimensions", async () => {
      // Progressive JPEG (SOF2 = 0xC2) with 0xFF fill bytes and standalone markers (RST0, TEM, SOI) after >64 KB APP1
      const progressiveJpeg = makeJpegHeaderBytes(3840, 2160, {
        sofMarker: 0xc2,
        paddingSegments: [
          { marker: 0xe1, segmentLength: 40_000 },
          { marker: 0xe2, segmentLength: 30_000 }
        ],
        standaloneMarkersBeforeSof: [0xd0, 0x01, 0xd8, 0xd7],
        fillBytesBeforeSof: 12
      });
      expect(await readImageBlobDimensions(new Blob([progressiveJpeg]))).toEqual({
        width: 3840,
        height: 2160
      });

      // Zero-length segment (segmentLength < 2) -> null
      const zeroLenSeg = new Uint8Array([
        0xff, 0xd8, // SOI
        0xff, 0xfe, 0x00, 0x00, // COM with length 0 (invalid)
        0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00
      ]);
      expect(await readImageBlobDimensions(new Blob([zeroLenSeg]))).toBeNull();

      // Truncated segment (declared length past EOF) -> null
      const truncatedSeg = new Uint8Array([
        0xff, 0xd8, // SOI
        0xff, 0xfe, 0x00, 0xff, // COM claiming 255 bytes
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00
      ]);
      expect(await readImageBlobDimensions(new Blob([truncatedSeg]))).toBeNull();

      // SOS (0xDA) before SOF -> null
      const sosBeforeSof = new Uint8Array([
        0xff, 0xd8, // SOI
        0xff, 0xda, 0x00, 0x02, // SOS
        0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00
      ]);
      expect(await readImageBlobDimensions(new Blob([sosBeforeSof]))).toBeNull();

      // EOI (0xD9) before SOF -> null
      const eoiBeforeSof = new Uint8Array([
        0xff, 0xd8, // SOI
        0xff, 0xd9, // EOI
        0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x10, 0x00, 0x10, 0x01, 0x01, 0x11, 0x00
      ]);
      expect(await readImageBlobDimensions(new Blob([eoiBeforeSof]))).toBeNull();

      // Excessive marker count (> step cap of 4096) -> stops and returns null
      const manySegments = Array.from({ length: 4100 }, () => ({
        marker: 0xfe,
        segmentLength: 2
      }));
      const excessiveMarkersJpeg = makeJpegHeaderBytes(100, 100, {
        paddingSegments: manySegments
      });
      expect(await readImageBlobDimensions(new Blob([excessiveMarkersJpeg]))).toBeNull();
    });
  });

  describe("binary mask patch entries and compact manifest", () => {
    async function buildBinaryPatchArchive(
      commands: unknown[],
      extraEntries: Array<{ name: string; bytes: Uint8Array }> = [],
      width = 100,
      height = 100
    ): Promise<Blob> {
      const manifest = {
        format: KROMA_ARCHIVE_FORMAT,
        schemaVersion: SESSION_SCHEMA_VERSION,
        workspace: "restore",
        document: {
          id: "1",
          original: { fileName: "mask-test.png", width, height, format: "image/png" },
          working: { width, height },
          operations: [],
          mask: {
            commands,
            commandIdx: commands.length
          }
        },
        editStates: [
          { file: "states/state-0.png", mimeType: "image/png", width, height }
        ],
        editStateIdx: 0
      };
      return createZipBlob([
        { name: KROMA_MANIFEST_NAME, blob: new Blob([JSON.stringify(manifest)], { type: "application/json" }) },
        { name: "states/state-0.png", blob: new Blob([makePngHeaderBytes(width, height)], { type: "image/png" }) },
        ...extraEntries.map(e => ({
          name: e.name,
          blob: new Blob([e.bytes as BlobPart], { type: "application/octet-stream" })
        }))
      ]);
    }

    it("writes compact manifest JSON and binary ZIP entries for mask patches and round-trips multiple patches including subarrays and empty patches", async () => {
      const backing = new Uint8Array([99, 10, 20, 30, 40, 88]);
      const patch0Subarray = backing.subarray(1, 5); // [10, 20, 30, 40]
      const patch1Bytes = new Uint8Array([255, 0, 127, 64, 32, 16]);
      const emptyPatchBytes = new Uint8Array(0);

      const session = makeFullSession();
      session.document.mask.commands = [
        {
          kind: "stroke",
          eraser: false,
          brush: 16,
          hardness: 80,
          opacity: 100,
          points: [{ x: 4, y: 8 }, { x: 20, y: 24 }]
        },
        {
          kind: "patch",
          rect: { x: 0, y: 0, w: 2, h: 2 },
          data: patch0Subarray,
          mode: "add"
        },
        {
          kind: "patch",
          rect: { x: 10, y: 10, w: 3, h: 2 },
          data: patch1Bytes,
          mode: "subtract"
        },
        {
          kind: "patch",
          rect: { x: 0, y: 0, w: 0, h: 10 },
          data: emptyPatchBytes,
          mode: "add"
        }
      ];
      session.document.mask.commandIdx = 4;

      const archiveBlob = await serializeProjectArchive(session);
      const entries = await readZipBlobEntries(archiveBlob);

      // Verify compact manifest JSON with no pretty-print indentation and no dataBase64
      const manifestText = await entries.get(KROMA_MANIFEST_NAME)!.text();
      expect(manifestText).not.toContain("\n");
      expect(manifestText).not.toContain("dataBase64");

      const manifest = JSON.parse(manifestText);
      expect(manifest.document.mask.commands[1]).toEqual({
        kind: "patch",
        rect: { x: 0, y: 0, w: 2, h: 2 },
        file: "mask/patch-0.bin",
        mode: "add"
      });
      expect(manifest.document.mask.commands[2]).toEqual({
        kind: "patch",
        rect: { x: 10, y: 10, w: 3, h: 2 },
        file: "mask/patch-1.bin",
        mode: "subtract"
      });
      expect(manifest.document.mask.commands[3]).toEqual({
        kind: "patch",
        rect: { x: 0, y: 0, w: 0, h: 10 },
        file: "mask/patch-2.bin",
        mode: "add"
      });

      // Verify binary ZIP entries contain exact bytes
      expect(new Uint8Array(await entries.get("mask/patch-0.bin")!.arrayBuffer())).toEqual(
        new Uint8Array([10, 20, 30, 40])
      );
      expect(new Uint8Array(await entries.get("mask/patch-1.bin")!.arrayBuffer())).toEqual(patch1Bytes);
      expect(entries.get("mask/patch-2.bin")!.size).toBe(0);

      // Verify full round-trip equivalence
      const restored = await deserializeProjectArchive(archiveBlob);
      expect(restored.document.mask.commands).toHaveLength(4);
      const p0 = restored.document.mask.commands[1];
      const p1 = restored.document.mask.commands[2];
      const p2 = restored.document.mask.commands[3];
      expect(p0.kind === "patch" && Array.from(p0.data)).toEqual([10, 20, 30, 40]);
      expect(p1.kind === "patch" && Array.from(p1.data)).toEqual(Array.from(patch1Bytes));
      expect(p1.kind === "patch" && p1.mode).toBe("subtract");
      expect(p2.kind === "patch" && p2.data.byteLength).toBe(0);
    });

    it("restores legacy dataBase64 mask patches with byte-identical data and cooperative base64 yields", async () => {
      const patchSize = 1024 * 1024 + 333;
      const patchBytes = new Uint8Array(patchSize);
      for (let i = 0; i < patchSize; i += 131) {
        patchBytes[i] = (i * 29 + 7) & 0xff;
      }
      const patchBase64 = Buffer.from(patchBytes).toString("base64");
      const legacyZip = await buildBinaryPatchArchive(
        [
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 1025, h: 1024 },
            dataBase64: patchBase64,
            mode: "subtract"
          }
        ],
        [],
        2048,
        1536
      );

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

      try {
        await readZipBlobEntries(legacyZip);
        const zipReadYields = yieldSpy.mock.calls.length;
        yieldSpy.mockClear();

        const restored = await deserializeProjectArchive(legacyZip);
        const base64DecodeYields = yieldSpy.mock.calls.length - zipReadYields;
        const minExpectedBase64Chunks = Math.ceil(patchBase64.length / BASE64_CHAR_CHUNK_SIZE);
        expect(base64DecodeYields).toBeGreaterThanOrEqual(minExpectedBase64Chunks);

        const patchCmd = restored.document.mask.commands[0];
        expect(patchCmd.kind).toBe("patch");
        if (patchCmd.kind === "patch") {
          expect(patchCmd.mode).toBe("subtract");
          expect(patchCmd.data).toEqual(patchBytes);
        }
      } finally {
        nowSpy.mockRestore();
        if (originalScheduler === undefined) {
          delete globalWithScheduler.scheduler;
        } else {
          globalWithScheduler.scheduler = originalScheduler;
        }
      }
    });

    it("rejects patch commands specifying both file and dataBase64 or omitting both", async () => {
      const bothZip = await buildBinaryPatchArchive(
        [
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 2, h: 2 },
            file: "mask/patch-0.bin",
            dataBase64: "AAAA",
            mode: "add"
          }
        ],
        [{ name: "mask/patch-0.bin", bytes: new Uint8Array([0, 0, 0, 0]) }]
      );
      await expect(deserializeProjectArchive(bothZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(bothZip)).rejects.toThrow(/both file and dataBase64/i);

      const neitherZip = await buildBinaryPatchArchive([
        {
          kind: "patch",
          rect: { x: 0, y: 0, w: 2, h: 2 },
          mode: "add"
        }
      ]);
      await expect(deserializeProjectArchive(neitherZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(neitherZip)).rejects.toThrow(/missing patch data/i);
    });

    it("rejects invalid binary patch paths, missing entries, and duplicate file references", async () => {
      const invalidPaths: unknown[] = [
        "",
        123,
        null,
        "../patch-0.bin",
        "/mask/patch-0.bin",
        "mask/../states/state-0.png",
        "mask\\patch-0.bin",
        "states/state-0.png",
        "manifest.json",
        "mask/.",
        "mask/",
        "mask/patch\0.bin"
      ];

      for (const badPath of invalidPaths) {
        const zip = await buildBinaryPatchArchive([
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 2, h: 2 },
            file: badPath,
            mode: "add"
          }
        ]);
        await expect(deserializeProjectArchive(zip)).rejects.toThrow(ProjectArchiveError);
        await expect(deserializeProjectArchive(zip)).rejects.toThrow(/invalid mask patch file path/i);
      }

      // Missing ZIP entry
      const missingZip = await buildBinaryPatchArchive([
        {
          kind: "patch",
          rect: { x: 0, y: 0, w: 2, h: 2 },
          file: "mask/patch-missing.bin",
          mode: "add"
        }
      ]);
      await expect(deserializeProjectArchive(missingZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(missingZip)).rejects.toThrow(/missing mask patch payload/i);

      // Duplicate file reference across two patch commands
      const dupZip = await buildBinaryPatchArchive(
        [
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 2, h: 2 },
            file: "mask/patch-0.bin",
            mode: "add"
          },
          {
            kind: "patch",
            rect: { x: 2, y: 2, w: 2, h: 2 },
            file: "mask/patch-0.bin",
            mode: "subtract"
          }
        ],
        [{ name: "mask/patch-0.bin", bytes: new Uint8Array([1, 2, 3, 4]) }]
      );
      await expect(deserializeProjectArchive(dupZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(dupZip)).rejects.toThrow(/duplicate mask patch file reference/i);
    });

    it("rejects binary patches exceeding rect bounds or MAX_ARCHIVE_MASK_PATCH_BYTES before reading bytes", async () => {
      const oversizedForRect = new Uint8Array(10_000).fill(1);
      const rectOverflowZip = await buildBinaryPatchArchive(
        [
          {
            kind: "patch",
            rect: { x: 0, y: 0, w: 1, h: 1 },
            file: "mask/patch-0.bin",
            mode: "add"
          }
        ],
        [{ name: "mask/patch-0.bin", bytes: oversizedForRect }]
      );

      const originalArrayBuffer = Blob.prototype.arrayBuffer;
      const readSizes: number[] = [];
      const abSpy = vi.spyOn(Blob.prototype, "arrayBuffer").mockImplementation(function (this: Blob) {
        readSizes.push(this.size);
        return originalArrayBuffer.call(this);
      });

      try {
        await expect(deserializeProjectArchive(rectOverflowZip)).rejects.toThrow(ProjectArchiveError);
        await expect(deserializeProjectArchive(rectOverflowZip)).rejects.toThrow(/rect bounds/i);
        expect(readSizes).not.toContain(oversizedForRect.byteLength);
      } finally {
        abSpy.mockRestore();
      }

      // 3 binary patches of 3 MiB each = 9 MiB > 8 MiB MAX_ARCHIVE_MASK_PATCH_BYTES
      const patchW = 2048;
      const patchH = 1536;
      const threeMiB = new Uint8Array(patchW * patchH);
      const budgetOverflowZip = await buildBinaryPatchArchive(
        [
          { kind: "patch", rect: { x: 0, y: 0, w: patchW, h: patchH }, file: "mask/patch-0.bin", mode: "add" },
          { kind: "patch", rect: { x: 0, y: 0, w: patchW, h: patchH }, file: "mask/patch-1.bin", mode: "add" },
          { kind: "patch", rect: { x: 0, y: 0, w: patchW, h: patchH }, file: "mask/patch-2.bin", mode: "add" }
        ],
        [
          { name: "mask/patch-0.bin", bytes: threeMiB },
          { name: "mask/patch-1.bin", bytes: threeMiB },
          { name: "mask/patch-2.bin", bytes: threeMiB }
        ],
        patchW,
        patchH
      );

      await expect(deserializeProjectArchive(budgetOverflowZip)).rejects.toThrow(ProjectArchiveError);
      await expect(deserializeProjectArchive(budgetOverflowZip)).rejects.toThrow(/mask patch bytes/i);
    });

    it("cooperatively yields during serializeProjectArchive for 40x500 strokes and an 8 MiB mask patch", async () => {
      const patchW = 4096;
      const patchH = 2048;
      const patchBytes = new Uint8Array(patchW * patchH);
      patchBytes[0] = 0xab;
      patchBytes[patchBytes.byteLength - 1] = 0xcd;

      const strokes: MaskCommand[] = Array.from({ length: 40 }, (_, sIdx) => ({
        kind: "stroke",
        eraser: false,
        brush: 24,
        hardness: 80,
        opacity: 100,
        points: Array.from({ length: 500 }, (_, pIdx) => ({
          x: (sIdx * 37 + pIdx * 3) % patchW,
          y: (sIdx * 29 + pIdx * 2) % patchH
        }))
      }));

      const session = makeFullSession();
      session.document.original.width = patchW;
      session.document.original.height = patchH;
      session.document.working = { width: patchW, height: patchH };
      session.document.mask.commands = [
        ...strokes,
        {
          kind: "patch",
          rect: { x: 0, y: 0, w: patchW, h: patchH },
          data: patchBytes,
          mode: "add"
        }
      ];
      session.document.mask.commandIdx = strokes.length + 1;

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

      try {
        const archiveBlob = await serializeProjectArchive(session);
        const minExpectedPatchYields = Math.ceil(patchBytes.byteLength / CRC_CHUNK_SIZE);
        expect(yieldSpy.mock.calls.length).toBeGreaterThanOrEqual(minExpectedPatchYields);

        const entries = await readZipBlobEntries(archiveBlob);
        const manifestText = await entries.get(KROMA_MANIFEST_NAME)!.text();
        expect(manifestText).not.toContain("\n");
        expect(manifestText).not.toContain("dataBase64");
        expect(entries.get("mask/patch-0.bin")!.size).toBe(patchBytes.byteLength);
      } finally {
        nowSpy.mockRestore();
        if (originalScheduler === undefined) {
          delete globalWithScheduler.scheduler;
        } else {
          globalWithScheduler.scheduler = originalScheduler;
        }
      }
    });
  });
});

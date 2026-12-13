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
  SAFE_RASTER_MIME_TYPES,
  serializeProjectArchive
} from "./projectArchive";
import { MAX_PERSISTED_METADATA_BYTES } from "./imageMetadata";
import { CRC_CHUNK_SIZE, crc32, createZipBlob, MAX_ZIP_ENTRIES, readZipBlobEntries, YIELD_BUDGET_MS } from "./zipPackager";

function makeBytes(label: string): Uint8Array {
  return new TextEncoder().encode(label);
}

function makePngHeaderBytes(width: number, height: number): Uint8Array {
  const buf = new Uint8Array(25);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0); // PNG signature
  const view = new DataView(buf.buffer);
  view.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  buf[24] = 8; // bit depth
  return buf;
}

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
        checkpointBlob: new Blob([makeBytes("mask-checkpoint-png")], { type: "image/png" })
      }
    },
    editStates: [
      {
        imageBlob: new Blob([makeBytes("state-0-image")], { type: "image/png" }),
        width: 2048,
        height: 1536
      },
      {
        imageBlob: new Blob([makeBytes("state-1-image")], { type: "image/png" }),
        width: 2048,
        height: 1536,
        op: { id: "op-1", kind: "restore", label: "Restore 2 regions", regions: 2 }
      }
    ],
    editStateIdx: 1,
    result: {
      blob: new Blob([makeBytes("result-image")], { type: "image/png" }),
      width: 2048,
      height: 1536,
      showResult: true
    },
    thumbnailBlob: new Blob([makeBytes("thumb-jpeg")], { type: "image/jpeg" }),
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

    const state0Text = await restored.editStates[0].imageBlob.text();
    const state1Text = await restored.editStates[1].imageBlob.text();
    expect(state0Text).toBe("state-0-image");
    expect(state1Text).toBe("state-1-image");

    expect(restored.document.mask.commandIdx).toBe(2);
    expect(restored.document.mask.commands.length).toBe(2);
    const patchCmd = restored.document.mask.commands[1];
    expect(patchCmd.kind).toBe("patch");
    if (patchCmd.kind === "patch") {
      expect(patchCmd.data).toBeInstanceOf(Uint8Array);
      expect(Array.from(patchCmd.data)).toEqual([0, 128, 255, 64]);
    }

    expect(await restored.document.mask.checkpointBlob?.text()).toBe("mask-checkpoint-png");
    expect(await restored.result?.blob.text()).toBe("result-image");
    expect(restored.result?.showResult).toBe(true);
    expect(await restored.thumbnailBlob?.text()).toBe("thumb-jpeg");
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
    expect(await restored.editStates[0].imageBlob.text()).toBe("state-0-image");
    expect(await restored.result?.blob.text()).toBe("result-image");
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
          checkpointBlob: new Blob([new Uint8Array(512 * 1024)], { type: "image/png" })
        }
      },
      editStates: Array.from({ length: 8 }, (_, idx) => {
        const bytes = new Uint8Array(stateSize);
        bytes[0] = idx;
        bytes[stateSize - 1] = 255 - idx;
        return {
          imageBlob: new Blob([bytes], { type: "image/png" }),
          width: 2048,
          height: 1536
        };
      }),
      editStateIdx: 7,
      result: {
        blob: new Blob([new Uint8Array(stateSize)], { type: "image/webp" }),
        width: 2048,
        height: 1536,
        showResult: true
      },
      thumbnailBlob: new Blob([new Uint8Array(64 * 1024)], { type: "image/jpeg" }),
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
        { name: "states/state-0.png", blob: new Blob([makeBytes("state")]) },
        { name: "mask/checkpoint.png", blob: new Blob([makeBytes("checkpoint")]) },
        { name: "result.png", blob: new Blob([makeBytes("result")]) },
        { name: "thumbnail.jpg", blob: new Blob([makeBytes("thumb")]) }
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
      { name: "states/state-0.png", blob: new Blob([makeBytes("img")], { type: "image/png" }) }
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

  it("rejects manifest.json larger than MAX_ARCHIVE_MANIFEST_BYTES before calling JSON.parse", async () => {
    const oversizedBytes = new Uint8Array(MAX_ARCHIVE_MANIFEST_BYTES + 1024 * 1024);
    oversizedBytes.fill(0x20); // spaces (would fail JSON.parse if parsed)
    const zip = await createZipBlob([
      { name: KROMA_MANIFEST_NAME, blob: new Blob([oversizedBytes], { type: "application/json" }) },
      { name: "states/state-0.png", blob: new Blob([makeBytes("img")], { type: "image/png" }) }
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
      { name: "states/state-0.png", blob: new Blob([makeBytes("img")], { type: "image/png" }) }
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
});

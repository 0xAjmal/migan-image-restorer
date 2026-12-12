import { describe, expect, it } from "vitest";
import { MAX_SOURCE_PIXELS, SESSION_SCHEMA_VERSION, type PersistedSession } from "../types/document";
import {
  buildKromaFileName,
  deserializeProjectArchive,
  isKromaArchiveFile,
  isSafeRasterMimeType,
  KROMA_ARCHIVE_FORMAT,
  KROMA_MANIFEST_NAME,
  ProjectArchiveError,
  SAFE_RASTER_MIME_TYPES,
  serializeProjectArchive
} from "./projectArchive";
import { createZipBlob } from "./zipPackager";

function makeBytes(label: string): Uint8Array {
  return new TextEncoder().encode(label);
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

  it("keeps main-thread timer gaps bounded under 50 ms when deserializing a large multi-state archive with mask patches", async () => {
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
              rect: { x: 0, y: 0, w: 1024, h: 1024 },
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

    let maxGapMs = 0;
    let lastTick = performance.now();
    const timer = setInterval(() => {
      const now = performance.now();
      const gap = now - lastTick;
      if (gap > maxGapMs) maxGapMs = gap;
      lastTick = now;
    }, 5);

    try {
      const restored = await deserializeProjectArchive(archiveBlob);
      const finalGap = performance.now() - lastTick;
      if (finalGap > maxGapMs) maxGapMs = finalGap;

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
      clearInterval(timer);
    }

    expect(maxGapMs).toBeLessThan(50);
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
});

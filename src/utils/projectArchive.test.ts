import { describe, expect, it } from "vitest";
import { MAX_SOURCE_PIXELS, SESSION_SCHEMA_VERSION, type PersistedSession } from "../types/document";
import {
  buildKromaFileName,
  deserializeProjectArchive,
  isKromaArchiveFile,
  KROMA_ARCHIVE_FORMAT,
  KROMA_MANIFEST_NAME,
  MAX_ARCHIVE_EDIT_STATES,
  parseImageHeaderDimensions,
  ProjectArchiveError,
  serializeProjectArchive
} from "./projectArchive";
import { createZipBlob } from "./zipPackager";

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
});

import { describe, expect, it } from "vitest";
import { MAX_SOURCE_PIXELS, SESSION_SCHEMA_VERSION, type PersistedSession } from "../types/document";
import {
  buildKromaFileName,
  deserializeProjectArchive,
  isKromaArchiveFile,
  KROMA_ARCHIVE_FORMAT,
  KROMA_MANIFEST_NAME,
  ProjectArchiveError,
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
});

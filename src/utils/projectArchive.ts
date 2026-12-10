import {
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type EditOperation,
  type MaskCommand,
  type PersistedEditState,
  type PersistedSession,
  type WorkspaceTab
} from "../types/document";
import { generateProjectId } from "./sessionStorage";
import { createZipBlob, readZipBlob, type ZipEntryInput } from "./zipPackager";

export const KROMA_ARCHIVE_EXTENSION = ".kroma";
export const KROMA_MANIFEST_NAME = "manifest.json";
export const KROMA_ARCHIVE_FORMAT = "kroma-project";

const VALID_WORKSPACES = new Set<WorkspaceTab>([
  "restore",
  "edit",
  "expand",
  "enhance",
  "cutout",
  "batch"
]);

export class ProjectArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectArchiveError";
  }
}

export function isKromaArchiveFile(file: Pick<File, "name">): boolean {
  return file.name.toLowerCase().endsWith(KROMA_ARCHIVE_EXTENSION);
}

export function buildKromaFileName(originalName: string): string {
  const stem = originalName
    .replace(/^.*[\\/]/, "")
    .replace(/\.[^.]+$/, "")
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, "_")
    .trim();
  return `${stem || "kroma-project"}${KROMA_ARCHIVE_EXTENSION}`;
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

type SerializedMaskCommand =
  | Exclude<MaskCommand, { kind: "patch" }>
  | {
      kind: "patch";
      rect: { x: number; y: number; w: number; h: number };
      dataBase64: string;
      mode: "add" | "subtract";
    };

function serializeMaskCommands(commands: MaskCommand[]): SerializedMaskCommand[] {
  return commands.map(cmd => {
    if (cmd.kind === "patch") {
      return {
        kind: "patch",
        rect: cmd.rect,
        dataBase64: uint8ToBase64(cmd.data),
        mode: cmd.mode
      };
    }
    return cmd;
  });
}

function deserializeMaskCommands(raw: unknown): MaskCommand[] {
  if (!Array.isArray(raw)) {
    throw new ProjectArchiveError("Invalid .kroma archive: mask commands must be an array.");
  }
  return raw.map((item, idx) => {
    if (!item || typeof item !== "object" || typeof (item as { kind?: unknown }).kind !== "string") {
      throw new ProjectArchiveError(`Invalid .kroma archive: malformed mask command at index ${idx}.`);
    }
    const cmd = item as Record<string, unknown>;
    if (cmd.kind === "patch") {
      if (typeof cmd.dataBase64 !== "string") {
        throw new ProjectArchiveError(`Invalid .kroma archive: missing patch data at mask command ${idx}.`);
      }
      let data: Uint8Array;
      try {
        data = base64ToUint8(cmd.dataBase64);
      } catch {
        throw new ProjectArchiveError(`Invalid .kroma archive: corrupted patch data at mask command ${idx}.`);
      }
      return {
        kind: "patch",
        rect: cmd.rect as { x: number; y: number; w: number; h: number },
        data,
        mode: cmd.mode === "subtract" ? "subtract" : "add"
      };
    }
    return item as MaskCommand;
  });
}

interface ArchiveEditStateManifest {
  file: string;
  mimeType: string;
  width: number;
  height: number;
  crop?: { x: number; y: number; w: number; h: number };
  op?: EditOperation;
}

interface ArchiveManifest {
  format: typeof KROMA_ARCHIVE_FORMAT;
  schemaVersion: number;
  id: string;
  savedAt: number;
  workspace: WorkspaceTab;
  imgInfo: string;
  document: {
    id: string;
    original: {
      fileName: string;
      width: number;
      height: number;
      format: string;
    };
    working: {
      width: number;
      height: number;
      crop?: { x: number; y: number; w: number; h: number };
    };
    operations: EditOperation[];
    mask: {
      commands: SerializedMaskCommand[];
      commandIdx: number;
      checkpointFile?: string;
      checkpointMimeType?: string;
    };
  };
  editStates: ArchiveEditStateManifest[];
  editStateIdx: number;
  result?: {
    file: string;
    mimeType: string;
    width: number;
    height: number;
    showResult: boolean;
  };
  thumbnail?: {
    file: string;
    mimeType: string;
  };
}

function extFromMime(mime: string, fallback: string): string {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/webp") return "webp";
  if (mime === "image/png") return "png";
  return fallback;
}

function validateDimensions(width: unknown, height: unknown, label: string, maxPixels: number): void {
  if (
    typeof width !== "number" ||
    typeof height !== "number" ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0 ||
    !Number.isInteger(width) ||
    !Number.isInteger(height)
  ) {
    throw new ProjectArchiveError(`Invalid .kroma archive: ${label} has invalid image dimensions.`);
  }
  if (width * height > maxPixels) {
    throw new ProjectArchiveError(
      `Cannot import .kroma archive: ${label} (${width.toLocaleString()} × ${height.toLocaleString()}) exceeds the ${(maxPixels / 1e6).toFixed(0)} MP browser memory limit.`
    );
  }
}

/**
 * Serializes a PersistedSession into a portable uncompressed (.kroma) ZIP archive.
 */
export async function serializeProjectArchive(session: PersistedSession): Promise<Blob> {
  const entries: ZipEntryInput[] = [];

  const editStatesManifest: ArchiveEditStateManifest[] = session.editStates.map((state, idx) => {
    const mimeType = state.imageBlob.type || "image/png";
    const file = `states/state-${idx}.${extFromMime(mimeType, "png")}`;
    entries.push({ name: file, blob: state.imageBlob });
    return {
      file,
      mimeType,
      width: state.width,
      height: state.height,
      crop: state.crop,
      op: state.op
    };
  });

  let checkpointFile: string | undefined;
  let checkpointMimeType: string | undefined;
  if (session.document.mask.checkpointBlob) {
    checkpointMimeType = session.document.mask.checkpointBlob.type || "image/png";
    checkpointFile = `mask/checkpoint.${extFromMime(checkpointMimeType, "png")}`;
    entries.push({ name: checkpointFile, blob: session.document.mask.checkpointBlob });
  }

  let resultManifest: ArchiveManifest["result"];
  if (session.result) {
    const mimeType = session.result.blob.type || "image/png";
    const file = `result.${extFromMime(mimeType, "png")}`;
    entries.push({ name: file, blob: session.result.blob });
    resultManifest = {
      file,
      mimeType,
      width: session.result.width,
      height: session.result.height,
      showResult: session.result.showResult
    };
  }

  let thumbnailManifest: ArchiveManifest["thumbnail"];
  if (session.thumbnailBlob) {
    const mimeType = session.thumbnailBlob.type || "image/jpeg";
    const file = `thumbnail.${extFromMime(mimeType, "jpg")}`;
    entries.push({ name: file, blob: session.thumbnailBlob });
    thumbnailManifest = { file, mimeType };
  }

  const manifest: ArchiveManifest = {
    format: KROMA_ARCHIVE_FORMAT,
    schemaVersion: session.schemaVersion,
    id: session.id,
    savedAt: session.savedAt,
    workspace: session.workspace,
    imgInfo: session.imgInfo,
    document: {
      id: session.document.id,
      original: { ...session.document.original },
      working: { ...session.document.working },
      operations: [...session.document.operations],
      mask: {
        commands: serializeMaskCommands(session.document.mask.commands),
        commandIdx: session.document.mask.commandIdx,
        checkpointFile,
        checkpointMimeType
      }
    },
    editStates: editStatesManifest,
    editStateIdx: session.editStateIdx,
    result: resultManifest,
    thumbnail: thumbnailManifest
  };

  const manifestBlob = new Blob([JSON.stringify(manifest, null, 2)], {
    type: "application/json"
  });

  return createZipBlob([{ name: KROMA_MANIFEST_NAME, blob: manifestBlob }, ...entries]);
}

/**
 * Reads, validates, and deserializes a portable .kroma project archive into a PersistedSession.
 * Assigns a fresh project ID so importing never overwrites an existing local project.
 */
export async function deserializeProjectArchive(
  blob: Blob,
  maxSourcePixels: number = MAX_SOURCE_PIXELS
): Promise<PersistedSession> {
  let entries: Map<string, Uint8Array>;
  try {
    entries = await readZipBlob(blob);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Could not read ZIP structure.";
    throw new ProjectArchiveError(`Invalid .kroma project file: ${detail}`);
  }

  const manifestBytes = entries.get(KROMA_MANIFEST_NAME);
  if (!manifestBytes) {
    throw new ProjectArchiveError("Invalid .kroma project file: missing manifest.json.");
  }

  let rawManifest: unknown;
  try {
    const text = new TextDecoder("utf-8").decode(manifestBytes);
    rawManifest = JSON.parse(text);
  } catch {
    throw new ProjectArchiveError("Invalid .kroma project file: manifest.json is not valid JSON.");
  }

  if (!rawManifest || typeof rawManifest !== "object") {
    throw new ProjectArchiveError("Invalid .kroma project file: manifest root must be an object.");
  }

  const m = rawManifest as Partial<ArchiveManifest>;

  if (m.format !== KROMA_ARCHIVE_FORMAT) {
    throw new ProjectArchiveError("Invalid .kroma project file: unrecognized archive format.");
  }

  if (m.schemaVersion !== SESSION_SCHEMA_VERSION) {
    throw new ProjectArchiveError(
      `Unsupported .kroma project schema version (${String(m.schemaVersion)}). Expected version ${SESSION_SCHEMA_VERSION}.`
    );
  }

  if (!m.workspace || !VALID_WORKSPACES.has(m.workspace)) {
    throw new ProjectArchiveError("Invalid .kroma project file: invalid workspace tab.");
  }

  if (!m.document || !m.document.original || !m.document.working || !m.document.mask) {
    throw new ProjectArchiveError("Invalid .kroma project file: missing required document metadata.");
  }

  if (typeof m.document.original.fileName !== "string" || !m.document.original.fileName.trim()) {
    throw new ProjectArchiveError("Invalid .kroma project file: missing original fileName.");
  }

  validateDimensions(
    m.document.original.width,
    m.document.original.height,
    "original image",
    maxSourcePixels
  );
  validateDimensions(
    m.document.working.width,
    m.document.working.height,
    "working canvas",
    maxSourcePixels
  );

  if (!Array.isArray(m.editStates) || m.editStates.length === 0) {
    throw new ProjectArchiveError("Invalid .kroma project file: archive contains no edit states.");
  }

  if (
    typeof m.editStateIdx !== "number" ||
    !Number.isInteger(m.editStateIdx) ||
    m.editStateIdx < 0 ||
    m.editStateIdx >= m.editStates.length
  ) {
    throw new ProjectArchiveError("Invalid .kroma project file: editStateIdx is out of bounds.");
  }

  const commands = deserializeMaskCommands(m.document.mask.commands);
  const commandIdx =
    typeof m.document.mask.commandIdx === "number" && Number.isInteger(m.document.mask.commandIdx)
      ? Math.max(0, Math.min(m.document.mask.commandIdx, commands.length))
      : commands.length;

  const editStates: PersistedEditState[] = m.editStates.map((state, idx) => {
    if (!state || typeof state !== "object" || typeof state.file !== "string") {
      throw new ProjectArchiveError(`Invalid .kroma project file: malformed edit state at index ${idx}.`);
    }
    validateDimensions(state.width, state.height, `edit state ${idx}`, maxSourcePixels);
    const data = entries.get(state.file);
    if (!data || data.byteLength === 0) {
      throw new ProjectArchiveError(`Invalid .kroma project file: missing image payload "${state.file}".`);
    }
    return {
      imageBlob: new Blob([data], { type: state.mimeType || "image/png" }),
      width: state.width,
      height: state.height,
      crop: state.crop,
      op: state.op
    };
  });

  let checkpointBlob: Blob | undefined;
  if (m.document.mask.checkpointFile) {
    const cpBytes = entries.get(m.document.mask.checkpointFile);
    if (!cpBytes || cpBytes.byteLength === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing mask checkpoint "${m.document.mask.checkpointFile}".`
      );
    }
    checkpointBlob = new Blob([cpBytes], {
      type: m.document.mask.checkpointMimeType || "image/png"
    });
  }

  let result: PersistedSession["result"];
  if (m.result) {
    validateDimensions(m.result.width, m.result.height, "result image", maxSourcePixels);
    const resBytes = entries.get(m.result.file);
    if (!resBytes || resBytes.byteLength === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing result image "${m.result.file}".`
      );
    }
    result = {
      blob: new Blob([resBytes], { type: m.result.mimeType || "image/png" }),
      width: m.result.width,
      height: m.result.height,
      showResult: Boolean(m.result.showResult)
    };
  }

  let thumbnailBlob: Blob | undefined;
  if (m.thumbnail) {
    const thumbBytes = entries.get(m.thumbnail.file);
    if (thumbBytes && thumbBytes.byteLength > 0) {
      thumbnailBlob = new Blob([thumbBytes], { type: m.thumbnail.mimeType || "image/jpeg" });
    }
  }

  const importedId = generateProjectId();

  return {
    schemaVersion: SESSION_SCHEMA_VERSION,
    id: importedId,
    savedAt: Date.now(),
    workspace: m.workspace,
    document: {
      id: importedId,
      original: {
        fileName: m.document.original.fileName,
        width: m.document.original.width,
        height: m.document.original.height,
        format: typeof m.document.original.format === "string" ? m.document.original.format : "image/png"
      },
      working: {
        width: m.document.working.width,
        height: m.document.working.height,
        crop: m.document.working.crop
      },
      operations: Array.isArray(m.document.operations) ? m.document.operations : [],
      mask: {
        commands,
        commandIdx,
        checkpointBlob
      }
    },
    editStates,
    editStateIdx: m.editStateIdx,
    result,
    thumbnailBlob,
    imgInfo:
      typeof m.imgInfo === "string" && m.imgInfo
        ? m.imgInfo
        : `${m.document.original.width}×${m.document.original.height}`
  };
}

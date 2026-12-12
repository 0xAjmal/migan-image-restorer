import {
  MAX_MASK_COMMANDS,
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type EditOperation,
  type MaskCommand,
  type MorphOp,
  type PersistedEditState,
  type PersistedSession,
  type Point,
  type SelectionMode,
  type WorkspaceTab
} from "../types/document";
import type { Rect } from "./maskRoi";
import { generateProjectId } from "./sessionStorage";
import {
  createYieldState,
  createZipBlob,
  maybeYield,
  readZipBlobEntries,
  type YieldState,
  type ZipEntryInput
} from "./zipPackager";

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

const BASE64_CHAR_CHUNK_SIZE = 512 * 1024; // Must be a multiple of 4

async function base64ToUint8Async(b64: string, yieldState: YieldState): Promise<Uint8Array> {
  const normalized = /[\t\n\f\r ]/.test(b64) ? b64.replace(/[\t\n\f\r ]+/g, "") : b64;
  const len = normalized.length;
  if (len === 0) {
    return new Uint8Array(0);
  }
  if (len % 4 === 1) {
    throw new Error("Invalid base64 length");
  }

  const padding =
    len % 4 === 0 ? (normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0) : 0;
  const totalBytes = Math.floor((len * 3) / 4) - padding;
  const bytes = new Uint8Array(totalBytes);
  let byteOffset = 0;

  for (let charOffset = 0; charOffset < len; charOffset += BASE64_CHAR_CHUNK_SIZE) {
    const charEnd = Math.min(charOffset + BASE64_CHAR_CHUNK_SIZE, len);
    const chunk = normalized.slice(charOffset, charEnd);
    const binary = atob(chunk);
    if (charEnd < len && binary.length !== (chunk.length / 4) * 3) {
      throw new Error("Unexpected base64 padding before end of input");
    }
    for (let i = 0; i < binary.length; i++) {
      bytes[byteOffset + i] = binary.charCodeAt(i);
    }
    byteOffset += binary.length;
    await maybeYield(yieldState);
  }

  return byteOffset === totalBytes ? bytes : bytes.subarray(0, byteOffset);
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

export const MAX_MASK_COMMAND_POINTS = 10_000;
export const MIN_MASK_BRUSH_SIZE = 1;
export const MAX_MASK_BRUSH_SIZE = 512;
export const MIN_MASK_MORPH_RADIUS = 1;
export const MAX_MASK_MORPH_RADIUS = 64;

const DEFAULT_COORD_MARGIN = 64;
const VALID_MORPH_OPS = new Set<MorphOp>(["grow", "shrink", "smooth", "fillHoles"]);
const VALID_SELECTION_MODES = new Set<SelectionMode>(["add", "subtract"]);

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function validatePoint(
  raw: unknown,
  width: number,
  height: number,
  margin: number,
  label: string
): Point {
  if (!raw || typeof raw !== "object") {
    throw new ProjectArchiveError(`Invalid .kroma archive: malformed point in ${label}.`);
  }
  const { x, y } = raw as { x?: unknown; y?: unknown };
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) {
    throw new ProjectArchiveError(`Invalid .kroma archive: non-finite coordinates in ${label}.`);
  }
  if (x < -margin || x > width + margin || y < -margin || y > height + margin) {
    throw new ProjectArchiveError(`Invalid .kroma archive: coordinates out of bounds in ${label}.`);
  }
  return { x, y };
}

function validateRect(
  raw: unknown,
  width: number,
  height: number,
  margin: number,
  label: string
): Rect {
  if (!raw || typeof raw !== "object") {
    throw new ProjectArchiveError(`Invalid .kroma archive: malformed rect in ${label}.`);
  }
  const { x, y, w, h } = raw as { x?: unknown; y?: unknown; w?: unknown; h?: unknown };
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(w) || !isFiniteNumber(h)) {
    throw new ProjectArchiveError(`Invalid .kroma archive: non-finite rect fields in ${label}.`);
  }
  if (w < 0 || h < 0) {
    throw new ProjectArchiveError(`Invalid .kroma archive: negative rect dimensions in ${label}.`);
  }
  if (
    x < -margin ||
    y < -margin ||
    x > width + margin ||
    y > height + margin ||
    x + w > width + margin ||
    y + h > height + margin
  ) {
    throw new ProjectArchiveError(`Invalid .kroma archive: rect out of bounds in ${label}.`);
  }
  return { x, y, w, h };
}

async function deserializeMaskCommands(
  raw: unknown,
  width: number,
  height: number
): Promise<MaskCommand[]> {
  if (!Array.isArray(raw)) {
    throw new ProjectArchiveError("Invalid .kroma archive: mask commands must be an array.");
  }
  if (raw.length > MAX_MASK_COMMANDS) {
    throw new ProjectArchiveError(
      `Invalid .kroma archive: mask command count (${raw.length}) exceeds maximum of ${MAX_MASK_COMMANDS}.`
    );
  }
  const yieldState = createYieldState();
  const commands: MaskCommand[] = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx];
    if (!item || typeof item !== "object" || typeof (item as { kind?: unknown }).kind !== "string") {
      throw new ProjectArchiveError(`Invalid .kroma archive: malformed mask command at index ${idx}.`);
    }
    const cmd = item as Record<string, unknown>;
    const label = `mask command ${idx}`;
    switch (cmd.kind) {
      case "stroke": {
        if (typeof cmd.eraser !== "boolean") {
          throw new ProjectArchiveError(`Invalid .kroma archive: invalid eraser flag at ${label}.`);
        }
        if (
          !isFiniteNumber(cmd.brush) ||
          cmd.brush < MIN_MASK_BRUSH_SIZE ||
          cmd.brush > MAX_MASK_BRUSH_SIZE
        ) {
          throw new ProjectArchiveError(`Invalid .kroma archive: brush size out of range at ${label}.`);
        }
        if (!isFiniteNumber(cmd.hardness) || cmd.hardness < 0 || cmd.hardness > 100) {
          throw new ProjectArchiveError(`Invalid .kroma archive: hardness out of range at ${label}.`);
        }
        if (!isFiniteNumber(cmd.opacity) || cmd.opacity < 0 || cmd.opacity > 100) {
          throw new ProjectArchiveError(`Invalid .kroma archive: opacity out of range at ${label}.`);
        }
        if (!Array.isArray(cmd.points)) {
          throw new ProjectArchiveError(`Invalid .kroma archive: stroke points must be an array at ${label}.`);
        }
        if (cmd.points.length > MAX_MASK_COMMAND_POINTS) {
          throw new ProjectArchiveError(
            `Invalid .kroma archive: stroke point count (${cmd.points.length}) exceeds maximum of ${MAX_MASK_COMMAND_POINTS} at ${label}.`
          );
        }
        const margin = cmd.brush;
        const points: Point[] = [];
        for (let pIdx = 0; pIdx < cmd.points.length; pIdx++) {
          points.push(validatePoint(cmd.points[pIdx], width, height, margin, label));
        }
        commands.push({
          kind: "stroke",
          eraser: cmd.eraser,
          brush: cmd.brush,
          hardness: cmd.hardness,
          opacity: cmd.opacity,
          points
        });
        break;
      }
      case "box": {
        const rect = validateRect(cmd.rect, width, height, DEFAULT_COORD_MARGIN, label);
        commands.push({ kind: "box", rect });
        break;
      }
      case "lasso": {
        if (!Array.isArray(cmd.points)) {
          throw new ProjectArchiveError(`Invalid .kroma archive: lasso points must be an array at ${label}.`);
        }
        if (cmd.points.length > MAX_MASK_COMMAND_POINTS) {
          throw new ProjectArchiveError(
            `Invalid .kroma archive: lasso point count (${cmd.points.length}) exceeds maximum of ${MAX_MASK_COMMAND_POINTS} at ${label}.`
          );
        }
        const points: Point[] = [];
        for (let pIdx = 0; pIdx < cmd.points.length; pIdx++) {
          points.push(validatePoint(cmd.points[pIdx], width, height, DEFAULT_COORD_MARGIN, label));
        }
        commands.push({ kind: "lasso", points });
        break;
      }
      case "patch": {
        const rect = validateRect(cmd.rect, width, height, DEFAULT_COORD_MARGIN, label);
        if (typeof cmd.mode !== "string" || !VALID_SELECTION_MODES.has(cmd.mode as SelectionMode)) {
          throw new ProjectArchiveError(`Invalid .kroma archive: invalid patch mode at ${label}.`);
        }
        if (typeof cmd.dataBase64 !== "string") {
          throw new ProjectArchiveError(`Invalid .kroma archive: missing patch data at ${label}.`);
        }
        let data: Uint8Array;
        try {
          data = await base64ToUint8Async(cmd.dataBase64, yieldState);
        } catch {
          throw new ProjectArchiveError(`Invalid .kroma archive: corrupted patch data at ${label}.`);
        }
        commands.push({
          kind: "patch",
          rect,
          data,
          mode: cmd.mode as SelectionMode
        });
        break;
      }
      case "morph": {
        if (typeof cmd.op !== "string" || !VALID_MORPH_OPS.has(cmd.op as MorphOp)) {
          throw new ProjectArchiveError(`Invalid .kroma archive: invalid morph operation at ${label}.`);
        }
        if (
          !isFiniteNumber(cmd.radius) ||
          cmd.radius < MIN_MASK_MORPH_RADIUS ||
          cmd.radius > MAX_MASK_MORPH_RADIUS
        ) {
          throw new ProjectArchiveError(`Invalid .kroma archive: morph radius out of range at ${label}.`);
        }
        commands.push({
          kind: "morph",
          op: cmd.op as MorphOp,
          radius: cmd.radius
        });
        break;
      }
      case "invert":
        commands.push({ kind: "invert" });
        break;
      case "selectAll":
        commands.push({ kind: "selectAll" });
        break;
      case "clear":
        commands.push({ kind: "clear" });
        break;
      default:
        throw new ProjectArchiveError(
          `Invalid .kroma archive: unknown mask command kind "${cmd.kind}" at ${label}.`
        );
    }
    await maybeYield(yieldState);
  }
  return commands;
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
  let entries: Map<string, Blob>;
  try {
    entries = await readZipBlobEntries(blob);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Could not read ZIP structure.";
    throw new ProjectArchiveError(`Invalid .kroma project file: ${detail}`);
  }

  const manifestBlob = entries.get(KROMA_MANIFEST_NAME);
  if (!manifestBlob) {
    throw new ProjectArchiveError("Invalid .kroma project file: missing manifest.json.");
  }

  let rawManifest: unknown;
  try {
    const text =
      typeof manifestBlob.text === "function"
        ? await manifestBlob.text()
        : new TextDecoder("utf-8").decode(new Uint8Array(await manifestBlob.arrayBuffer()));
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

  const commands = await deserializeMaskCommands(
    m.document.mask.commands,
    m.document.working.width,
    m.document.working.height
  );
  const commandIdx =
    typeof m.document.mask.commandIdx === "number" && Number.isInteger(m.document.mask.commandIdx)
      ? Math.max(0, Math.min(m.document.mask.commandIdx, commands.length))
      : commands.length;

  const editStates: PersistedEditState[] = m.editStates.map((state, idx) => {
    if (!state || typeof state !== "object" || typeof state.file !== "string") {
      throw new ProjectArchiveError(`Invalid .kroma project file: malformed edit state at index ${idx}.`);
    }
    validateDimensions(state.width, state.height, `edit state ${idx}`, maxSourcePixels);
    const entryBlob = entries.get(state.file);
    if (!entryBlob || entryBlob.size === 0) {
      throw new ProjectArchiveError(`Invalid .kroma project file: missing image payload "${state.file}".`);
    }
    return {
      imageBlob: entryBlob.slice(0, entryBlob.size, state.mimeType || "image/png"),
      width: state.width,
      height: state.height,
      crop: state.crop,
      op: state.op
    };
  });

  let checkpointBlob: Blob | undefined;
  if (m.document.mask.checkpointFile) {
    const cpBlob = entries.get(m.document.mask.checkpointFile);
    if (!cpBlob || cpBlob.size === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing mask checkpoint "${m.document.mask.checkpointFile}".`
      );
    }
    checkpointBlob = cpBlob.slice(
      0,
      cpBlob.size,
      m.document.mask.checkpointMimeType || "image/png"
    );
  }

  let result: PersistedSession["result"];
  if (m.result) {
    validateDimensions(m.result.width, m.result.height, "result image", maxSourcePixels);
    const resBlob = entries.get(m.result.file);
    if (!resBlob || resBlob.size === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing result image "${m.result.file}".`
      );
    }
    result = {
      blob: resBlob.slice(0, resBlob.size, m.result.mimeType || "image/png"),
      width: m.result.width,
      height: m.result.height,
      showResult: Boolean(m.result.showResult)
    };
  }

  let thumbnailBlob: Blob | undefined;
  if (m.thumbnail) {
    const thumbBlob = entries.get(m.thumbnail.file);
    if (thumbBlob && thumbBlob.size > 0) {
      thumbnailBlob = thumbBlob.slice(
        0,
        thumbBlob.size,
        m.thumbnail.mimeType || "image/jpeg"
      );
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

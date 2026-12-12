import {
  MAX_EDIT_STATES,
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type EditOperation,
  type MaskCommand,
  type PersistedEditState,
  type PersistedSession,
  type WorkspaceTab
} from "../types/document";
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
export const MAX_ARCHIVE_EDIT_STATES = MAX_EDIT_STATES;
const MAX_ARCHIVE_TOTAL_PIXELS_MULTIPLIER = 4;
export const MAX_ARCHIVE_TOTAL_PIXELS = MAX_SOURCE_PIXELS * MAX_ARCHIVE_TOTAL_PIXELS_MULTIPLIER;
const IMAGE_HEADER_SNIFF_BYTES = 65_536;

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

async function deserializeMaskCommands(raw: unknown): Promise<MaskCommand[]> {
  if (!Array.isArray(raw)) {
    throw new ProjectArchiveError("Invalid .kroma archive: mask commands must be an array.");
  }
  const yieldState = createYieldState();
  const commands: MaskCommand[] = [];
  for (let idx = 0; idx < raw.length; idx++) {
    const item = raw[idx];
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
        data = await base64ToUint8Async(cmd.dataBase64, yieldState);
      } catch {
        throw new ProjectArchiveError(`Invalid .kroma archive: corrupted patch data at mask command ${idx}.`);
      }
      commands.push({
        kind: "patch",
        rect: cmd.rect as { x: number; y: number; w: number; h: number },
        data,
        mode: cmd.mode === "subtract" ? "subtract" : "add"
      });
    } else {
      commands.push(item as MaskCommand);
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
 * Inspects binary image header bytes (PNG, JPEG, WebP, GIF, BMP) to extract actual pixel dimensions
 * without decoding full pixel buffers. Returns null if the bytes do not match a recognized header.
 */
export function parseImageHeaderDimensions(
  bytes: Uint8Array
): { width: number; height: number } | null {
  if (bytes.byteLength < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // PNG: 8-byte signature + IHDR chunk (length 4, "IHDR" 4, width 4, height 4)
  if (
    bytes.byteLength >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a &&
    bytes[12] === 0x49 &&
    bytes[13] === 0x48 &&
    bytes[14] === 0x44 &&
    bytes[15] === 0x52
  ) {
    return {
      width: view.getUint32(16, false),
      height: view.getUint32(20, false)
    };
  }

  // JPEG: SOI 0xFF 0xD8 followed by markers until SOF*
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 1 < bytes.byteLength) {
      while (offset < bytes.byteLength && bytes[offset] !== 0xff) {
        offset += 1;
      }
      while (offset < bytes.byteLength && bytes[offset] === 0xff) {
        offset += 1;
      }
      if (offset >= bytes.byteLength) break;
      const marker = bytes[offset];
      offset += 1;

      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }
      if (offset + 2 > bytes.byteLength) break;
      const segmentLength = view.getUint16(offset, false);
      if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) {
        break;
      }

      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && segmentLength >= 7 && offset + 7 <= bytes.byteLength) {
        return {
          height: view.getUint16(offset + 3, false),
          width: view.getUint16(offset + 5, false)
        };
      }
      offset += segmentLength;
    }
    return null;
  }

  // WebP: RIFF....WEBP + VP8X / VP8  / VP8L
  if (
    bytes.byteLength >= 25 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk =
      String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X" && bytes.byteLength >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (
      chunk === "VP8 " &&
      bytes.byteLength >= 30 &&
      bytes[23] === 0x9d &&
      bytes[24] === 0x01 &&
      bytes[25] === 0x2a
    ) {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff
      };
    }
    if (chunk === "VP8L" && bytes[20] === 0x2f) {
      const bits = view.getUint32(21, true);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1
      };
    }
  }

  // GIF: GIF87a / GIF89a
  if (
    bytes.byteLength >= 10 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return {
      width: view.getUint16(6, true),
      height: view.getUint16(8, true)
    };
  }

  // BMP: BM
  if (bytes.byteLength >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) {
    const dibSize = view.getUint32(14, true);
    if (dibSize >= 40) {
      return {
        width: Math.abs(view.getInt32(18, true)),
        height: Math.abs(view.getInt32(22, true))
      };
    }
    if (dibSize === 12) {
      return {
        width: view.getUint16(18, true),
        height: view.getUint16(20, true)
      };
    }
  }

  return null;
}

async function readBlobHeaderBytes(blob: Blob, maxBytes = IMAGE_HEADER_SNIFF_BYTES): Promise<Uint8Array> {
  const head =
    typeof blob.slice === "function" ? blob.slice(0, Math.min(blob.size, maxBytes)) : blob;
  const buf = await head.arrayBuffer();
  return new Uint8Array(buf, 0, Math.min(buf.byteLength, maxBytes));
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

  if (m.editStates.length > MAX_ARCHIVE_EDIT_STATES) {
    throw new ProjectArchiveError(
      `Cannot import .kroma archive: archive contains ${m.editStates.length} edit states, exceeding the maximum of ${MAX_ARCHIVE_EDIT_STATES}.`
    );
  }

  if (
    typeof m.editStateIdx !== "number" ||
    !Number.isInteger(m.editStateIdx) ||
    m.editStateIdx < 0 ||
    m.editStateIdx >= m.editStates.length
  ) {
    throw new ProjectArchiveError("Invalid .kroma project file: editStateIdx is out of bounds.");
  }

  const commands = await deserializeMaskCommands(m.document.mask.commands);
  const commandIdx =
    typeof m.document.mask.commandIdx === "number" && Number.isInteger(m.document.mask.commandIdx)
      ? Math.max(0, Math.min(m.document.mask.commandIdx, commands.length))
      : commands.length;

  const maxTotalPixels = maxSourcePixels * MAX_ARCHIVE_TOTAL_PIXELS_MULTIPLIER;
  let totalPixels = 0;
  const yieldState = createYieldState();
  const seenStateFiles = new Set<string>();

  const assertTotalPixelBudget = (pixelsToAdd: number) => {
    totalPixels += pixelsToAdd;
    if (totalPixels > maxTotalPixels) {
      throw new ProjectArchiveError(
        `Cannot import .kroma archive: total image pixels exceed the ${(maxTotalPixels / 1e6).toFixed(0)} MP archive memory limit.`
      );
    }
  };

  const editStates: PersistedEditState[] = [];
  for (let idx = 0; idx < m.editStates.length; idx++) {
    const state = m.editStates[idx];
    if (!state || typeof state !== "object" || typeof state.file !== "string" || !state.file) {
      throw new ProjectArchiveError(`Invalid .kroma project file: malformed edit state at index ${idx}.`);
    }
    if (seenStateFiles.has(state.file)) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: duplicate edit state image reference "${state.file}".`
      );
    }
    seenStateFiles.add(state.file);

    validateDimensions(state.width, state.height, `edit state ${idx}`, maxSourcePixels);
    const entryBlob = entries.get(state.file);
    if (!entryBlob || entryBlob.size === 0) {
      throw new ProjectArchiveError(`Invalid .kroma project file: missing image payload "${state.file}".`);
    }

    const headerDims = parseImageHeaderDimensions(await readBlobHeaderBytes(entryBlob));
    if (headerDims) {
      validateDimensions(headerDims.width, headerDims.height, `edit state ${idx}`, maxSourcePixels);
    }
    const statePixels = headerDims
      ? Math.max(state.width * state.height, headerDims.width * headerDims.height)
      : state.width * state.height;
    assertTotalPixelBudget(statePixels);

    editStates.push({
      imageBlob: entryBlob.slice(0, entryBlob.size, state.mimeType || "image/png"),
      width: state.width,
      height: state.height,
      crop: state.crop,
      op: state.op
    });
    await maybeYield(yieldState);
  }

  let checkpointBlob: Blob | undefined;
  if (m.document.mask.checkpointFile) {
    const cpBlob = entries.get(m.document.mask.checkpointFile);
    if (!cpBlob || cpBlob.size === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing mask checkpoint "${m.document.mask.checkpointFile}".`
      );
    }
    const cpHeaderDims = parseImageHeaderDimensions(await readBlobHeaderBytes(cpBlob));
    if (cpHeaderDims) {
      validateDimensions(cpHeaderDims.width, cpHeaderDims.height, "mask checkpoint", maxSourcePixels);
      assertTotalPixelBudget(cpHeaderDims.width * cpHeaderDims.height);
    } else {
      assertTotalPixelBudget(m.document.working.width * m.document.working.height);
    }
    checkpointBlob = cpBlob.slice(
      0,
      cpBlob.size,
      m.document.mask.checkpointMimeType || "image/png"
    );
    await maybeYield(yieldState);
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
    const resHeaderDims = parseImageHeaderDimensions(await readBlobHeaderBytes(resBlob));
    if (resHeaderDims) {
      validateDimensions(resHeaderDims.width, resHeaderDims.height, "result image", maxSourcePixels);
    }
    const resultPixels = resHeaderDims
      ? Math.max(m.result.width * m.result.height, resHeaderDims.width * resHeaderDims.height)
      : m.result.width * m.result.height;
    assertTotalPixelBudget(resultPixels);
    result = {
      blob: resBlob.slice(0, resBlob.size, m.result.mimeType || "image/png"),
      width: m.result.width,
      height: m.result.height,
      showResult: Boolean(m.result.showResult)
    };
    await maybeYield(yieldState);
  }

  let thumbnailBlob: Blob | undefined;
  if (m.thumbnail) {
    const thumbBlob = entries.get(m.thumbnail.file);
    if (thumbBlob && thumbBlob.size > 0) {
      const thumbHeaderDims = parseImageHeaderDimensions(await readBlobHeaderBytes(thumbBlob));
      if (thumbHeaderDims) {
        validateDimensions(thumbHeaderDims.width, thumbHeaderDims.height, "thumbnail image", maxSourcePixels);
      }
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

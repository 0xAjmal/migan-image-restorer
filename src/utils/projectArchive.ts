import {
  MAX_EDIT_STATES,
  MAX_MASK_COMMANDS,
  MAX_PROJECT_SNAPSHOTS,
  MAX_SOURCE_PIXELS,
  SESSION_SCHEMA_VERSION,
  type EditOperation,
  type MaskCommand,
  type MorphOp,
  type PersistedEditState,
  type PersistedSession,
  type Point,
  type ProjectSnapshot,
  type SelectionMode,
  type WorkspaceTab
} from "../types/document";
import { uint8ToBase64 } from "./binaryEncoding";
import {
  deserializeExtractedMetadata,
  serializeExtractedMetadata,
  type SerializedExtractedMetadata
} from "./imageMetadata";
import type { Rect } from "./maskRoi";
import { generateProjectId } from "./sessionStorage";
import {
  CRC_CHUNK_SIZE,
  createYieldState,
  createZipBlob,
  MAX_ZIP_PATH_LENGTH,
  maybeYield,
  readZipBlobEntries,
  type YieldState,
  type ZipEntryInput
} from "./zipPackager";

export const KROMA_ARCHIVE_EXTENSION = ".kroma";
export const KROMA_MANIFEST_NAME = "manifest.json";
export const KROMA_ARCHIVE_FORMAT = "kroma-project";
export const MAX_ARCHIVE_EDIT_STATES = MAX_EDIT_STATES;
export const MAX_ARCHIVE_SNAPSHOTS = MAX_PROJECT_SNAPSHOTS;
export const MAX_ARCHIVE_MANIFEST_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_ARCHIVE_MASK_PATCH_BYTES = 8 * 1024 * 1024; // 8 MiB
const MAX_ARCHIVE_TOTAL_PIXELS_MULTIPLIER = 4;
export const MAX_ARCHIVE_TOTAL_PIXELS = MAX_SOURCE_PIXELS * MAX_ARCHIVE_TOTAL_PIXELS_MULTIPLIER;
const INITIAL_IMAGE_HEADER_BYTES = 64;
const MAX_JPEG_MARKER_STEPS = 4096;

export const SAFE_RASTER_MIME_TYPES = new Set<string>([
  "image/png",
  "image/jpeg",
  "image/webp"
]);

export type SafeRasterMimeType = "image/png" | "image/jpeg" | "image/webp";

export function normalizeSafeRasterMimeType(mime: unknown): SafeRasterMimeType | null {
  if (typeof mime !== "string") {
    return null;
  }
  const baseType = mime.trim().toLowerCase().split(";")[0].trim();
  if (!SAFE_RASTER_MIME_TYPES.has(baseType)) {
    return null;
  }
  return baseType as SafeRasterMimeType;
}

export function isSafeRasterMimeType(mime: unknown): boolean {
  return normalizeSafeRasterMimeType(mime) !== null;
}

function validateArchiveMimeType(
  raw: unknown,
  fallback: SafeRasterMimeType,
  label: string
): SafeRasterMimeType {
  if (raw === undefined) {
    return fallback;
  }
  if (typeof raw !== "string") {
    throw new ProjectArchiveError(
      `Invalid .kroma project file: ${label} has a non-string MIME type.`
    );
  }
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "") {
    return fallback;
  }
  const baseType = trimmed.split(";")[0].trim();
  if (!SAFE_RASTER_MIME_TYPES.has(baseType)) {
    throw new ProjectArchiveError(
      `Invalid .kroma project file: unsupported MIME type "${baseType || trimmed}" for ${label}.`
    );
  }
  return baseType as SafeRasterMimeType;
}

const VALID_WORKSPACES = new Set<WorkspaceTab>([
  "restore",
  "edit",
  "expand",
  "enhance",
  "cutout",
  "generate",
  "batch",
  "collage"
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

export const BASE64_CHAR_CHUNK_SIZE = 512 * 1024; // Must be a multiple of 4

function maxBase64RawLength(maxDecodedBytes: number): number {
  const safeBytes = Math.max(0, maxDecodedBytes);
  const base64Chars = Math.ceil(safeBytes / 3) * 4;
  // Allow modest formatting whitespace (e.g. MIME line wraps) without scanning huge strings
  return base64Chars + Math.ceil(base64Chars / 32) + 16;
}

function estimateBase64DecodedBytes(b64: string): number | null {
  const normalized = /[\t\n\f\r ]/.test(b64) ? b64.replace(/[\t\n\f\r ]+/g, "") : b64;
  const len = normalized.length;
  if (len === 0) {
    return 0;
  }
  if (len % 4 === 1) {
    return null;
  }
  const padding =
    len % 4 === 0 ? (normalized.endsWith("==") ? 2 : normalized.endsWith("=") ? 1 : 0) : 0;
  return Math.floor((len * 3) / 4) - padding;
}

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
      file: string;
      mode: SelectionMode;
    };

function serializeMaskCommands(
  commands: MaskCommand[],
  entries: ZipEntryInput[]
): SerializedMaskCommand[] {
  let patchIdx = 0;
  return commands.map(cmd => {
    if (cmd.kind === "patch") {
      const file = `mask/patch-${patchIdx++}.bin`;
      entries.push({
        name: file,
        blob: new Blob([cmd.data as BlobPart], { type: "application/octet-stream" })
      });
      return {
        kind: "patch",
        rect: cmd.rect,
        file,
        mode: cmd.mode
      };
    }
    return cmd;
  });
}

function isValidMaskPatchPath(file: string): boolean {
  if (!file || file.length > MAX_ZIP_PATH_LENGTH) {
    return false;
  }
  if (file.startsWith("/") || file.endsWith("/") || file.includes("\\")) {
    return false;
  }
  if (/[\x00-\x1f\x7f]/.test(file)) {
    return false;
  }
  const parts = file.split("/");
  if (parts.length < 2 || parts[0] !== "mask") {
    return false;
  }
  for (const part of parts) {
    if (!part || part === "." || part === "..") {
      return false;
    }
  }
  return true;
}

async function readBlobBytesChunked(blob: Blob, yieldState: YieldState): Promise<Uint8Array> {
  if (blob.size === 0) {
    return new Uint8Array(0);
  }
  if (typeof blob.slice !== "function" || blob.size <= CRC_CHUNK_SIZE) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    await maybeYield(yieldState);
    return bytes;
  }
  const out = new Uint8Array(blob.size);
  let offset = 0;
  while (offset < blob.size) {
    const end = Math.min(offset + CRC_CHUNK_SIZE, blob.size);
    const chunk = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
    out.set(chunk, offset);
    offset += chunk.byteLength;
    await maybeYield(yieldState);
    if (chunk.byteLength === 0) {
      break;
    }
  }
  return offset === out.byteLength ? out : out.subarray(0, offset);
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
  height: number,
  entries: Map<string, Blob>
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
  const seenPatchFiles = new Set<string>();
  let totalPatchBytes = 0;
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
        const hasFile = cmd.file !== undefined;
        const hasBase64 = cmd.dataBase64 !== undefined;
        if (hasFile && hasBase64) {
          throw new ProjectArchiveError(
            `Invalid .kroma archive: patch command cannot specify both file and dataBase64 at ${label}.`
          );
        }
        if (!hasFile && !hasBase64) {
          throw new ProjectArchiveError(`Invalid .kroma archive: missing patch data at ${label}.`);
        }
        const expectedBytes = Math.ceil(rect.w) * Math.ceil(rect.h);
        let data: Uint8Array;
        if (hasFile) {
          if (typeof cmd.file !== "string" || !isValidMaskPatchPath(cmd.file)) {
            throw new ProjectArchiveError(
              `Invalid .kroma archive: invalid mask patch file path at ${label}.`
            );
          }
          if (seenPatchFiles.has(cmd.file)) {
            throw new ProjectArchiveError(
              `Invalid .kroma archive: duplicate mask patch file reference "${cmd.file}" at ${label}.`
            );
          }
          seenPatchFiles.add(cmd.file);
          const patchBlob = entries.get(cmd.file);
          if (!patchBlob) {
            throw new ProjectArchiveError(
              `Invalid .kroma archive: missing mask patch payload "${cmd.file}" at ${label}.`
            );
          }
          if (patchBlob.size > expectedBytes) {
            throw new ProjectArchiveError(
              `Invalid .kroma archive: corrupted patch data (${patchBlob.size} bytes) exceeds rect bounds (${expectedBytes} bytes) at ${label}.`
            );
          }
          if (totalPatchBytes + patchBlob.size > MAX_ARCHIVE_MASK_PATCH_BYTES) {
            throw new ProjectArchiveError(
              `Cannot import .kroma archive: total mask patch bytes exceed the ${(MAX_ARCHIVE_MASK_PATCH_BYTES / (1024 * 1024)).toFixed(0)} MB archive limit at ${label}.`
            );
          }
          data = await readBlobBytesChunked(patchBlob, yieldState);
        } else {
          if (typeof cmd.dataBase64 !== "string") {
            throw new ProjectArchiveError(`Invalid .kroma archive: missing patch data at ${label}.`);
          }
          const remainingPatchBytes = MAX_ARCHIVE_MASK_PATCH_BYTES - totalPatchBytes;
          if (cmd.dataBase64.length > maxBase64RawLength(expectedBytes)) {
            throw new ProjectArchiveError(
              `Invalid .kroma archive: corrupted patch data exceeds rect bounds (${expectedBytes} bytes) at ${label}.`
            );
          }
          if (cmd.dataBase64.length > maxBase64RawLength(remainingPatchBytes)) {
            throw new ProjectArchiveError(
              `Cannot import .kroma archive: total mask patch bytes exceed the ${(MAX_ARCHIVE_MASK_PATCH_BYTES / (1024 * 1024)).toFixed(0)} MB archive limit at ${label}.`
            );
          }
          const estimatedBytes = estimateBase64DecodedBytes(cmd.dataBase64);
          if (estimatedBytes !== null) {
            if (estimatedBytes > expectedBytes) {
              throw new ProjectArchiveError(
                `Invalid .kroma archive: corrupted patch data (${estimatedBytes} bytes) exceeds rect bounds (${expectedBytes} bytes) at ${label}.`
              );
            }
            if (totalPatchBytes + estimatedBytes > MAX_ARCHIVE_MASK_PATCH_BYTES) {
              throw new ProjectArchiveError(
                `Cannot import .kroma archive: total mask patch bytes exceed the ${(MAX_ARCHIVE_MASK_PATCH_BYTES / (1024 * 1024)).toFixed(0)} MB archive limit at ${label}.`
              );
            }
          }
          try {
            data = await base64ToUint8Async(cmd.dataBase64, yieldState);
          } catch {
            throw new ProjectArchiveError(`Invalid .kroma archive: corrupted patch data at ${label}.`);
          }
        }
        if (data.byteLength > expectedBytes) {
          throw new ProjectArchiveError(
            `Invalid .kroma archive: corrupted patch data (${data.byteLength} bytes) exceeds rect bounds (${expectedBytes} bytes) at ${label}.`
          );
        }
        totalPatchBytes += data.byteLength;
        if (totalPatchBytes > MAX_ARCHIVE_MASK_PATCH_BYTES) {
          throw new ProjectArchiveError(
            `Cannot import .kroma archive: total mask patch bytes exceed the ${(MAX_ARCHIVE_MASK_PATCH_BYTES / (1024 * 1024)).toFixed(0)} MB archive limit at ${label}.`
          );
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

interface ArchiveSnapshotManifest {
  id: string;
  name: string;
  createdAt: number;
  pinned: boolean;
  note?: string;
  file: string;
  mimeType: string;
  width: number;
  height: number;
  crop?: { x: number; y: number; w: number; h: number };
  opLabel?: string;
  thumbnailFile?: string;
  thumbnailMimeType?: string;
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
      metadata?: SerializedExtractedMetadata;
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
  snapshots?: ArchiveSnapshotManifest[];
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

async function readBlobSlice(blob: Blob, start: number, length: number): Promise<Uint8Array> {
  const end = Math.min(blob.size, start + length);
  if (start < 0 || start >= end) {
    return new Uint8Array(0);
  }
  const buf = await blob.slice(start, end).arrayBuffer();
  return new Uint8Array(buf);
}

/**
 * Inspects image dimensions from a Blob without full pixel decoding or buffering
 * large JPEG metadata segments (COM, APPn, DQT, DHT). Returns null if the header
 * is unrecognized, malformed, or truncated.
 */
export async function readImageBlobDimensions(
  blob: Blob
): Promise<{ width: number; height: number } | null> {
  if (blob.size < 10) {
    return null;
  }

  if (typeof blob.slice !== "function") {
    const buf = await blob.arrayBuffer();
    return parseImageHeaderDimensions(new Uint8Array(buf));
  }

  const head = await readBlobSlice(blob, 0, INITIAL_IMAGE_HEADER_BYTES);
  if (head.byteLength < 10) {
    return null;
  }

  // Non-JPEG formats (PNG, WebP, GIF, BMP) store dimensions within the initial header slice.
  if (head[0] !== 0xff || head[1] !== 0xd8) {
    return parseImageHeaderDimensions(head);
  }

  // JPEG: stream through marker headers via blob.slice without reading segment payloads.
  let offset = 2;
  let steps = 0;

  while (offset + 1 < blob.size && steps < MAX_JPEG_MARKER_STEPS) {
    steps += 1;
    const prefix = await readBlobSlice(blob, offset, 4);
    if (prefix.byteLength < 2) {
      break;
    }

    // Outside entropy-coded data (which starts at SOS), markers must begin with 0xFF.
    if (prefix[0] !== 0xff) {
      break;
    }

    // Skip any 0xFF fill bytes before the marker code.
    let markerIdx = 1;
    while (markerIdx < prefix.byteLength && prefix[markerIdx] === 0xff) {
      markerIdx += 1;
    }
    if (markerIdx >= prefix.byteLength) {
      if (offset + prefix.byteLength >= blob.size) {
        break;
      }
      // Keep the trailing 0xFF so the next iteration still sees the marker lead-in.
      offset += prefix.byteLength - 1;
      continue;
    }

    const marker = prefix[markerIdx];
    const markerOffset = offset + markerIdx;

    // 0xFF 0x00 is byte-stuffing (invalid outside scan data).
    if (marker === 0x00) {
      break;
    }

    // Standalone markers without a 2-byte length field: SOI, TEM, RST0-RST7.
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset = markerOffset + 1;
      continue;
    }

    // Stop at End of Image (EOI) or Start of Scan (SOS).
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    const lengthOffset = markerOffset + 1;
    if (lengthOffset + 2 > blob.size) {
      break;
    }

    let segmentLength: number;
    if (markerIdx + 2 < prefix.byteLength) {
      segmentLength = (prefix[markerIdx + 1] << 8) | prefix[markerIdx + 2];
    } else {
      const lenBytes = await readBlobSlice(blob, lengthOffset, 2);
      if (lenBytes.byteLength < 2) {
        break;
      }
      segmentLength = (lenBytes[0] << 8) | lenBytes[1];
    }

    if (segmentLength < 2 || lengthOffset + segmentLength > blob.size) {
      break;
    }

    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (segmentLength < 7) {
        break;
      }
      const dims = await readBlobSlice(blob, lengthOffset + 3, 4);
      if (dims.byteLength < 4) {
        break;
      }
      return {
        height: (dims[0] << 8) | dims[1],
        width: (dims[2] << 8) | dims[3]
      };
    }

    offset = lengthOffset + segmentLength;
  }

  return null;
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

  let snapshotsManifest: ArchiveSnapshotManifest[] | undefined;
  if (Array.isArray(session.snapshots) && session.snapshots.length > 0) {
    snapshotsManifest = session.snapshots.map((snap, idx) => {
      const mimeType = snap.imageBlob.type || "image/png";
      const file = `snapshots/snapshot-${idx}.${extFromMime(mimeType, "png")}`;
      entries.push({ name: file, blob: snap.imageBlob });

      let thumbnailFile: string | undefined;
      let thumbnailMimeType: string | undefined;
      if (snap.thumbnailBlob) {
        thumbnailMimeType = snap.thumbnailBlob.type || "image/jpeg";
        thumbnailFile = `snapshots/thumb-${idx}.${extFromMime(thumbnailMimeType, "jpg")}`;
        entries.push({ name: thumbnailFile, blob: snap.thumbnailBlob });
      }

      return {
        id: snap.id,
        name: snap.name,
        createdAt: snap.createdAt,
        pinned: Boolean(snap.pinned),
        ...(snap.note ? { note: snap.note } : {}),
        file,
        mimeType,
        width: snap.width,
        height: snap.height,
        ...(snap.crop ? { crop: snap.crop } : {}),
        ...(snap.opLabel ? { opLabel: snap.opLabel } : {}),
        ...(thumbnailFile ? { thumbnailFile, thumbnailMimeType } : {})
      };
    });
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
      original: {
        fileName: session.document.original.fileName,
        width: session.document.original.width,
        height: session.document.original.height,
        format: session.document.original.format,
        metadata: session.document.original.metadata
          ? serializeExtractedMetadata(session.document.original.metadata)
          : undefined
      },
      working: { ...session.document.working },
      operations: [...session.document.operations],
      mask: {
        commands: serializeMaskCommands(session.document.mask.commands, entries),
        commandIdx: session.document.mask.commandIdx,
        checkpointFile,
        checkpointMimeType
      }
    },
    editStates: editStatesManifest,
    editStateIdx: session.editStateIdx,
    ...(snapshotsManifest ? { snapshots: snapshotsManifest } : {}),
    result: resultManifest,
    thumbnail: thumbnailManifest
  };

  const manifestBlob = new Blob([JSON.stringify(manifest)], {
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
  if (manifestBlob.size > MAX_ARCHIVE_MANIFEST_BYTES) {
    throw new ProjectArchiveError(
      `Cannot import .kroma archive: manifest.json (${(manifestBlob.size / (1024 * 1024)).toFixed(1)} MB) exceeds the ${(MAX_ARCHIVE_MANIFEST_BYTES / (1024 * 1024)).toFixed(0)} MB manifest size limit.`
    );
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

  const commands = await deserializeMaskCommands(
    m.document.mask.commands,
    m.document.working.width,
    m.document.working.height,
    entries
  );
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
    const mimeType = validateArchiveMimeType(state.mimeType, "image/png", `edit state ${idx}`);
    const entryBlob = entries.get(state.file);
    if (!entryBlob || entryBlob.size === 0) {
      throw new ProjectArchiveError(`Invalid .kroma project file: missing image payload "${state.file}".`);
    }
    const headerDims = await readImageBlobDimensions(entryBlob);
    if (!headerDims) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: unrecognized or corrupted image header for edit state ${idx} ("${state.file}").`
      );
    }
    validateDimensions(headerDims.width, headerDims.height, `edit state ${idx}`, maxSourcePixels);
    const statePixels = Math.max(state.width * state.height, headerDims.width * headerDims.height);
    assertTotalPixelBudget(statePixels);

    editStates.push({
      imageBlob: entryBlob.slice(0, entryBlob.size, mimeType),
      width: state.width,
      height: state.height,
      crop: state.crop,
      op: state.op
    });
    await maybeYield(yieldState);
  }

  let checkpointBlob: Blob | undefined;
  if (m.document.mask.checkpointFile !== undefined) {
    if (typeof m.document.mask.checkpointFile !== "string" || !m.document.mask.checkpointFile) {
      throw new ProjectArchiveError("Invalid .kroma project file: malformed mask checkpoint metadata.");
    }
    const checkpointMimeType = validateArchiveMimeType(
      m.document.mask.checkpointMimeType,
      "image/png",
      "mask checkpoint"
    );
    const cpBlob = entries.get(m.document.mask.checkpointFile);
    if (!cpBlob || cpBlob.size === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing mask checkpoint "${m.document.mask.checkpointFile}".`
      );
    }
    const cpHeaderDims = await readImageBlobDimensions(cpBlob);
    if (!cpHeaderDims) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: unrecognized or corrupted image header for mask checkpoint ("${m.document.mask.checkpointFile}").`
      );
    }
    validateDimensions(cpHeaderDims.width, cpHeaderDims.height, "mask checkpoint", maxSourcePixels);
    assertTotalPixelBudget(cpHeaderDims.width * cpHeaderDims.height);
    checkpointBlob = cpBlob.slice(0, cpBlob.size, checkpointMimeType);
    await maybeYield(yieldState);
  }

  let result: PersistedSession["result"];
  if (m.result !== undefined) {
    if (!m.result || typeof m.result !== "object" || typeof m.result.file !== "string") {
      throw new ProjectArchiveError("Invalid .kroma project file: malformed result metadata.");
    }
    validateDimensions(m.result.width, m.result.height, "result image", maxSourcePixels);
    const resultMimeType = validateArchiveMimeType(m.result.mimeType, "image/png", "result image");
    const resBlob = entries.get(m.result.file);
    if (!resBlob || resBlob.size === 0) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: missing result image "${m.result.file}".`
      );
    }
    const resHeaderDims = await readImageBlobDimensions(resBlob);
    if (!resHeaderDims) {
      throw new ProjectArchiveError(
        `Invalid .kroma project file: unrecognized or corrupted image header for result image ("${m.result.file}").`
      );
    }
    validateDimensions(resHeaderDims.width, resHeaderDims.height, "result image", maxSourcePixels);
    const resultPixels = Math.max(
      m.result.width * m.result.height,
      resHeaderDims.width * resHeaderDims.height
    );
    assertTotalPixelBudget(resultPixels);
    result = {
      blob: resBlob.slice(0, resBlob.size, resultMimeType),
      width: m.result.width,
      height: m.result.height,
      showResult: Boolean(m.result.showResult)
    };
    await maybeYield(yieldState);
  }

  let thumbnailBlob: Blob | undefined;
  if (m.thumbnail !== undefined) {
    if (!m.thumbnail || typeof m.thumbnail !== "object" || typeof m.thumbnail.file !== "string") {
      throw new ProjectArchiveError("Invalid .kroma project file: malformed thumbnail metadata.");
    }
    const thumbnailMimeType = validateArchiveMimeType(
      m.thumbnail.mimeType,
      "image/jpeg",
      "thumbnail"
    );
    const thumbBlob = entries.get(m.thumbnail.file);
    if (thumbBlob && thumbBlob.size > 0) {
      const thumbHeaderDims = await readImageBlobDimensions(thumbBlob);
      if (!thumbHeaderDims) {
        throw new ProjectArchiveError(
          `Invalid .kroma project file: unrecognized or corrupted image header for thumbnail image ("${m.thumbnail.file}").`
        );
      }
      validateDimensions(thumbHeaderDims.width, thumbHeaderDims.height, "thumbnail image", maxSourcePixels);
      assertTotalPixelBudget(thumbHeaderDims.width * thumbHeaderDims.height);
      thumbnailBlob = thumbBlob.slice(0, thumbBlob.size, thumbnailMimeType);
    }
  }

  let snapshots: ProjectSnapshot[] | undefined;
  if (m.snapshots !== undefined) {
    if (!Array.isArray(m.snapshots)) {
      throw new ProjectArchiveError("Invalid .kroma project file: snapshots must be an array.");
    }
    if (m.snapshots.length > MAX_ARCHIVE_SNAPSHOTS) {
      throw new ProjectArchiveError(
        `Cannot import .kroma archive: archive contains ${m.snapshots.length} snapshots, exceeding the maximum of ${MAX_ARCHIVE_SNAPSHOTS}.`
      );
    }
    const parsedSnapshots: ProjectSnapshot[] = [];
    const seenSnapshotIds = new Set<string>();
    const seenSnapshotFiles = new Set<string>();
    for (let idx = 0; idx < m.snapshots.length; idx++) {
      const snap = m.snapshots[idx];
      if (
        !snap ||
        typeof snap !== "object" ||
        typeof snap.id !== "string" ||
        !snap.id.trim() ||
        typeof snap.name !== "string" ||
        !snap.name.trim() ||
        typeof snap.file !== "string" ||
        !snap.file
      ) {
        throw new ProjectArchiveError(`Invalid .kroma project file: malformed snapshot at index ${idx}.`);
      }
      if (seenSnapshotIds.has(snap.id)) {
        throw new ProjectArchiveError(
          `Invalid .kroma project file: duplicate snapshot ID "${snap.id}".`
        );
      }
      seenSnapshotIds.add(snap.id);
      if (seenSnapshotFiles.has(snap.file)) {
        throw new ProjectArchiveError(
          `Invalid .kroma project file: duplicate snapshot image reference "${snap.file}".`
        );
      }
      seenSnapshotFiles.add(snap.file);

      validateDimensions(snap.width, snap.height, `snapshot ${idx}`, maxSourcePixels);
      const snapMimeType = validateArchiveMimeType(snap.mimeType, "image/png", `snapshot ${idx}`);
      const snapBlob = entries.get(snap.file);
      if (!snapBlob || snapBlob.size === 0) {
        throw new ProjectArchiveError(
          `Invalid .kroma project file: missing snapshot image "${snap.file}".`
        );
      }
      const snapHeaderDims = await readImageBlobDimensions(snapBlob);
      if (!snapHeaderDims) {
        throw new ProjectArchiveError(
          `Invalid .kroma project file: unrecognized or corrupted image header for snapshot ${idx} ("${snap.file}").`
        );
      }
      validateDimensions(snapHeaderDims.width, snapHeaderDims.height, `snapshot ${idx}`, maxSourcePixels);
      const snapPixels = Math.max(snap.width * snap.height, snapHeaderDims.width * snapHeaderDims.height);
      assertTotalPixelBudget(snapPixels);

      let snapThumbBlob: Blob | undefined;
      if (snap.thumbnailFile !== undefined) {
        if (typeof snap.thumbnailFile !== "string" || !snap.thumbnailFile) {
          throw new ProjectArchiveError(
            `Invalid .kroma project file: malformed snapshot thumbnail at index ${idx}.`
          );
        }
        const snapThumbMime = validateArchiveMimeType(
          snap.thumbnailMimeType,
          "image/jpeg",
          `snapshot ${idx} thumbnail`
        );
        const rawThumb = entries.get(snap.thumbnailFile);
        if (rawThumb && rawThumb.size > 0) {
          const thumbDims = await readImageBlobDimensions(rawThumb);
          if (!thumbDims) {
            throw new ProjectArchiveError(
              `Invalid .kroma project file: unrecognized or corrupted image header for snapshot ${idx} thumbnail ("${snap.thumbnailFile}").`
            );
          }
          validateDimensions(thumbDims.width, thumbDims.height, `snapshot ${idx} thumbnail`, maxSourcePixels);
          assertTotalPixelBudget(thumbDims.width * thumbDims.height);
          snapThumbBlob = rawThumb.slice(0, rawThumb.size, snapThumbMime);
        }
      }

      parsedSnapshots.push({
        id: snap.id,
        name: snap.name.trim(),
        createdAt:
          typeof snap.createdAt === "number" && Number.isFinite(snap.createdAt)
            ? snap.createdAt
            : Date.now(),
        pinned: Boolean(snap.pinned),
        ...(typeof snap.note === "string" && snap.note.trim() ? { note: snap.note.trim() } : {}),
        width: snap.width,
        height: snap.height,
        ...(snap.crop ? { crop: snap.crop } : {}),
        ...(typeof snap.opLabel === "string" && snap.opLabel.trim()
          ? { opLabel: snap.opLabel.trim() }
          : {}),
        imageBlob: snapBlob.slice(0, snapBlob.size, snapMimeType),
        ...(snapThumbBlob ? { thumbnailBlob: snapThumbBlob } : {})
      });
      await maybeYield(yieldState);
    }
    if (parsedSnapshots.length > 0) {
      snapshots = parsedSnapshots;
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
        format: typeof m.document.original.format === "string" ? m.document.original.format : "image/png",
        metadata: deserializeExtractedMetadata(m.document.original.metadata)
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
    ...(snapshots ? { snapshots } : {}),
    result,
    thumbnailBlob,
    imgInfo:
      typeof m.imgInfo === "string" && m.imgInfo
        ? m.imgInfo
        : `${m.document.original.width}×${m.document.original.height}`
  };
}

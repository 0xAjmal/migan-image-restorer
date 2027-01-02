import type { ExtractedMetadata } from "../utils/imageMetadata";
import type { Rect } from "../utils/maskRoi";

export interface Point {
  x: number;
  y: number;
}

export type SelectionMode = "add" | "subtract";
export type MorphOp = "grow" | "shrink" | "smooth" | "fillHoles";

export type MaskCommand =
  | { kind: "stroke"; eraser: boolean; brush: number; hardness: number; opacity: number; points: Point[] }
  | { kind: "box"; rect: Rect }
  | { kind: "lasso"; points: Point[] }
  | { kind: "patch"; rect: Rect; data: Uint8Array; mode: SelectionMode }
  | { kind: "morph"; op: MorphOp; radius: number }
  | { kind: "linearGradient"; start: Point; end: Point; feather?: number; inverted?: boolean }
  | {
      kind: "radialGradient";
      center: Point;
      radius: number;
      radiusX?: number;
      radiusY?: number;
      rotationDeg?: number;
      feather: number;
      inverted?: boolean;
    }
  | { kind: "feather"; radius: number }
  | { kind: "replaceMask"; width: number; height: number; data: Uint8Array }
  | { kind: "invert" }
  | { kind: "selectAll" }
  | { kind: "clear" };

export type EditOperation =
  | { id: string; kind: "crop"; label: string; crop: Rect }
  | { id: string; kind: "restore"; label: string; regions: number }
  | { id: string; kind: "retouch"; label: string; tool: "clone" | "heal" | "dodge" | "burn" | "sponge" }
  | { id: string; kind: "enhance"; label: string; scale: number }
  | { id: string; kind: "cutout"; label: string }
  | { id: string; kind: "overlay"; label: string; count: number }
  | { id: string; kind: "annotate"; label: string; count: number }
  | { id: string; kind: "redact"; label: string; count: number; mode: "pixelate" | "blur" | "blackout" }
  | { id: string; kind: "snapshot"; label: string; snapshotId: string };

export type WorkspaceTab = "restore" | "edit" | "expand" | "enhance" | "cutout" | "generate" | "batch" | "collage";

export const SESSION_SCHEMA_VERSION = 1;
export const MAX_SOURCE_PIXELS = 64_000_000;
export const MAX_RESIZE_DECODE_PIXELS = MAX_SOURCE_PIXELS * 2;
export const MAX_MASK_COMMANDS = 100;
export const MAX_EDIT_STATES = 15;
export const MAX_PROJECT_SNAPSHOTS = 12;

export interface ProjectSnapshot {
  id: string;
  name: string;
  createdAt: number;
  pinned: boolean;
  note?: string;
  width: number;
  height: number;
  crop?: Rect;
  opLabel?: string;
  imageBlob: Blob;
  thumbnailBlob?: Blob;
}

export interface ProjectSnapshotSummary {
  id: string;
  name: string;
  createdAt: number;
  pinned: boolean;
  note?: string;
  width: number;
  height: number;
  opLabel?: string;
  estimatedBytes: number;
  thumbnailBlob?: Blob;
}

export interface ImageDocument {
  id: string;
  original: {
    fileName: string;
    blob: Blob;
    width: number;
    height: number;
    format: string;
    metadata?: ExtractedMetadata;
  };
  working: {
    width: number;
    height: number;
    crop?: Rect;
  };
  operations: EditOperation[];
  mask: {
    commands: MaskCommand[];
  };
  result?: {
    blob: Blob;
    width: number;
    height: number;
  };
}

export interface PersistedEditState {
  imageBlob: Blob;
  width: number;
  height: number;
  crop?: Rect;
  op?: EditOperation;
}

export interface PersistedSession {
  schemaVersion: number;
  id: string;
  savedAt: number;
  workspace: WorkspaceTab;
  document: {
    id: string;
    original: {
      fileName: string;
      width: number;
      height: number;
      format: string;
      metadata?: ExtractedMetadata;
    };
    working: ImageDocument["working"];
    operations: EditOperation[];
    mask: {
      commands: MaskCommand[];
      commandIdx: number;
      checkpointBlob?: Blob;
    };
  };
  editStates: PersistedEditState[];
  editStateIdx: number;
  snapshots?: ProjectSnapshot[];
  result?: {
    blob: Blob;
    width: number;
    height: number;
    showResult: boolean;
  };
  thumbnailBlob?: Blob;
  imgInfo: string;
}

export interface SessionSummary {
  id: string;
  fileName: string;
  width: number;
  height: number;
  maskActionCount: number;
  editCount: number;
  savedAt: number;
  workspace: WorkspaceTab;
  estimatedBytes: number;
  thumbnailBlob?: Blob;
  snapshotCount?: number;
  pinnedSnapshotCount?: number;
  snapshots?: ProjectSnapshotSummary[];
}

export type SessionSaveStatus = "idle" | "saving" | "saved" | "paused" | "quota" | "unavailable";

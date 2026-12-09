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
  | { kind: "invert" }
  | { kind: "selectAll" }
  | { kind: "clear" };

export type EditOperation =
  | { id: string; kind: "crop"; label: string; crop: Rect }
  | { id: string; kind: "restore"; label: string; regions: number }
  | { id: string; kind: "enhance"; label: string; scale: number };

export interface ImageDocument {
  id: string;
  original: {
    fileName: string;
    blob: Blob;
    width: number;
    height: number;
    format: string;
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

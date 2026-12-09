import type { Rect } from "../utils/maskRoi";

export interface Point {
  x: number;
  y: number;
}

export type MaskCommand =
  | { kind: "stroke"; eraser: boolean; brush: number; hardness: number; opacity: number; points: Point[] }
  | { kind: "box"; rect: Rect }
  | { kind: "lasso"; points: Point[] }
  | { kind: "invert" }
  | { kind: "selectAll" }
  | { kind: "clear" }
  | { kind: "loadImage"; image: HTMLCanvasElement };

export type EditOperation =
  | { id: string; kind: "crop"; label: string; crop: Rect }
  | { id: string; kind: "transform"; label: string }
  | { id: string; kind: "frame"; label: string; pad: number; radius: number }
  | { id: string; kind: "restore"; label: string; regions: number }
  | { id: string; kind: "enhance"; label: string; scale: number }
  | { id: string; kind: "reset"; label: string };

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

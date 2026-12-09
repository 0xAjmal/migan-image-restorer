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
  | { kind: "clear" };

export type EditOperation =
  | { id: string; kind: "crop"; label: string; crop: Rect }
  | { id: string; kind: "restore"; label: string; regions: number }
  | { id: string; kind: "enhance"; label: string; scale: number };

import type { AdjustmentValues, ExpandBgMode, ResizeMode, TextOverlayOptions } from "../utils/imageOps";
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

export type EditNodeKind =
  | "crop"
  | "resize"
  | "rotate"
  | "flip"
  | "adjustments"
  | "text"
  | "frame"
  | "restore"
  | "outpaint"
  | "enhance";

export interface EditNodeBase {
  id: string;
  kind: EditNodeKind;
  label: string;
  enabled: boolean;
  pinned?: boolean;
}

export interface CropEditNode extends EditNodeBase {
  kind: "crop";
  crop: Rect;
}

export interface ResizeEditNode extends EditNodeBase {
  kind: "resize";
  width: number;
  height: number;
  mode: ResizeMode;
  lockAspect: boolean;
}

export interface RotateEditNode extends EditNodeBase {
  kind: "rotate";
  angleDeg: number;
}

export interface FlipEditNode extends EditNodeBase {
  kind: "flip";
  horizontal: boolean;
  vertical: boolean;
}

export interface AdjustmentsEditNode extends EditNodeBase {
  kind: "adjustments";
  values: AdjustmentValues;
  maskOnly: boolean;
  maskSnapshot?: HTMLCanvasElement | null;
}

export interface TextEditNode extends EditNodeBase {
  kind: "text";
  options: TextOverlayOptions;
}

export interface FrameEditNode extends EditNodeBase {
  kind: "frame";
  padding: number;
  radius: number;
  bgColor: string;
}

export interface RestoreCheckpointNode extends EditNodeBase {
  kind: "restore";
  pinned: true;
  regions: number;
  checkpoint: HTMLCanvasElement;
  upstreamSignature: string;
}

export interface OutpaintCheckpointNode extends EditNodeBase {
  kind: "outpaint";
  pinned: true;
  left: number;
  right: number;
  top: number;
  bottom: number;
  anchorX: 0 | 1 | 2;
  anchorY: 0 | 1 | 2;
  bgMode: ExpandBgMode;
  solidColor: string;
  checkpoint: HTMLCanvasElement;
  upstreamSignature: string;
}

export interface EnhanceCheckpointNode extends EditNodeBase {
  kind: "enhance";
  pinned: true;
  mode: string;
  scale: number;
  checkpoint: HTMLCanvasElement;
  upstreamSignature: string;
}

export type AiCheckpointNode =
  | RestoreCheckpointNode
  | OutpaintCheckpointNode
  | EnhanceCheckpointNode;

export type EditNode =
  | CropEditNode
  | ResizeEditNode
  | RotateEditNode
  | FlipEditNode
  | AdjustmentsEditNode
  | TextEditNode
  | FrameEditNode
  | AiCheckpointNode;

export type EditOperation = EditNode;

export function isAiCheckpointNode(node: EditNode): node is AiCheckpointNode {
  return node.kind === "restore" || node.kind === "outpaint" || node.kind === "enhance";
}

export function isGeometricNode(node: EditNode): boolean {
  return (
    node.kind === "crop" ||
    node.kind === "resize" ||
    node.kind === "rotate" ||
    node.kind === "frame" ||
    node.kind === "outpaint" ||
    node.kind === "enhance"
  );
}

export function formatNodeLabel(node: EditNode): string {
  switch (node.kind) {
    case "crop":
      return `Crop (${node.crop.w}×${node.crop.h})`;
    case "resize":
      return `Resize (${node.width}×${node.height})`;
    case "rotate":
      return `Rotate ${node.angleDeg}°`;
    case "flip":
      if (node.horizontal && node.vertical) return "Flip H & V";
      return node.horizontal ? "Flip Horizontal" : "Flip Vertical";
    case "adjustments":
      return node.values.grayscale ? "Color & Tone (B&W)" : "Color & Tone";
    case "text": {
      const snippet = node.options.text.trim().slice(0, 18);
      return snippet ? `Text: ${snippet}` : "Text";
    }
    case "frame":
      return `Frame (+${node.padding}px)`;
    case "restore":
      return "AI Restore (Pinned)";
    case "outpaint":
      return "AI Outpaint (Pinned)";
    case "enhance":
      return node.scale > 1 ? `AI Upscale ${node.scale}× (Pinned)` : "Enhance (Pinned)";
  }
}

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
  operations: EditNode[];
  mask: {
    commands: MaskCommand[];
  };
  result?: {
    blob: Blob;
    width: number;
    height: number;
  };
}

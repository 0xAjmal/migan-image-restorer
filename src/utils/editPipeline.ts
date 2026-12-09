import {
  isAiCheckpointNode,
  type AdjustmentsEditNode,
  type CropEditNode,
  type EditNode,
  type FlipEditNode,
  type FrameEditNode,
  type ResizeEditNode,
  type RotateEditNode,
  type TextEditNode
} from "../types/document";
import {
  applyCanvasAdjustments,
  applyFrameToCanvas,
  drawTextOnCanvas,
  flipCanvas,
  resizeCanvas,
  rotateCanvas
} from "./imageOps";

export const MAX_SOURCE_PIXELS = 64_000_000;

export interface CanvasLike {
  width: number;
  height: number;
}

export interface PipelineExecutor<TCanvas extends CanvasLike = HTMLCanvasElement> {
  clone(src: TCanvas): TCanvas;
  crop(src: TCanvas, node: CropEditNode): TCanvas;
  resize(src: TCanvas, node: ResizeEditNode): TCanvas;
  rotate(src: TCanvas, node: RotateEditNode): TCanvas;
  flip(src: TCanvas, node: FlipEditNode): TCanvas;
  adjustments(src: TCanvas, node: AdjustmentsEditNode): TCanvas;
  text(src: TCanvas, node: TextEditNode): TCanvas;
  frame(src: TCanvas, node: FrameEditNode): TCanvas;
}

function cloneHtmlCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  out.getContext("2d")!.drawImage(src, 0, 0);
  return out;
}

function cropHtmlCanvas(src: HTMLCanvasElement, node: CropEditNode): HTMLCanvasElement {
  const x = Math.max(0, Math.min(src.width - 1, Math.round(node.crop.x)));
  const y = Math.max(0, Math.min(src.height - 1, Math.round(node.crop.y)));
  const w = Math.max(1, Math.min(src.width - x, Math.round(node.crop.w)));
  const h = Math.max(1, Math.min(src.height - y, Math.round(node.crop.h)));
  const out = document.createElement("canvas");
  out.width = w;
  out.height = h;
  out.getContext("2d")!.drawImage(src, x, y, w, h, 0, 0, w, h);
  return out;
}

function fitMaskToCanvas(mask: HTMLCanvasElement, w: number, h: number): HTMLCanvasElement {
  if (mask.width === w && mask.height === h) return mask;
  const scaled = document.createElement("canvas");
  scaled.width = w;
  scaled.height = h;
  scaled.getContext("2d")!.drawImage(mask, 0, 0, w, h);
  return scaled;
}

export const defaultBrowserExecutor: PipelineExecutor<HTMLCanvasElement> = {
  clone: cloneHtmlCanvas,
  crop: cropHtmlCanvas,
  resize: (src, node) => resizeCanvas(src, node.width, node.height, node.mode),
  rotate: (src, node) => rotateCanvas(src, node.angleDeg),
  flip: (src, node) => flipCanvas(src, node.horizontal, node.vertical),
  adjustments: (src, node) => {
    const mask = node.maskOnly && node.maskSnapshot ? fitMaskToCanvas(node.maskSnapshot, src.width, src.height) : null;
    return applyCanvasAdjustments(src, node.values, mask);
  },
  text: (src, node) => drawTextOnCanvas(src, node.options),
  frame: (src, node) => applyFrameToCanvas(src, node.padding, node.radius, node.bgColor)
};

export function serializeEditNode(node: EditNode): string {
  switch (node.kind) {
    case "crop":
      return `crop:${node.id}:${node.crop.x},${node.crop.y},${node.crop.w},${node.crop.h}`;
    case "resize":
      return `resize:${node.id}:${node.width}x${node.height}:${node.mode}:${node.lockAspect ? 1 : 0}`;
    case "rotate":
      return `rotate:${node.id}:${node.angleDeg}`;
    case "flip":
      return `flip:${node.id}:${node.horizontal ? 1 : 0},${node.vertical ? 1 : 0}`;
    case "adjustments": {
      const v = node.values;
      return `adj:${node.id}:${v.brightness},${v.contrast},${v.saturation},${v.exposure},${v.temperature},${v.tint},${v.grayscale ? 1 : 0},${v.vignette},${v.blur},${v.pixelate}:m=${node.maskOnly && node.maskSnapshot ? 1 : 0}`;
    }
    case "text": {
      const o = node.options;
      return `text:${node.id}:${JSON.stringify(o.text)}:${o.xPct},${o.yPct},${o.fontSize},${o.fontFamily},${o.color},${o.strokeColor},${o.align}`;
    }
    case "frame":
      return `frame:${node.id}:${node.padding},${node.radius},${node.bgColor}`;
    case "restore":
      return `restore:${node.id}:${node.regions}:${node.checkpoint.width}x${node.checkpoint.height}`;
    case "outpaint":
      return `outpaint:${node.id}:${node.left},${node.right},${node.top},${node.bottom}:${node.checkpoint.width}x${node.checkpoint.height}`;
    case "enhance":
      return `enhance:${node.id}:${node.mode}:${node.scale}:${node.checkpoint.width}x${node.checkpoint.height}`;
  }
}

export function computeUpstreamSignature(nodes: EditNode[], upToIndex: number, excludeNodeIds?: Set<string>): string {
  const parts: string[] = [];
  const limit = Math.min(upToIndex, nodes.length);
  for (let i = 0; i < limit; i++) {
    const n = nodes[i];
    if (!n.enabled) continue;
    if (excludeNodeIds?.has(n.id)) continue;
    parts.push(serializeEditNode(n));
  }
  return parts.join("|");
}

interface CacheEntry<TCanvas extends CanvasLike> {
  key: string;
  canvas: TCanvas;
  pixels: number;
}

export class PipelineCache<TCanvas extends CanvasLike = HTMLCanvasElement> {
  private entries = new Map<string, CacheEntry<TCanvas>>();
  private totalPixels = 0;
  readonly maxPixels: number;

  constructor(maxPixels: number = MAX_SOURCE_PIXELS) {
    this.maxPixels = Math.max(1, maxPixels);
  }

  get size(): number {
    return this.entries.size;
  }

  get usedPixels(): number {
    return this.totalPixels;
  }

  get(key: string): TCanvas | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.canvas;
  }

  set(key: string, canvas: TCanvas): boolean {
    const pixels = Math.max(1, canvas.width * canvas.height);
    if (pixels > this.maxPixels) {
      return false;
    }

    const existing = this.entries.get(key);
    if (existing) {
      this.totalPixels -= existing.pixels;
      this.entries.delete(key);
    }

    while (this.totalPixels + pixels > this.maxPixels && this.entries.size > 0) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.entries.get(oldestKey)!;
      this.totalPixels -= oldest.pixels;
      this.entries.delete(oldestKey);
    }

    if (this.totalPixels + pixels > this.maxPixels) {
      return false;
    }

    this.entries.set(key, { key, canvas, pixels });
    this.totalPixels += pixels;
    return true;
  }

  clear(): void {
    this.entries.clear();
    this.totalPixels = 0;
  }
}

export interface EvaluatePipelineOptions<TCanvas extends CanvasLike = HTMLCanvasElement> {
  docKey?: string;
  cache?: PipelineCache<TCanvas>;
  excludeNodeIds?: Set<string>;
  liveOverride?: { nodeId: string; node: EditNode };
  stopBeforeNodeId?: string;
  maxPixels?: number;
  executor?: PipelineExecutor<TCanvas>;
}

export interface EvaluatePipelineResult<TCanvas extends CanvasLike = HTMLCanvasElement> {
  canvas: TCanvas;
  staleNodeIds: string[];
  cacheHits: number;
  nodesExecuted: number;
}

function estimateOutputPixels(current: CanvasLike, node: EditNode): number {
  if (node.kind === "resize") {
    return Math.max(1, Math.round(node.width)) * Math.max(1, Math.round(node.height));
  }
  if (node.kind === "frame") {
    const pad = Math.max(0, Math.round(node.padding));
    return (current.width + pad * 2) * (current.height + pad * 2);
  }
  if (node.kind === "rotate") {
    const norm = ((node.angleDeg % 360) + 360) % 360;
    if (norm === 0 || norm === 90 || norm === 180 || norm === 270) {
      return current.width * current.height;
    }
    const rad = (node.angleDeg * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const w = Math.max(1, Math.round(current.width * cos + current.height * sin));
    const h = Math.max(1, Math.round(current.width * sin + current.height * cos));
    return w * h;
  }
  return current.width * current.height;
}

export function evaluateEditPipeline<TCanvas extends CanvasLike = HTMLCanvasElement>(
  original: TCanvas,
  nodes: EditNode[],
  options: EvaluatePipelineOptions<TCanvas> = {}
): EvaluatePipelineResult<TCanvas> {
  const executor = (options.executor ?? defaultBrowserExecutor) as PipelineExecutor<TCanvas>;
  const maxPixels = options.maxPixels ?? MAX_SOURCE_PIXELS;
  const docKey = options.docKey ?? `${original.width}x${original.height}`;
  const cache = options.cache;
  const excludeNodeIds = options.excludeNodeIds;
  const liveOverride = options.liveOverride;

  if (original.width * original.height > maxPixels) {
    throw new Error(
      `Source image (${original.width}×${original.height}) exceeds the ${(maxPixels / 1e6).toFixed(0)} MP limit.`
    );
  }

  // Resolve effective active nodes up to stopBeforeNodeId
  const activeNodes: EditNode[] = [];
  const staleNodeIds: string[] = [];
  const stepKeys: string[] = [];

  let runningSig = `doc:${docKey}`;
  for (let i = 0; i < nodes.length; i++) {
    const raw = nodes[i];
    if (options.stopBeforeNodeId && raw.id === options.stopBeforeNodeId) {
      break;
    }
    const node = liveOverride && raw.id === liveOverride.nodeId ? liveOverride.node : raw;
    if (!node.enabled) continue;
    if (excludeNodeIds?.has(node.id)) continue;

    if (isAiCheckpointNode(node)) {
      const upstreamSig = computeUpstreamSignature(nodes, i, excludeNodeIds);
      if (upstreamSig !== node.upstreamSignature) {
        staleNodeIds.push(node.id);
      }
    }

    runningSig = `${runningSig}|${serializeEditNode(node)}`;
    activeNodes.push(node);
    stepKeys.push(runningSig);
  }

  if (activeNodes.length === 0) {
    return {
      canvas: executor.clone(original),
      staleNodeIds,
      cacheHits: 0,
      nodesExecuted: 0
    };
  }

  // Walk backwards to find the nearest valid cached checkpoint or pinned AI checkpoint
  let startIndex = 0;
  let current: TCanvas | null = null;
  let cacheHits = 0;

  for (let i = activeNodes.length - 1; i >= 0; i--) {
    const cached = cache?.get(stepKeys[i]);
    if (cached) {
      current = cached;
      startIndex = i + 1;
      cacheHits += 1;
      break;
    }
    const node = activeNodes[i];
    if (isAiCheckpointNode(node)) {
      current = node.checkpoint as unknown as TCanvas;
      startIndex = i + 1;
      break;
    }
  }

  if (!current) {
    current = original;
    startIndex = 0;
  }

  let nodesExecuted = 0;
  for (let i = startIndex; i < activeNodes.length; i++) {
    const node = activeNodes[i];
    const estPixels = estimateOutputPixels(current, node);
    if (estPixels > maxPixels) {
      throw new Error(
        `Edit step "${node.label}" exceeds the ${(maxPixels / 1e6).toFixed(0)} MP browser memory limit.`
      );
    }

    let next: TCanvas;
    switch (node.kind) {
      case "crop":
        next = executor.crop(current, node);
        break;
      case "resize":
        next = executor.resize(current, node);
        break;
      case "rotate":
        next = executor.rotate(current, node);
        break;
      case "flip":
        next = executor.flip(current, node);
        break;
      case "adjustments":
        next = executor.adjustments(current, node);
        break;
      case "text":
        next = executor.text(current, node);
        break;
      case "frame":
        next = executor.frame(current, node);
        break;
      case "restore":
      case "outpaint":
      case "enhance":
        next = node.checkpoint as unknown as TCanvas;
        break;
    }

    if (next.width * next.height > maxPixels) {
      throw new Error(
        `Edit step "${node.label}" produced ${next.width}×${next.height} px, exceeding the ${(maxPixels / 1e6).toFixed(0)} MP limit.`
      );
    }

    current = next;
    nodesExecuted += 1;
    cache?.set(stepKeys[i], current);
  }

  return {
    canvas: current === original ? executor.clone(original) : current,
    staleNodeIds,
    cacheHits,
    nodesExecuted
  };
}

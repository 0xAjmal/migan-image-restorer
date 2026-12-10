import { useCallback, useEffect, useRef, useState } from "react";
import { EditStackPanel, type EditToolSection } from "./components/EditStackPanel";
import { ExportModal } from "./components/ExportModal";
import {
  formatNodeLabel,
  isAiCheckpointNode,
  type EditNode,
  type ImageDocument,
  type MaskCommand,
  type Point
} from "./types/document";
import { applySharpenAndGrain, compositeMaskedRegion } from "./utils/compositing";
import {
  acknowledgeAiCheckpoint,
  appendEditNode,
  canRedoHistory,
  canUndoHistory,
  createEditHistory,
  currentHistoryEntry,
  deleteEditNode,
  pushHistoryEntry,
  redoHistory,
  reorderEditNode,
  toggleEditNode,
  undoHistory,
  updateEditNode,
  type EditHistoryState
} from "./utils/editHistory";
import {
  computeUpstreamSignature,
  evaluateEditPipeline,
  MAX_SOURCE_PIXELS,
  PipelineCache
} from "./utils/editPipeline";
import {
  applyCanvasAdjustments,
  DEFAULT_ADJUSTMENTS,
  expandCanvasForOutpaint,
  fillTransparentForInpaint,
  type AdjustmentValues,
  type ExpandBgMode,
  type ResizeMode
} from "./utils/imageOps";
import { isEditableTarget, isInteractiveSpaceTarget } from "./utils/keyboardShortcuts";
import { extractRoiClusters, type Rect } from "./utils/maskRoi";

type WorkspaceTab = "restore" | "edit" | "expand" | "enhance";
type Engine = "webgpu" | "wasm";
type EnhanceMode = "sharpen" | "sharpen_grain" | "span2x" | "span4x";
type Status = "idle" | "loading" | "ready" | "running" | "error";
type Tool = "brush" | "eraser" | "box" | "lasso";
type ProcRes = "2048" | "1024" | "4096";
type CompareLayout = "slider" | "side";

const MAX_COMMANDS = 100;
const BASE_FONTS = [
  "Manrope",
  "DM Sans",
  "Arial",
  "Georgia",
  "Impact",
  "Segoe UI",
  "Times New Roman",
  "Trebuchet MS",
  "Verdana",
  "Courier New"
];

let nextNodeSeq = 1;
function makeNodeId(prefix: string): string {
  return `${prefix}-${Date.now()}-${nextNodeSeq++}`;
}

function cloneCanvas(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement("canvas");
  out.width = src.width;
  out.height = src.height;
  out.getContext("2d")!.drawImage(src, 0, 0);
  return out;
}

function isDefaultAdj(a: AdjustmentValues): boolean {
  return (
    a.brightness === 0 &&
    a.contrast === 0 &&
    a.saturation === 0 &&
    a.exposure === 0 &&
    a.temperature === 0 &&
    a.tint === 0 &&
    !a.grayscale &&
    a.vignette === 0 &&
    a.blur === 0 &&
    a.pixelate === 1
  );
}
function canvasToObjectUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (!blob) reject(new Error("Failed to encode preview blob."));
      else resolve(URL.createObjectURL(blob));
    }, "image/png");
  });
}

function mergeBounds(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.w, b.x + b.w);
  const y2 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x2 - x, h: y2 - y };
}

function clampRect(r: Rect, maxW: number, maxH: number): Rect | null {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const x2 = Math.min(maxW, Math.ceil(r.x + r.w));
  const y2 = Math.min(maxH, Math.ceil(r.y + r.h));
  if (x2 <= x || y2 <= y) return null;
  return { x, y, w: x2 - x, h: y2 - y };
}

function drawDab(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  eraser: boolean,
  hardnessPct: number,
  opacityPct: number
) {
  const val = eraser ? 255 : 0;
  const alpha = opacityPct / 100;
  if (hardnessPct >= 98) {
    ctx.fillStyle = `rgba(${val},${val},${val},${alpha})`;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const innerR = radius * (hardnessPct / 100);
  const grad = ctx.createRadialGradient(x, y, innerR, x, y, radius);
  grad.addColorStop(0, `rgba(${val},${val},${val},${alpha})`);
  grad.addColorStop(1, `rgba(${val},${val},${val},0)`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();
}

function drawStrokePath(
  ctx: CanvasRenderingContext2D,
  points: Point[],
  brush: number,
  eraser: boolean,
  hardness: number,
  opacity: number
) {
  if (points.length === 0) return;
  const radius = brush / 2;
  if (hardness >= 98 && opacity >= 99) {
    const color = eraser ? "white" : "black";
    if (points.length === 1) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(points[0].x, points[0].y, radius, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.strokeStyle = color;
      ctx.lineWidth = brush;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
    return;
  }

  const step = Math.max(1, radius * 0.35);
  drawDab(ctx, points[0].x, points[0].y, radius, eraser, hardness, opacity);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const dist = Math.hypot(b.x - a.x, b.y - a.y);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      drawDab(ctx, a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, radius, eraser, hardness, opacity);
    }
  }
}

function drawCommand(ctx: CanvasRenderingContext2D, cmd: MaskCommand, w: number, h: number) {
  if (cmd.kind === "clear") {
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, w, h);
  } else if (cmd.kind === "selectAll") {
    ctx.fillStyle = "black";
    ctx.fillRect(0, 0, w, h);
  } else if (cmd.kind === "invert") {
    const img = ctx.getImageData(0, 0, w, h);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 255 - img.data[i];
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  } else if (cmd.kind === "box") {
    ctx.fillStyle = "black";
    ctx.fillRect(cmd.rect.x, cmd.rect.y, cmd.rect.w, cmd.rect.h);
  } else if (cmd.kind === "lasso" && cmd.points.length >= 3) {
    ctx.fillStyle = "black";
    ctx.beginPath();
    ctx.moveTo(cmd.points[0].x, cmd.points[0].y);
    for (let i = 1; i < cmd.points.length; i++) ctx.lineTo(cmd.points[i].x, cmd.points[i].y);
    ctx.closePath();
    ctx.fill();
  } else if (cmd.kind === "stroke") {
    drawStrokePath(ctx, cmd.points, cmd.brush, cmd.eraser, cmd.hardness, cmd.opacity);
  }
}

export default function App() {
  const imageCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const maskFileRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const docIdRef = useRef<number>(0);
  const previewUrlsRef = useRef<{ before: string; after: string }>({ before: "", after: "" });

  const docRef = useRef<ImageDocument | null>(null);
  const originalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const evaluatedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pipelineCacheRef = useRef<PipelineCache<HTMLCanvasElement>>(new PipelineCache(MAX_SOURCE_PIXELS));
  const editHistoryRef = useRef<EditHistoryState>(createEditHistory());
  const lastResultMetaRef = useRef<{ kind: "restore" | "outpaint" | "enhance"; regions?: number; mode?: string; scale?: number } | null>(null);
  const checkpointMaskRef = useRef<HTMLCanvasElement | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskBoundsRef = useRef<Rect | null>(null);

  const commandsRef = useRef<MaskCommand[]>([]);
  const commandIdxRef = useRef<number>(0);
  const activeStrokeRef = useRef<Point[]>([]);

  const [workspace, setWorkspace] = useState<WorkspaceTab>("restore");
  const [showExport, setShowExport] = useState(false);

  const [editNodes, setEditNodes] = useState<EditNode[]>([]);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [staleNodeIds, setStaleNodeIds] = useState<string[]>([]);
  const [openEditSections, setOpenEditSections] = useState<Record<EditToolSection, boolean>>({
    resize: false,
    rotate: false,
    adjustments: true,
    text: true,
    frame: false
  });

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [canUndoEdit, setCanUndoEdit] = useState(false);
  const [canRedoEdit, setCanRedoEdit] = useState(false);
  const [hasCrop, setHasCrop] = useState(false);
  const [hasMask, setHasMask] = useState(false);
  const [cropMode, setCropMode] = useState(false);

  const [fileName, setFileName] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [imgInfo, setImgInfo] = useState("");
  const [tool, setTool] = useState<Tool>("brush");
  const [brush, setBrush] = useState(32);
  const [hardness, setHardness] = useState(90);
  const [opacity, setOpacity] = useState(100);
  const [featherPx, setFeatherPx] = useState(4);
  const [showMask, setShowMask] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showAdvancedBrush, setShowAdvancedBrush] = useState(false);
  const [showMaskMore, setShowMaskMore] = useState(false);

  // Edit workspace states
  const [resizeW, setResizeW] = useState(0);
  const [resizeH, setResizeH] = useState(0);
  const [resizeLock, setResizeLock] = useState(true);
  const [resizeMode, setResizeMode] = useState<ResizeMode>("fit");
  const [straightenDeg, setStraightenDeg] = useState(0);
  const [adj, setAdj] = useState<AdjustmentValues>(DEFAULT_ADJUSTMENTS);
  const [adjMaskOnly, setAdjMaskOnly] = useState(false);
  const [textActive, setTextActive] = useState(false);
  const [textInput, setTextInput] = useState("Double-click or type here");
  const [textFont, setTextFont] = useState("Manrope");
  const [availableFonts, setAvailableFonts] = useState<string[]>(BASE_FONTS);
  const [textSize, setTextSize] = useState(48);
  const [textColor, setTextColor] = useState("#ffffff");
  const [textStroke, setTextStroke] = useState("#000000");
  const [textX, setTextX] = useState(50);
  const [textY, setTextY] = useState(50);
  const textDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);
  const [framePad, setFramePad] = useState(24);
  const [frameRadius, setFrameRadius] = useState(0);
  const [frameColor, setFrameColor] = useState("#10131a");

  // Expand / Outpaint workspace states
  const [expandLeft, setExpandLeft] = useState(0);
  const [expandRight, setExpandRight] = useState(0);
  const [expandTop, setExpandTop] = useState(0);
  const [expandBottom, setExpandBottom] = useState(0);
  const [anchorX, setAnchorX] = useState<0 | 1 | 2>(1);
  const [anchorY, setAnchorY] = useState<0 | 1 | 2>(1);
  const [expandBg, setExpandBg] = useState<ExpandBgMode>("edge");
  const [expandSolid, setExpandSolid] = useState("#000000");

  // Inference & Enhance states
  const [procRes, setProcRes] = useState<ProcRes>("2048");
  const [enhanceMode, setEnhanceMode] = useState<EnhanceMode>("sharpen");
  const [enhanceMaskOnly, setEnhanceMaskOnly] = useState(false);
  const [detailAmount, setDetailAmount] = useState(45);
  const [grainAmount, setGrainAmount] = useState(14);
  const [webGpuSupported, setWebGpuSupported] = useState(false);
  const [engine, setEngine] = useState<Engine>("wasm");
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("Open an image to begin.");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  const [showResult, setShowResult] = useState(false);
  const [compareLayout, setCompareLayout] = useState<CompareLayout>("slider");
  const [beforeUrl, setBeforeUrl] = useState("");
  const [afterUrl, setAfterUrl] = useState("");
  const [split, setSplit] = useState(50);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [cropRect, setCropRect] = useState<Rect | null>(null);
  const showMaskRef = useRef(showMask);
  showMaskRef.current = showMask;
  const cropRectRef = useRef<Rect | null>(null);
  cropRectRef.current = cropRect;

  const drawingRef = useRef(false);
  const panningRef = useRef(false);
  const panStartRef = useRef<Point>({ x: 0, y: 0 });
  const lastPtRef = useRef<Point | null>(null);
  const shapeStartRef = useRef<Point | null>(null);
  const lassoPtsRef = useRef<Point[]>([]);
  const slidingRef = useRef(false);

  const syncHistoryFlags = useCallback(() => {
    setCanUndo(commandIdxRef.current > 0);
    setCanRedo(commandIdxRef.current < commandsRef.current.length);
    setCanUndoEdit(canUndoHistory(editHistoryRef.current));
    setCanRedoEdit(canRedoHistory(editHistoryRef.current));
  }, []);

  const revokePreviewUrls = useCallback(() => {
    if (previewUrlsRef.current.before) URL.revokeObjectURL(previewUrlsRef.current.before);
    if (previewUrlsRef.current.after) URL.revokeObjectURL(previewUrlsRef.current.after);
    previewUrlsRef.current = { before: "", after: "" };
  }, []);

  const setMaskBounds = useCallback((next: Rect | null) => {
    maskBoundsRef.current = next;
    const active = Boolean(next);
    setHasMask(active);
    if (!active) {
      setAdjMaskOnly(false);
      setEnhanceMaskOnly(false);
    }
  }, []);

  const paintOverlay = useCallback(
    (dirty?: Rect | null, preview?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
      const mask = maskCanvas.current;
      const overlay = overlayCanvas.current;
      if (!mask || !overlay) return;
      const ctx = overlay.getContext("2d");
      const mctx = mask.getContext("2d", { willReadFrequently: true });
      if (!ctx || !mctx) return;

      const { width, height } = mask;
      const region = dirty ? clampRect(dirty, width, height) : { x: 0, y: 0, w: width, h: height };
      if (region) {
        if (!showMaskRef.current) {
          ctx.clearRect(region.x, region.y, region.w, region.h);
        } else {
          const src = mctx.getImageData(region.x, region.y, region.w, region.h);
          const out = ctx.createImageData(region.w, region.h);
          for (let i = 0; i < src.data.length; i += 4) {
            const strength = 255 - src.data[i];
            if (strength > 2) {
              out.data[i] = 255;
              out.data[i + 1] = 65;
              out.data[i + 2] = 75;
              out.data[i + 3] = Math.round((strength / 255) * 125);
            }
          }
          ctx.putImageData(out, region.x, region.y);
        }
      }
      if (preview) preview(ctx, width, height);
    },
    []
  );

  const recomputeBoundsFromMask = useCallback(() => {
    const mask = maskCanvas.current;
    if (!mask) return;
    const { width: w, height: h } = mask;
    const data = mask.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        if (data[(row + x) * 4] < 250) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    setMaskBounds(
      maxX >= minX && maxY >= minY ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null
    );
  }, [setMaskBounds]);

  const replayMask = useCallback(
    (count: number) => {
      const mask = maskCanvas.current;
      if (!mask) return;
      const mctx = mask.getContext("2d")!;
      if (checkpointMaskRef.current && checkpointMaskRef.current.width === mask.width && checkpointMaskRef.current.height === mask.height) {
        mctx.drawImage(checkpointMaskRef.current, 0, 0);
      } else {
        mctx.fillStyle = "white";
        mctx.fillRect(0, 0, mask.width, mask.height);
      }

      const cmds = commandsRef.current.slice(0, count);
      for (const cmd of cmds) {
        drawCommand(mctx, cmd, mask.width, mask.height);
      }
      recomputeBoundsFromMask();
      paintOverlay(null);
    },
    [paintOverlay, recomputeBoundsFromMask]
  );

  const pushCommand = useCallback(
    (cmd: MaskCommand) => {
      const next = commandsRef.current.slice(0, commandIdxRef.current);
      next.push(cmd);
      if (next.length > MAX_COMMANDS && maskCanvas.current) {
        const overflow = next.shift()!;
        if (!checkpointMaskRef.current || checkpointMaskRef.current.width !== maskCanvas.current.width || checkpointMaskRef.current.height !== maskCanvas.current.height) {
          const cp = document.createElement("canvas");
          cp.width = maskCanvas.current.width;
          cp.height = maskCanvas.current.height;
          const cpCtx = cp.getContext("2d")!;
          cpCtx.fillStyle = "white";
          cpCtx.fillRect(0, 0, cp.width, cp.height);
          checkpointMaskRef.current = cp;
        }
        drawCommand(checkpointMaskRef.current.getContext("2d")!, overflow, maskCanvas.current.width, maskCanvas.current.height);
      }
      commandsRef.current = next;
      commandIdxRef.current = next.length;
      if (docRef.current) docRef.current.mask.commands = next;
      syncHistoryFlags();
    },
    [syncHistoryFlags]
  );

  const undo = useCallback(() => {
    if (busy || commandIdxRef.current <= 0) return;
    commandIdxRef.current -= 1;
    replayMask(commandIdxRef.current);
    syncHistoryFlags();
  }, [busy, replayMask, syncHistoryFlags]);

  const redo = useCallback(() => {
    if (busy || commandIdxRef.current >= commandsRef.current.length) return;
    commandIdxRef.current += 1;
    replayMask(commandIdxRef.current);
    syncHistoryFlags();
  }, [busy, replayMask, syncHistoryFlags]);

  const loadWorkingCanvas = useCallback(
    (
      source: HTMLCanvasElement,
      crop?: Rect,
      customMask?: HTMLCanvasElement,
      options?: { preserveMaskIfSameSize?: boolean; resetView?: boolean; skipResizeInputs?: boolean }
    ) => {
      const base = imageCanvas.current;
      const mask = maskCanvas.current;
      const overlay = overlayCanvas.current;
      if (!base || !mask || !overlay) return;

      const sameDimensions = base.width === source.width && base.height === source.height;
      const preserveMask = Boolean(options?.preserveMaskIfSameSize && sameDimensions && !customMask);

      if (!sameDimensions) {
        base.width = mask.width = overlay.width = source.width;
        base.height = mask.height = overlay.height = source.height;
      }
      base.getContext("2d", { willReadFrequently: true })!.drawImage(source, 0, 0);

      if (!preserveMask) {
        const mctx = mask.getContext("2d", { willReadFrequently: true })!;
        if (customMask && customMask.width === source.width && customMask.height === source.height) {
          mctx.drawImage(customMask, 0, 0);
          recomputeBoundsFromMask();
        } else {
          mctx.fillStyle = "white";
          mctx.fillRect(0, 0, source.width, source.height);
          setMaskBounds(null);
        }
        checkpointMaskRef.current = null;
        commandsRef.current = [];
        commandIdxRef.current = 0;
        paintOverlay(null);
      }

      setShowResult(false);
      setCropRect(null);
      setCropMode(false);
      if (options?.resetView !== false && (!sameDimensions || options?.resetView)) {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
      setHasCrop(Boolean(crop));
      if (!options?.skipResizeInputs) {
        setResizeW(source.width);
        setResizeH(source.height);
      }
      setDimensions(`${source.width.toLocaleString()} × ${source.height.toLocaleString()}`);
      if (docRef.current) {
        docRef.current.working = { width: source.width, height: source.height, crop };
      }
      syncHistoryFlags();
    },
    [paintOverlay, recomputeBoundsFromMask, setMaskBounds, syncHistoryFlags]
  );

  const evaluateAndDisplayNodes = useCallback(
    (nodes: EditNode[], options?: { resetView?: boolean; preserveMaskIfSameSize?: boolean }) => {
      const original = originalCanvasRef.current;
      if (!original) return false;
      try {
        const result = evaluateEditPipeline(original, nodes, {
          docKey: String(docIdRef.current),
          cache: pipelineCacheRef.current
        });
        evaluatedCanvasRef.current = result.canvas;
        setStaleNodeIds(result.staleNodeIds);
        const latestCrop = [...nodes].reverse().find(n => n.kind === "crop" && n.enabled);
        if (docRef.current) {
          docRef.current.operations = nodes;
        }
        loadWorkingCanvas(
          result.canvas,
          latestCrop && latestCrop.kind === "crop" ? latestCrop.crop : undefined,
          undefined,
          {
            preserveMaskIfSameSize: options?.preserveMaskIfSameSize ?? true,
            resetView: options?.resetView ?? false
          }
        );
        return true;
      } catch (err) {
        setStatus("error");
        setMessage(err instanceof Error ? err.message : String(err));
        return false;
      }
    },
    [loadWorkingCanvas]
  );

  const syncToolControlsFromNode = useCallback((node: EditNode | null) => {
    if (!node) {
      setTextActive(false);
      setAdj(DEFAULT_ADJUSTMENTS);
      setAdjMaskOnly(false);
      return;
    }
    if (node.kind === "text") {
      setTextInput(node.options.text);
      setTextFont(node.options.fontFamily);
      setTextSize(node.options.fontSize);
      setTextColor(node.options.color);
      setTextStroke(node.options.strokeColor);
      setTextX(node.options.xPct);
      setTextY(node.options.yPct);
      setTextActive(true);
      setOpenEditSections(s => ({ ...s, text: true }));
    } else {
      setTextActive(false);
      if (node.kind === "adjustments") {
        setAdj({ ...node.values });
        setAdjMaskOnly(node.maskOnly);
        setOpenEditSections(s => ({ ...s, adjustments: true }));
      } else if (node.kind === "frame") {
        setFramePad(node.padding);
        setFrameRadius(node.radius);
        setFrameColor(node.bgColor);
        setOpenEditSections(s => ({ ...s, frame: true }));
      } else if (node.kind === "resize") {
        setResizeW(node.width);
        setResizeH(node.height);
        setResizeLock(node.lockAspect);
        setResizeMode(node.mode);
        setOpenEditSections(s => ({ ...s, resize: true }));
      } else if (node.kind === "rotate") {
        setStraightenDeg(node.angleDeg);
        setOpenEditSections(s => ({ ...s, rotate: true }));
      } else if (node.kind === "flip") {
        setOpenEditSections(s => ({ ...s, rotate: true }));
      }
    }
  }, []);

  const commitNodeStack = useCallback(
    (nextNodes: EditNode[], historyLabel: string, nextSelectedId: string | null = null) => {
      if (!evaluateAndDisplayNodes(nextNodes, { preserveMaskIfSameSize: true })) return false;
      editHistoryRef.current = pushHistoryEntry(editHistoryRef.current, historyLabel, nextNodes, nextSelectedId);
      setEditNodes(nextNodes);
      setSelectedNodeId(nextSelectedId);
      syncHistoryFlags();
      return true;
    },
    [evaluateAndDisplayNodes, syncHistoryFlags]
  );

  const undoEdit = useCallback(() => {
    if (busy || !canUndoHistory(editHistoryRef.current)) return;
    editHistoryRef.current = undoHistory(editHistoryRef.current);
    const entry = currentHistoryEntry(editHistoryRef.current);
    setEditNodes(entry.nodes);
    setSelectedNodeId(entry.selectedNodeId);
    const selected = entry.selectedNodeId ? entry.nodes.find(n => n.id === entry.selectedNodeId) ?? null : null;
    syncToolControlsFromNode(selected);
    evaluateAndDisplayNodes(entry.nodes, { preserveMaskIfSameSize: true });
    syncHistoryFlags();
    setMessage(`Reverted to ${entry.label}.`);
  }, [busy, evaluateAndDisplayNodes, syncHistoryFlags, syncToolControlsFromNode]);

  const redoEdit = useCallback(() => {
    if (busy || !canRedoHistory(editHistoryRef.current)) return;
    editHistoryRef.current = redoHistory(editHistoryRef.current);
    const entry = currentHistoryEntry(editHistoryRef.current);
    setEditNodes(entry.nodes);
    setSelectedNodeId(entry.selectedNodeId);
    const selected = entry.selectedNodeId ? entry.nodes.find(n => n.id === entry.selectedNodeId) ?? null : null;
    syncToolControlsFromNode(selected);
    evaluateAndDisplayNodes(entry.nodes, { preserveMaskIfSameSize: true });
    syncHistoryFlags();
    setMessage(`Reapplied ${entry.label}.`);
  }, [busy, evaluateAndDisplayNodes, syncHistoryFlags, syncToolControlsFromNode]);

  useEffect(() => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
    if (!gpu) return;
    gpu.requestAdapter()
      .then(adapter => {
        if (adapter) {
          setWebGpuSupported(true);
          setEngine("webgpu");
        }
      })
      .catch(() => {});
  }, []);

  const selectedNode = selectedNodeId ? editNodes.find(n => n.id === selectedNodeId) ?? null : null;

  // Live preview of Edit adjustments and in-place Text editing
  useEffect(() => {
    if (workspace !== "edit" || showResult || !fileName) return;
    const base = imageCanvas.current;
    const original = originalCanvasRef.current;
    const evaluated = evaluatedCanvasRef.current;
    if (!base || !original || !evaluated) return;

    // When editing an existing Text node on canvas, exclude it from the underlying canvas so text doesn't double-render
    if (textActive && selectedNode?.kind === "text") {
      try {
        const preview = evaluateEditPipeline(original, editNodes, {
          docKey: String(docIdRef.current),
          cache: pipelineCacheRef.current,
          excludeNodeIds: new Set([selectedNode.id])
        });
        if (base.width !== preview.canvas.width || base.height !== preview.canvas.height) {
          base.width = preview.canvas.width;
          base.height = preview.canvas.height;
        }
        base.getContext("2d", { willReadFrequently: true })!.drawImage(preview.canvas, 0, 0);
      } catch {
        // Ignore transient preview errors
      }
      return;
    }

    // When editing an existing Color & Tone node, preview it in place with downstream nodes replayed
    if (selectedNode?.kind === "adjustments") {
      const timer = setTimeout(() => {
        try {
          const overrideNode: EditNode = {
            ...selectedNode,
            values: adj,
            maskOnly: adjMaskOnly,
            maskSnapshot: adjMaskOnly ? (selectedNode.maskSnapshot ?? (maskBoundsRef.current ? maskCanvas.current : null)) : null
          };
          const preview = evaluateEditPipeline(original, editNodes, {
            docKey: String(docIdRef.current),
            cache: pipelineCacheRef.current,
            liveOverride: { nodeId: selectedNode.id, node: overrideNode }
          });
          if (base.width !== preview.canvas.width || base.height !== preview.canvas.height) {
            base.width = preview.canvas.width;
            base.height = preview.canvas.height;
          }
          base.getContext("2d", { willReadFrequently: true })!.drawImage(preview.canvas, 0, 0);
        } catch {
          // Ignore transient preview errors
        }
      }, 25);
      return () => clearTimeout(timer);
    }

    if (isDefaultAdj(adj)) {
      if (base.width === evaluated.width && base.height === evaluated.height) {
        base.getContext("2d", { willReadFrequently: true })!.drawImage(evaluated, 0, 0);
      }
      return;
    }

    const timer = setTimeout(() => {
      const preview = applyCanvasAdjustments(evaluated, adj, adjMaskOnly && maskBoundsRef.current ? maskCanvas.current : null);
      base.getContext("2d", { willReadFrequently: true })!.drawImage(preview, 0, 0);
    }, 30);
    return () => clearTimeout(timer);
  }, [adj, adjMaskOnly, workspace, showResult, fileName, textActive, selectedNode, editNodes]);

  useEffect(() => {
    if (!fileName) return;
    const activeCrop = cropRectRef.current;
    if (activeCrop) {
      paintOverlay(null, (ctx, cw, ch) => drawCropPreview(ctx, cw, ch, activeCrop));
    } else {
      paintOverlay(null);
    }
  }, [showMask, fileName, paintOverlay]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      revokePreviewUrls();
    };
  }, [revokePreviewUrls]);

  useEffect(() => {
    const resetSpacePan = () => {
      setSpaceDown(false);
      panningRef.current = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      if (isEditableTarget(activeEl)) return;
      if (e.code === "Space" && Boolean(fileName) && !showExport && !isInteractiveSpaceTarget(activeEl)) {
        e.preventDefault();
        if (!e.repeat) {
          setSpaceDown(true);
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (workspace === "edit") {
          if (e.shiftKey) redoEdit(); else undoEdit();
        } else {
          if (e.shiftKey) redo(); else undo();
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        if (workspace === "edit") redoEdit(); else redo();
      } else if (e.key === "?") {
        setShowShortcuts(s => !s);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        resetSpacePan();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", resetSpacePan);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", resetSpacePan);
    };
  }, [undo, redo, undoEdit, redoEdit, workspace, fileName, showExport]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!fileName) return;
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const cx = e.clientX - (rect.left + rect.width / 2);
      const cy = e.clientY - (rect.top + rect.height / 2);
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoom(prevZoom => {
        const nextZoom = Math.min(6, Math.max(0.25, Number((prevZoom * factor).toFixed(3))));
        const ratio = nextZoom / prevZoom;
        setPan(p => ({
          x: Math.round(cx - (cx - p.x) * ratio),
          y: Math.round(cy - (cy - p.y) * ratio)
        }));
        return nextZoom;
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [fileName]);

  function openImage(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setMessage("Please choose a supported image file.");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (img.naturalWidth * img.naturalHeight > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(`Image (${img.naturalWidth.toLocaleString()} × ${img.naturalHeight.toLocaleString()}) exceeds the ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP browser memory limit.`);
        return;
      }
      docIdRef.current += 1;
      reqIdRef.current += 1;
      revokePreviewUrls();
      setBeforeUrl("");
      setAfterUrl("");
      resultCanvasRef.current = null;

      const docCanvas = document.createElement("canvas");
      docCanvas.width = img.naturalWidth;
      docCanvas.height = img.naturalHeight;
      docCanvas.getContext("2d")!.drawImage(img, 0, 0);

      docRef.current = {
        id: String(docIdRef.current),
        original: {
          fileName: file.name,
          blob: file,
          width: img.naturalWidth,
          height: img.naturalHeight,
          format: file.type
        },
        working: { width: img.naturalWidth, height: img.naturalHeight },
        operations: [],
        mask: { commands: [] }
      };

      const sizeStr = file.size >= 1048576 ? `${(file.size / 1048576).toFixed(2)} MB` : `${Math.round(file.size / 1024)} KB`;
      setImgInfo(`${file.type.replace("image/", "").toUpperCase()} · ${sizeStr} · ${img.naturalWidth}×${img.naturalHeight}`);
      setAdj(DEFAULT_ADJUSTMENTS);
      setAdjMaskOnly(false);
      setStraightenDeg(0);
      setTextActive(false);
      setSelectedNodeId(null);
      setStaleNodeIds([]);
      setEditNodes([]);
      originalCanvasRef.current = docCanvas;
      evaluatedCanvasRef.current = docCanvas;
      pipelineCacheRef.current.clear();
      editHistoryRef.current = createEditHistory();
      loadWorkingCanvas(docCanvas, undefined, undefined, { preserveMaskIfSameSize: false, resetView: true });
      setFileName(file.name);
      setStatus("ready");
      setMessage("Image loaded. Use Restore, Edit, Outpaint, or Enhance tabs above.");
    };
    img.onerror = () => { URL.revokeObjectURL(url); setMessage("Could not decode this image."); };
    img.src = url;
  }

  function pointerPosition(e: React.PointerEvent<HTMLCanvasElement>): Point {
    const canvas = overlayCanvas.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * (canvas.width / rect.width))),
      y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * (canvas.height / rect.height)))
    };
  }

  function normalizeRect(a: Point, b: Point): Rect {
    return {
      x: Math.round(Math.min(a.x, b.x)),
      y: Math.round(Math.min(a.y, b.y)),
      w: Math.round(Math.abs(b.x - a.x)),
      h: Math.round(Math.abs(b.y - a.y))
    };
  }

  function drawCropPreview(ctx: CanvasRenderingContext2D, cw: number, ch: number, r: Rect) {
    ctx.save();
    ctx.fillStyle = "rgba(8, 12, 18, 0.62)";
    ctx.fillRect(0, 0, cw, ch);
    ctx.clearRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = "#70dfb9";
    ctx.lineWidth = Math.max(2, cw / 450);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    ctx.restore();
  }

  const canPaint = workspace === "restore";
  const canCrop = workspace === "edit" && cropMode && !showResult;

  function startPointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!maskCanvas.current || busy) return;
    if (spaceDown || e.button === 1 || (!canPaint && !canCrop)) {
      panningRef.current = true;
      panStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    drawingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pointerPosition(e);

    if (canCrop) {
      shapeStartRef.current = p;
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      lastPtRef.current = p;
      activeStrokeRef.current = [p];
      const ctx = maskCanvas.current.getContext("2d")!;
      drawDab(ctx, p.x, p.y, brush / 2, tool === "eraser", hardness, opacity);
      const r = Math.ceil(brush / 2) + 2;
      const dirty: Rect = { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
      if (tool === "brush") setMaskBounds(mergeBounds(maskBoundsRef.current, dirty));
      paintOverlay(dirty);
    } else if (tool === "box") {
      shapeStartRef.current = p;
    } else if (tool === "lasso") {
      lassoPtsRef.current = [p];
    }
  }

  function movePointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (panningRef.current) {
      setPan({ x: e.clientX - panStartRef.current.x, y: e.clientY - panStartRef.current.y });
      return;
    }
    if (!drawingRef.current || !maskCanvas.current) return;
    const p = pointerPosition(e);

    if (canCrop) {
      if (shapeStartRef.current) {
        const r = normalizeRect(shapeStartRef.current, p);
        setCropRect(r);
        paintOverlay(null, (ctx, cw, ch) => drawCropPreview(ctx, cw, ch, r));
      }
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      const prev = lastPtRef.current || p;
      const dx = p.x - prev.x;
      const dy = p.y - prev.y;
      if (dx * dx + dy * dy < 4) return;

      const ctx = maskCanvas.current.getContext("2d")!;
      drawStrokePath(ctx, [prev, p], brush, tool === "eraser", hardness, opacity);
      lastPtRef.current = p;
      activeStrokeRef.current.push(p);

      const pad = Math.ceil(brush / 2) + 2;
      const minX = Math.min(prev.x, p.x) - pad;
      const minY = Math.min(prev.y, p.y) - pad;
      const maxX = Math.max(prev.x, p.x) + pad;
      const maxY = Math.max(prev.y, p.y) + pad;
      const dirty: Rect = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
      if (tool === "brush") setMaskBounds(mergeBounds(maskBoundsRef.current, dirty));
      paintOverlay(dirty);
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      paintOverlay(null, (ctx, cw) => {
        ctx.save();
        ctx.fillStyle = "rgba(255, 65, 75, 0.42)";
        ctx.strokeStyle = "#ff5965";
        ctx.lineWidth = Math.max(2, cw / 500);
        ctx.fillRect(r.x, r.y, r.w, r.h);
        ctx.strokeRect(r.x, r.y, r.w, r.h);
        ctx.restore();
      });
    } else if (tool === "lasso") {
      const pts = lassoPtsRef.current;
      const last = pts[pts.length - 1];
      if (!last || (p.x - last.x) ** 2 + (p.y - last.y) ** 2 >= 4) pts.push(p);
      paintOverlay(null, (ctx, cw) => {
        if (pts.length < 2) return;
        ctx.save();
        ctx.strokeStyle = "#ff5965";
        ctx.fillStyle = "rgba(255, 65, 75, 0.28)";
        ctx.lineWidth = Math.max(2, cw / 500);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      });
    }
  }

  function endPointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (panningRef.current) {
      panningRef.current = false;
      return;
    }
    if (!drawingRef.current || !maskCanvas.current) return;
    drawingRef.current = false;
    const p = pointerPosition(e);
    const mctx = maskCanvas.current.getContext("2d")!;

    if (canCrop) {
      if (shapeStartRef.current) {
        const r = normalizeRect(shapeStartRef.current, p);
        shapeStartRef.current = null;
        if (r.w >= 16 && r.h >= 16) {
          setCropRect(r);
          paintOverlay(null, (ctx, cw, ch) => drawCropPreview(ctx, cw, ch, r));
          setMessage(`Crop region: ${r.w} × ${r.h} px. Click Apply crop or Cancel.`);
        } else {
          setCropRect(null);
          paintOverlay(null);
        }
      }
      return;
    }

    if (tool === "brush" || tool === "eraser") {
      lastPtRef.current = null;
      const pts = activeStrokeRef.current;
      activeStrokeRef.current = [];
      if (pts.length > 0) {
        pushCommand({ kind: "stroke", eraser: tool === "eraser", brush, hardness, opacity, points: pts });
        if (tool === "eraser") recomputeBoundsFromMask();
      }
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      shapeStartRef.current = null;
      if (r.w > 1 && r.h > 1) {
        mctx.fillStyle = "black";
        mctx.fillRect(r.x, r.y, r.w, r.h);
        setMaskBounds(mergeBounds(maskBoundsRef.current, r));
        pushCommand({ kind: "box", rect: r });
        paintOverlay(r);
      } else {
        paintOverlay(null);
      }
    } else if (tool === "lasso") {
      const pts = lassoPtsRef.current;
      lassoPtsRef.current = [];
      if (pts.length >= 3) {
        mctx.fillStyle = "black";
        mctx.beginPath();
        mctx.moveTo(pts[0].x, pts[0].y);
        let minX = pts[0].x, minY = pts[0].y, maxX = pts[0].x, maxY = pts[0].y;
        for (let i = 1; i < pts.length; i++) {
          mctx.lineTo(pts[i].x, pts[i].y);
          if (pts[i].x < minX) minX = pts[i].x;
          if (pts[i].x > maxX) maxX = pts[i].x;
          if (pts[i].y < minY) minY = pts[i].y;
          if (pts[i].y > maxY) maxY = pts[i].y;
        }
        mctx.closePath();
        mctx.fill();
        const bounds = { x: Math.floor(minX), y: Math.floor(minY), w: Math.ceil(maxX - minX) + 1, h: Math.ceil(maxY - minY) + 1 };
        setMaskBounds(mergeBounds(maskBoundsRef.current, bounds));
        pushCommand({ kind: "lasso", points: pts });
        paintOverlay(bounds);
      } else {
        paintOverlay(null);
      }
    }
  }

  function applyCrop() {
    if (!originalCanvasRef.current || !cropRect || cropRect.w < 16 || cropRect.h < 16) return;
    const node: EditNode = {
      id: makeNodeId("crop"),
      kind: "crop",
      label: `Crop (${cropRect.w}×${cropRect.h})`,
      enabled: true,
      crop: { ...cropRect }
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setCropMode(false);
      setMessage(`Cropped to ${cropRect.w.toLocaleString()} × ${cropRect.h.toLocaleString()} px.`);
    }
  }

  function resetCrop() {
    if (!originalCanvasRef.current) return;
    const nextNodes = editNodes.filter(n => n.kind !== "crop");
    if (commitNodeStack(nextNodes, "Reset crop", null)) {
      setCropMode(false);
      setMessage("Removed crop steps from edit stack.");
    }
  }

  function cancelCrop() {
    setCropRect(null);
    setCropMode(false);
    paintOverlay(null);
  }

  function goToPaintMask() {
    setCropMode(false);
    setCropRect(null);
    paintOverlay(null);
    setTool("brush");
    setShowResult(false);
    setWorkspace("restore");
  }

  function clearMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, mask.width, mask.height);
    setMaskBounds(null);
    pushCommand({ kind: "clear" });
    paintOverlay(null);
    setMessage("Mask cleared.");
  }

  function invertMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    drawCommand(mask.getContext("2d")!, { kind: "invert" }, mask.width, mask.height);
    recomputeBoundsFromMask();
    pushCommand({ kind: "invert" });
    paintOverlay(null);
    setMessage("Mask inverted.");
  }

  function selectAllMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    drawCommand(mask.getContext("2d")!, { kind: "selectAll" }, mask.width, mask.height);
    setMaskBounds({ x: 0, y: 0, w: mask.width, h: mask.height });
    pushCommand({ kind: "selectAll" });
    paintOverlay(null);
    setMessage("Entire image selected.");
  }

  function saveMaskPng() {
    const mask = maskCanvas.current;
    if (!mask) return;
    mask.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.replace(/\.[^.]+$/, "") || "mask"}-mask.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  }

  function loadMaskPng(file?: File) {
    if (!file || !maskCanvas.current) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const mask = maskCanvas.current!;
      mask.getContext("2d")!.drawImage(img, 0, 0, mask.width, mask.height);
      recomputeBoundsFromMask();
      paintOverlay(null);
      setMessage("Loaded mask image.");
    };
    img.onerror = () => { URL.revokeObjectURL(url); setMessage("Could not decode mask file."); };
    img.src = url;
  }

  // Edit workspace operations (non-destructive procedural stack)
  function handleSelectNode(nodeId: string | null) {
    setSelectedNodeId(nodeId);
    const node = nodeId ? editNodes.find(n => n.id === nodeId) ?? null : null;
    syncToolControlsFromNode(node);
    if (!node && evaluatedCanvasRef.current && imageCanvas.current) {
      const ev = evaluatedCanvasRef.current;
      const base = imageCanvas.current;
      if (base.width !== ev.width || base.height !== ev.height) {
        base.width = ev.width;
        base.height = ev.height;
      }
      base.getContext("2d", { willReadFrequently: true })!.drawImage(ev, 0, 0);
    }
  }

  function handleToggleNode(nodeId: string) {
    const target = editNodes.find(n => n.id === nodeId);
    if (!target) return;
    const nextNodes = toggleEditNode(editNodes, nodeId);
    const action = target.enabled ? "Hide" : "Show";
    if (commitNodeStack(nextNodes, `${action} ${target.label}`, selectedNodeId)) {
      setMessage(`${target.enabled ? "Hidden" : "Shown"} "${target.label}".`);
    }
  }

  function handleReorderNode(nodeId: string, delta: -1 | 1) {
    const target = editNodes.find(n => n.id === nodeId);
    if (!target) return;
    const nextNodes = reorderEditNode(editNodes, nodeId, delta);
    if (nextNodes === editNodes) return;
    if (commitNodeStack(nextNodes, `Reorder ${target.label}`, selectedNodeId)) {
      setMessage(`Moved "${target.label}" ${delta > 0 ? "up" : "down"} in the stack.`);
    }
  }

  function handleDeleteNode(nodeId: string) {
    const target = editNodes.find(n => n.id === nodeId);
    if (!target) return;
    const nextNodes = deleteEditNode(editNodes, nodeId);
    const nextSelected = selectedNodeId === nodeId ? null : selectedNodeId;
    if (selectedNodeId === nodeId) {
      syncToolControlsFromNode(null);
    }
    if (commitNodeStack(nextNodes, `Delete ${target.label}`, nextSelected)) {
      setMessage(`Removed "${target.label}" from Edit Stack.`);
    }
  }

  function handleAddToolFromMenu(section: EditToolSection) {
    setSelectedNodeId(null);
    setAdj(DEFAULT_ADJUSTMENTS);
    setAdjMaskOnly(false);
    setOpenEditSections(s => ({ ...s, [section]: true }));
    if (section === "text") {
      setTextInput("New text");
      setTextX(50);
      setTextY(50);
      setTextActive(true);
    } else {
      setTextActive(false);
    }
  }

  function handleKeepCachedAi(nodeId: string) {
    const nextNodes = acknowledgeAiCheckpoint(editNodes, nodeId);
    if (commitNodeStack(nextNodes, "Keep cached AI checkpoint", selectedNodeId)) {
      setMessage("Kept cached AI checkpoint with updated upstream edits.");
    }
  }

  function handleRerunAi(nodeId: string) {
    const node = editNodes.find(n => n.id === nodeId);
    if (!node || !isAiCheckpointNode(node) || !originalCanvasRef.current) return;
    try {
      const upstream = evaluateEditPipeline(originalCanvasRef.current, editNodes, {
        docKey: String(docIdRef.current),
        cache: pipelineCacheRef.current,
        stopBeforeNodeId: nodeId
      });
      loadWorkingCanvas(upstream.canvas, undefined, undefined, { preserveMaskIfSameSize: true });
      setSelectedNodeId(null);
      setWorkspace(node.kind === "outpaint" ? "expand" : node.kind === "enhance" ? "enhance" : "restore");
      setMessage(`Loaded upstream pixels before "${node.label}". Re-run AI and commit the updated result.`);
    } catch (err) {
      setStatus("error");
      setMessage(err instanceof Error ? err.message : String(err));
    }
  }

  function applyResize() {
    if (!originalCanvasRef.current || resizeW < 1 || resizeH < 1) return;
    const w = Math.max(1, Math.round(resizeW));
    const h = Math.max(1, Math.round(resizeH));
    if (selectedNode?.kind === "resize") {
      const updated: EditNode = {
        ...selectedNode,
        width: w,
        height: h,
        mode: resizeMode,
        lockAspect: resizeLock,
        label: `Resize (${w}×${h})`
      };
      const nextNodes = updateEditNode(editNodes, updated);
      if (commitNodeStack(nextNodes, `Update ${updated.label}`, updated.id)) {
        setMessage(`Updated resize step to ${w} × ${h} px.`);
      }
      return;
    }
    const node: EditNode = {
      id: makeNodeId("resize"),
      kind: "resize",
      label: `Resize (${w}×${h})`,
      enabled: true,
      width: w,
      height: h,
      mode: resizeMode,
      lockAspect: resizeLock
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setMessage(`Added resize step (${w} × ${h} px).`);
    }
  }

  function applyRotate(deg: number) {
    if (!originalCanvasRef.current) return;
    if (selectedNode?.kind === "rotate") {
      const updated: EditNode = {
        ...selectedNode,
        angleDeg: deg,
        label: `Rotate ${deg}°`
      };
      const nextNodes = updateEditNode(editNodes, updated);
      if (commitNodeStack(nextNodes, `Update ${updated.label}`, updated.id)) {
        setStraightenDeg(deg);
        setMessage(`Updated rotation step to ${deg}°.`);
      }
      return;
    }
    const node: EditNode = {
      id: makeNodeId("rotate"),
      kind: "rotate",
      label: `Rotate ${deg}°`,
      enabled: true,
      angleDeg: deg
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setStraightenDeg(0);
      setMessage(`Added rotate step (${deg}°).`);
    }
  }

  function applyFlip(h: boolean, v: boolean) {
    if (!originalCanvasRef.current) return;
    if (selectedNode?.kind === "flip") {
      const updated: EditNode = {
        ...selectedNode,
        horizontal: h,
        vertical: v,
        label: h && v ? "Flip H & V" : h ? "Flip Horizontal" : "Flip Vertical"
      };
      const nextNodes = updateEditNode(editNodes, updated);
      if (commitNodeStack(nextNodes, `Update ${updated.label}`, updated.id)) {
        setMessage(`Updated flip step (${updated.label}).`);
      }
      return;
    }
    const node: EditNode = {
      id: makeNodeId("flip"),
      kind: "flip",
      label: h && v ? "Flip H & V" : h ? "Flip Horizontal" : "Flip Vertical",
      enabled: true,
      horizontal: h,
      vertical: v
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setMessage(`Added ${node.label} step.`);
    }
  }

  function applyAdjustments() {
    if (!originalCanvasRef.current) return;
    const existingMaskSnap = selectedNode?.kind === "adjustments" ? selectedNode.maskSnapshot ?? null : null;
    if (adjMaskOnly && !maskBoundsRef.current && !existingMaskSnap) {
      setStatus("error");
      setMessage("Paint a mask in Restore before applying mask-only adjustments.");
      return;
    }
    const maskSnap = adjMaskOnly && maskBoundsRef.current && maskCanvas.current ? cloneCanvas(maskCanvas.current) : null;
    if (selectedNode?.kind === "adjustments") {
      const updated: EditNode = {
        ...selectedNode,
        values: { ...adj },
        maskOnly: adjMaskOnly,
        maskSnapshot: adjMaskOnly ? (existingMaskSnap ?? maskSnap) : null,
        label: adj.grayscale ? "Color & Tone (B&W)" : "Color & Tone"
      };
      const nextNodes = updateEditNode(editNodes, updated);
      if (commitNodeStack(nextNodes, `Update ${updated.label}`, null)) {
        setAdj(DEFAULT_ADJUSTMENTS);
        setAdjMaskOnly(false);
        setMessage("Updated Color & Tone step.");
      }
      return;
    }
    const node: EditNode = {
      id: makeNodeId("adj"),
      kind: "adjustments",
      label: adj.grayscale ? "Color & Tone (B&W)" : "Color & Tone",
      enabled: true,
      values: { ...adj },
      maskOnly: adjMaskOnly,
      maskSnapshot: maskSnap
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setAdj(DEFAULT_ADJUSTMENTS);
      setAdjMaskOnly(false);
      setMessage("Added Color & Tone step to Edit Stack.");
    }
  }

  function applyText() {
    if (!originalCanvasRef.current || !textInput.trim()) {
      setTextActive(false);
      return;
    }
    const opts = {
      text: textInput,
      xPct: textX,
      yPct: textY,
      fontSize: textSize,
      fontFamily: textFont,
      color: textColor,
      strokeColor: textStroke,
      align: "center" as CanvasTextAlign
    };
    if (selectedNode?.kind === "text") {
      const updated: EditNode = {
        ...selectedNode,
        options: opts,
        label: formatNodeLabel({ ...selectedNode, options: opts })
      };
      const nextNodes = updateEditNode(editNodes, updated);
      if (commitNodeStack(nextNodes, `Update ${updated.label}`, null)) {
        setTextActive(false);
        setMessage(`Updated "${updated.label}".`);
      }
      return;
    }
    const node: EditNode = {
      id: makeNodeId("text"),
      kind: "text",
      label: `Text: ${textInput.trim().slice(0, 18)}`,
      enabled: true,
      options: opts
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setTextActive(false);
      setMessage("Text step added to Edit Stack.");
    }
  }

  async function loadSystemFonts() {
    const w = window as Window & { queryLocalFonts?: () => Promise<{ family: string }[]> };
    if (!w.queryLocalFonts) {
      setMessage("Local Font Access API is not supported in this browser; using built-in font list.");
      return;
    }
    try {
      const fonts = await w.queryLocalFonts();
      const unique = Array.from(new Set([...BASE_FONTS, ...fonts.map(f => f.family)])).sort((a, b) => a.localeCompare(b));
      setAvailableFonts(unique);
      setMessage(`Loaded ${unique.length} system & web fonts.`);
    } catch {
      setMessage("Permission to read system fonts was declined.");
    }
  }

  function applyFrame() {
    if (!originalCanvasRef.current) return;
    if (selectedNode?.kind === "frame") {
      const updated: EditNode = {
        ...selectedNode,
        padding: framePad,
        radius: frameRadius,
        bgColor: frameColor,
        label: `Frame (+${framePad}px)`
      };
      const nextNodes = updateEditNode(editNodes, updated);
      if (commitNodeStack(nextNodes, `Update ${updated.label}`, null)) {
        setMessage(`Updated frame step (+${framePad}px).`);
      }
      return;
    }
    const node: EditNode = {
      id: makeNodeId("frame"),
      kind: "frame",
      label: `Frame (+${framePad}px)`,
      enabled: true,
      padding: framePad,
      radius: frameRadius,
      bgColor: frameColor
    };
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setMessage(`Frame step (+${framePad}px) added to Edit Stack.`);
    }
  }

  // Expand / Outpaint workspace (automatic transparent-border preview from committed state)
  const previewOutpaint = useCallback(
    (l: number, r: number, t: number, b: number, ax: 0 | 1 | 2, ay: 0 | 1 | 2) => {
      const src = evaluatedCanvasRef.current;
      if (!src) return;
      if (l === 0 && r === 0 && t === 0 && b === 0) {
        loadWorkingCanvas(src, undefined, undefined, { preserveMaskIfSameSize: false });
        return;
      }
      const targetW = src.width + l + r;
      const targetH = src.height + t + b;
      if (targetW * targetH > MAX_SOURCE_PIXELS) {
        setStatus("error");
        setMessage(`Expanded canvas (${targetW} × ${targetH}) exceeds ${(MAX_SOURCE_PIXELS / 1e6).toFixed(0)} MP limit.`);
        return;
      }
      const { canvas, mask } = expandCanvasForOutpaint(
        src,
        targetW,
        targetH,
        l + r > 0 ? (l === 0 ? 0 : r === 0 ? 2 : ax) : 1,
        t + b > 0 ? (t === 0 ? 0 : b === 0 ? 2 : ay) : 1
      );
      loadWorkingCanvas(canvas, undefined, mask, { preserveMaskIfSameSize: false });
      setStatus("ready");
      setMessage(`Outpaint preview: ${targetW.toLocaleString()} × ${targetH.toLocaleString()} px. Click Generate Outpaint to fill.`);
    },
    [loadWorkingCanvas]
  );

  function applyOutpaintRatio(targetRatio: number, label: string) {
    const src = evaluatedCanvasRef.current;
    if (!src) return;
    const curRatio = src.width / Math.max(1, src.height);
    let addW = 0;
    let addH = 0;
    if (curRatio < targetRatio) {
      addW = Math.max(0, Math.round(src.height * targetRatio) - src.width);
    } else if (curRatio > targetRatio) {
      addH = Math.max(0, Math.round(src.width / targetRatio) - src.height);
    }
    const l = anchorX === 0 ? 0 : anchorX === 2 ? addW : Math.floor(addW / 2);
    const r = addW - l;
    const t = anchorY === 0 ? 0 : anchorY === 2 ? addH : Math.floor(addH / 2);
    const b = addH - t;
    setExpandLeft(l);
    setExpandRight(r);
    setExpandTop(t);
    setExpandBottom(b);
    previewOutpaint(l, r, t, b, anchorX, anchorY);
    setMessage(`Preset ${label}: ${src.width + addW} × ${src.height + addH} px ready.`);
  }

  function applyUniformExpand(px: number) {
    setExpandLeft(px);
    setExpandRight(px);
    setExpandTop(px);
    setExpandBottom(px);
    previewOutpaint(px, px, px, px, 1, 1);
  }

  function getWorker(): Worker {
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL("./worker/inpaintWorker.ts", import.meta.url), { type: "module" });
    }
    return workerRef.current;
  }

  function cancelInference() {
    reqIdRef.current += 1;
    workerRef.current?.terminate();
    workerRef.current = null;
    setBusy(false);
    setProgress(null);
    setStatus("ready");
    setMessage("Cancelled. Worker reset.");
  }

  function runWorkerTask(payload: Record<string, unknown>, transfer: Transferable[]): Promise<{ rgba: ArrayBuffer; width: number; height: number }> {
    return new Promise((resolve, reject) => {
      const requestId = ++reqIdRef.current;
      const worker = getWorker();

      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (msg.requestId !== reqIdRef.current) return;

        if (msg.type === "progress") {
          const mbLoaded = (msg.loaded / 1048576).toFixed(1);
          const label = msg.label || "model";
          if (msg.total > 0) {
            const pct = Math.min(100, Math.round((msg.loaded / msg.total) * 100));
            const mbTotal = (msg.total / 1048576).toFixed(1);
            setProgress(pct);
            setMessage(`Downloading ${label}… ${mbLoaded} / ${mbTotal} MB (${pct}%)`);
          } else {
            setMessage(`Downloading ${label}… ${mbLoaded} MB`);
          }
        } else if (msg.type === "tileProgress") {
          const pct = Math.min(100, Math.round((msg.current / msg.total) * 100));
          setProgress(pct);
          setStatus("running");
          setMessage(msg.message);
        } else if (msg.type === "status") {
          setProgress(null);
          setStatus("running");
          setMessage(msg.message);
        } else if (msg.type === "result") {
          resolve({ rgba: msg.rgba, width: msg.width, height: msg.height });
        } else if (msg.type === "error") {
          reject(new Error(msg.message));
        }
      };

      worker.onerror = (err) => {
        workerRef.current?.terminate();
        workerRef.current = null;
        reject(new Error(err.message || "Worker execution failed."));
      };
      worker.postMessage({ ...payload, requestId }, transfer);
    });
  }

  async function showComparison(beforeCanvas: HTMLCanvasElement, afterCanvas: HTMLCanvasElement, doneMsg: string) {
    const [bUrl, aUrl] = await Promise.all([canvasToObjectUrl(beforeCanvas), canvasToObjectUrl(afterCanvas)]);
    revokePreviewUrls();
    previewUrlsRef.current = { before: bUrl, after: aUrl };
    resultCanvasRef.current = afterCanvas;
    setBeforeUrl(bUrl);
    setAfterUrl(aUrl);
    setDimensions(`${afterCanvas.width.toLocaleString()} × ${afterCanvas.height.toLocaleString()}`);
    setSplit(50);
    setShowResult(true);
    setStatus("ready");
    setProgress(null);
    setMessage(doneMsg);
  }

  async function restore() {
    const image = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!image || !mask || !fileName || busy) return;

    const bounds = maskBoundsRef.current ? clampRect(maskBoundsRef.current, mask.width, mask.height) : null;
    const clusters = bounds ? extractRoiClusters(mask, bounds, Number(procRes)) : [];
    if (clusters.length === 0) {
      setStatus("error");
      setMessage("Paint a repair mask over the area you want to restore first.");
      return;
    }

    const activeDocId = docIdRef.current;
    setBusy(true);
    setStatus("loading");
    setProgress(null);

    const outCanvas = document.createElement("canvas");
    outCanvas.width = image.width;
    outCanvas.height = image.height;
    const outCtx = outCanvas.getContext("2d", { willReadFrequently: true })!;
    outCtx.drawImage(image, 0, 0);

    const ortPath = new URL("ort/", window.location.href).href;

    try {
      for (let i = 0; i < clusters.length; i++) {
        if (docIdRef.current !== activeDocId) return;
        const { roi, inferW, inferH, downscaled } = clusters[i];
        setMessage(
          `Restoring region ${i + 1} / ${clusters.length} (${roi.w}×${roi.h}${downscaled ? ` → ${inferW}×${inferH} budget` : ""})…`
        );

        const roiImgCanvas = document.createElement("canvas");
        roiImgCanvas.width = inferW;
        roiImgCanvas.height = inferH;
        const roiImgCtx = roiImgCanvas.getContext("2d", { willReadFrequently: true })!;
        roiImgCtx.drawImage(image, roi.x, roi.y, roi.w, roi.h, 0, 0, inferW, inferH);

        const roiImgData = roiImgCtx.getImageData(0, 0, inferW, inferH);
        fillTransparentForInpaint(roiImgData, expandBg, expandSolid);

        const roiMaskCanvas = document.createElement("canvas");
        roiMaskCanvas.width = inferW;
        roiMaskCanvas.height = inferH;
        const rmCtx = roiMaskCanvas.getContext("2d", { willReadFrequently: true })!;
        rmCtx.imageSmoothingEnabled = false;
        rmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, inferW, inferH);

        const imgBuf = roiImgData.data.buffer.slice(0);
        const maskBuf = rmCtx.getImageData(0, 0, inferW, inferH).data.buffer.slice(0);

        const res = await runWorkerTask(
          { type: "run", ortPath, engine, width: inferW, height: inferH, imageRgba: imgBuf, maskRgba: maskBuf },
          [imgBuf, maskBuf]
        );
        if (docIdRef.current !== activeDocId) return;

        const rawRoi = document.createElement("canvas");
        rawRoi.width = res.width;
        rawRoi.height = res.height;
        rawRoi.getContext("2d", { willReadFrequently: true })!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);

        const roiScaled = document.createElement("canvas");
        roiScaled.width = roi.w;
        roiScaled.height = roi.h;
        roiScaled.getContext("2d", { willReadFrequently: true })!.drawImage(rawRoi, 0, 0, roi.w, roi.h);

        const featherMaskCanvas = document.createElement("canvas");
        featherMaskCanvas.width = roi.w;
        featherMaskCanvas.height = roi.h;
        const fmCtx = featherMaskCanvas.getContext("2d", { willReadFrequently: true })!;
        if (featherPx > 0) fmCtx.filter = `blur(${featherPx}px)`;
        fmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
        fmCtx.filter = "none";

        const origRoi = outCtx.getImageData(roi.x, roi.y, roi.w, roi.h);
        const repRoi = roiScaled.getContext("2d")!.getImageData(0, 0, roi.w, roi.h);
        const rawMaskRoi = mask.getContext("2d")!.getImageData(roi.x, roi.y, roi.w, roi.h);
        const maskRoi = fmCtx.getImageData(0, 0, roi.w, roi.h);
        // Keep 100% repair opacity everywhere inside the unfeathered mask so fake border pixels never bleed back in
        for (let p = 0; p < maskRoi.data.length; p += 4) {
          if (rawMaskRoi.data[p] < 128) maskRoi.data[p] = 0;
        }
        const blended = compositeMaskedRegion(origRoi.data, repRoi.data, maskRoi.data);
        outCtx.putImageData(new ImageData(new Uint8ClampedArray(blended), roi.w, roi.h), roi.x, roi.y);
      }

      if (docIdRef.current !== activeDocId) return;
      lastResultMetaRef.current = {
        kind: workspace === "expand" ? "outpaint" : "restore",
        regions: clusters.length
      };
      await showComparison(image, outCanvas, `Restored ${clusters.length} region${clusters.length > 1 ? "s" : ""}. Compare or commit result.`);
    } catch (err) {
      if (docIdRef.current !== activeDocId) return;
      const detail = err instanceof Error ? err.message : String(err);
      setStatus("error");
      setProgress(null);
      setMessage(`Inference failed: ${detail}. Try WASM if WebGPU ran out of memory, or lower ROI budget.`);
    } finally {
      setBusy(false);
    }
  }

  async function enhance() {
    const source = showResult && resultCanvasRef.current ? resultCanvasRef.current : imageCanvas.current;
    if (!source || !fileName || busy) return;

    if (enhanceMode === "sharpen" || enhanceMode === "sharpen_grain") {
      if (enhanceMaskOnly && !maskBoundsRef.current) {
        setStatus("error");
        setMessage("Paint a mask in Restore before applying mask-only enhancement.");
        return;
      }
      const w = source.width;
      const h = source.height;
      const src = source.getContext("2d")!.getImageData(0, 0, w, h);
      let maskData: Uint8ClampedArray | undefined;
      if (enhanceMaskOnly && maskCanvas.current && maskCanvas.current.width === w && maskCanvas.current.height === h) {
        maskData = maskCanvas.current.getContext("2d")!.getImageData(0, 0, w, h).data;
      }
      const grain = enhanceMode === "sharpen_grain" ? grainAmount : 0;
      const outData = applySharpenAndGrain(src.data, w, h, detailAmount, grain, maskData);
      const outCanvas = document.createElement("canvas");
      outCanvas.width = w;
      outCanvas.height = h;
      outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(outData), w, h), 0, 0);
      lastResultMetaRef.current = { kind: "enhance", mode: enhanceMode, scale: 1 };
      await showComparison(
        source,
        outCanvas,
        `${enhanceMode === "sharpen" ? "Sharpen" : "Sharpen + Grain"} applied (CPU filter). Compare or commit result.`
      );
      return;
    }

    const activeDocId = docIdRef.current;
    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting AI upscaler…");

    const w = source.width;
    const h = source.height;
    const imgBuf = source.getContext("2d")!.getImageData(0, 0, w, h).data.buffer.slice(0);
    const ortPath = new URL("ort/", window.location.href).href;

    try {
      const res = await runWorkerTask(
        { type: "enhance", ortPath, engine, modelKey: enhanceMode, width: w, height: h, imageRgba: imgBuf },
        [imgBuf]
      );
      if (docIdRef.current !== activeDocId) return;
      const outCanvas = document.createElement("canvas");
      outCanvas.width = res.width;
      outCanvas.height = res.height;
      outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);
      lastResultMetaRef.current = {
        kind: "enhance",
        mode: enhanceMode,
        scale: enhanceMode === "span4x" ? 4 : 2
      };
      await showComparison(source, outCanvas, "AI upscale complete. Compare or export.");
    } catch (err) {
      if (docIdRef.current !== activeDocId) return;
      const detail = err instanceof Error ? err.message : String(err);
      setStatus("error");
      setProgress(null);
      setMessage(`Enhancement failed: ${detail}`);
    } finally {
      setBusy(false);
    }
  }

  function useResultAsInput() {
    const res = resultCanvasRef.current;
    if (!res || !originalCanvasRef.current) return;
    const checkpoint = cloneCanvas(res);
    const upstreamSignature = computeUpstreamSignature(editNodes, editNodes.length);
    const meta = lastResultMetaRef.current;
    let node: EditNode;
    if (meta?.kind === "outpaint") {
      node = {
        id: makeNodeId("outpaint"),
        kind: "outpaint",
        label: "AI Outpaint (Pinned)",
        enabled: true,
        pinned: true,
        left: expandLeft,
        right: expandRight,
        top: expandTop,
        bottom: expandBottom,
        anchorX,
        anchorY,
        bgMode: expandBg,
        solidColor: expandSolid,
        checkpoint,
        upstreamSignature
      };
    } else if (meta?.kind === "enhance") {
      const scale = meta.scale ?? 1;
      node = {
        id: makeNodeId("enhance"),
        kind: "enhance",
        label: scale > 1 ? `AI Upscale ${scale}× (Pinned)` : "Enhance (Pinned)",
        enabled: true,
        pinned: true,
        mode: meta.mode ?? enhanceMode,
        scale,
        checkpoint,
        upstreamSignature
      };
    } else {
      node = {
        id: makeNodeId("restore"),
        kind: "restore",
        label: "AI Restore (Pinned)",
        enabled: true,
        pinned: true,
        regions: meta?.regions ?? 1,
        checkpoint,
        upstreamSignature
      };
    }
    const nextNodes = appendEditNode(editNodes, node);
    if (commitNodeStack(nextNodes, `Add ${node.label}`, null)) {
      setMessage(`${node.label} pinned to Edit Stack.`);
    }
  }

  function updateSplit(clientX: number, el: HTMLDivElement) {
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(0, Math.min(100, pct)));
  }

  function zoomToActualPixels() {
    const canvas = imageCanvas.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0) return;
    const currentScale = rect.width / canvas.width;
    setZoom(z => Math.min(6, Math.max(0.25, Number((z / currentScale).toFixed(3)))));
    setPan({ x: 0, y: 0 });
  }

  const exportSource =
    showResult && resultCanvasRef.current
      ? resultCanvasRef.current
      : evaluatedCanvasRef.current ?? imageCanvas.current;

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <img src="./logo.svg" alt="Kroma Studio" className="brand-logo" />
          <div><strong>KROMA STUDIO</strong><span>LOCAL EDITOR · AI RESTORATION</span></div>
        </div>
        <nav className="nav-tabs">
          {(["restore", "edit", "expand", "enhance"] as WorkspaceTab[]).map(tab => (
            <button
              key={tab}
              className={`nav-tab ${workspace === tab ? "active" : ""}`}
              onClick={() => {
                setWorkspace(tab);
                if (tab !== "edit") {
                  setCropMode(false);
                  setCropRect(null);
                  paintOverlay(null);
                }
              }}
              disabled={busy}
            >
              {tab === "restore" ? "Restore" : tab === "edit" ? "Edit" : tab === "expand" ? "Outpaint" : "Enhance"}
            </button>
          ))}
        </nav>
        <div className="topbar-right">
          <button className="subtle small-btn" onClick={() => setShowShortcuts(s => !s)} title="Keyboard shortcuts (?)">?</button>
          <button className="primary small-btn" onClick={() => setShowExport(true)} disabled={!fileName || busy}>↓ Export</button>
        </div>
      </header>

      {showShortcuts && (
        <div className="shortcuts-bar">
          <span><b>Ctrl+Z / Ctrl+Y</b> Undo / Redo mask</span>
          <span><b>Scroll</b> Zoom toward cursor</span>
          <span><b>Space + Drag</b> Pan canvas</span>
          <span><b>?</b> Toggle shortcuts</span>
        </div>
      )}

      <section className="workspace">
        <div className="toolbar">
          <div className="file-control">
            <button className="primary" onClick={() => fileRef.current?.click()} disabled={busy}>＋ Open image</button>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/bmp" hidden onChange={e => openImage(e.target.files?.[0])} />
            <div className="file-meta"><strong>{fileName || "No image selected"}</strong><span>{imgInfo || "PNG · JPG · WEBP · BMP"}</span></div>
          </div>
          <div className="tool-actions">
            <button className="subtle small-btn" onClick={undoEdit} disabled={!canUndoEdit || busy}>↶ Undo edit</button>
            <button className="subtle small-btn" onClick={redoEdit} disabled={!canRedoEdit || busy}>↷ Redo edit</button>
            <label className="engine-select" title="Caps per-ROI inference dimensions">ROI budget
              <select value={procRes} onChange={e => setProcRes(e.target.value as ProcRes)} disabled={busy}>
                <option value="2048">Max 2048px</option>
                <option value="1024">Max 1024px</option>
                <option value="4096">Max 4096px</option>
              </select>
            </label>
            <label className="engine-select">Engine
              <select value={engine} onChange={e => setEngine(e.target.value as Engine)} disabled={busy}>
                <option value="webgpu" disabled={!webGpuSupported}>
                  {webGpuSupported ? "WebGPU (GPU)" : "WebGPU (Unavailable)"}
                </option>
                <option value="wasm">WASM (CPU)</option>
              </select>
            </label>
          </div>
        </div>

        {/* Main Studio Grid: Canvas (left) + Inspector Sidebar (right) */}
        <div className="studio-body">
          <div className="studio-main">
            <div className="canvas-frame">
              <div className="canvas-head">
                <span>
                  {showResult
                    ? "COMPARISON"
                    : `${workspace.toUpperCase()} · ${canPaint ? tool.toUpperCase() : canCrop ? "CROP" : "PREVIEW"}`}
                </span>
                <div className="head-right">
                  {showResult && (
                    <div className="zoom-pill">
                      <button className={compareLayout === "slider" ? "active-mini" : ""} onClick={() => setCompareLayout("slider")}>Slider</button>
                      <button className={compareLayout === "side" ? "active-mini" : ""} onClick={() => setCompareLayout("side")}>Side-by-side</button>
                    </div>
                  )}
                  <div className="zoom-pill">
                    <button onClick={() => setZoom(z => Math.max(0.25, Number((z / 1.2).toFixed(2))))} disabled={!fileName}>−</button>
                    <span>{Math.round(zoom * 100)}%</span>
                    <button onClick={() => setZoom(z => Math.min(6, Number((z * 1.2).toFixed(2))))} disabled={!fileName}>+</button>
                    <button onClick={zoomToActualPixels} disabled={!fileName || showResult}>1:1</button>
                    <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} disabled={!fileName}>Fit</button>
                  </div>
                  <span>{dimensions}</span>
                </div>
              </div>

              <div
                ref={stageRef}
                className="canvas-stage"
                onDragOver={e => e.preventDefault()}
                onDrop={e => { e.preventDefault(); openImage(e.dataTransfer.files?.[0]); }}
              >
                <div
                  className="canvas-viewport"
                  style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
                >
                  <canvas ref={maskCanvas} hidden />
                  <canvas
                    ref={imageCanvas}
                    className="base-canvas"
                    style={{ display: fileName && !showResult ? "block" : "none" }}
                  />
                  <canvas
                    ref={overlayCanvas}
                    className={`overlay-canvas ${spaceDown || (!canPaint && !canCrop) ? "panning" : ""}`}
                    style={{ display: fileName && !showResult ? "block" : "none", opacity: showMask || Boolean(cropRect) ? 1 : 0 }}
                    onPointerDown={startPointer}
                    onPointerMove={movePointer}
                    onPointerUp={endPointer}
                    onPointerCancel={endPointer}
                    onLostPointerCapture={endPointer}
                  />
                  {textActive && fileName && !showResult && (
                    <div
                      className="oncanvas-text-wrap"
                      style={{ left: `${textX}%`, top: `${textY}%` }}
                      onPointerDown={e => {
                        if ((e.target as HTMLElement).tagName === "TEXTAREA") return;
                        e.stopPropagation();
                        textDragRef.current = { startX: e.clientX, startY: e.clientY, origX: textX, origY: textY };
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={e => {
                        if (!textDragRef.current || !imageCanvas.current) return;
                        const rect = imageCanvas.current.getBoundingClientRect();
                        if (rect.width <= 0 || rect.height <= 0) return;
                        const dxPct = ((e.clientX - textDragRef.current.startX) / rect.width) * 100;
                        const dyPct = ((e.clientY - textDragRef.current.startY) / rect.height) * 100;
                        setTextX(Math.max(2, Math.min(98, textDragRef.current.origX + dxPct)));
                        setTextY(Math.max(2, Math.min(98, textDragRef.current.origY + dyPct)));
                      }}
                      onPointerUp={() => { textDragRef.current = null; }}
                    >
                      <div className="text-drag-bar">⠿ Drag to move</div>
                      <textarea
                        className="oncanvas-textarea"
                        rows={1}
                        value={textInput}
                        onChange={e => setTextInput(e.target.value)}
                        style={{
                          fontFamily: `"${textFont}", sans-serif`,
                          fontSize: `${Math.max(12, Math.round((textSize * (imageCanvas.current?.getBoundingClientRect().width || 400)) / (imageCanvas.current?.width || 400)))}px`,
                          color: textColor,
                          textShadow: textStroke !== "none" ? `0 0 3px ${textStroke}, 0 0 6px ${textStroke}` : "none"
                        }}
                      />
                    </div>
                  )}
                  {showResult && beforeUrl && afterUrl && compareLayout === "slider" && (
                    <div
                      className="compare-box"
                      onPointerDown={e => { slidingRef.current = true; e.currentTarget.setPointerCapture(e.pointerId); updateSplit(e.clientX, e.currentTarget); }}
                      onPointerMove={e => { if (slidingRef.current) updateSplit(e.clientX, e.currentTarget); }}
                      onPointerUp={() => { slidingRef.current = false; }}
                      onPointerCancel={() => { slidingRef.current = false; }}
                    >
                      <img className="result-image" src={beforeUrl} alt="Original" draggable={false} />
                      <img
                        className="result-image compare-after"
                        src={afterUrl}
                        alt="Processed"
                        draggable={false}
                        style={{ clipPath: `inset(0 0 0 ${split}%)` }}
                      />
                      <div className="compare-divider" style={{ left: `${split}%` }}>
                        <div className="compare-handle">⇄</div>
                      </div>
                      <span className="compare-tag left">BEFORE</span>
                      <span className="compare-tag right">AFTER</span>
                    </div>
                  )}
                  {showResult && beforeUrl && afterUrl && compareLayout === "side" && (
                    <div className="side-by-side">
                      <div><img className="result-image" src={beforeUrl} alt="Before" draggable={false} /><span>BEFORE</span></div>
                      <div><img className="result-image" src={afterUrl} alt="After" draggable={false} /><span>AFTER</span></div>
                    </div>
                  )}
                </div>
                {!fileName && <div className="empty-state"><div className="upload-icon">↥</div><strong>Drop an image here</strong><span>or click Open image above</span></div>}
              </div>

              <div className="canvas-foot">
                <span>Scroll to zoom toward cursor · Space + drag to pan</span>
                <span>{showResult ? "Drag divider to compare" : "Working dimensions preserved"}</span>
              </div>
            </div>
          </div>

          {/* Right Inspector Sidebar */}
          <aside className="inspector">
            {workspace === "restore" && (
              <>
                <div className="insp-section">
                  <div className="insp-title">Selection Tool</div>
                  <div className="tool-pills tool-pills-2">
                    {(["brush", "eraser", "box", "lasso"] as Tool[]).map(t => (
                      <button
                        key={t}
                        className={`tool-btn ${tool === t ? "active" : ""}`}
                        onClick={() => setTool(t)}
                        disabled={!fileName || busy || showResult}
                      >
                        {t === "brush" ? "Brush" : t === "eraser" ? "Eraser" : t === "box" ? "Box" : "Lasso"}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="insp-section">
                  <label className="slider-field">
                    <span>Brush size <b>{brush}px</b></span>
                    <input type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} />
                  </label>
                  <button className="link-btn" onClick={() => setShowAdvancedBrush(v => !v)}>
                    {showAdvancedBrush ? "▾ Hide brush & edge options" : "▸ Brush & edge options"}
                  </button>
                  {showAdvancedBrush && (
                    <div className="insp-sub">
                      <label className="slider-field"><span>Hardness <b>{hardness}%</b></span><input type="range" min="10" max="100" value={hardness} onChange={e => setHardness(Number(e.target.value))} /></label>
                      <label className="slider-field"><span>Opacity <b>{opacity}%</b></span><input type="range" min="10" max="100" value={opacity} onChange={e => setOpacity(Number(e.target.value))} /></label>
                      <label className="slider-field"><span>Edge feather <b>{featherPx}px</b></span><input type="range" min="0" max="16" value={featherPx} onChange={e => setFeatherPx(Number(e.target.value))} disabled={busy} /></label>
                    </div>
                  )}
                </div>

                <div className="insp-section">
                  <div className="insp-title">Mask History & Actions</div>
                  <div className="row-inputs">
                    <button className="subtle small-btn" onClick={undo} disabled={!canUndo || busy || showResult} title="Ctrl+Z">Undo</button>
                    <button className="subtle small-btn" onClick={redo} disabled={!canRedo || busy || showResult} title="Ctrl+Y">Redo</button>
                    <button className="subtle small-btn" onClick={clearMask} disabled={!fileName || busy || showResult}>Clear</button>
                    <button className="subtle small-btn" onClick={() => setShowMask(v => !v)} disabled={!fileName || showResult}>{showMask ? "Hide" : "Show"}</button>
                  </div>
                  <button className="link-btn" onClick={() => setShowMaskMore(v => !v)}>
                    {showMaskMore ? "▾ Hide extra mask tools" : "▸ Invert, Select All, Save/Load mask"}
                  </button>
                  {showMaskMore && (
                    <div className="row-inputs">
                      <button className="subtle small-btn" onClick={invertMask} disabled={!fileName || busy || showResult}>Invert</button>
                      <button className="subtle small-btn" onClick={selectAllMask} disabled={!fileName || busy || showResult}>Select all</button>
                      <button className="subtle small-btn" onClick={saveMaskPng} disabled={!fileName || busy}>Save PNG</button>
                      <button className="subtle small-btn" onClick={() => maskFileRef.current?.click()} disabled={!fileName || busy || showResult}>Load PNG</button>
                      <input ref={maskFileRef} type="file" accept="image/png,image/webp" hidden onChange={e => loadMaskPng(e.target.files?.[0])} />
                    </div>
                  )}
                </div>

                <div className="insp-actions">
                  {showResult && (
                    <div className="row-inputs">
                      <button className="subtle small-btn" onClick={() => setShowResult(false)} disabled={busy}>Back to editor</button>
                      <button className="subtle small-btn" onClick={useResultAsInput} disabled={busy}>Commit result</button>
                    </div>
                  )}
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <button className="primary full-btn" onClick={restore} disabled={!fileName}>✦ Restore selection</button>
                  )}
                </div>
              </>
            )}

            {workspace === "edit" && (
              <>
                <EditStackPanel
                  nodes={editNodes}
                  selectedNodeId={selectedNodeId}
                  staleNodeIds={staleNodeIds}
                  disabled={!fileName || busy}
                  onSelect={handleSelectNode}
                  onToggle={handleToggleNode}
                  onReorder={handleReorderNode}
                  onDelete={handleDeleteNode}
                  onAddTool={handleAddToolFromMenu}
                  onKeepCachedAi={handleKeepCachedAi}
                  onRerunAi={handleRerunAi}
                />

                <div className="insp-section">
                  <div className="insp-title">Crop</div>
                  <div className="crop-bar">
                    <button
                      type="button"
                      className={`tool-btn ${cropMode ? "active" : ""}`}
                      onClick={() => {
                        if (cropMode) {
                          cancelCrop();
                        } else {
                          setCropMode(true);
                          setCropRect(null);
                          paintOverlay(null);
                          setMessage("Drag on the canvas to select a crop region.");
                        }
                      }}
                      disabled={!fileName || busy || showResult}
                    >
                      Crop image
                    </button>
                    <span className={cropRect ? "crop-dims" : "hint-text"}>
                      {cropRect ? `${cropRect.w} × ${cropRect.h} px` : "Drag on canvas to crop"}
                    </span>
                  </div>
                  {(cropRect || cropMode) && (
                    <div className="row-inputs">
                      {cropRect && (
                        <button
                          type="button"
                          className="primary small-btn"
                          onClick={applyCrop}
                          disabled={busy || cropRect.w < 16 || cropRect.h < 16}
                        >
                          Apply crop
                        </button>
                      )}
                      <button type="button" className="subtle small-btn" onClick={cancelCrop} disabled={busy}>
                        Cancel
                      </button>
                    </div>
                  )}
                  {hasCrop && !showResult && (
                    <button type="button" className="subtle small-btn" onClick={resetCrop} disabled={busy}>
                      Reset crop
                    </button>
                  )}
                </div>

                <div className={`insp-section ${selectedNode?.kind === "text" ? "insp-section-selected" : ""}`}>
                  <div
                    className="card-head collapsible-head"
                    onClick={() => setOpenEditSections(s => ({ ...s, text: !s.text }))}
                  >
                    <div className="insp-title">Text on Image</div>
                    <div className="row-inputs" onClick={e => e.stopPropagation()}>
                      {selectedNode?.kind === "text" && <span className="selected-badge">Selected</span>}
                      {!textActive ? (
                        <button
                          className="primary small-btn"
                          onClick={() => {
                            setOpenEditSections(s => ({ ...s, text: true }));
                            setTextActive(true);
                          }}
                          disabled={!fileName || busy || showResult}
                        >
                          + Type on image
                        </button>
                      ) : (
                        <button
                          className="subtle small-btn"
                          onClick={() => {
                            setTextActive(false);
                            if (selectedNode?.kind === "text") handleSelectNode(null);
                          }}
                        >
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  {openEditSections.text && (
                    <>
                      <div className="row-inputs">
                        <select value={textFont} onChange={e => setTextFont(e.target.value)} style={{ fontFamily: textFont }}>
                          {availableFonts.map(f => <option key={f} value={f} style={{ fontFamily: f }}>{f}</option>)}
                        </select>
                        <button className="subtle small-btn" onClick={loadSystemFonts} title="Load all fonts installed on your computer">System fonts</button>
                      </div>
                      <div className="row-inputs">
                        <label className="engine-select">Size<input type="number" min={12} max={240} value={textSize} onChange={e => setTextSize(Number(e.target.value))} style={{ width: 58 }} /></label>
                        <label className="color-chip">
                          <span>Fill</span>
                          <input type="color" value={textColor} onChange={e => setTextColor(e.target.value)} title="Fill color" />
                          <code>{textColor.toUpperCase()}</code>
                        </label>
                        <label className="color-chip">
                          <span>Outline</span>
                          <input type="color" value={textStroke} onChange={e => setTextStroke(e.target.value)} title="Outline color" />
                          <code>{textStroke.toUpperCase()}</code>
                        </label>
                      </div>
                      {textActive && (
                        <button
                          className="primary full-btn update-step-btn"
                          onClick={applyText}
                          disabled={!fileName || busy || !textInput.trim()}
                        >
                          {selectedNode?.kind === "text" ? "Update step" : "✓ Apply text step"}
                        </button>
                      )}
                    </>
                  )}
                </div>

                <div className={`insp-section ${selectedNode?.kind === "adjustments" ? "insp-section-selected" : ""}`}>
                  <div
                    className="card-head collapsible-head"
                    onClick={() => setOpenEditSections(s => ({ ...s, adjustments: !s.adjustments }))}
                  >
                    <div className="insp-title">Color & Tone</div>
                    <div className="row-inputs" onClick={e => e.stopPropagation()}>
                      {selectedNode?.kind === "adjustments" && <span className="selected-badge">Selected</span>}
                      <button className="subtle small-btn" onClick={() => setAdj(DEFAULT_ADJUSTMENTS)}>Reset</button>
                      <button className="primary small-btn" onClick={applyAdjustments} disabled={!fileName || busy}>
                        {selectedNode?.kind === "adjustments" ? "Update step" : "Apply"}
                      </button>
                    </div>
                  </div>
                  {openEditSections.adjustments && (
                    <>
                      <div className="row-inputs">
                        <label className="check-pill"><input type="checkbox" checked={adj.grayscale} onChange={e => setAdj(a => ({ ...a, grayscale: e.target.checked }))} />Grayscale</label>
                        <label className={`check-pill ${!hasMask && !(selectedNode?.kind === "adjustments" && selectedNode.maskSnapshot) ? "disabled" : ""}`}>
                          <input
                            type="checkbox"
                            checked={adjMaskOnly}
                            disabled={!hasMask && !(selectedNode?.kind === "adjustments" && selectedNode.maskSnapshot)}
                            onChange={e => setAdjMaskOnly(e.target.checked)}
                          />
                          Mask only
                        </label>
                        {hasMask && (
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={() => setShowMask(v => !v)}
                            disabled={!fileName || showResult}
                          >
                            {showMask ? "Hide mask" : "Show mask"}
                          </button>
                        )}
                      </div>
                      {!hasMask && (
                        <div className="mask-hint-row">
                          <span className="hint-text">No mask</span>
                          <button type="button" className="link-btn" onClick={goToPaintMask} disabled={busy}>
                            Paint in Restore →
                          </button>
                        </div>
                      )}
                      <div className="adj-sliders">
                        <label>Brightness <b>{adj.brightness}</b><input type="range" min={-100} max={100} value={adj.brightness} onChange={e => setAdj(a => ({ ...a, brightness: Number(e.target.value) }))} /></label>
                        <label>Contrast <b>{adj.contrast}</b><input type="range" min={-100} max={100} value={adj.contrast} onChange={e => setAdj(a => ({ ...a, contrast: Number(e.target.value) }))} /></label>
                        <label>Saturation <b>{adj.saturation}</b><input type="range" min={-100} max={100} value={adj.saturation} onChange={e => setAdj(a => ({ ...a, saturation: Number(e.target.value) }))} /></label>
                        <label>Exposure <b>{adj.exposure}</b><input type="range" min={-100} max={100} value={adj.exposure} onChange={e => setAdj(a => ({ ...a, exposure: Number(e.target.value) }))} /></label>
                        <label>Temp <b>{adj.temperature}</b><input type="range" min={-100} max={100} value={adj.temperature} onChange={e => setAdj(a => ({ ...a, temperature: Number(e.target.value) }))} /></label>
                        <label>Tint <b>{adj.tint}</b><input type="range" min={-100} max={100} value={adj.tint} onChange={e => setAdj(a => ({ ...a, tint: Number(e.target.value) }))} /></label>
                        <label>Vignette <b>{adj.vignette}%</b><input type="range" min={0} max={100} value={adj.vignette} onChange={e => setAdj(a => ({ ...a, vignette: Number(e.target.value) }))} /></label>
                        <label>Blur <b>{adj.blur}px</b><input type="range" min={0} max={20} value={adj.blur} onChange={e => setAdj(a => ({ ...a, blur: Number(e.target.value) }))} /></label>
                        <label>Pixelate <b>{adj.pixelate}px</b><input type="range" min={1} max={40} value={adj.pixelate} onChange={e => setAdj(a => ({ ...a, pixelate: Number(e.target.value) }))} /></label>
                      </div>
                    </>
                  )}
                </div>

                <div className={`insp-section ${selectedNode?.kind === "frame" ? "insp-section-selected" : ""}`}>
                  <div
                    className="card-head collapsible-head"
                    onClick={() => setOpenEditSections(s => ({ ...s, frame: !s.frame }))}
                  >
                    <div className="insp-title">Frame</div>
                    <div className="row-inputs" onClick={e => e.stopPropagation()}>
                      {selectedNode?.kind === "frame" && <span className="selected-badge">Selected</span>}
                      <button className="primary small-btn" onClick={applyFrame} disabled={!fileName || busy}>
                        {selectedNode?.kind === "frame" ? "Update step" : "Apply"}
                      </button>
                    </div>
                  </div>
                  {openEditSections.frame && (
                    <div className="row-inputs">
                      <label className="engine-select">Pad<input type="number" min={0} max={300} value={framePad} onChange={e => setFramePad(Number(e.target.value))} style={{ width: 52 }} /></label>
                      <label className="engine-select">Rad<input type="number" min={0} max={200} value={frameRadius} onChange={e => setFrameRadius(Number(e.target.value))} style={{ width: 52 }} /></label>
                      <input type="color" value={frameColor} onChange={e => setFrameColor(e.target.value)} title="Frame color" />
                    </div>
                  )}
                </div>

                <div className={`insp-section ${selectedNode?.kind === "resize" ? "insp-section-selected" : ""}`}>
                  <div
                    className="card-head collapsible-head"
                    onClick={() => setOpenEditSections(s => ({ ...s, resize: !s.resize }))}
                  >
                    <div className="insp-title">Resize</div>
                    <div className="row-inputs" onClick={e => e.stopPropagation()}>
                      {selectedNode?.kind === "resize" && <span className="selected-badge">Selected</span>}
                      <button className="primary small-btn" onClick={applyResize} disabled={!fileName || busy}>
                        {selectedNode?.kind === "resize" ? "Update step" : "Apply"}
                      </button>
                    </div>
                  </div>
                  {openEditSections.resize && (
                    <>
                      <div className="row-inputs">
                        <input type="number" min={1} max={8192} value={resizeW} disabled={!fileName} onChange={e => {
                          const w = Number(e.target.value) || 1;
                          setResizeW(w);
                          if (resizeLock && imageCanvas.current) setResizeH(Math.max(1, Math.round((w * imageCanvas.current.height) / imageCanvas.current.width)));
                        }} />
                        <span>×</span>
                        <input type="number" min={1} max={8192} value={resizeH} disabled={!fileName} onChange={e => {
                          const h = Number(e.target.value) || 1;
                          setResizeH(h);
                          if (resizeLock && imageCanvas.current) setResizeW(Math.max(1, Math.round((h * imageCanvas.current.width) / imageCanvas.current.height)));
                        }} />
                      </div>
                      <div className="row-inputs">
                        <label className="check-pill"><input type="checkbox" checked={resizeLock} onChange={e => setResizeLock(e.target.checked)} />Lock</label>
                        <select value={resizeMode} onChange={e => setResizeMode(e.target.value as ResizeMode)}>
                          <option value="fit">Fit</option><option value="fill">Fill</option><option value="stretch">Stretch</option>
                        </select>
                      </div>
                    </>
                  )}
                </div>

                <div className={`insp-section ${selectedNode?.kind === "rotate" || selectedNode?.kind === "flip" ? "insp-section-selected" : ""}`}>
                  <div
                    className="card-head collapsible-head"
                    onClick={() => setOpenEditSections(s => ({ ...s, rotate: !s.rotate }))}
                  >
                    <div className="insp-title">Rotate & Flip</div>
                    {(selectedNode?.kind === "rotate" || selectedNode?.kind === "flip") && (
                      <span className="selected-badge">Selected</span>
                    )}
                  </div>
                  {openEditSections.rotate && (
                    <>
                      <div className="row-inputs">
                        <button className="subtle small-btn" onClick={() => applyRotate(90)} disabled={!fileName || busy}>↻ 90°</button>
                        <button className="subtle small-btn" onClick={() => applyRotate(180)} disabled={!fileName || busy}>180°</button>
                        <button className="subtle small-btn" onClick={() => applyRotate(270)} disabled={!fileName || busy}>↺ 270°</button>
                        <button className="subtle small-btn" onClick={() => applyFlip(true, false)} disabled={!fileName || busy}>Flip H</button>
                        <button className="subtle small-btn" onClick={() => applyFlip(false, true)} disabled={!fileName || busy}>Flip V</button>
                      </div>
                      <div className="row-inputs">
                        <input type="number" min={-45} max={45} value={straightenDeg} onChange={e => setStraightenDeg(Number(e.target.value))} style={{ width: 64 }} />
                        <button className="subtle small-btn" onClick={() => applyRotate(straightenDeg)} disabled={!fileName || busy || straightenDeg === 0}>
                          {selectedNode?.kind === "rotate" ? "Update °" : "Straighten°"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </>
            )}

            {workspace === "expand" && (
              <>
                <div className="insp-section">
                  <div className="insp-title">Aspect Ratio & Quick Presets</div>
                  <div className="tool-pills">
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(16 / 9, "16:9")} disabled={!fileName || busy}>16:9</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(9 / 16, "9:16")} disabled={!fileName || busy}>9:16</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(4 / 5, "4:5")} disabled={!fileName || busy}>4:5</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(1, "1:1")} disabled={!fileName || busy}>1:1</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(3 / 2, "3:2")} disabled={!fileName || busy}>3:2</button>
                    <button className="tool-btn" onClick={() => applyOutpaintRatio(4 / 3, "4:3")} disabled={!fileName || busy}>4:3</button>
                    <button className="tool-btn" onClick={() => applyUniformExpand(64)} disabled={!fileName || busy}>+64px</button>
                    <button className="tool-btn" onClick={() => applyUniformExpand(128)} disabled={!fileName || busy}>+128px</button>
                    <button className="tool-btn" onClick={() => applyUniformExpand(0)} disabled={!fileName || busy}>Reset</button>
                  </div>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Custom Borders (px)</div>
                  <div className="adj-sliders">
                    <label>Left<input type="number" min={0} max={2048} value={expandLeft} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandLeft(v); previewOutpaint(v, expandRight, expandTop, expandBottom, anchorX, anchorY); }} /></label>
                    <label>Right<input type="number" min={0} max={2048} value={expandRight} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandRight(v); previewOutpaint(expandLeft, v, expandTop, expandBottom, anchorX, anchorY); }} /></label>
                    <label>Top<input type="number" min={0} max={2048} value={expandTop} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandTop(v); previewOutpaint(expandLeft, expandRight, v, expandBottom, anchorX, anchorY); }} /></label>
                    <label>Bottom<input type="number" min={0} max={2048} value={expandBottom} disabled={!fileName || busy} onChange={e => { const v = Math.max(0, Number(e.target.value) || 0); setExpandBottom(v); previewOutpaint(expandLeft, expandRight, expandTop, v, anchorX, anchorY); }} /></label>
                  </div>
                </div>

                <div className="insp-section">
                  <div className="insp-title">Anchor & Context Fill</div>
                  <div className="row-inputs">
                    <div className="anchor-grid">
                      {[0, 1, 2].map(ay => [0, 1, 2].map(ax => (
                        <button
                          key={`${ax}-${ay}`}
                          className={`anchor-cell ${anchorX === ax && anchorY === ay ? "active" : ""}`}
                          onClick={() => {
                            const nx = ax as 0 | 1 | 2;
                            const ny = ay as 0 | 1 | 2;
                            setAnchorX(nx);
                            setAnchorY(ny);
                            const addW = expandLeft + expandRight;
                            const addH = expandTop + expandBottom;
                            const l = nx === 0 ? 0 : nx === 2 ? addW : Math.floor(addW / 2);
                            const r = addW - l;
                            const t = ny === 0 ? 0 : ny === 2 ? addH : Math.floor(addH / 2);
                            const b = addH - t;
                            setExpandLeft(l); setExpandRight(r); setExpandTop(t); setExpandBottom(b);
                            previewOutpaint(l, r, t, b, nx, ny);
                          }}
                          title={`Anchor (${ax},${ay})`}
                        />
                      )))}
                    </div>
                    <select value={expandBg} onChange={e => setExpandBg(e.target.value as ExpandBgMode)}>
                      <option value="edge">Edge Extend</option>
                      <option value="solid">Solid Color</option>
                    </select>
                    {expandBg === "solid" && <input type="color" value={expandSolid} onChange={e => setExpandSolid(e.target.value)} />}
                  </div>
                  <small className="hint-text">Preview stays clean transparent; context fill is applied during MI-GAN generation.</small>
                </div>

                <div className="insp-actions">
                  {showResult && (
                    <div className="row-inputs">
                      <button className="subtle small-btn" onClick={() => setShowResult(false)} disabled={busy}>Back to editor</button>
                      <button className="subtle small-btn" onClick={useResultAsInput} disabled={busy}>Commit result</button>
                    </div>
                  )}
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <button className="primary full-btn" onClick={restore} disabled={!fileName || (expandLeft + expandRight + expandTop + expandBottom === 0)}>✦ Generate Outpaint</button>
                  )}
                </div>
              </>
            )}

            {workspace === "enhance" && (
              <>
                <div className="insp-section">
                  <div className="insp-title">Enhancement Mode</div>
                  <select className="full-select" value={enhanceMode} onChange={e => setEnhanceMode(e.target.value as EnhanceMode)} disabled={busy}>
                    <option value="sharpen">Sharpen (CPU, No Grain)</option>
                    <option value="sharpen_grain">Sharpen + Grain (CPU, Non-AI)</option>
                    <option value="span2x">2× AI Upscale (SPAN)</option>
                    <option value="span4x">4× AI Upscale (ClearReality)</option>
                  </select>
                  {(enhanceMode === "sharpen" || enhanceMode === "sharpen_grain") && (
                    <div className="insp-sub">
                      <label className="slider-field"><span>Strength <b>{detailAmount}%</b></span><input type="range" min={0} max={100} value={detailAmount} onChange={e => setDetailAmount(Number(e.target.value))} /></label>
                      {enhanceMode === "sharpen_grain" && (
                        <label className="slider-field"><span>Grain <b>{grainAmount}%</b></span><input type="range" min={0} max={100} value={grainAmount} onChange={e => setGrainAmount(Number(e.target.value))} /></label>
                      )}
                      <div className="row-inputs">
                        <label className={`check-pill ${!hasMask ? "disabled" : ""}`}>
                          <input type="checkbox" checked={enhanceMaskOnly} disabled={!hasMask} onChange={e => setEnhanceMaskOnly(e.target.checked)} />
                          Apply to mask only
                        </label>
                        {hasMask && (
                          <button
                            type="button"
                            className="subtle small-btn"
                            onClick={() => setShowMask(v => !v)}
                            disabled={!fileName || showResult}
                          >
                            {showMask ? "Hide mask" : "Show mask"}
                          </button>
                        )}
                      </div>
                      {!hasMask && (
                        <div className="mask-hint-row">
                          <span className="hint-text">No mask</span>
                          <button type="button" className="link-btn" onClick={goToPaintMask} disabled={busy}>
                            Paint in Restore →
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                <div className="insp-actions">
                  {showResult && (
                    <div className="row-inputs">
                      <button className="subtle small-btn" onClick={() => setShowResult(false)} disabled={busy}>Back to editor</button>
                      <button className="subtle small-btn" onClick={useResultAsInput} disabled={busy}>Commit result</button>
                    </div>
                  )}
                  {busy ? (
                    <button className="subtle full-btn" onClick={cancelInference}>✕ Cancel</button>
                  ) : (
                    <button className="primary full-btn" onClick={enhance} disabled={!fileName}>✨ Run Enhance</button>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>

        <div className={`status-line ${status === "error" ? "error" : ""}`}>
          <div className="status-text"><span className="status-dot" />{message}</div>
          {progress !== null && (
            <div className="progress-track"><div className="progress-fill" style={{ width: `${progress}%` }} /></div>
          )}
        </div>
      </section>

      <footer>MI-GAN Studio · Local browser processing. Models download once and cache on disk. Canvas export strips EXIF/ICC metadata.</footer>

      {showExport && exportSource && (
        <ExportModal
          sourceCanvas={exportSource}
          defaultName={fileName}
          onClose={() => setShowExport(false)}
        />
      )}
    </main>
  );
}

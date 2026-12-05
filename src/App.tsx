import { useCallback, useEffect, useRef, useState } from "react";
import type { EditOperation, ImageDocument, MaskCommand, Point } from "./types/document";
import { applySharpenAndGrain, compositeMaskedRegion } from "./utils/compositing";
import { extractRoiClusters, type Rect } from "./utils/maskRoi";

type Engine = "webgpu" | "wasm";
type EnhanceMode = "sharpen" | "span2x" | "span4x";
type Status = "idle" | "loading" | "ready" | "running" | "error";
type Tool = "brush" | "eraser" | "box" | "lasso" | "crop";
type ProcRes = "2048" | "1024" | "4096";
type ExportFormat = "image/png" | "image/jpeg" | "image/webp";
type ExportScale = "1" | "0.5" | "0.25";

const MAX_COMMANDS = 100;
const MAX_SOURCE_PIXELS = 64_000_000;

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
  const docStatesRef = useRef<{ canvas: HTMLCanvasElement; crop?: Rect; op?: EditOperation }[]>([]);
  const docStateIdxRef = useRef<number>(-1);
  const checkpointMaskRef = useRef<HTMLCanvasElement | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskBoundsRef = useRef<Rect | null>(null);

  const commandsRef = useRef<MaskCommand[]>([]);
  const commandIdxRef = useRef<number>(0);
  const activeStrokeRef = useRef<Point[]>([]);

  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [canUndoEdit, setCanUndoEdit] = useState(false);
  const [canRedoEdit, setCanRedoEdit] = useState(false);
  const [hasCrop, setHasCrop] = useState(false);

  const [fileName, setFileName] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [tool, setTool] = useState<Tool>("brush");
  const [brush, setBrush] = useState(32);
  const [hardness, setHardness] = useState(90);
  const [opacity, setOpacity] = useState(100);
  const [featherPx, setFeatherPx] = useState(4);
  const [showMask, setShowMask] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);

  const [procRes, setProcRes] = useState<ProcRes>("2048");
  const [enhanceMode, setEnhanceMode] = useState<EnhanceMode>("sharpen");
  const [enhanceMaskOnly, setEnhanceMaskOnly] = useState(false);
  const [detailAmount, setDetailAmount] = useState(45);
  const [grainAmount, setGrainAmount] = useState(14);
  const [exportFormat, setExportFormat] = useState<ExportFormat>("image/png");
  const [exportQuality, setExportQuality] = useState(92);
  const [exportScale, setExportScale] = useState<ExportScale>("1");
  const [estExportSize, setEstExportSize] = useState<string>("");

  const [engine, setEngine] = useState<Engine>(() => ("gpu" in navigator ? "webgpu" : "wasm"));
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("Open an image to begin.");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);

  const [showResult, setShowResult] = useState(false);
  const [beforeUrl, setBeforeUrl] = useState("");
  const [afterUrl, setAfterUrl] = useState("");
  const [split, setSplit] = useState(50);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<Point>({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [cropRect, setCropRect] = useState<Rect | null>(null);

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
    setCanUndoEdit(docStateIdxRef.current > 0);
    setCanRedoEdit(docStateIdxRef.current >= 0 && docStateIdxRef.current < docStatesRef.current.length - 1);
  }, []);

  const revokePreviewUrls = useCallback(() => {
    if (previewUrlsRef.current.before) URL.revokeObjectURL(previewUrlsRef.current.before);
    if (previewUrlsRef.current.after) URL.revokeObjectURL(previewUrlsRef.current.after);
    previewUrlsRef.current = { before: "", after: "" };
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
    maskBoundsRef.current =
      maxX >= minX && maxY >= minY ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 } : null;
  }, []);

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
    (source: HTMLCanvasElement, crop?: Rect) => {
      const base = imageCanvas.current;
      const mask = maskCanvas.current;
      const overlay = overlayCanvas.current;
      if (!base || !mask || !overlay) return;

      base.width = mask.width = overlay.width = source.width;
      base.height = mask.height = overlay.height = source.height;
      base.getContext("2d")!.drawImage(source, 0, 0);

      const mctx = mask.getContext("2d")!;
      mctx.fillStyle = "white";
      mctx.fillRect(0, 0, source.width, source.height);

      checkpointMaskRef.current = null;
      maskBoundsRef.current = null;
      commandsRef.current = [];
      commandIdxRef.current = 0;
      paintOverlay(null);
      setShowResult(false);
      setCropRect(null);
      setZoom(1);
      setPan({ x: 0, y: 0 });
      setHasCrop(Boolean(crop));
      setDimensions(`${source.width.toLocaleString()} × ${source.height.toLocaleString()}`);
      if (docRef.current) {
        docRef.current.working = { width: source.width, height: source.height, crop };
      }
      syncHistoryFlags();
    },
    [paintOverlay, syncHistoryFlags]
  );

  const pushDocumentState = useCallback(
    (source: HTMLCanvasElement, op?: EditOperation, crop?: Rect) => {
      const snap = document.createElement("canvas");
      snap.width = source.width;
      snap.height = source.height;
      snap.getContext("2d")!.drawImage(source, 0, 0);

      const next = docStatesRef.current.slice(0, docStateIdxRef.current + 1);
      next.push({ canvas: snap, crop, op });
      if (next.length > 15) next.shift();
      docStatesRef.current = next;
      docStateIdxRef.current = next.length - 1;
      if (docRef.current && op) {
        docRef.current.operations = next.map(s => s.op).filter((x): x is EditOperation => Boolean(x));
      }
      loadWorkingCanvas(snap, crop);
    },
    [loadWorkingCanvas]
  );

  const undoEdit = useCallback(() => {
    if (busy || docStateIdxRef.current <= 0) return;
    docStateIdxRef.current -= 1;
    const state = docStatesRef.current[docStateIdxRef.current];
    loadWorkingCanvas(state.canvas, state.crop);
    setMessage(`Reverted to ${state.op?.label ?? "original image"}.`);
  }, [busy, loadWorkingCanvas]);

  const redoEdit = useCallback(() => {
    if (busy || docStateIdxRef.current >= docStatesRef.current.length - 1) return;
    docStateIdxRef.current += 1;
    const state = docStatesRef.current[docStateIdxRef.current];
    loadWorkingCanvas(state.canvas, state.crop);
    setMessage(`Reapplied ${state.op?.label ?? "edit"}.`);
  }, [busy, loadWorkingCanvas]);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      revokePreviewUrls();
    };
  }, [revokePreviewUrls]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault();
        setSpaceDown(true);
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo(); else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (e.key === "?" && document.activeElement?.tagName !== "INPUT") {
        setShowShortcuts(s => !s);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        setSpaceDown(false);
        panningRef.current = false;
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [undo, redo]);

  // Zoom toward cursor position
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

  // Estimate export file size whenever result or export settings change
  useEffect(() => {
    const canvas = resultCanvasRef.current;
    if (!canvas) {
      setEstExportSize("");
      return;
    }
    const s = Number(exportScale);
    const outW = Math.max(1, Math.round(canvas.width * s));
    const outH = Math.max(1, Math.round(canvas.height * s));
    const tmp = document.createElement("canvas");
    tmp.width = outW;
    tmp.height = outH;
    tmp.getContext("2d")!.drawImage(canvas, 0, 0, outW, outH);
    const q = exportFormat === "image/png" ? undefined : exportQuality / 100;
    tmp.toBlob(blob => {
      if (!blob) return;
      const kb = blob.size / 1024;
      setEstExportSize(kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.round(kb)} KB`);
    }, exportFormat, q);
  }, [showResult, afterUrl, exportFormat, exportQuality, exportScale]);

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

      docStatesRef.current = [];
      docStateIdxRef.current = -1;
      pushDocumentState(docCanvas);
      setFileName(file.name);
      setMessage("Paint over the area you want to repair. Scroll to zoom, Space + drag to pan.");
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

  function startPointer(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!maskCanvas.current || busy) return;
    if (spaceDown || e.button === 1) {
      panningRef.current = true;
      panStartRef.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    drawingRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    const p = pointerPosition(e);

    if (tool === "brush" || tool === "eraser") {
      lastPtRef.current = p;
      activeStrokeRef.current = [p];
      const ctx = maskCanvas.current.getContext("2d")!;
      drawDab(ctx, p.x, p.y, brush / 2, tool === "eraser", hardness, opacity);
      const r = Math.ceil(brush / 2) + 2;
      const dirty: Rect = { x: p.x - r, y: p.y - r, w: r * 2, h: r * 2 };
      if (tool === "brush") maskBoundsRef.current = mergeBounds(maskBoundsRef.current, dirty);
      paintOverlay(dirty);
    } else if (tool === "box" || tool === "crop") {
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
      if (tool === "brush") maskBoundsRef.current = mergeBounds(maskBoundsRef.current, dirty);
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
    } else if (tool === "crop" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      setCropRect(r);
      paintOverlay(null, (ctx, cw, ch) => drawCropPreview(ctx, cw, ch, r));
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
        maskBoundsRef.current = mergeBounds(maskBoundsRef.current, r);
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
        maskBoundsRef.current = mergeBounds(maskBoundsRef.current, bounds);
        pushCommand({ kind: "lasso", points: pts });
        paintOverlay(bounds);
      } else {
        paintOverlay(null);
      }
    } else if (tool === "crop" && shapeStartRef.current) {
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
  }

  function applyCrop() {
    const base = imageCanvas.current;
    if (!base || !cropRect || cropRect.w < 16 || cropRect.h < 16) return;
    const cropped = document.createElement("canvas");
    cropped.width = cropRect.w;
    cropped.height = cropRect.h;
    cropped.getContext("2d")!.drawImage(base, cropRect.x, cropRect.y, cropRect.w, cropRect.h, 0, 0, cropRect.w, cropRect.h);
    pushDocumentState(cropped, { id: String(Date.now()), kind: "crop", label: `Crop (${cropRect.w}×${cropRect.h})`, crop: cropRect }, cropRect);
    setTool("brush");
    setMessage(`Cropped to ${cropRect.w.toLocaleString()} × ${cropRect.h.toLocaleString()} px (reversible via Undo edit).`);
  }

  function resetCrop() {
    if (docStatesRef.current.length === 0) return;
    docStateIdxRef.current = 0;
    const orig = docStatesRef.current[0];
    loadWorkingCanvas(orig.canvas, orig.crop);
    setTool("brush");
    setMessage("Reset to original working document.");
  }

  function cancelCrop() {
    setCropRect(null);
    setTool("brush");
    paintOverlay(null);
  }

  function clearMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, mask.width, mask.height);
    maskBoundsRef.current = null;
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
    maskBoundsRef.current = { x: 0, y: 0, w: mask.width, h: mask.height };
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
      const mctx = mask.getContext("2d")!;
      mctx.drawImage(img, 0, 0, mask.width, mask.height);
      recomputeBoundsFromMask();
      paintOverlay(null);
      setMessage("Loaded mask image.");
    };
    img.onerror = () => { URL.revokeObjectURL(url); setMessage("Could not decode mask file."); };
    img.src = url;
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

      worker.onerror = (err) => reject(new Error(err.message || "Worker execution failed."));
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
    const outCtx = outCanvas.getContext("2d")!;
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
        roiImgCanvas.getContext("2d")!.drawImage(image, roi.x, roi.y, roi.w, roi.h, 0, 0, inferW, inferH);

        const roiMaskCanvas = document.createElement("canvas");
        roiMaskCanvas.width = inferW;
        roiMaskCanvas.height = inferH;
        const rmCtx = roiMaskCanvas.getContext("2d")!;
        rmCtx.imageSmoothingEnabled = false;
        rmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, inferW, inferH);

        const imgBuf = roiImgCanvas.getContext("2d")!.getImageData(0, 0, inferW, inferH).data.buffer.slice(0);
        const maskBuf = rmCtx.getImageData(0, 0, inferW, inferH).data.buffer.slice(0);

        const res = await runWorkerTask(
          { type: "run", ortPath, engine, width: inferW, height: inferH, imageRgba: imgBuf, maskRgba: maskBuf },
          [imgBuf, maskBuf]
        );
        if (docIdRef.current !== activeDocId) return;

        const rawRoi = document.createElement("canvas");
        rawRoi.width = res.width;
        rawRoi.height = res.height;
        rawRoi.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(res.rgba), res.width, res.height), 0, 0);

        const roiScaled = document.createElement("canvas");
        roiScaled.width = roi.w;
        roiScaled.height = roi.h;
        roiScaled.getContext("2d")!.drawImage(rawRoi, 0, 0, roi.w, roi.h);

        const featherMaskCanvas = document.createElement("canvas");
        featherMaskCanvas.width = roi.w;
        featherMaskCanvas.height = roi.h;
        const fmCtx = featherMaskCanvas.getContext("2d")!;
        if (featherPx > 0) fmCtx.filter = `blur(${featherPx}px)`;
        fmCtx.drawImage(mask, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
        fmCtx.filter = "none";

        const origRoi = outCtx.getImageData(roi.x, roi.y, roi.w, roi.h);
        const repRoi = roiScaled.getContext("2d")!.getImageData(0, 0, roi.w, roi.h);
        const maskRoi = fmCtx.getImageData(0, 0, roi.w, roi.h);
        const blended = compositeMaskedRegion(origRoi.data, repRoi.data, maskRoi.data);
        outCtx.putImageData(new ImageData(new Uint8ClampedArray(blended), roi.w, roi.h), roi.x, roi.y);
      }

      if (docIdRef.current !== activeDocId) return;
      await showComparison(image, outCanvas, `Restored ${clusters.length} region${clusters.length > 1 ? "s" : ""}. Drag the divider to compare.`);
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

    if (enhanceMode === "sharpen") {
      const w = source.width;
      const h = source.height;
      const src = source.getContext("2d")!.getImageData(0, 0, w, h);
      let maskData: Uint8ClampedArray | undefined;
      if (enhanceMaskOnly && maskCanvas.current && maskCanvas.current.width === w && maskCanvas.current.height === h) {
        maskData = maskCanvas.current.getContext("2d")!.getImageData(0, 0, w, h).data;
      }
      const outData = applySharpenAndGrain(src.data, w, h, detailAmount, grainAmount, maskData);
      const outCanvas = document.createElement("canvas");
      outCanvas.width = w;
      outCanvas.height = h;
      outCanvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(outData), w, h), 0, 0);
      await showComparison(source, outCanvas, "Sharpen + Grain applied (CPU filter). Drag the divider to compare.");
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
      await showComparison(source, outCanvas, "AI upscale complete. Drag the divider to compare, or export.");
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
    if (!res) return;
    pushDocumentState(res, { id: String(Date.now()), kind: "restore", label: "Applied result", regions: 1 });
    setMessage("Result committed to document history. Paint a mask or run another pass.");
  }

  function download() {
    const canvas = resultCanvasRef.current;
    if (!canvas) return;
    const s = Number(exportScale);
    const outW = Math.max(1, Math.round(canvas.width * s));
    const outH = Math.max(1, Math.round(canvas.height * s));
    const out = document.createElement("canvas");
    out.width = outW;
    out.height = outH;
    out.getContext("2d")!.drawImage(canvas, 0, 0, outW, outH);

    const ext = exportFormat === "image/jpeg" ? "jpg" : exportFormat === "image/webp" ? "webp" : "png";
    const quality = exportFormat === "image/png" ? undefined : exportQuality / 100;
    out.toBlob(
      blob => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `${fileName.replace(/\.[^.]+$/, "") || "restored"}-restored.${ext}`;
        a.click();
        URL.revokeObjectURL(url);
      },
      exportFormat,
      quality
    );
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

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand"><div className="brand-mark">M</div><div><strong>MI-GAN</strong><span>IMAGE RESTORER</span></div></div>
        <div className="topbar-right">
          <button className="subtle small-btn" onClick={() => setShowShortcuts(s => !s)} title="Keyboard shortcuts (?)">? Shortcuts</button>
          <div className="local-pill"><i /> LOCAL WORKER INFERENCE</div>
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

      <section className="hero">
        <div className="eyebrow">AI INPAINTING WORKSPACE</div>
        <h1>Restore the image.<br /><em>Keep the resolution.</em></h1>
        <p>Repair selected areas in your images with MI-GAN, directly in your browser. Your source image stays on your device.</p>
      </section>

      <section className="workspace">
        <div className="toolbar">
          <div className="file-control">
            <button className="primary" onClick={() => fileRef.current?.click()} disabled={busy}>＋ Open image</button>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/bmp" hidden onChange={e => openImage(e.target.files?.[0])} />
            <div className="file-meta"><strong>{fileName || "No image selected"}</strong><span>{dimensions || "PNG · JPG · WEBP"}</span></div>
          </div>
          <div className="tool-actions">
            <button className="subtle small-btn" onClick={undoEdit} disabled={!canUndoEdit || busy}>↶ Undo edit</button>
            <button className="subtle small-btn" onClick={redoEdit} disabled={!canRedoEdit || busy}>↷ Redo edit</button>
            <label className="engine-select" title="Caps per-ROI inference dimensions without shrinking your exported image">ROI budget
              <select value={procRes} onChange={e => setProcRes(e.target.value as ProcRes)} disabled={busy}>
                <option value="2048">Max 2048px (Recommended)</option>
                <option value="1024">Max 1024px (Low VRAM)</option>
                <option value="4096">Max 4096px (High VRAM)</option>
              </select>
            </label>
            <label className="engine-select">Engine
              <select value={engine} onChange={e => setEngine(e.target.value as Engine)} disabled={busy}>
                <option value="webgpu">WebGPU (preferred)</option>
                <option value="wasm">WASM (compatibility)</option>
              </select>
            </label>
          </div>
        </div>

        <div className="subbar">
          <div className="tool-group">
            {(["brush", "eraser", "box", "lasso", "crop"] as Tool[]).map(t => (
              <button
                key={t}
                className={`tool-btn ${tool === t ? "active" : ""}`}
                onClick={() => { setTool(t); if (t !== "crop") { setCropRect(null); paintOverlay(null); } }}
                disabled={!fileName || busy || showResult}
              >
                {t === "brush" ? "Brush" : t === "eraser" ? "Eraser" : t === "box" ? "Box" : t === "lasso" ? "Lasso" : "Crop"}
              </button>
            ))}
            {cropRect && tool === "crop" && (
              <>
                <button className="primary small-btn" onClick={applyCrop}>Apply crop</button>
                <button className="subtle small-btn" onClick={cancelCrop}>Cancel</button>
              </>
            )}
            {hasCrop && !showResult && (
              <button className="subtle small-btn" onClick={resetCrop} disabled={busy}>Reset</button>
            )}
          </div>
          <div className="tool-group">
            <button className="subtle small-btn" onClick={undo} disabled={!canUndo || busy || showResult} title="Ctrl+Z">Undo</button>
            <button className="subtle small-btn" onClick={redo} disabled={!canRedo || busy || showResult} title="Ctrl+Y">Redo</button>
            <button className="subtle small-btn" onClick={invertMask} disabled={!fileName || busy || showResult}>Invert</button>
            <button className="subtle small-btn" onClick={selectAllMask} disabled={!fileName || busy || showResult}>All</button>
            <button className="subtle small-btn" onClick={clearMask} disabled={!fileName || busy || showResult}>Clear</button>
            <button className="subtle small-btn" onClick={() => setShowMask(v => !v)} disabled={!fileName || showResult}>{showMask ? "Hide mask" : "Show mask"}</button>
            <button className="subtle small-btn" onClick={saveMaskPng} disabled={!fileName || busy}>Save mask</button>
            <button className="subtle small-btn" onClick={() => maskFileRef.current?.click()} disabled={!fileName || busy || showResult}>Load mask</button>
            <input ref={maskFileRef} type="file" accept="image/png,image/webp" hidden onChange={e => loadMaskPng(e.target.files?.[0])} />
            <div className="zoom-pill">
              <button onClick={() => setZoom(z => Math.max(0.25, Number((z / 1.2).toFixed(2))))} disabled={!fileName}>−</button>
              <span>{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom(z => Math.min(6, Number((z * 1.2).toFixed(2))))} disabled={!fileName}>+</button>
              <button onClick={zoomToActualPixels} disabled={!fileName || showResult} title="100% pixel inspection">1:1</button>
              <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} disabled={!fileName}>Fit</button>
            </div>
          </div>
        </div>

        <div className="canvas-frame">
          <div className="canvas-head">
            <span>{showResult ? "BEFORE / AFTER COMPARISON · DRAG DIVIDER" : `EDITOR · ${tool.toUpperCase()} TOOL`}</span>
            <span>{dimensions}</span>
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
              <canvas ref={imageCanvas} className="base-canvas" style={{ display: fileName && !showResult ? "block" : "none" }} />
              <canvas
                ref={overlayCanvas}
                className={`overlay-canvas ${spaceDown ? "panning" : ""}`}
                style={{ display: fileName && !showResult ? "block" : "none", opacity: showMask ? 1 : 0 }}
                onPointerDown={startPointer}
                onPointerMove={movePointer}
                onPointerUp={endPointer}
                onPointerCancel={endPointer}
                onLostPointerCapture={endPointer}
              />
              {showResult && beforeUrl && afterUrl && (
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
                    alt="Restored"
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
            </div>
            {!fileName && <div className="empty-state"><div className="upload-icon">↥</div><strong>Drop an image into your workspace</strong><span>or use Open image above</span></div>}
          </div>
          <div className="canvas-foot">
            <span><i className="red-dot" /> Repair mask · Scroll to zoom toward cursor · Space + drag to pan</span>
            <span>Working dimensions preserved in export</span>
          </div>
        </div>

        <div className="controls">
          <div className="brush-control">
            <label htmlFor="brush">Brush / Eraser size <b>{brush}px</b></label>
            <input id="brush" type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} disabled={tool !== "brush" && tool !== "eraser"} />
            <div className="enhance-sliders">
              <label>Hardness <b>{hardness}%</b>
                <input type="range" min="10" max="100" value={hardness} onChange={e => setHardness(Number(e.target.value))} />
              </label>
              <label>Opacity <b>{opacity}%</b>
                <input type="range" min="10" max="100" value={opacity} onChange={e => setOpacity(Number(e.target.value))} />
              </label>
              <label>Edge feather <b>{featherPx}px</b>
                <input type="range" min="0" max="16" value={featherPx} onChange={e => setFeatherPx(Number(e.target.value))} disabled={busy} />
              </label>
              {enhanceMode === "sharpen" && (
                <>
                  <label>Sharpen <b>{detailAmount}%</b>
                    <input type="range" min="0" max="100" value={detailAmount} onChange={e => setDetailAmount(Number(e.target.value))} />
                  </label>
                  <label>Grain <b>{grainAmount}%</b>
                    <input type="range" min="0" max="100" value={grainAmount} onChange={e => setGrainAmount(Number(e.target.value))} />
                  </label>
                </>
              )}
            </div>
          </div>
          <div className="control-buttons">
            {showResult && (
              <>
                <button className="subtle" onClick={() => setShowResult(false)} disabled={busy}>Back to editor</button>
                <button className="subtle" onClick={useResultAsInput} disabled={busy}>Use result as input</button>
              </>
            )}
            <label className="engine-select">Enhance
              <select value={enhanceMode} onChange={e => setEnhanceMode(e.target.value as EnhanceMode)} disabled={busy}>
                <option value="sharpen">Sharpen + Grain (CPU, Non-AI)</option>
                <option value="span2x">2× AI Upscale (SPAN)</option>
                <option value="span4x">4× AI Upscale (ClearReality)</option>
              </select>
            </label>
            {enhanceMode === "sharpen" && (
              <label className="check-pill">
                <input type="checkbox" checked={enhanceMaskOnly} onChange={e => setEnhanceMaskOnly(e.target.checked)} />
                Mask only
              </label>
            )}
            <button className="subtle" onClick={enhance} disabled={!fileName || busy}>{busy ? "Working…" : "✨ Enhance"}</button>
            {busy ? (
              <button className="subtle" onClick={cancelInference}>✕ Cancel</button>
            ) : (
              <button className="primary run-button" onClick={restore} disabled={!fileName}>✦ Restore selection</button>
            )}
            <label className="engine-select">Format
              <select value={exportFormat} onChange={e => setExportFormat(e.target.value as ExportFormat)} disabled={busy}>
                <option value="image/png">PNG</option>
                <option value="image/jpeg">JPEG</option>
                <option value="image/webp">WEBP</option>
              </select>
            </label>
            <label className="engine-select">Size
              <select value={exportScale} onChange={e => setExportScale(e.target.value as ExportScale)} disabled={busy}>
                <option value="1">1×</option>
                <option value="0.5">0.5×</option>
                <option value="0.25">0.25×</option>
              </select>
            </label>
            {exportFormat !== "image/png" && (
              <label className="engine-select">{exportQuality}%
                <input type="range" min="50" max="100" value={exportQuality} onChange={e => setExportQuality(Number(e.target.value))} style={{ width: 64 }} />
              </label>
            )}
            <button className="export-button" onClick={download} disabled={!resultCanvasRef.current || busy}>
              ↓ Export{estExportSize ? ` (~${estExportSize})` : ""}
            </button>
          </div>
        </div>

        <div className={`status-line ${status === "error" ? "error" : ""}`}>
          <div className="status-text"><span className="status-dot" />{message}</div>
          {progress !== null && (
            <div className="progress-track"><div className="progress-fill" style={{ width: `${progress}%` }} /></div>
          )}
        </div>
      </section>

      <section className="notes">
        <div><span className="note-number">01</span><strong>Precision masking</strong><p>Brush hardness/opacity, invert, select all, save/load mask, dirty-rect redraw, and 100-step checkpointed history.</p></div>
        <div><span className="note-number">02</span><strong>Clustered ROI inference</strong><p>Distant mask regions process separately within your ROI budget and blend via soft edge feathering.</p></div>
        <div><span className="note-number">03</span><strong>PWA & verified models</strong><p>Models are SHA-256 verified and cached on disk. Once cached, the editor shell and models work offline.</p></div>
      </section>
      <footer>MI-GAN is an image-inpainting model. Results are generated estimates, not recovered original pixels. Exports via browser canvas do not preserve EXIF/ICC metadata.</footer>
    </main>
  );
}

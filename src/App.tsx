import { useCallback, useEffect, useRef, useState } from "react";

type Engine = "webgpu" | "wasm";
type EnhanceMode = "finegrain" | "span2x" | "span4x";
type Status = "idle" | "loading" | "ready" | "running" | "error";
type Tool = "brush" | "eraser" | "box" | "lasso" | "crop";
type ProcRes = "original" | "2048" | "1024";

interface Point { x: number; y: number; }
interface Rect { x: number; y: number; w: number; h: number; }

type MaskCommand =
  | { kind: "stroke"; eraser: boolean; brush: number; points: Point[] }
  | { kind: "box"; rect: Rect }
  | { kind: "lasso"; points: Point[] }
  | { kind: "clear" };

export default function App() {
  const imageCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const docBaseRef = useRef<HTMLCanvasElement | null>(null);
  const appliedCropRef = useRef<Rect | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const commandsRef = useRef<MaskCommand[]>([]);
  const commandIdxRef = useRef<number>(0);
  const activeStrokeRef = useRef<Point[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [hasCrop, setHasCrop] = useState(false);

  const [fileName, setFileName] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [tool, setTool] = useState<Tool>("brush");
  const [brush, setBrush] = useState(32);
  const [procRes, setProcRes] = useState<ProcRes>("original");
  const [enhanceMode, setEnhanceMode] = useState<EnhanceMode>("finegrain");
  const [detailAmount, setDetailAmount] = useState(45);
  const [grainAmount, setGrainAmount] = useState(14);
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
  }, []);

  const paintOverlay = useCallback((preview?: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
    const mask = maskCanvas.current;
    const overlay = overlayCanvas.current;
    if (!mask || !overlay) return;
    const ctx = overlay.getContext("2d");
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    if (!ctx || !mctx) return;
    const { width, height } = mask;
    const src = mctx.getImageData(0, 0, width, height);
    const out = ctx.createImageData(width, height);
    for (let i = 0; i < src.data.length; i += 4) {
      if (src.data[i] < 128) {
        out.data[i] = 255; out.data[i + 1] = 65; out.data[i + 2] = 75; out.data[i + 3] = 110;
      }
    }
    ctx.putImageData(out, 0, 0);
    if (preview) preview(ctx, width, height);
  }, []);

  const replayMask = useCallback((count: number) => {
    const mask = maskCanvas.current;
    if (!mask) return;
    const mctx = mask.getContext("2d")!;
    mctx.fillStyle = "white";
    mctx.fillRect(0, 0, mask.width, mask.height);

    const cmds = commandsRef.current.slice(0, count);
    for (const cmd of cmds) {
      if (cmd.kind === "clear") {
        mctx.fillStyle = "white";
        mctx.fillRect(0, 0, mask.width, mask.height);
      } else if (cmd.kind === "box") {
        mctx.fillStyle = "black";
        mctx.fillRect(cmd.rect.x, cmd.rect.y, cmd.rect.w, cmd.rect.h);
      } else if (cmd.kind === "lasso" && cmd.points.length >= 3) {
        mctx.fillStyle = "black";
        mctx.beginPath();
        mctx.moveTo(cmd.points[0].x, cmd.points[0].y);
        for (let i = 1; i < cmd.points.length; i++) mctx.lineTo(cmd.points[i].x, cmd.points[i].y);
        mctx.closePath();
        mctx.fill();
      } else if (cmd.kind === "stroke" && cmd.points.length > 0) {
        const color = cmd.eraser ? "white" : "black";
        if (cmd.points.length === 1) {
          mctx.fillStyle = color;
          mctx.beginPath();
          mctx.arc(cmd.points[0].x, cmd.points[0].y, cmd.brush / 2, 0, Math.PI * 2);
          mctx.fill();
        } else {
          mctx.strokeStyle = color;
          mctx.lineWidth = cmd.brush;
          mctx.lineCap = "round";
          mctx.lineJoin = "round";
          mctx.beginPath();
          mctx.moveTo(cmd.points[0].x, cmd.points[0].y);
          for (let i = 1; i < cmd.points.length; i++) mctx.lineTo(cmd.points[i].x, cmd.points[i].y);
          mctx.stroke();
        }
      }
    }
    paintOverlay();
  }, [paintOverlay]);

  const pushCommand = useCallback((cmd: MaskCommand) => {
    const next = commandsRef.current.slice(0, commandIdxRef.current);
    next.push(cmd);
    commandsRef.current = next;
    commandIdxRef.current = next.length;
    syncHistoryFlags();
  }, [syncHistoryFlags]);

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

  useEffect(() => {
    return () => { workerRef.current?.terminate(); };
  }, []);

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

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!fileName) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      setZoom(z => Math.min(6, Math.max(0.25, Number((z * factor).toFixed(3)))));
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [fileName]);

  function renderDocumentFromBase(crop: Rect | null) {
    const doc = docBaseRef.current;
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    const overlay = overlayCanvas.current;
    if (!doc || !base || !mask || !overlay) return;

    const r = crop ?? { x: 0, y: 0, w: doc.width, h: doc.height };
    base.width = mask.width = overlay.width = r.w;
    base.height = mask.height = overlay.height = r.h;
    base.getContext("2d")!.drawImage(doc, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);

    const mctx = mask.getContext("2d")!;
    mctx.fillStyle = "white";
    mctx.fillRect(0, 0, r.w, r.h);

    commandsRef.current = [];
    commandIdxRef.current = 0;
    syncHistoryFlags();
    paintOverlay();
    resultCanvasRef.current = null;
    setShowResult(false);
    setCropRect(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setHasCrop(crop !== null);
    setDimensions(`${r.w.toLocaleString()} × ${r.h.toLocaleString()}`);
  }

  function openImage(file?: File) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setMessage("Please choose a supported image file.");
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const doc = document.createElement("canvas");
      doc.width = img.naturalWidth;
      doc.height = img.naturalHeight;
      doc.getContext("2d")!.drawImage(img, 0, 0);
      docBaseRef.current = doc;
      appliedCropRef.current = null;
      renderDocumentFromBase(null);
      setFileName(file.name);
      setMessage("Paint over the area you want to repair. Scroll to zoom, Space + drag to pan.");
      URL.revokeObjectURL(url);
    };
    img.onerror = () => setMessage("Could not decode this image.");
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
    const x = Math.round(Math.min(a.x, b.x));
    const y = Math.round(Math.min(a.y, b.y));
    const w = Math.round(Math.abs(b.x - a.x));
    const h = Math.round(Math.abs(b.y - a.y));
    return { x, y, w, h };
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
      ctx.fillStyle = tool === "eraser" ? "white" : "black";
      ctx.beginPath();
      ctx.arc(p.x, p.y, brush / 2, 0, Math.PI * 2);
      ctx.fill();
      paintOverlay();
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
      const ctx = maskCanvas.current.getContext("2d")!;
      const prev = lastPtRef.current || p;
      ctx.strokeStyle = tool === "eraser" ? "white" : "black";
      ctx.lineWidth = brush;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      lastPtRef.current = p;
      activeStrokeRef.current.push(p);
      paintOverlay();
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      paintOverlay((ctx, cw) => {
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
      paintOverlay((ctx, cw, ch) => drawCropPreview(ctx, cw, ch, r));
    } else if (tool === "lasso") {
      lassoPtsRef.current.push(p);
      const pts = lassoPtsRef.current;
      paintOverlay((ctx, cw) => {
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
        pushCommand({ kind: "stroke", eraser: tool === "eraser", brush, points: pts });
      }
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      shapeStartRef.current = null;
      if (r.w > 1 && r.h > 1) {
        mctx.fillStyle = "black";
        mctx.fillRect(r.x, r.y, r.w, r.h);
        pushCommand({ kind: "box", rect: r });
      }
      paintOverlay();
    } else if (tool === "lasso") {
      const pts = lassoPtsRef.current;
      lassoPtsRef.current = [];
      if (pts.length >= 3) {
        mctx.fillStyle = "black";
        mctx.beginPath();
        mctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) mctx.lineTo(pts[i].x, pts[i].y);
        mctx.closePath();
        mctx.fill();
        pushCommand({ kind: "lasso", points: pts });
      }
      paintOverlay();
    } else if (tool === "crop" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      shapeStartRef.current = null;
      if (r.w >= 16 && r.h >= 16) {
        setCropRect(r);
        paintOverlay((ctx, cw, ch) => drawCropPreview(ctx, cw, ch, r));
        setMessage(`Crop region: ${r.w} × ${r.h} px. Click Apply crop or Cancel.`);
      } else {
        setCropRect(null);
        paintOverlay();
      }
    }
  }

  function applyCrop() {
    if (!cropRect || cropRect.w < 16 || cropRect.h < 16) return;
    const prev = appliedCropRef.current;
    const nextCrop: Rect = {
      x: (prev ? prev.x : 0) + cropRect.x,
      y: (prev ? prev.y : 0) + cropRect.y,
      w: cropRect.w,
      h: cropRect.h
    };
    appliedCropRef.current = nextCrop;
    renderDocumentFromBase(nextCrop);
    setTool("brush");
    setMessage(`Cropped working area to ${nextCrop.w.toLocaleString()} × ${nextCrop.h.toLocaleString()} px (reversible via Reset crop).`);
  }

  function resetCrop() {
    if (!docBaseRef.current) return;
    appliedCropRef.current = null;
    renderDocumentFromBase(null);
    setTool("brush");
    setMessage("Crop reset to full original dimensions.");
  }

  function cancelCrop() {
    setCropRect(null);
    setTool("brush");
    paintOverlay();
  }

  function clearMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, mask.width, mask.height);
    pushCommand({ kind: "clear" });
    paintOverlay();
    setMessage("Mask cleared.");
  }

  function getWorker(): Worker {
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL("./worker/inpaintWorker.ts", import.meta.url), { type: "module" });
    }
    return workerRef.current;
  }

  function attachWorkerHandlers(
    worker: Worker,
    sourceCanvas: HTMLCanvasElement,
    onResultCanvas: (rawOut: HTMLCanvasElement) => HTMLCanvasElement,
    doneMsg: string
  ) {
    worker.onmessage = (event: MessageEvent) => {
      const msg = event.data;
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
        const rawOut = document.createElement("canvas");
        rawOut.width = msg.width;
        rawOut.height = msg.height;
        rawOut.getContext("2d")!.putImageData(
          new ImageData(new Uint8ClampedArray(msg.rgba), msg.width, msg.height),
          0,
          0
        );
        const finalOut = onResultCanvas(rawOut);
        resultCanvasRef.current = finalOut;
        setBeforeUrl(sourceCanvas.toDataURL("image/png"));
        setAfterUrl(finalOut.toDataURL("image/png"));
        setDimensions(`${finalOut.width.toLocaleString()} × ${finalOut.height.toLocaleString()}`);
        setSplit(50);
        setShowResult(true);
        setStatus("ready");
        setBusy(false);
        setProgress(null);
        setMessage(doneMsg);
      } else if (msg.type === "error") {
        setStatus("error");
        setBusy(false);
        setProgress(null);
        setMessage(`Inference failed: ${msg.message}. Try WASM if WebGPU ran out of memory, or lower Processing res.`);
      }
    };

    worker.onerror = (err) => {
      setStatus("error");
      setBusy(false);
      setProgress(null);
      setMessage(`Worker error: ${err.message || "Failed to run inference worker."}`);
    };
  }

  function findMaskBounds(mask: HTMLCanvasElement): Rect | null {
    const { width: w, height: h } = mask;
    const data = mask.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    let minX = w, minY = h, maxX = -1, maxY = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (data[(y * w + x) * 4] < 128) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    const pad = Math.max(256, Math.round(Math.max(boxW, boxH) * 0.75));
    const rx = Math.max(0, minX - pad);
    const ry = Math.max(0, minY - pad);
    const rx2 = Math.min(w, maxX + 1 + pad);
    const ry2 = Math.min(h, maxY + 1 + pad);
    return { x: rx, y: ry, w: rx2 - rx, h: ry2 - ry };
  }

  function restore() {
    const image = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!image || !mask || !fileName || busy) return;

    const roi = findMaskBounds(mask);
    if (!roi) {
      setStatus("error");
      setMessage("Paint a repair mask over the area you want to restore first.");
      return;
    }

    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage(`Extracting ${roi.w.toLocaleString()} × ${roi.h.toLocaleString()} ROI…`);

    const limit = procRes === "original" ? Infinity : Number(procRes);
    const scale = Math.max(roi.w, roi.h) > limit ? limit / Math.max(roi.w, roi.h) : 1;
    const inferW = Math.max(1, Math.round(roi.w * scale));
    const inferH = Math.max(1, Math.round(roi.h * scale));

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

    const imageData = roiImgCanvas.getContext("2d")!.getImageData(0, 0, inferW, inferH);
    const maskData = rmCtx.getImageData(0, 0, inferW, inferH);
    const ortPath = new URL("ort/", window.location.href).href;
    const worker = getWorker();

    attachWorkerHandlers(
      worker,
      image,
      (rawRoiOut) => {
        const fullOut = document.createElement("canvas");
        fullOut.width = image.width;
        fullOut.height = image.height;
        const fctx = fullOut.getContext("2d")!;
        fctx.drawImage(image, 0, 0);

        // Composite repaired ROI onto full-resolution image, preserving untouched pixels outside the mask.
        const roiScaled = document.createElement("canvas");
        roiScaled.width = roi.w;
        roiScaled.height = roi.h;
        roiScaled.getContext("2d")!.drawImage(rawRoiOut, 0, 0, roi.w, roi.h);

        const origRoi = image.getContext("2d")!.getImageData(roi.x, roi.y, roi.w, roi.h);
        const repRoi = roiScaled.getContext("2d")!.getImageData(0, 0, roi.w, roi.h);
        const maskRoi = mask.getContext("2d")!.getImageData(roi.x, roi.y, roi.w, roi.h);

        for (let i = 0; i < repRoi.data.length; i += 4) {
          if (maskRoi.data[i] >= 128) {
            repRoi.data[i] = origRoi.data[i];
            repRoi.data[i + 1] = origRoi.data[i + 1];
            repRoi.data[i + 2] = origRoi.data[i + 2];
            repRoi.data[i + 3] = 255;
          }
        }
        fctx.putImageData(repRoi, roi.x, roi.y);
        return fullOut;
      },
      "Restoration complete. Drag the divider to compare, or use result as input for another pass."
    );

    const imgBuf = imageData.data.buffer.slice(0);
    const maskBuf = maskData.data.buffer.slice(0);
    worker.postMessage(
      { type: "run", ortPath, engine, width: inferW, height: inferH, imageRgba: imgBuf, maskRgba: maskBuf },
      [imgBuf, maskBuf]
    );
  }

  function runFineGrainEnhance(source: HTMLCanvasElement, detailPct: number, grainPct: number) {
    const w = source.width;
    const h = source.height;
    const src = source.getContext("2d")!.getImageData(0, 0, w, h);
    const outCanvas = document.createElement("canvas");
    outCanvas.width = w;
    outCanvas.height = h;
    const outCtx = outCanvas.getContext("2d")!;
    const out = outCtx.createImageData(w, h);

    const s = src.data;
    const d = out.data;
    const amount = (detailPct / 100) * 1.6;
    const grainAmp = (grainPct / 100) * 28;

    let seed = 1337;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 4294967296) - 0.5;
    };

    for (let y = 0; y < h; y++) {
      const ym = Math.max(0, y - 1);
      const yp = Math.min(h - 1, y + 1);
      for (let x = 0; x < w; x++) {
        const xm = Math.max(0, x - 1);
        const xp = Math.min(w - 1, x + 1);
        const idx = (y * w + x) * 4;
        const lum = (0.299 * s[idx] + 0.587 * s[idx + 1] + 0.114 * s[idx + 2]) / 255;
        const midWeight = 4 * lum * (1 - lum);
        const grain = nextRand() * grainAmp * (0.35 + 0.65 * midWeight);

        for (let c = 0; c < 3; c++) {
          const center = s[idx + c];
          const blur =
            (s[(ym * w + xm) * 4 + c] + s[(ym * w + x) * 4 + c] * 2 + s[(ym * w + xp) * 4 + c] +
             s[(y * w + xm) * 4 + c] * 2 + center * 4 + s[(y * w + xp) * 4 + c] * 2 +
             s[(yp * w + xm) * 4 + c] + s[(yp * w + x) * 4 + c] * 2 + s[(yp * w + xp) * 4 + c]) / 16;
          const sharpened = center + (center - blur) * amount + grain;
          d[idx + c] = Math.max(0, Math.min(255, Math.round(sharpened)));
        }
        d[idx + 3] = 255;
      }
    }

    outCtx.putImageData(out, 0, 0);
    resultCanvasRef.current = outCanvas;
    setBeforeUrl(source.toDataURL("image/png"));
    setAfterUrl(outCanvas.toDataURL("image/png"));
    setDimensions(`${w.toLocaleString()} × ${h.toLocaleString()}`);
    setSplit(50);
    setShowResult(true);
    setStatus("ready");
    setMessage("Fine-grain enhancement applied. Drag the divider to compare.");
  }

  function enhance() {
    const source = showResult && resultCanvasRef.current ? resultCanvasRef.current : imageCanvas.current;
    if (!source || !fileName || busy) return;

    if (enhanceMode === "finegrain") {
      runFineGrainEnhance(source, detailAmount, grainAmount);
      return;
    }

    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting AI upscaler…");

    const w = source.width;
    const h = source.height;
    const imageData = source.getContext("2d")!.getImageData(0, 0, w, h);
    const ortPath = new URL("ort/", window.location.href).href;
    const worker = getWorker();

    attachWorkerHandlers(
      worker,
      source,
      (rawOut) => rawOut,
      "AI upscale complete. Drag the divider to compare, or export PNG."
    );

    const imgBuf = imageData.data.buffer.slice(0);
    worker.postMessage(
      { type: "enhance", ortPath, engine, modelKey: enhanceMode, width: w, height: h, imageRgba: imgBuf },
      [imgBuf]
    );
  }

  function useResultAsInput() {
    const res = resultCanvasRef.current;
    if (!res) return;
    const doc = document.createElement("canvas");
    doc.width = res.width;
    doc.height = res.height;
    doc.getContext("2d")!.drawImage(res, 0, 0);
    docBaseRef.current = doc;
    appliedCropRef.current = null;
    renderDocumentFromBase(null);
    setMessage("Result loaded as new working document. Paint a mask or run another pass.");
  }

  function download() {
    const canvas = resultCanvasRef.current;
    if (!canvas) return;
    canvas.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${fileName.replace(/\.[^.]+$/, "") || "restored"}-restored.png`;
      a.click();
      URL.revokeObjectURL(url);
    }, "image/png");
  }

  function updateSplit(clientX: number, el: HTMLDivElement) {
    const rect = el.getBoundingClientRect();
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplit(Math.max(0, Math.min(100, pct)));
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand"><div className="brand-mark">M</div><div><strong>MI-GAN</strong><span>IMAGE RESTORER</span></div></div>
        <div className="local-pill"><i /> LOCAL WORKER INFERENCE</div>
      </header>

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
            <label className="engine-select" title="Bounds inference memory without shrinking your exported image">Processing res
              <select value={procRes} onChange={e => setProcRes(e.target.value as ProcRes)} disabled={busy}>
                <option value="original">Original</option>
                <option value="2048">Max 2048px</option>
                <option value="1024">Max 1024px</option>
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
                onClick={() => { setTool(t); if (t !== "crop") { setCropRect(null); paintOverlay(); } }}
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
              <button className="subtle small-btn" onClick={resetCrop} disabled={busy}>Reset crop</button>
            )}
          </div>
          <div className="tool-group">
            <button className="subtle small-btn" onClick={undo} disabled={!canUndo || busy || showResult} title="Ctrl+Z">Undo</button>
            <button className="subtle small-btn" onClick={redo} disabled={!canRedo || busy || showResult} title="Ctrl+Y">Redo</button>
            <button className="subtle small-btn" onClick={clearMask} disabled={!fileName || busy || showResult}>Clear mask</button>
            <div className="zoom-pill">
              <button onClick={() => setZoom(z => Math.max(0.25, Number((z / 1.2).toFixed(2))))} disabled={!fileName}>−</button>
              <span>{Math.round(zoom * 100)}%</span>
              <button onClick={() => setZoom(z => Math.min(6, Number((z * 1.2).toFixed(2))))} disabled={!fileName}>+</button>
              <button onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} disabled={!fileName}>Reset</button>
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
                style={{ display: fileName && !showResult ? "block" : "none" }}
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
            <span><i className="red-dot" /> Repair mask · Scroll to zoom · Space + drag to pan</span>
            <span>Working dimensions preserved in export</span>
          </div>
        </div>

        <div className="controls">
          <div className="brush-control">
            <label htmlFor="brush">Brush / Eraser size <b>{brush}px</b></label>
            <input id="brush" type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} disabled={tool !== "brush" && tool !== "eraser"} />
            {enhanceMode === "finegrain" && (
              <div className="enhance-sliders">
                <label>Detail <b>{detailAmount}%</b>
                  <input type="range" min="0" max="100" value={detailAmount} onChange={e => setDetailAmount(Number(e.target.value))} />
                </label>
                <label>Grain <b>{grainAmount}%</b>
                  <input type="range" min="0" max="100" value={grainAmount} onChange={e => setGrainAmount(Number(e.target.value))} />
                </label>
              </div>
            )}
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
                <option value="finegrain">Fine-Grain + Detail (Instant)</option>
                <option value="span2x">2× AI Upscale (SPAN)</option>
                <option value="span4x">4× AI Upscale (ClearReality)</option>
              </select>
            </label>
            <button className="subtle" onClick={enhance} disabled={!fileName || busy}>{busy ? "Working…" : "✨ Enhance"}</button>
            <button className="primary run-button" onClick={restore} disabled={!fileName || busy}>{busy ? "Restoring…" : "✦ Restore selection"}</button>
            <button className="export-button" onClick={download} disabled={!resultCanvasRef.current || busy}>↓ Export PNG</button>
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
        <div><span className="note-number">01</span><strong>Mask precisely</strong><p>Use Brush, Eraser, Box, or Lasso with zoom & pan. Vector undo/redo keeps memory tiny.</p></div>
        <div><span className="note-number">02</span><strong>Bounded ROI inference</strong><p>MI-GAN extracts only the masked region with context padding and composites back at full working resolution.</p></div>
        <div><span className="note-number">03</span><strong>Compare & iterate</strong><p>Drag the Before/After divider to inspect repairs, then export PNG or click Use result as input.</p></div>
      </section>
      <footer>MI-GAN is an image-inpainting model. Results are generated estimates, not recovered original pixels.</footer>
    </main>
  );
}

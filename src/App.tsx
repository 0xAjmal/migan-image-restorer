import { useCallback, useEffect, useRef, useState } from "react";

type Engine = "webgpu" | "wasm";
type EnhanceModelKey = "span1x" | "span2x" | "span4x";
type Status = "idle" | "loading" | "ready" | "running" | "error";
type Tool = "brush" | "eraser" | "box" | "lasso" | "crop";
type MaxRes = "original" | "2048" | "1024";

interface Point { x: number; y: number; }
interface Rect { x: number; y: number; w: number; h: number; }

const MAX_HISTORY = 25;

export default function App() {
  const imageCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const originalRef = useRef<HTMLImageElement | null>(null);
  const resultCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const historyRef = useRef<ImageData[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const [fileName, setFileName] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [tool, setTool] = useState<Tool>("brush");
  const [brush, setBrush] = useState(32);
  const [maxRes, setMaxRes] = useState<MaxRes>("original");
  const [enhanceModel, setEnhanceModel] = useState<EnhanceModelKey>("span1x");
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
    setCanUndo(historyIdxRef.current > 0);
    setCanRedo(historyIdxRef.current >= 0 && historyIdxRef.current < historyRef.current.length - 1);
  }, []);

  const pushHistory = useCallback(() => {
    const mask = maskCanvas.current;
    if (!mask) return;
    const ctx = mask.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;
    const snap = ctx.getImageData(0, 0, mask.width, mask.height);
    const next = historyRef.current.slice(0, historyIdxRef.current + 1);
    next.push(snap);
    if (next.length > MAX_HISTORY) next.shift();
    historyRef.current = next;
    historyIdxRef.current = next.length - 1;
    syncHistoryFlags();
  }, [syncHistoryFlags]);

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

  const undo = useCallback(() => {
    if (busy || historyIdxRef.current <= 0) return;
    const mask = maskCanvas.current;
    if (!mask) return;
    historyIdxRef.current -= 1;
    mask.getContext("2d")!.putImageData(historyRef.current[historyIdxRef.current], 0, 0);
    paintOverlay();
    syncHistoryFlags();
  }, [busy, paintOverlay, syncHistoryFlags]);

  const redo = useCallback(() => {
    if (busy || historyIdxRef.current >= historyRef.current.length - 1) return;
    const mask = maskCanvas.current;
    if (!mask) return;
    historyIdxRef.current += 1;
    mask.getContext("2d")!.putImageData(historyRef.current[historyIdxRef.current], 0, 0);
    paintOverlay();
    syncHistoryFlags();
  }, [busy, paintOverlay, syncHistoryFlags]);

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

  function loadImageToCanvases(img: HTMLImageElement, resMode: MaxRes) {
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    const overlay = overlayCanvas.current;
    if (!base || !mask || !overlay) return;

    let w = img.naturalWidth;
    let h = img.naturalHeight;
    const limit = resMode === "original" ? Infinity : Number(resMode);
    if (Math.max(w, h) > limit) {
      const scale = limit / Math.max(w, h);
      w = Math.max(1, Math.round(w * scale));
      h = Math.max(1, Math.round(h * scale));
    }

    base.width = mask.width = overlay.width = w;
    base.height = mask.height = overlay.height = h;
    base.getContext("2d")!.drawImage(img, 0, 0, w, h);
    const mctx = mask.getContext("2d")!;
    mctx.fillStyle = "white";
    mctx.fillRect(0, 0, w, h);

    historyRef.current = [];
    historyIdxRef.current = -1;
    pushHistory();
    paintOverlay();
    resultCanvasRef.current = null;
    setShowResult(false);
    setCropRect(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDimensions(`${w.toLocaleString()} × ${h.toLocaleString()}`);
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
      originalRef.current = img;
      loadImageToCanvases(img, maxRes);
      setFileName(file.name);
      setMessage("Paint over the area you want to repair. Scroll to zoom, Space + drag to pan.");
      URL.revokeObjectURL(url);
    };
    img.onerror = () => setMessage("Could not decode this image.");
    img.src = url;
  }

  function handleMaxResChange(nextRes: MaxRes) {
    setMaxRes(nextRes);
    if (originalRef.current && fileName && !busy) {
      loadImageToCanvases(originalRef.current, nextRes);
      setMessage(`Working resolution updated (${nextRes === "original" ? "Original" : `Max ${nextRes}px`}).`);
    }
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
      pushHistory();
    } else if (tool === "box" && shapeStartRef.current) {
      const r = normalizeRect(shapeStartRef.current, p);
      shapeStartRef.current = null;
      if (r.w > 1 && r.h > 1) {
        mctx.fillStyle = "black";
        mctx.fillRect(r.x, r.y, r.w, r.h);
        pushHistory();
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
        pushHistory();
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
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    const overlay = overlayCanvas.current;
    if (!base || !mask || !overlay || !cropRect || cropRect.w < 16 || cropRect.h < 16) return;

    const { x, y, w, h } = cropRect;
    const imgSnap = base.getContext("2d")!.getImageData(x, y, w, h);
    const maskSnap = mask.getContext("2d")!.getImageData(x, y, w, h);

    base.width = mask.width = overlay.width = w;
    base.height = mask.height = overlay.height = h;
    base.getContext("2d")!.putImageData(imgSnap, 0, 0);
    mask.getContext("2d")!.putImageData(maskSnap, 0, 0);

    historyRef.current = [];
    historyIdxRef.current = -1;
    pushHistory();
    paintOverlay();
    setCropRect(null);
    setTool("brush");
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDimensions(`${w.toLocaleString()} × ${h.toLocaleString()}`);
    setMessage(`Cropped image to ${w.toLocaleString()} × ${h.toLocaleString()} pixels.`);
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
    pushHistory();
    paintOverlay();
    setMessage("Mask cleared.");
  }

  function getWorker(): Worker {
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL("./worker/inpaintWorker.ts", import.meta.url), { type: "module" });
    }
    return workerRef.current;
  }

  function attachWorkerHandlers(worker: Worker, sourceCanvas: HTMLCanvasElement, doneMsg: string) {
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
        const outCanvas = document.createElement("canvas");
        outCanvas.width = msg.width;
        outCanvas.height = msg.height;
        const outCtx = outCanvas.getContext("2d")!;
        outCtx.putImageData(new ImageData(new Uint8ClampedArray(msg.rgba), msg.width, msg.height), 0, 0);
        resultCanvasRef.current = outCanvas;
        setBeforeUrl(sourceCanvas.toDataURL("image/png"));
        setAfterUrl(outCanvas.toDataURL("image/png"));
        setDimensions(`${msg.width.toLocaleString()} × ${msg.height.toLocaleString()}`);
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
        setMessage(`Inference failed: ${msg.message}. Try WASM if WebGPU ran out of memory, or lower Max res.`);
      }
    };

    worker.onerror = (err) => {
      setStatus("error");
      setBusy(false);
      setProgress(null);
      setMessage(`Worker error: ${err.message || "Failed to run inference worker."}`);
    };
  }

  function restore() {
    const image = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!image || !mask || !fileName || busy) return;

    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting worker…");

    const w = image.width;
    const h = image.height;
    const imageData = image.getContext("2d")!.getImageData(0, 0, w, h);
    const maskData = mask.getContext("2d")!.getImageData(0, 0, w, h);
    const ortPath = new URL("ort/", window.location.href).href;
    const worker = getWorker();

    attachWorkerHandlers(
      worker,
      image,
      "Restoration complete. Drag the divider to compare, or use result as input for another pass."
    );

    const imgBuf = imageData.data.buffer.slice(0);
    const maskBuf = maskData.data.buffer.slice(0);
    worker.postMessage(
      { type: "run", ortPath, engine, width: w, height: h, imageRgba: imgBuf, maskRgba: maskBuf },
      [imgBuf, maskBuf]
    );
  }

  function enhance() {
    const source = showResult && resultCanvasRef.current ? resultCanvasRef.current : imageCanvas.current;
    if (!source || !fileName || busy) return;

    setBusy(true);
    setStatus("loading");
    setProgress(null);
    setMessage("Starting AI enhancer…");

    const w = source.width;
    const h = source.height;
    const imageData = source.getContext("2d")!.getImageData(0, 0, w, h);
    const ortPath = new URL("ort/", window.location.href).href;
    const worker = getWorker();

    attachWorkerHandlers(
      worker,
      source,
      "AI enhancement complete. Drag the divider to compare, or export PNG."
    );

    const imgBuf = imageData.data.buffer.slice(0);
    worker.postMessage(
      { type: "enhance", ortPath, engine, modelKey: enhanceModel, width: w, height: h, imageRgba: imgBuf },
      [imgBuf]
    );
  }

  function useResultAsInput() {
    const res = resultCanvasRef.current;
    const base = imageCanvas.current;
    const mask = maskCanvas.current;
    const overlay = overlayCanvas.current;
    if (!res || !base || !mask || !overlay) return;
    base.width = mask.width = overlay.width = res.width;
    base.height = mask.height = overlay.height = res.height;
    base.getContext("2d")!.drawImage(res, 0, 0);
    const mctx = mask.getContext("2d")!;
    mctx.fillStyle = "white";
    mctx.fillRect(0, 0, mask.width, mask.height);
    historyRef.current = [];
    historyIdxRef.current = -1;
    pushHistory();
    paintOverlay();
    setShowResult(false);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setDimensions(`${res.width.toLocaleString()} × ${res.height.toLocaleString()}`);
    setMessage("Result loaded as new input. Paint a mask or run another pass.");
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
            <label className="engine-select">Max res
              <select value={maxRes} onChange={e => handleMaxResChange(e.target.value as MaxRes)} disabled={busy}>
                <option value="original">Original</option>
                <option value="2048">2048px</option>
                <option value="1024">1024px</option>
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
            <span>Original dimensions preserved in export</span>
          </div>
        </div>

        <div className="controls">
          <div className="brush-control">
            <label htmlFor="brush">Brush / Eraser size <b>{brush}px</b></label>
            <input id="brush" type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} disabled={tool !== "brush" && tool !== "eraser"} />
          </div>
          <div className="control-buttons">
            {showResult && (
              <>
                <button className="subtle" onClick={() => setShowResult(false)} disabled={busy}>Back to editor</button>
                <button className="subtle" onClick={useResultAsInput} disabled={busy}>Use result as input</button>
              </>
            )}
            <label className="engine-select">Enhance
              <select value={enhanceModel} onChange={e => setEnhanceModel(e.target.value as EnhanceModelKey)} disabled={busy}>
                <option value="span1x">1× Fine-Grain (SPAN)</option>
                <option value="span2x">2× Upscale (SPAN)</option>
                <option value="span4x">4× ClearReality (SPAN)</option>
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
        <div><span className="note-number">01</span><strong>Mask precisely</strong><p>Use Brush, Eraser, Box, or Lasso with zoom & pan. Undo/Redo with Ctrl+Z / Ctrl+Y.</p></div>
        <div><span className="note-number">02</span><strong>Non-blocking inference</strong><p>MI-GAN runs in a Web Worker with WebGPU or WASM and caches the model after the first download.</p></div>
        <div><span className="note-number">03</span><strong>Compare & iterate</strong><p>Drag the Before/After divider to inspect repairs, then export PNG or click Use result as input.</p></div>
      </section>
      <footer>MI-GAN is an image-inpainting model. Results are generated estimates, not recovered original pixels.</footer>
    </main>
  );
}

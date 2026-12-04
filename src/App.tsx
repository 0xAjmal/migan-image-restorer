import { useEffect, useRef, useState } from "react";
import * as ort from "onnxruntime-web";

const MODEL_URL = "https://huggingface.co/edgetools/migan/resolve/main/migan_pipeline_v2.onnx";

ort.env.wasm.wasmPaths = new URL("ort/", window.location.href).href;
ort.env.wasm.numThreads = crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1;
ort.env.wasm.proxy = false;

type Engine = "webgpu" | "wasm";
type Status = "idle" | "loading" | "ready" | "running" | "error";

export default function App() {
  const imageCanvas = useRef<HTMLCanvasElement>(null);
  const maskCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef<ort.InferenceSession | null>(null);
  const originalRef = useRef<HTMLImageElement | null>(null);
  const resultRef = useRef<HTMLCanvasElement | null>(null);
  const [fileName, setFileName] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [brush, setBrush] = useState(32);
  const [status, setStatus] = useState<Status>("idle");
  const [message, setMessage] = useState("Open an image to begin.");
  const [engine, setEngine] = useState<Engine>(() => ("gpu" in navigator ? "webgpu" : "wasm"));
  const [showResult, setShowResult] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    return () => { sessionRef.current?.release(); };
  }, []);

  function paintOverlay() {
    const mask = maskCanvas.current;
    const overlay = overlayCanvas.current;
    if (!mask || !overlay) return;
    const ctx = overlay.getContext("2d");
    if (!ctx) return;
    const { width, height } = mask;
    const mctx = mask.getContext("2d", { willReadFrequently: true });
    if (!mctx) return;
    const src = mctx.getImageData(0, 0, width, height);
    const out = ctx.createImageData(width, height);
    for (let i = 0; i < src.data.length; i += 4) {
      if (src.data[i] < 128) {
        out.data[i] = 255; out.data[i + 1] = 65; out.data[i + 2] = 75; out.data[i + 3] = 105;
      }
    }
    ctx.putImageData(out, 0, 0);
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
      const base = imageCanvas.current;
      const mask = maskCanvas.current;
      const overlay = overlayCanvas.current;
      if (!base || !mask || !overlay) return;
      base.width = mask.width = overlay.width = img.naturalWidth;
      base.height = mask.height = overlay.height = img.naturalHeight;
      base.getContext("2d")!.drawImage(img, 0, 0);
      const mctx = mask.getContext("2d")!;
      mctx.fillStyle = "white";
      mctx.fillRect(0, 0, mask.width, mask.height);
      paintOverlay();
      originalRef.current = img;
      resultRef.current = null;
      setShowResult(false);
      setFileName(file.name);
      setDimensions(`${img.naturalWidth.toLocaleString()} × ${img.naturalHeight.toLocaleString()}`);
      setMessage("Paint over the area you want to repair. Red indicates the repair mask.");
      URL.revokeObjectURL(url);
    };
    img.onerror = () => setMessage("Could not decode this image.");
    img.src = url;
  }

  function pointerPosition(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = overlayCanvas.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (canvas.width / rect.width),
      y: (e.clientY - rect.top) * (canvas.height / rect.height)
    };
  }

  const drawing = useRef(false);
  function startDraw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!maskCanvas.current || busy) return;
    drawing.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    draw(e);
  }
  function draw(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const mask = maskCanvas.current!;
    const p = pointerPosition(e);
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "black";
    ctx.beginPath();
    ctx.arc(p.x, p.y, brush / 2, 0, Math.PI * 2);
    ctx.fill();
    paintOverlay();
  }
  function stopDraw() { drawing.current = false; }

  function clearMask() {
    const mask = maskCanvas.current;
    if (!mask) return;
    const ctx = mask.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, mask.width, mask.height);
    paintOverlay();
    setMessage("Mask cleared.");
  }

  async function loadModel(prefer: Engine): Promise<ort.InferenceSession> {
    if (sessionRef.current) return sessionRef.current;
    setStatus("loading");
    setMessage("Downloading MI-GAN model (~28 MB) and initializing the browser runtime…");
    const options: ort.InferenceSession.SessionOptions = {
      graphOptimizationLevel: "all",
      executionProviders: prefer === "webgpu" ? ["webgpu", "wasm"] : ["wasm"]
    };
    const session = await ort.InferenceSession.create(MODEL_URL, options);
    sessionRef.current = session;
    setStatus("ready");
    return session;
  }

  async function restore() {
    const image = imageCanvas.current;
    const mask = maskCanvas.current;
    if (!image || !mask || !originalRef.current || busy) return;
    setBusy(true);
    setStatus("running");
    try {
      const session = await loadModel(engine);
      const w = image.width, h = image.height;
      const imageData = image.getContext("2d")!.getImageData(0, 0, w, h);
      const maskData = mask.getContext("2d")!.getImageData(0, 0, w, h);
      // The published MI-GAN pipeline expects uint8 NCHW RGB and a uint8 NCHW mask.
      // Mask polarity: 0 = inpaint; 255 = preserve.
      const rgb = new Uint8Array(3 * w * h);
      const m = new Uint8Array(w * h);
      for (let p = 0; p < w * h; p++) {
        rgb[p] = imageData.data[p * 4];
        rgb[w * h + p] = imageData.data[p * 4 + 1];
        rgb[2 * w * h + p] = imageData.data[p * 4 + 2];
        m[p] = maskData.data[p * 4] < 128 ? 0 : 255;
      }
      setMessage(`Running MI-GAN on ${w.toLocaleString()} × ${h.toLocaleString()} pixels… Large images may take longer or exceed available GPU memory.`);
      const feeds: Record<string, ort.Tensor> = {
        image: new ort.Tensor("uint8", rgb, [1, 3, h, w]),
        mask: new ort.Tensor("uint8", m, [1, 1, h, w])
      };
      const output = await session.run(feeds);
      const outputName = session.outputNames.includes("result") ? "result" : session.outputNames[0];
      const tensor = output[outputName];
      const data = tensor.data as Uint8Array;
      const outCanvas = document.createElement("canvas");
      outCanvas.width = w; outCanvas.height = h;
      const outCtx = outCanvas.getContext("2d")!;
      const out = outCtx.createImageData(w, h);
      for (let p = 0; p < w * h; p++) {
        out.data[p * 4] = data[p];
        out.data[p * 4 + 1] = data[w * h + p];
        out.data[p * 4 + 2] = data[2 * w * h + p];
        out.data[p * 4 + 3] = 255;
      }
      outCtx.putImageData(out, 0, 0);
      resultRef.current = outCanvas;
      setShowResult(true);
      setStatus("ready");
      setMessage("Restoration complete. Compare the result, then export it as PNG.");
    } catch (err) {
      console.error(err);
      setStatus("error");
      const detail = err instanceof Error ? err.message : String(err);
      setMessage(`Inference failed: ${detail}. Try WASM if WebGPU ran out of memory, or use a smaller image.`);
    } finally {
      setBusy(false);
    }
  }

  function download() {
    const canvas = resultRef.current;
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

  function resetPreview() {
    setShowResult(false);
    setMessage("Showing original image and repair mask.");
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand"><div className="brand-mark">M</div><div><strong>MI-GAN</strong><span>IMAGE RESTORER</span></div></div>
        <div className="local-pill"><i /> LOCAL INFERENCE</div>
      </header>

      <section className="hero">
        <div className="eyebrow">AI INPAINTING WORKSPACE</div>
        <h1>Restore the image.<br /><em>Keep the resolution.</em></h1>
        <p>Repair selected areas in your images with MI-GAN, directly in your browser. Your source image stays on your device.</p>
      </section>

      <section className="workspace">
        <div className="toolbar">
          <div className="file-control">
            <button className="primary" onClick={() => fileRef.current?.click()}>＋ Open image</button>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/bmp" hidden onChange={e => openImage(e.target.files?.[0])} />
            <div className="file-meta"><strong>{fileName || "No image selected"}</strong><span>{dimensions || "PNG · JPG · WEBP"}</span></div>
          </div>
          <div className="tool-actions">
            <label className="engine-select">Engine
              <select value={engine} onChange={e => { sessionRef.current?.release(); sessionRef.current = null; setEngine(e.target.value as Engine); }} disabled={busy}>
                <option value="webgpu">WebGPU (preferred)</option>
                <option value="wasm">WASM (compatibility)</option>
              </select>
            </label>
            <button className="subtle" onClick={clearMask} disabled={!fileName || busy}>Clear mask</button>
          </div>
        </div>

        <div className="canvas-frame">
          <div className="canvas-head"><span>{showResult ? "RESTORED PREVIEW" : "EDITOR · PAINT THE REPAIR AREA"}</span><span>{dimensions}</span></div>
          <div className="canvas-stage"
            onDragOver={e => e.preventDefault()}
            onDrop={e => { e.preventDefault(); openImage(e.dataTransfer.files?.[0]); }}
          >
            <canvas ref={maskCanvas} hidden />
            <canvas ref={imageCanvas} className="base-canvas" style={{ display: showResult ? "none" : "block" }} />
            {showResult && resultRef.current && <img className="result-image" src={resultRef.current.toDataURL("image/png")} alt="Restored result" />}
            <canvas
              ref={overlayCanvas}
              className="overlay-canvas"
              style={{ display: fileName && !showResult ? "block" : "none" }}
              onPointerDown={startDraw}
              onPointerMove={draw}
              onPointerUp={stopDraw}
              onPointerCancel={stopDraw}
              onLostPointerCapture={stopDraw}
            />
            {!fileName && <div className="empty-state"><div className="upload-icon">↥</div><strong>Drop an image into your workspace</strong><span>or use Open image above</span></div>}
          </div>
          <div className="canvas-foot"><span><i className="red-dot" /> Repair mask</span><span>Original dimensions preserved in export</span></div>
        </div>

        <div className="controls">
          <div className="brush-control"><label htmlFor="brush">Brush size <b>{brush}px</b></label><input id="brush" type="range" min="4" max="160" value={brush} onChange={e => setBrush(Number(e.target.value))} /></div>
          <div className="control-buttons">
            {showResult && <button className="subtle" onClick={resetPreview}>Back to editor</button>}
            <button className="primary run-button" onClick={restore} disabled={!fileName || busy}>{busy ? "Restoring…" : "✦ Restore selection"}</button>
            <button className="export-button" onClick={download} disabled={!resultRef.current}>↓ Export PNG</button>
          </div>
        </div>
        <div className={`status-line ${status === "error" ? "error" : ""}`}><span className="status-dot" />{message}</div>
      </section>

      <section className="notes">
        <div><span className="note-number">01</span><strong>Paint the mask</strong><p>Red areas are replaced. Use a slightly larger brush to include soft edges around the damaged region.</p></div>
        <div><span className="note-number">02</span><strong>Run MI-GAN</strong><p>Inference runs locally with WebGPU or the WASM fallback. The model downloads on first use.</p></div>
        <div><span className="note-number">03</span><strong>Export full size</strong><p>The output canvas uses the original image width and height. Inspect fine details before relying on the repair.</p></div>
      </section>
      <footer>MI-GAN is an image-inpainting model. Results are generated estimates, not recovered original pixels.</footer>
    </main>
  );
}

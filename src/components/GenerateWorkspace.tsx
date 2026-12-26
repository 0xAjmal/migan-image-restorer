import { useEffect, useRef, useState } from "react";
import type { InferenceEngine } from "../types/inference";
import { formatCacheSize } from "../utils/modelCache";
import {
  NITRO_ASSETS,
  NITRO_EXAMPLE_PROMPTS,
  NITRO_HF_REPO,
  NITRO_RESOLUTION,
  NITRO_STEP_OPTIONS,
  NITRO_STYLE_PRESETS,
  NITRO_TOTAL_BYTES
} from "../utils/nitroConfig";

interface GenerateWorkspaceProps {
  defaultEngine: InferenceEngine;
  onOpenInEditor: (file: File) => void;
}

interface NitroResultMeta {
  width: number;
  height: number;
  engineUsed: InferenceEngine;
  vaeEngineUsed: InferenceEngine;
  ditMs: number;
  decodeMs: number;
  elapsedMs: number;
  matchedTokens: number;
  matchedWholeWords: number;
  unmatchedWords: string[];
  blob: Blob;
}

export function GenerateWorkspace({ defaultEngine, onOpenInEditor }: GenerateWorkspaceProps) {
  const [prompt, setPrompt] = useState<string>(NITRO_EXAMPLE_PROMPTS[0]);
  const [stylePreset, setStylePreset] = useState<string>("none");
  const [steps, setSteps] = useState<number>(4);
  const [seed, setSeed] = useState<number>(42);
  const [seedLocked, setSeedLocked] = useState<boolean>(false);
  const [engine, setEngine] = useState<InferenceEngine>(defaultEngine);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<NitroResultMeta | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, []);

  const ensureWorker = (): Worker => {
    if (!workerRef.current) {
      const worker = new Worker(new URL("../worker/nitroWorker.ts", import.meta.url), {
        type: "module"
      });
      worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        if (msg.requestId !== reqIdRef.current) return;

        if (msg.type === "progress") {
          setStatusMessage(msg.message ?? "Working...");
          setProgressPct(typeof msg.pct === "number" ? msg.pct : null);
          return;
        }

        if (msg.type === "error") {
          setRunning(false);
          setStatusMessage(null);
          setProgressPct(null);
          setErrorMsg(msg.message || "Generation failed.");
          return;
        }

        if (msg.type === "result") {
          const {
            width,
            height,
            rgba,
            engineUsed,
            vaeEngineUsed,
            ditMs,
            decodeMs,
            elapsedMs,
            matchedTokens,
            matchedWholeWords,
            unmatchedWords
          } = msg;
          const canvas = canvasRef.current;
          if (canvas) {
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
              ctx.putImageData(imgData, 0, 0);
            }
            canvas.toBlob(blob => {
              setRunning(false);
              setStatusMessage(null);
              setProgressPct(null);
              if (blob) {
                setResult({
                  width,
                  height,
                  engineUsed,
                  vaeEngineUsed: vaeEngineUsed ?? engineUsed,
                  ditMs: typeof ditMs === "number" ? ditMs : elapsedMs,
                  decodeMs: typeof decodeMs === "number" ? decodeMs : 0,
                  elapsedMs,
                  matchedTokens,
                  matchedWholeWords,
                  unmatchedWords: Array.isArray(unmatchedWords) ? unmatchedWords : [],
                  blob
                });
              } else {
                setErrorMsg("Failed to encode generated image.");
              }
            }, "image/png");
          } else {
            setRunning(false);
            setStatusMessage(null);
            setProgressPct(null);
          }
        }
      };
      worker.onerror = err => {
        setRunning(false);
        setStatusMessage(null);
        setProgressPct(null);
        setErrorMsg(err.message || "Nitro-E worker error.");
      };
      workerRef.current = worker;
    }
    return workerRef.current;
  };

  const handleGenerate = () => {
    const trimmed = prompt.trim();
    if (!trimmed) {
      setErrorMsg("Enter a prompt first.");
      return;
    }
    const preset = NITRO_STYLE_PRESETS.find(p => p.id === stylePreset);
    const effectivePrompt =
      preset && preset.suffix && !trimmed.toLowerCase().includes(preset.id)
        ? `${trimmed}${preset.suffix}`
        : trimmed;
    const effectiveSeed = seedLocked ? seed : Number.isFinite(seed) ? Math.floor(seed) : 42;
    setErrorMsg(null);
    setRunning(true);
    setProgressPct(null);
    setStatusMessage("Starting Nitro-E generator...");
    const requestId = reqIdRef.current + 1;
    reqIdRef.current = requestId;
    ensureWorker().postMessage({
      type: "generate",
      requestId,
      prompt: effectivePrompt,
      seed: effectiveSeed,
      steps,
      engine
    });
  };

  const handleCancel = () => {
    if (!running) return;
    workerRef.current?.postMessage({ type: "cancel", requestId: reqIdRef.current });
    reqIdRef.current += 1;
    setRunning(false);
    setStatusMessage(null);
    setProgressPct(null);
  };

  const handleRandomSeed = () => {
    setSeed(Math.floor(Math.random() * 1_000_000));
  };

  const handleDownload = () => {
    if (!result) return;
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nitro-e-${seed}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleOpenInEditor = () => {
    if (!result) return;
    const file = new File([result.blob], `nitro-e-${seed}.png`, { type: "image/png" });
    onOpenInEditor(file);
  };

  return (
    <div className="studio-body" role="main" aria-label="Text-to-Image Generator">
      <div className="studio-main">
        <div className="canvas-frame">
          <div className="canvas-head">
            <span>GENERATE · NITRO-E 512PX</span>
            <div className="head-right">
              <span>
                {NITRO_RESOLUTION} × {NITRO_RESOLUTION} · 4 steps · On-device
              </span>
            </div>
          </div>

          <div
            className="canvas-stage"
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "18px"
            }}
          >
            <div
              style={{
                position: "relative",
                width: "min(480px, 100%)",
                maxHeight: "100%",
                aspectRatio: "1 / 1",
                borderRadius: "10px",
                border: "1px solid var(--border-decorative)",
                background: "var(--surface-panel)",
                overflow: "hidden",
                display: "flex",
                alignItems: "center",
                justifyContent: "center"
              }}
            >
              <canvas
                ref={canvasRef}
                width={NITRO_RESOLUTION}
                height={NITRO_RESOLUTION}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  display: result ? "block" : "none"
                }}
              />
              {!result && !running && (
                <div
                  style={{
                    textAlign: "center",
                    padding: "24px",
                    color: "var(--text-muted)",
                    fontSize: "12px",
                    lineHeight: 1.5,
                    maxWidth: "300px"
                  }}
                >
                  <div
                    style={{
                      fontFamily: "Manrope, sans-serif",
                      fontWeight: 700,
                      fontSize: "13px",
                      color: "var(--text-heading)",
                      marginBottom: "6px"
                    }}
                  >
                    On-device Nitro-E Generator
                  </div>
                  <div>
                    Generates 512×512 images locally using a 4-step DiT (Q4) and compact 4.3 MB
                    lookup table instead of the 2.4 GB text encoder.
                  </div>
                </div>
              )}
              {running && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    background: "rgba(11, 15, 21, 0.78)",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "10px",
                    padding: "20px",
                    textAlign: "center"
                  }}
                >
                  <div
                    style={{
                      color: "var(--text-primary)",
                      fontSize: "12px",
                      fontWeight: 600
                    }}
                  >
                    {statusMessage ?? "Generating..."}
                  </div>
                  {progressPct !== null && (
                    <div
                      style={{
                        width: "220px",
                        height: "6px",
                        borderRadius: "999px",
                        background: "var(--surface-input)",
                        overflow: "hidden"
                      }}
                    >
                      <div
                        style={{
                          width: `${progressPct}%`,
                          height: "100%",
                          background: "var(--accent-primary)",
                          transition: "width 120ms ease"
                        }}
                      />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="canvas-foot">
            <span>
              {result
                ? `DiT: ${(result.ditMs / 1000).toFixed(1)}s (${result.engineUsed.toUpperCase()}) · Decode: ${(result.decodeMs / 1000).toFixed(1)}s (${result.vaeEngineUsed.toUpperCase()}) · ${result.matchedTokens} LUT tokens (${result.matchedWholeWords} whole-word)`
                : `First run downloads ${formatCacheSize(NITRO_TOTAL_BYTES)} from ${NITRO_HF_REPO} (SHA-256 verified)`}
            </span>
            {result && result.unmatchedWords.length > 0 && (
              <span style={{ color: "var(--status-warning-text)" }}>
                Skipped OOV: {result.unmatchedWords.slice(0, 6).join(", ")}
              </span>
            )}
          </div>
        </div>
      </div>

      <aside className="inspector" aria-label="Generator settings">
        <div className="insp-scroll">
          <div className="insp-section">
            <div className="insp-title">PROMPT</div>
            <textarea
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              rows={4}
              placeholder="Describe the image to generate..."
              disabled={running}
              style={{
                width: "100%",
                resize: "vertical",
                borderRadius: "7px",
                border: "1px solid var(--border-control)",
                background: "var(--surface-input)",
                color: "var(--text-bright)",
                padding: "8px 10px",
                fontSize: "12px",
                lineHeight: 1.45,
                fontFamily: "inherit"
              }}
            />
            <div className="tool-pills tool-pills-2">
              {NITRO_EXAMPLE_PROMPTS.map((sample, idx) => (
                <button
                  key={sample}
                  type="button"
                  className="subtle small-btn"
                  disabled={running}
                  onClick={() => setPrompt(sample)}
                  title={sample}
                >
                  Example {idx + 1}
                </button>
              ))}
            </div>
            <div className="insp-title">STYLE PRESET</div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "5px" }}>
              {NITRO_STYLE_PRESETS.map(p => (
                <button
                  key={p.id}
                  type="button"
                  className={stylePreset === p.id ? "primary small-btn" : "subtle small-btn"}
                  disabled={running}
                  onClick={() => setStylePreset(p.id)}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          <div className="insp-section">
            <div className="insp-title">GENERATION SETTINGS</div>
            <label className="slider-field">
              <span>Execution Engine</span>
              <select
                value={engine}
                onChange={e => setEngine(e.target.value as InferenceEngine)}
                disabled={running}
              >
                <option value="webgpu">WebGPU (DiT + MP16 decoder)</option>
                <option value="wasm">WASM (CPU fallback)</option>
              </select>
            </label>
            <label className="slider-field">
              <span>Sampling Steps ({steps})</span>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
                {NITRO_STEP_OPTIONS.map(opt => (
                  <button
                    key={opt}
                    type="button"
                    className={steps === opt ? "primary small-btn" : "subtle small-btn"}
                    disabled={running}
                    onClick={() => setSteps(opt)}
                  >
                    {opt} steps
                  </button>
                ))}
              </div>
            </label>
            <label className="slider-field">
              <span>Seed</span>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  type="number"
                  value={seed}
                  onChange={e => setSeed(Number(e.target.value))}
                  disabled={running || seedLocked}
                  style={{ flex: 1, minWidth: 0 }}
                />
                <button
                  type="button"
                  className={seedLocked ? "primary small-btn" : "subtle small-btn"}
                  disabled={running}
                  onClick={() => setSeedLocked(v => !v)}
                  title="Lock seed for reproducible edits"
                >
                  {seedLocked ? "Locked" : "Lock"}
                </button>
                <button
                  type="button"
                  className="subtle small-btn"
                  disabled={running || seedLocked}
                  onClick={handleRandomSeed}
                >
                  Random
                </button>
              </div>
            </label>
            <div style={{ fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.4 }}>
              Nitro-E is CFG-distilled (guidance_scale = 0), so negative prompts have no effect.
            </div>
          </div>

          <div className="insp-section">
            <div className="insp-title">MODEL BUNDLE</div>
            <div
              style={{
                fontSize: "11px",
                color: "var(--text-muted)",
                lineHeight: 1.55,
                display: "flex",
                flexDirection: "column",
                gap: "2px"
              }}
            >
              <div>• {NITRO_ASSETS.dit.label}</div>
              <div>• {NITRO_ASSETS.vae.label}</div>
              <div>• {NITRO_ASSETS.lutBin.label}</div>
              <div>• {NITRO_ASSETS.tokenizer.label}</div>
              <div style={{ marginTop: "4px", color: "var(--text-secondary)" }}>
                Cached locally: {formatCacheSize(NITRO_TOTAL_BYTES)}
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="insp-section" style={{ borderColor: "var(--status-error-text)" }}>
              <div style={{ fontSize: "11px", color: "var(--status-error-text)", lineHeight: 1.4 }}>
                {errorMsg}
              </div>
            </div>
          )}
        </div>

        <div className="insp-actions">
          {result && !running && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "6px" }}>
              <button type="button" className="subtle small-btn" onClick={handleDownload}>
                Download PNG
              </button>
              <button type="button" className="subtle small-btn" onClick={handleOpenInEditor}>
                Open in Editor
              </button>
            </div>
          )}
          {running ? (
            <button type="button" className="subtle" onClick={handleCancel}>
              Cancel Generation
            </button>
          ) : (
            <button type="button" className="primary" onClick={handleGenerate}>
              ✦ Generate 512×512
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

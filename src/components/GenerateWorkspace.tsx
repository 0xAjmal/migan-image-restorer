import { useEffect, useRef, useState } from "react";
import type { InferenceEngine } from "../types/inference";
import { formatCacheSize } from "../utils/modelCache";
import {
  NITRO_ASSETS,
  NITRO_EXAMPLE_PROMPTS,
  NITRO_HF_REPO,
  NITRO_RESOLUTION,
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
  elapsedMs: number;
  matchedTokens: number;
  matchedWholeWords: number;
  unmatchedWords: string[];
  blob: Blob;
}

export function GenerateWorkspace({ defaultEngine, onOpenInEditor }: GenerateWorkspaceProps) {
  const [prompt, setPrompt] = useState<string>(NITRO_EXAMPLE_PROMPTS[0]);
  const [seed, setSeed] = useState<number>(42);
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
          const { width, height, rgba, engineUsed, elapsedMs, matchedTokens, matchedWholeWords, unmatchedWords } = msg;
          const canvas = canvasRef.current;
          if (canvas) {
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
              ctx.putImageData(imgData, 0, 0);
            }
            canvas.toBlob(
              blob => {
                setRunning(false);
                setStatusMessage(null);
                setProgressPct(null);
                if (blob) {
                  setResult({
                    width,
                    height,
                    engineUsed,
                    elapsedMs,
                    matchedTokens,
                    matchedWholeWords,
                    unmatchedWords: Array.isArray(unmatchedWords) ? unmatchedWords : [],
                    blob
                  });
                } else {
                  setErrorMsg("Failed to encode generated image.");
                }
              },
              "image/png"
            );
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
    setErrorMsg(null);
    setRunning(true);
    setProgressPct(null);
    setStatusMessage("Starting Nitro-E WebGPU generator...");
    const requestId = reqIdRef.current + 1;
    reqIdRef.current = requestId;
    ensureWorker().postMessage({
      type: "generate",
      requestId,
      prompt: trimmed,
      seed: Number.isFinite(seed) ? Math.floor(seed) : 42,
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
    <div className="workspace" role="main" aria-label="Text-to-Image Generator">
      <div className="stage">
        <div className="stage-header">
          <div className="stage-title">GENERATE · NITRO-E 512PX</div>
          <div className="stage-meta">
            {NITRO_RESOLUTION} × {NITRO_RESOLUTION} · 4 steps · On-device
          </div>
        </div>

        <div
          className="stage-body"
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "24px",
            minHeight: "420px"
          }}
        >
          <div
            style={{
              position: "relative",
              width: "min(512px, 100%)",
              aspectRatio: "1 / 1",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--border)",
              background: "var(--surface-2)",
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
                  color: "var(--muted)",
                  fontSize: "13px",
                  maxWidth: "320px"
                }}
              >
                <div style={{ fontWeight: 600, color: "var(--text)", marginBottom: "6px" }}>
                  Experimental Nitro-E Generator
                </div>
                <div>
                  Runs locally via WebGPU (with automatic WASM fallback) using a compact 4.3 MB
                  lookup table instead of the 2.4 GB Llama text encoder.
                </div>
              </div>
            )}
            {running && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  background: "rgba(10, 12, 16, 0.72)",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "10px",
                  padding: "20px",
                  textAlign: "center"
                }}
              >
                <div style={{ color: "var(--text)", fontSize: "13px", fontWeight: 600 }}>
                  {statusMessage ?? "Generating..."}
                </div>
                {progressPct !== null && (
                  <div
                    style={{
                      width: "220px",
                      height: "6px",
                      borderRadius: "999px",
                      background: "var(--surface-3)",
                      overflow: "hidden"
                    }}
                  >
                    <div
                      style={{
                        width: `${progressPct}%`,
                        height: "100%",
                        background: "var(--accent)",
                        transition: "width 120ms ease"
                      }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="stage-footer">
          <span>
            {result
              ? `Generated in ${(result.elapsedMs / 1000).toFixed(1)}s on ${result.engineUsed.toUpperCase()} · ${result.matchedTokens} LUT tokens (${result.matchedWholeWords} whole-word)`
              : `First run downloads ${formatCacheSize(NITRO_TOTAL_BYTES)} from ${NITRO_HF_REPO} (SHA-256 verified & cached)`}
          </span>
          {result && result.unmatchedWords.length > 0 && (
            <span>Skipped OOV: {result.unmatchedWords.slice(0, 6).join(", ")}</span>
          )}
        </div>
      </div>

      <aside className="inspector" aria-label="Generator settings">
        <div className="inspector-scroll">
          <div className="panel-card">
            <div className="panel-title">Prompt</div>
            <textarea
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              rows={4}
              placeholder="Describe the image to generate..."
              disabled={running}
              style={{
                width: "100%",
                resize: "vertical",
                borderRadius: "var(--radius-sm)",
                border: "1px solid var(--border)",
                background: "var(--surface-2)",
                color: "var(--text)",
                padding: "8px 10px",
                fontSize: "13px",
                fontFamily: "inherit"
              }}
            />
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginTop: "8px" }}>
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
          </div>

          <div className="panel-card">
            <div className="panel-title">Generation Settings</div>
            <label className="field-row">
              <span>Engine</span>
              <select
                value={engine}
                onChange={e => setEngine(e.target.value as InferenceEngine)}
                disabled={running}
              >
                <option value="webgpu">WebGPU (recommended)</option>
                <option value="wasm">WASM (CPU fallback)</option>
              </select>
            </label>
            <label className="field-row" style={{ marginTop: "8px" }}>
              <span>Seed</span>
              <div style={{ display: "flex", gap: "6px" }}>
                <input
                  type="number"
                  value={seed}
                  onChange={e => setSeed(Number(e.target.value))}
                  disabled={running}
                  style={{ width: "100px" }}
                />
                <button
                  type="button"
                  className="subtle small-btn"
                  disabled={running}
                  onClick={handleRandomSeed}
                >
                  Random
                </button>
              </div>
            </label>
          </div>

          <div className="panel-card">
            <div className="panel-title">Compact Model Bundle</div>
            <div style={{ fontSize: "12px", color: "var(--muted)", lineHeight: 1.5 }}>
              <div>• {NITRO_ASSETS.dit.label}</div>
              <div>• {NITRO_ASSETS.vae.label}</div>
              <div>• {NITRO_ASSETS.lutBin.label}</div>
              <div>• {NITRO_ASSETS.tokenizer.label}</div>
              <div style={{ marginTop: "6px", color: "var(--text)" }}>
                Total first download: {formatCacheSize(NITRO_TOTAL_BYTES)} (cached locally)
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="panel-card" style={{ borderColor: "var(--danger)" }}>
              <div style={{ fontSize: "12px", color: "var(--danger)" }}>{errorMsg}</div>
            </div>
          )}
        </div>

        <div className="inspector-footer" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {result && !running && (
            <div style={{ display: "flex", gap: "8px" }}>
              <button type="button" className="subtle" style={{ flex: 1 }} onClick={handleDownload}>
                Download PNG
              </button>
              <button
                type="button"
                className="subtle"
                style={{ flex: 1 }}
                onClick={handleOpenInEditor}
              >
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

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { WorkspaceTab } from "../types/document";
import type { InferenceEngine } from "../types/inference";
import { getClipboardErrorMessage, writeCanvasToClipboard } from "../utils/clipboard";
import { formatCacheSize } from "../utils/modelCache";
import {
  NITRO_ASSETS,
  NITRO_HF_REPO,
  NITRO_PROMPT_PRESETS,
  NITRO_RESOLUTION,
  NITRO_SCHEDULER,
  NITRO_SEQ_LEN,
  NITRO_STEP_OPTIONS,
  NITRO_STYLE_PRESETS,
  NITRO_TOTAL_BYTES,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/nitroConfig";
import { estimatePromptTokens } from "../utils/nitroLut";
import { formatPrimaryShortcut } from "../utils/platform";
import { embedPngParametersBlob } from "../utils/pngMetadata";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";

export type GenerateHandoffTab = Extract<
  WorkspaceTab,
  "enhance" | "expand" | "cutout" | "edit" | "restore"
>;

export interface GenerateHandoffAction {
  tab: GenerateHandoffTab;
  label: string;
  workspaceLabel: string;
  accent?: boolean;
}

export const GENERATE_HANDOFF_ACTIONS: readonly GenerateHandoffAction[] = [
  { tab: "enhance", label: "Upscale", workspaceLabel: WORKSPACE_TAB_LABELS.enhance, accent: true },
  { tab: "expand", label: "Outpaint", workspaceLabel: WORKSPACE_TAB_LABELS.expand },
  { tab: "cutout", label: "Cutout", workspaceLabel: WORKSPACE_TAB_LABELS.cutout },
  { tab: "edit", label: "Edit", workspaceLabel: WORKSPACE_TAB_LABELS.edit },
  { tab: "restore", label: "Restore", workspaceLabel: WORKSPACE_TAB_LABELS.restore }
];

export type CopyFeedbackState = "idle" | "copying" | "copied";

export interface GenerateHandoffDockProps {
  onHandoff: (targetTab: GenerateHandoffTab) => void;
  onCopy: () => void;
  onDownload: () => void;
  copyState: CopyFeedbackState;
  copyError: string | null;
}

export function GenerateHandoffDock({
  onHandoff,
  onCopy,
  onDownload,
  copyState,
  copyError
}: GenerateHandoffDockProps) {
  return (
    <div className="generate-handoff-wrap">
      <div
        className="generate-handoff-dock"
        role="toolbar"
        aria-label="Post-generation actions"
      >
        {GENERATE_HANDOFF_ACTIONS.map(action => (
          <button
            key={action.tab}
            type="button"
            className={`generate-handoff-btn${action.accent ? " generate-handoff-btn--accent" : ""}`}
            onClick={() => onHandoff(action.tab)}
            title={`Open generated image in ${action.workspaceLabel}`}
          >
            {action.label}
          </button>
        ))}
        <span className="generate-handoff-divider" aria-hidden="true" />
        <button
          type="button"
          className={`generate-handoff-btn copy-action-btn${copyState === "copied" ? " copied" : ""}`}
          onClick={onCopy}
          disabled={copyState === "copying"}
        >
          {copyState === "copied" ? "Copied" : copyState === "copying" ? "Copying…" : "Copy"}
        </button>
        <button
          type="button"
          className="generate-handoff-btn"
          onClick={onDownload}
        >
          Download PNG
        </button>
      </div>
      {copyState === "copied" && !copyError && (
        <div
          className="generate-handoff-feedback is-success"
          role="status"
          aria-live="polite"
        >
          Copied PNG to clipboard.
        </div>
      )}
      {copyError && (
        <div
          className="generate-handoff-feedback is-error"
          role="alert"
        >
          {copyError}
        </div>
      )}
    </div>
  );
}

interface GenerateWorkspaceProps {
  defaultEngine: InferenceEngine;
  onHandoffToWorkspace: (file: File, targetTab: GenerateHandoffTab) => void;
}

interface NitroResultMeta {
  seed: number;
  steps: number;
  prompt: string;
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

const COPY_CONFIRM_MS = 2500;
export const NITRO_SEED_MAX = 1_000_000;

export function generateRandomSeed(randomFn: () => number = Math.random): number {
  return Math.floor(randomFn() * NITRO_SEED_MAX);
}

export function resolveRunSeed(
  currentSeed: number,
  seedLocked: boolean,
  randomFn: () => number = Math.random
): number {
  if (seedLocked && Number.isFinite(currentSeed)) {
    return Math.max(0, Math.floor(currentSeed));
  }
  return generateRandomSeed(randomFn);
}

export function shouldTriggerPromptSubmit(
  event: { key: string; ctrlKey: boolean; metaKey: boolean },
  running: boolean
): boolean {
  return !running && event.key === "Enter" && (event.ctrlKey || event.metaKey);
}

export function GenerateWorkspace({ defaultEngine, onHandoffToWorkspace }: GenerateWorkspaceProps) {
  const [prompt, setPrompt] = useState<string>(NITRO_PROMPT_PRESETS[0].prompt);
  const [steps, setSteps] = useState<number>(NITRO_SCHEDULER.steps);
  const [seed, setSeed] = useState<number>(() => generateRandomSeed());
  const [seedLocked, setSeedLocked] = useState<boolean>(false);
  const [engine, setEngine] = useState<InferenceEngine>(defaultEngine);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<NitroResultMeta | null>(null);
  const [copyState, setCopyState] = useState<CopyFeedbackState>("idle");
  const [copyError, setCopyError] = useState<string | null>(null);
  const [preRunOovWords, setPreRunOovWords] = useState<string[]>([]);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const validateReqIdRef = useRef<number>(0);
  const pendingRunRef = useRef<{
    requestId: number;
    seed: number;
    steps: number;
    prompt: string;
  } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);

  const clearCopyFeedback = () => {
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    setCopyState("idle");
    setCopyError(null);
  };

  const tokenEstimate = useMemo(() => estimatePromptTokens(prompt, NITRO_SEQ_LEN), [prompt]);
  const submitShortcutLabel = useMemo(() => formatPrimaryShortcut("Enter"), []);

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        window.clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = null;
      }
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

        if (msg.type === "promptValidation") {
          if (msg.requestId !== validateReqIdRef.current) return;
          if (msg.available && Array.isArray(msg.unmatchedWords)) {
            setPreRunOovWords(msg.unmatchedWords);
          } else {
            setPreRunOovWords([]);
          }
          return;
        }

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
            seed: resultSeedFromWorker,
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
          const pending =
            pendingRunRef.current?.requestId === msg.requestId ? pendingRunRef.current : null;
          const resolvedSeed =
            typeof resultSeedFromWorker === "number" && Number.isFinite(resultSeedFromWorker)
              ? Math.floor(resultSeedFromWorker)
              : (pending?.seed ?? 0);
          const resolvedPrompt = pending?.prompt ?? "";
          const resolvedSteps = pending?.steps ?? NITRO_SCHEDULER.steps;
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
                  seed: resolvedSeed,
                  steps: resolvedSteps,
                  prompt: resolvedPrompt,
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

  useEffect(() => {
    if (running || typeof Worker === "undefined") return;
    const trimmed = prompt.trim();
    if (!trimmed) {
      setPreRunOovWords([]);
      return;
    }
    const timer = window.setTimeout(() => {
      const requestId = validateReqIdRef.current + 1;
      validateReqIdRef.current = requestId;
      ensureWorker().postMessage({
        type: "validatePrompt",
        requestId,
        prompt: trimmed
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [prompt, running]);

  const handleGenerate = () => {
    if (running) return;
    const trimmed = prompt.trim();
    if (!trimmed) {
      setErrorMsg("Enter a prompt first.");
      return;
    }
    clearCopyFeedback();
    const runSeed = resolveRunSeed(seed, seedLocked);
    if (!seedLocked) {
      setSeed(runSeed);
    }
    setErrorMsg(null);
    setRunning(true);
    setProgressPct(null);
    setStatusMessage("Starting Nitro-E generator...");
    const requestId = reqIdRef.current + 1;
    reqIdRef.current = requestId;
    pendingRunRef.current = { requestId, seed: runSeed, steps, prompt: trimmed };
    ensureWorker().postMessage({
      type: "generate",
      requestId,
      prompt: trimmed,
      seed: runSeed,
      steps,
      engine
    });
  };

  const handlePromptKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (shouldTriggerPromptSubmit(e, running)) {
      e.preventDefault();
      handleGenerate();
    }
  };

  const handleCancel = () => {
    if (!running) return;
    workerRef.current?.postMessage({ type: "cancel", requestId: reqIdRef.current });
    reqIdRef.current += 1;
    pendingRunRef.current = null;
    setRunning(false);
    setStatusMessage(null);
    setProgressPct(null);
  };

  const handleRandomSeed = () => {
    setSeed(generateRandomSeed());
  };

  const handleSeedInputChange = (rawValue: string) => {
    const parsed = Number(rawValue);
    setSeed(Number.isFinite(parsed) ? Math.max(0, Math.floor(parsed)) : 0);
    setSeedLocked(true);
  };

  const handleToggleStyle = (suffix: string) => {
    setPrompt(prev => toggleStyleInPrompt(prev, suffix));
  };

  const handleDownload = async () => {
    if (!result) return;
    const exportBlob = await embedPngParametersBlob(result.blob, {
      prompt: result.prompt,
      steps: result.steps,
      seed: result.seed,
      width: result.width,
      height: result.height,
      model: NITRO_HF_REPO
    });
    const url = URL.createObjectURL(exportBlob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `nitro-e-${result.seed}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleHandoff = (targetTab: GenerateHandoffTab) => {
    if (!result) return;
    const file = new File([result.blob], `nitro-e-${result.seed}.png`, { type: "image/png" });
    onHandoffToWorkspace(file, targetTab);
  };

  const handleCopyImage = async () => {
    const canvas = canvasRef.current;
    if (!result || !canvas || copyState === "copying") return;
    if (copyResetTimerRef.current !== null) {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
    setCopyError(null);
    setCopyState("copying");
    try {
      await writeCanvasToClipboard(canvas);
      setCopyState("copied");
      copyResetTimerRef.current = window.setTimeout(() => {
        copyResetTimerRef.current = null;
        setCopyState("idle");
      }, COPY_CONFIRM_MS);
    } catch (err) {
      setCopyState("idle");
      setCopyError(
        getClipboardErrorMessage(err, "Could not copy image to clipboard. Use Download PNG to save a file.")
      );
    }
  };

  return (
    <div className="studio-body" role="main" aria-label="Text-to-Image Generator">
      <div className="studio-main">
        <div className="canvas-frame">
          <div className="canvas-head">
            <span>GENERATE · NITRO-E 512PX</span>
            <div className="head-right">
              <span>
                {NITRO_RESOLUTION} × {NITRO_RESOLUTION} · {steps} steps · On-device
              </span>
            </div>
          </div>

          <div className="canvas-stage generate-stage">
            <div className="generate-canvas-box">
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
            {result && !running && (
              <GenerateHandoffDock
                onHandoff={handleHandoff}
                onCopy={() => {
                  void handleCopyImage();
                }}
                onDownload={() => {
                  void handleDownload();
                }}
                copyState={copyState}
                copyError={copyError}
              />
            )}
          </div>

          <div className="canvas-foot">
            <span>
              {result
                ? `DiT: ${(result.ditMs / 1000).toFixed(1)}s (${result.engineUsed.toUpperCase()}) · Decode: ${(result.decodeMs / 1000).toFixed(1)}s (${result.vaeEngineUsed.toUpperCase()}) · ${result.matchedTokens} LUT tokens (${result.matchedWholeWords} whole-word) · Seed ${result.seed}`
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
            <div className="gen-prompt-header">
              <div className="insp-title">PROMPT</div>
              <span
                className={`gen-token-counter${tokenEstimate.truncated ? " gen-token-counter--warn" : ""}`}
                aria-live="polite"
              >
                {tokenEstimate.count} / {tokenEstimate.maxTokens} tokens
              </span>
            </div>
            <textarea
              aria-label="Generation prompt"
              className="gen-prompt-textarea"
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              onKeyDown={handlePromptKeyDown}
              rows={3}
              placeholder="Describe the image to generate..."
              disabled={running}
            />
            {tokenEstimate.truncated && (
              <div className="gen-prompt-warning" role="status">
                Prompt exceeds {tokenEstimate.maxTokens} tokens; trailing tokens will be truncated.
              </div>
            )}
            {preRunOovWords.length > 0 && (
              <div className="gen-prompt-warning" role="status">
                Skipped OOV: {preRunOovWords.slice(0, 6).join(", ")}
              </div>
            )}
            <div className="tool-pills tool-pills-2">
              {NITRO_PROMPT_PRESETS.map(preset => (
                <button
                  key={preset.id}
                  type="button"
                  className="subtle small-btn gen-preset-btn"
                  disabled={running}
                  onClick={() => setPrompt(preset.prompt)}
                  title={preset.prompt}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <div className="gen-styles-group">
              <div className="gen-styles-label">STYLES</div>
              <div className="gen-style-chips" role="group" aria-label="Prompt styles">
                {NITRO_STYLE_PRESETS.map(style => {
                  const active = hasStyleInPrompt(prompt, style.suffix);
                  return (
                    <button
                      key={style.id}
                      type="button"
                      className={`gen-style-chip${active ? " active" : ""}`}
                      aria-pressed={active}
                      disabled={running}
                      onClick={() => handleToggleStyle(style.suffix)}
                    >
                      {style.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="insp-section">
            <div className="insp-title">GENERATION SETTINGS</div>
            <label className="slider-field">
              <span>Execution Engine</span>
              <select
                className="gen-engine-select"
                value={engine}
                onChange={e => setEngine(e.target.value as InferenceEngine)}
                disabled={running}
              >
                <option value="webgpu">WebGPU (DiT + MP16 decoder)</option>
                <option value="wasm">WASM (CPU fallback)</option>
              </select>
            </label>
            <div className="slider-field">
              <span>Sampling Steps ({steps})</span>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "6px" }}>
                {NITRO_STEP_OPTIONS.map(opt => (
                  <button
                    key={opt}
                    type="button"
                    className={steps === opt ? "primary small-btn" : "subtle small-btn"}
                    aria-pressed={steps === opt}
                    disabled={running}
                    onClick={() => setSteps(opt)}
                  >
                    {opt} steps
                  </button>
                ))}
              </div>
            </div>
            <div className="slider-field">
              <label htmlFor="nitro-seed-input">Seed</label>
              <div className="gen-seed-row">
                <input
                  id="nitro-seed-input"
                  type="number"
                  value={seed}
                  onChange={e => handleSeedInputChange(e.target.value)}
                  disabled={running}
                  className="gen-seed-input"
                />
                <button
                  type="button"
                  className={`subtle small-btn gen-seed-lock-btn${seedLocked ? " active" : ""}`}
                  aria-pressed={seedLocked}
                  disabled={running}
                  onClick={() => setSeedLocked(prev => !prev)}
                  title={
                    seedLocked
                      ? "Seed locked — click to auto-randomize each run"
                      : "Auto-randomizes each run — click to lock seed"
                  }
                >
                  <svg
                    width="12"
                    height="12"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    {seedLocked ? (
                      <>
                        <rect x="5" y="11" width="14" height="10" rx="2" />
                        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                      </>
                    ) : (
                      <>
                        <rect x="5" y="11" width="14" height="10" rx="2" />
                        <path d="M8 11V7a4 4 0 0 1 7.87-1" />
                      </>
                    )}
                  </svg>
                  <span>{seedLocked ? "Locked" : "Auto"}</span>
                </button>
                <button
                  type="button"
                  className="subtle small-btn"
                  disabled={running}
                  onClick={handleRandomSeed}
                >
                  Random
                </button>
              </div>
              <div className="gen-seed-hint">
                {seedLocked
                  ? "Seed locked. Reuses this seed each run."
                  : "Auto-randomizes each run. Lock to reuse seed."}
              </div>
            </div>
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
          {running ? (
            <button type="button" className="subtle" onClick={handleCancel}>
              Cancel Generation
            </button>
          ) : (
            <button type="button" className="primary gen-primary-btn" onClick={handleGenerate}>
              <span className="gen-primary-spacer" aria-hidden="true" />
              <span className="gen-primary-label">✦ Generate 512×512</span>
              <span className="gen-shortcut-badge">{submitShortcutLabel}</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}

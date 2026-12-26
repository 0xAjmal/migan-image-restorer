import { useEffect, useMemo, useRef, useState } from "react";
import type { InferenceEngine } from "../types/inference";
import {
  MAX_GENERATE_HISTORY,
  VARIATION_COUNTS,
  appendGenerateHistory,
  computeVariationSeeds,
  getBatchHistoryItems,
  removeGenerateHistoryItem,
  sanitizeVariationCount,
  type GenerateHistoryItem,
  type VariationCount
} from "../utils/generateHistory";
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
  initialHistory?: GenerateHistoryItem[];
  initialVariations?: VariationCount;
}

interface ActiveBatchState {
  id: string;
  requestId: number;
  baseSeed: number;
  total: VariationCount;
  prompt: string;
  currentVariationIndex: number;
}

function rgbaToPngBlob(
  rgba: Uint8ClampedArray | ArrayBufferLike,
  width: number,
  height: number
): Promise<Blob | null> {
  return new Promise(resolve => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      resolve(null);
      return;
    }
    const clamped =
      rgba instanceof Uint8ClampedArray
        ? new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, rgba.byteLength)
        : new Uint8ClampedArray(rgba);
    const imgData = new ImageData(new Uint8ClampedArray(clamped), width, height);
    ctx.putImageData(imgData, 0, 0);
    canvas.toBlob(blob => resolve(blob), "image/png");
  });
}

export function GenerateWorkspace({
  defaultEngine,
  onOpenInEditor,
  initialHistory = [],
  initialVariations = 1
}: GenerateWorkspaceProps) {
  const initialSelected = initialHistory[0] ?? null;
  const initialBatchItems = initialSelected
    ? getBatchHistoryItems(initialHistory, initialSelected.batchId)
    : [];

  const [prompt, setPrompt] = useState<string>(
    initialSelected?.prompt ?? NITRO_EXAMPLE_PROMPTS[0]
  );
  const [stylePreset, setStylePreset] = useState<string>("none");
  const [steps, setSteps] = useState<number>(4);
  const [seed, setSeed] = useState<number>(initialSelected?.seed ?? 42);
  const [seedLocked, setSeedLocked] = useState<boolean>(false);
  const [variations, setVariations] = useState<VariationCount>(
    sanitizeVariationCount(initialVariations)
  );
  const [engine, setEngine] = useState<InferenceEngine>(defaultEngine);
  const [running, setRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<GenerateHistoryItem[]>(initialHistory);
  const [selectedId, setSelectedId] = useState<string | null>(initialSelected?.id ?? null);
  const [viewMode, setViewMode] = useState<"grid" | "focus">(
    initialBatchItems.length > 1 ? "grid" : "focus"
  );
  const [activeBatch, setActiveBatch] = useState<ActiveBatchState | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const reqIdRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const objectUrlsRef = useRef<Set<string>>(new Set());
  const pendingEncodingsRef = useRef<number>(0);
  const doneReceivedRef = useRef<boolean>(false);
  const activeBatchRef = useRef<ActiveBatchState | null>(null);

  const revokeUrl = (url: string) => {
    if (objectUrlsRef.current.has(url)) {
      objectUrlsRef.current.delete(url);
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(url);
      }
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      workerRef.current?.terminate();
      workerRef.current = null;
      for (const url of objectUrlsRef.current) {
        if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
          URL.revokeObjectURL(url);
        }
      }
      objectUrlsRef.current.clear();
    };
  }, []);

  const selectedItem = useMemo(
    () => history.find(item => item.id === selectedId) ?? history[0] ?? null,
    [history, selectedId]
  );

  const activeBatchId =
    running && activeBatch ? activeBatch.id : (selectedItem?.batchId ?? null);

  const batchItems = useMemo(
    () => getBatchHistoryItems(history, activeBatchId),
    [history, activeBatchId]
  );

  const isMultiVariationRun = running && activeBatch !== null && activeBatch.total > 1;
  const canShowGrid = isMultiVariationRun || batchItems.length > 1;
  const effectiveViewMode: "grid" | "focus" = canShowGrid ? viewMode : "focus";

  const finishIfIdle = () => {
    if (doneReceivedRef.current && pendingEncodingsRef.current === 0) {
      setRunning(false);
      setStatusMessage(null);
      setProgressPct(null);
    }
  };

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
          if (typeof msg.variationIndex === "number") {
            setActiveBatch(prev => {
              if (!prev || prev.requestId !== msg.requestId) return prev;
              if (prev.currentVariationIndex === msg.variationIndex) return prev;
              const next = { ...prev, currentVariationIndex: msg.variationIndex };
              activeBatchRef.current = next;
              return next;
            });
          }
          return;
        }

        if (msg.type === "error") {
          pendingEncodingsRef.current = 0;
          doneReceivedRef.current = false;
          setRunning(false);
          setStatusMessage(null);
          setProgressPct(null);
          setErrorMsg(msg.message || "Generation failed.");
          return;
        }

        if (msg.type === "done") {
          doneReceivedRef.current = true;
          finishIfIdle();
          return;
        }

        if (msg.type === "result") {
          const {
            requestId,
            variationIndex = 0,
            variationTotal = 1,
            seed: resultSeed,
            width,
            height,
            rgba,
            engineUsed,
            vaeEngineUsed,
            ditMs,
            decodeMs,
            elapsedMs,
            batchElapsedMs,
            matchedTokens,
            matchedWholeWords,
            unmatchedWords
          } = msg;

          const batchSnapshot = activeBatchRef.current;
          const batchId = batchSnapshot?.id ?? `batch-${requestId}`;
          const promptSnapshot = batchSnapshot?.prompt ?? prompt.trim();
          const recordedSeed =
            typeof resultSeed === "number" && Number.isFinite(resultSeed)
              ? Math.floor(resultSeed)
              : (batchSnapshot?.baseSeed ?? 42) + variationIndex;

          pendingEncodingsRef.current += 1;
          void rgbaToPngBlob(rgba, width, height).then(blob => {
            pendingEncodingsRef.current = Math.max(0, pendingEncodingsRef.current - 1);
            if (!mountedRef.current || requestId !== reqIdRef.current) {
              return;
            }
            if (!blob) {
              setErrorMsg("Failed to encode generated image.");
              finishIfIdle();
              return;
            }

            const objectUrl = URL.createObjectURL(blob);
            objectUrlsRef.current.add(objectUrl);

            const newItem: GenerateHistoryItem = {
              id: `${batchId}-${variationIndex}-${recordedSeed}`,
              batchId,
              variationIndex,
              variationTotal: sanitizeVariationCount(variationTotal),
              prompt: promptSnapshot,
              seed: recordedSeed,
              width,
              height,
              engineUsed,
              vaeEngineUsed: vaeEngineUsed ?? engineUsed,
              ditMs: typeof ditMs === "number" ? ditMs : elapsedMs,
              decodeMs: typeof decodeMs === "number" ? decodeMs : 0,
              elapsedMs,
              batchElapsedMs: typeof batchElapsedMs === "number" ? batchElapsedMs : undefined,
              matchedTokens,
              matchedWholeWords,
              unmatchedWords: Array.isArray(unmatchedWords) ? unmatchedWords : [],
              blob,
              objectUrl,
              createdAt: Date.now()
            };

            setHistory(prev => {
              const { nextHistory, evicted } = appendGenerateHistory(
                prev,
                newItem,
                MAX_GENERATE_HISTORY
              );
              for (const evictedItem of evicted) {
                revokeUrl(evictedItem.objectUrl);
              }
              return nextHistory;
            });

            if (variationIndex === 0) {
              setSelectedId(newItem.id);
            } else {
              setSelectedId(prev => prev ?? newItem.id);
            }

            finishIfIdle();
          });
        }
      };
      worker.onerror = err => {
        pendingEncodingsRef.current = 0;
        doneReceivedRef.current = false;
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
    const baseSeed = seedLocked ? seed : Number.isFinite(seed) ? Math.floor(seed) : 42;
    const requestId = reqIdRef.current + 1;
    reqIdRef.current = requestId;
    pendingEncodingsRef.current = 0;
    doneReceivedRef.current = false;

    const batch: ActiveBatchState = {
      id: `batch-${Date.now()}-${requestId}`,
      requestId,
      baseSeed,
      total: variations,
      prompt: effectivePrompt,
      currentVariationIndex: 0
    };
    activeBatchRef.current = batch;
    setActiveBatch(batch);
    setViewMode(variations > 1 ? "grid" : "focus");
    setErrorMsg(null);
    setRunning(true);
    setProgressPct(null);
    setStatusMessage(
      variations > 1
        ? `Starting ${variations} variations (Seeds ${baseSeed}–${baseSeed + variations - 1})...`
        : "Starting Nitro-E generator..."
    );

    ensureWorker().postMessage({
      type: "generate",
      requestId,
      prompt: effectivePrompt,
      seed: baseSeed,
      steps,
      engine,
      variations
    });
  };

  const handleCancel = () => {
    if (!running) return;
    workerRef.current?.postMessage({ type: "cancel", requestId: reqIdRef.current });
    reqIdRef.current += 1;
    pendingEncodingsRef.current = 0;
    doneReceivedRef.current = false;
    setRunning(false);
    setStatusMessage(null);
    setProgressPct(null);
    const completedInBatch = activeBatch
      ? getBatchHistoryItems(history, activeBatch.id)
      : [];
    if (completedInBatch.length <= 1) {
      setViewMode("focus");
    }
  };

  const handleRandomSeed = () => {
    setSeed(Math.floor(Math.random() * 1_000_000));
  };

  const handleReusePromptAndSeed = () => {
    if (!selectedItem || running) return;
    setPrompt(selectedItem.prompt);
    setSeed(selectedItem.seed);
  };

  const handleSelectHistoryItem = (item: GenerateHistoryItem) => {
    setSelectedId(item.id);
    if (effectiveViewMode === "grid" && item.batchId !== activeBatchId) {
      setViewMode("focus");
    }
  };

  const handleRemoveHistoryItem = (id: string) => {
    const { nextHistory, removed, nextSelectedId } = removeGenerateHistoryItem(
      history,
      id,
      selectedId
    );
    if (!removed) return;
    revokeUrl(removed.objectUrl);
    setHistory(nextHistory);
    setSelectedId(nextSelectedId);
  };

  const handleDownload = () => {
    if (!selectedItem) return;
    const a = document.createElement("a");
    a.href = selectedItem.objectUrl;
    a.download = `nitro-e-${selectedItem.seed}.png`;
    a.click();
  };

  const handleOpenInEditor = () => {
    if (!selectedItem) return;
    const file = new File([selectedItem.blob], `nitro-e-${selectedItem.seed}.png`, {
      type: "image/png"
    });
    onOpenInEditor(file);
  };

  const gridSlotCount = isMultiVariationRun && activeBatch ? activeBatch.total : batchItems.length;
  const gridExpectedSeeds =
    isMultiVariationRun && activeBatch
      ? computeVariationSeeds(activeBatch.baseSeed, activeBatch.total)
      : [];

  const batchSummaryText = useMemo(() => {
    if (!selectedItem) {
      return `First run downloads ${formatCacheSize(NITRO_TOTAL_BYTES)} from ${NITRO_HF_REPO} (SHA-256 verified)`;
    }
    const baseStats = `Active: Seed ${selectedItem.seed} · DiT: ${(selectedItem.ditMs / 1000).toFixed(1)}s (${selectedItem.engineUsed.toUpperCase()}) · Decode: ${(selectedItem.decodeMs / 1000).toFixed(1)}s (${selectedItem.vaeEngineUsed.toUpperCase()}) · ${selectedItem.matchedTokens} LUT tokens (${selectedItem.matchedWholeWords} whole-word)`;
    if (batchItems.length > 1) {
      return `${batchItems.length} variations · ${baseStats}`;
    }
    return baseStats;
  }, [selectedItem, batchItems.length]);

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
              {canShowGrid && (
                <div
                  className="generate-view-toggle"
                  role="group"
                  aria-label="Canvas view mode"
                >
                  <button
                    type="button"
                    className={`generate-view-btn${effectiveViewMode === "grid" ? " active" : ""}`}
                    aria-pressed={effectiveViewMode === "grid"}
                    onClick={() => setViewMode("grid")}
                  >
                    2x2 Grid
                  </button>
                  <button
                    type="button"
                    className={`generate-view-btn${effectiveViewMode === "focus" ? " active" : ""}`}
                    aria-pressed={effectiveViewMode === "focus"}
                    onClick={() => setViewMode("focus")}
                  >
                    Focus
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="canvas-stage generate-stage">
            {effectiveViewMode === "grid" && canShowGrid ? (
              <div
                className={`generate-grid${gridSlotCount === 2 ? " generate-grid--two" : ""}`}
                data-testid="generate-variation-grid"
              >
                {Array.from({ length: gridSlotCount }, (_, slotIdx) => {
                  const completedItem = isMultiVariationRun
                    ? batchItems.find(item => item.variationIndex === slotIdx) ?? null
                    : batchItems[slotIdx] ?? null;

                  if (completedItem) {
                    const isSelected = selectedItem?.id === completedItem.id;
                    return (
                      <button
                        key={completedItem.id}
                        type="button"
                        className={`generate-tile${isSelected ? " active" : ""}`}
                        onClick={() => {
                          setSelectedId(completedItem.id);
                          setViewMode("focus");
                        }}
                        title={`Inspect Seed ${completedItem.seed} full size`}
                      >
                        <img
                          src={completedItem.objectUrl}
                          alt={`${completedItem.prompt}, Seed ${completedItem.seed}`}
                          className="generate-tile-img"
                        />
                        <span className="generate-tile-badge">
                          Seed {completedItem.seed}
                        </span>
                      </button>
                    );
                  }

                  const expectedSeed = gridExpectedSeeds[slotIdx] ?? seed + slotIdx;
                  const isCurrentSlot =
                    isMultiVariationRun &&
                    activeBatch !== null &&
                    activeBatch.currentVariationIndex === slotIdx;

                  return (
                    <div
                      key={`pending-${slotIdx}`}
                      className={`generate-tile generate-tile-pending${isCurrentSlot ? " active" : ""}`}
                    >
                      <div className="generate-tile-pending-body">
                        <div className="generate-tile-pending-title">
                          {isCurrentSlot
                            ? (statusMessage ?? `Variation ${slotIdx + 1} of ${gridSlotCount}...`)
                            : `Queued · Variation ${slotIdx + 1}`}
                        </div>
                        {isCurrentSlot && progressPct !== null && (
                          <div className="generate-progress-bar">
                            <div
                              className="generate-progress-fill"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                        )}
                      </div>
                      <span className="generate-tile-badge">Seed {expectedSeed}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="generate-focus-frame">
                {selectedItem ? (
                  canShowGrid ? (
                    <button
                      type="button"
                      className="generate-focus-toggle-btn"
                      onClick={() => setViewMode("grid")}
                      title="Click to return to 2x2 Grid"
                    >
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                      />
                      <span className="generate-tile-badge">Seed {selectedItem.seed}</span>
                    </button>
                  ) : (
                    <>
                      <img
                        src={selectedItem.objectUrl}
                        alt={`${selectedItem.prompt}, Seed ${selectedItem.seed}`}
                        className="generate-focus-img"
                      />
                      <span className="generate-tile-badge">Seed {selectedItem.seed}</span>
                    </>
                  )
                ) : (
                  !running && (
                    <div className="generate-empty-state">
                      <div className="generate-empty-title">On-device Nitro-E Generator</div>
                      <div>
                        Generates 512×512 images locally using a 4-step DiT (Q4) and compact 4.3 MB
                        lookup table instead of the 2.4 GB text encoder.
                      </div>
                    </div>
                  )
                )}

                {running && (
                  <div className="generate-progress-overlay">
                    <div className="generate-progress-text">
                      {statusMessage ?? "Generating..."}
                    </div>
                    {progressPct !== null && (
                      <div className="generate-progress-bar">
                        <div
                          className="generate-progress-fill"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {history.length > 0 && (
            <div
              className="generate-history-strip"
              aria-label="Session history"
              data-testid="generate-history-strip"
            >
              <div className="generate-history-head">
                <span className="generate-history-title">
                  SESSION HISTORY ({history.length})
                </span>
                <button
                  type="button"
                  className="generate-history-reuse"
                  disabled={running || !selectedItem}
                  onClick={handleReusePromptAndSeed}
                >
                  Reuse Prompt &amp; Seed
                </button>
              </div>
              <div className="generate-history-list" role="list">
                {history.map(item => {
                  const isSelected = selectedItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`generate-history-item${isSelected ? " active" : ""}`}
                      role="listitem"
                    >
                      <button
                        type="button"
                        className={`generate-history-thumb${isSelected ? " active" : ""}`}
                        aria-pressed={isSelected}
                        aria-label={`Select Seed ${item.seed}`}
                        title={`Seed ${item.seed} — ${item.prompt}`}
                        onClick={() => handleSelectHistoryItem(item)}
                      >
                        <img
                          src={item.objectUrl}
                          alt={`Seed ${item.seed}`}
                          className="generate-history-thumb-img"
                        />
                      </button>
                      <button
                        type="button"
                        className="generate-history-remove"
                        aria-label={`Remove Seed ${item.seed} from history`}
                        title={`Remove Seed ${item.seed}`}
                        onClick={() => handleRemoveHistoryItem(item.id)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="canvas-foot">
            <span>{batchSummaryText}</span>
            {selectedItem && selectedItem.unmatchedWords.length > 0 && (
              <span className="generate-oov-warning">
                Skipped OOV: {selectedItem.unmatchedWords.slice(0, 6).join(", ")}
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
              className="generate-prompt-textarea"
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
            <div className="slider-field">
              <span>Variations</span>
              <div
                className="generate-variations-group"
                role="group"
                aria-label="Variations count"
              >
                {VARIATION_COUNTS.map(count => (
                  <button
                    key={count}
                    type="button"
                    className={`generate-variations-btn${variations === count ? " active" : ""}`}
                    aria-pressed={variations === count}
                    disabled={running}
                    onClick={() => setVariations(count)}
                  >
                    {count}
                  </button>
                ))}
              </div>
            </div>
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
              <div className="generate-seed-row">
                <input
                  type="number"
                  value={seed}
                  onChange={e => setSeed(Number(e.target.value))}
                  disabled={running || seedLocked}
                  className="generate-seed-input"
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
            <div className="generate-bundle-list">
              <div>• {NITRO_ASSETS.dit.label}</div>
              <div>• {NITRO_ASSETS.vae.label}</div>
              <div>• {NITRO_ASSETS.lutBin.label}</div>
              <div>• {NITRO_ASSETS.tokenizer.label}</div>
              <div className="generate-bundle-cache">
                Cached locally: {formatCacheSize(NITRO_TOTAL_BYTES)}
              </div>
            </div>
          </div>

          {errorMsg && (
            <div className="insp-section generate-error-card">
              <div className="generate-error-text">{errorMsg}</div>
            </div>
          )}
        </div>

        <div className="insp-actions">
          {selectedItem && !running && (
            <div className="generate-secondary-actions">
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

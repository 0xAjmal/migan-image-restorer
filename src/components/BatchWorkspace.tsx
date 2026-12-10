import { useState } from "react";
import {
  isDefaultAdjustments,
  type BatchBgMode,
  type BatchEnhanceMode,
  type BatchQueueItem,
  type BatchRecipe,
  type BatchRotateDeg
} from "../utils/batchRunner";
import { formatBytes, type ExportFormat } from "../utils/exportImage";
import { findMatchingPresetId, type ColorPreset } from "../utils/colorPresets";
import { DEFAULT_ADJUSTMENTS, type AdjustmentValues, type ResizeMode } from "../utils/imageOps";

interface BatchWorkspaceProps {
  items: BatchQueueItem[];
  recipe: BatchRecipe;
  presets: ColorPreset[];
  engine: "webgpu" | "wasm";
  running: boolean;
  zipping: boolean;
  onAddFiles: (files: FileList | File[]) => void;
  onRemoveItem: (id: string) => void;
  onRetryItem: (id: string) => void;
  onClearQueue: () => void;
  onRecipeChange: (recipe: BatchRecipe) => void;
  onRunBatch: () => void;
  onCancelBatch: () => void;
  onDownloadZip: () => void;
  onOpenFilePicker: () => void;
}

function summarizeAdjustments(adj: AdjustmentValues): string {
  if (isDefaultAdjustments(adj)) return "Default (no adjustments)";
  const parts: string[] = [];
  if (adj.shadows !== 0) parts.push(`Shadows ${adj.shadows > 0 ? `+${adj.shadows}` : adj.shadows}`);
  if (adj.highlights !== 0) parts.push(`Highlights ${adj.highlights > 0 ? `+${adj.highlights}` : adj.highlights}`);
  if (adj.whites !== 0) parts.push(`Whites ${adj.whites > 0 ? `+${adj.whites}` : adj.whites}`);
  if (adj.blacks !== 0) parts.push(`Blacks ${adj.blacks > 0 ? `+${adj.blacks}` : adj.blacks}`);
  if (adj.vibrance !== 0) parts.push(`Vibrance ${adj.vibrance > 0 ? `+${adj.vibrance}` : adj.vibrance}`);
  if (adj.brightness !== 0) parts.push(`Brightness ${adj.brightness > 0 ? `+${adj.brightness}` : adj.brightness}`);
  if (adj.contrast !== 0) parts.push(`Contrast ${adj.contrast > 0 ? `+${adj.contrast}` : adj.contrast}`);
  if (adj.saturation !== 0) parts.push(`Saturation ${adj.saturation > 0 ? `+${adj.saturation}` : adj.saturation}`);
  if (adj.exposure !== 0) parts.push(`Exposure ${adj.exposure > 0 ? `+${adj.exposure}` : adj.exposure}`);
  if (adj.temperature !== 0) parts.push(`Warmth ${adj.temperature > 0 ? `+${adj.temperature}` : adj.temperature}`);
  if (adj.tint !== 0) parts.push(`Tint ${adj.tint > 0 ? `+${adj.tint}` : adj.tint}`);
  if (adj.grayscale) parts.push("Grayscale");
  if (adj.vignette > 0) parts.push(`Vignette ${adj.vignette}%`);
  if (adj.blur > 0) parts.push(`Blur ${adj.blur}px`);
  if (adj.pixelate > 1) parts.push(`Pixelate ${adj.pixelate}px`);
  return parts.join(" · ");
}

function formatLabel(format: ExportFormat, quality: number): string {
  if (format === "image/png") return "PNG (Lossless)";
  if (format === "image/jpeg") return `JPEG (${quality}%)`;
  return `WebP (${quality}%)`;
}

export function BatchWorkspace({
  items,
  recipe,
  presets,
  engine,
  running,
  zipping,
  onAddFiles,
  onRemoveItem,
  onRetryItem,
  onClearQueue,
  onRecipeChange,
  onRunBatch,
  onCancelBatch,
  onDownloadZip,
  onOpenFilePicker
}: BatchWorkspaceProps) {
  const [dragOver, setDragOver] = useState(false);
  const [showColorSliders, setShowColorSliders] = useState(false);
  const [showTransformControls, setShowTransformControls] = useState(false);
  const [showExportControls, setShowExportControls] = useState(false);

  const completedCount = items.filter(i => i.status === "done" && i.outputBlob).length;
  const failedCount = items.filter(i => i.status === "error").length;
  const pendingCount = items.filter(i => i.status !== "done").length;
  const runCount = pendingCount > 0 ? pendingCount : items.length;

  function updateRecipe<K extends keyof BatchRecipe>(key: K, patch: Partial<BatchRecipe[K]>) {
    onRecipeChange({
      ...recipe,
      [key]: { ...recipe[key], ...patch }
    });
  }

  function updateAdj(patch: Partial<AdjustmentValues>) {
    onRecipeChange({
      ...recipe,
      color: {
        ...recipe.color,
        adjustments: { ...recipe.color.adjustments, ...patch }
      }
    });
  }

  const transformSummary = (() => {
    const parts: string[] = [];
    if (recipe.transform.resizeEnabled) {
      const modeLabel =
        recipe.transform.mode === "fit" ? "Fit" : recipe.transform.mode === "fill" ? "Fill" : "Stretch";
      parts.push(`${recipe.transform.width} × ${recipe.transform.height} (${modeLabel})`);
    }
    if (recipe.transform.rotateDeg !== 0) parts.push(`Rotate ${recipe.transform.rotateDeg}°`);
    if (recipe.transform.flipH) parts.push("Flip H");
    if (recipe.transform.flipV) parts.push("Flip V");
    return parts.length > 0 ? parts.join(" · ") : "Original dimensions";
  })();

  return (
    <div className="studio-body batch-body">
      {/* Left: Batch Queue Stage */}
      <section
        className={`batch-stage ${dragOver ? "drag-over" : ""}`}
        aria-label="Batch image queue"
        onDragOver={e => {
          e.preventDefault();
          if (!running) setDragOver(true);
        }}
        onDragLeave={e => {
          if (e.currentTarget === e.target) setDragOver(false);
        }}
        onDrop={e => {
          e.preventDefault();
          setDragOver(false);
          if (running) return;
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            onAddFiles(e.dataTransfer.files);
          }
        }}
      >
        <div className="batch-stage-head">
          <span>
            BATCH QUEUE · {items.length} {items.length === 1 ? "ITEM" : "ITEMS"}
          </span>
          <button
            type="button"
            className="batch-text-btn"
            onClick={onClearQueue}
            disabled={running || items.length === 0}
          >
            Clear queue
          </button>
        </div>

        <div className="batch-queue-list">
          {items.length === 0 ? (
            <div className="batch-empty" onClick={onOpenFilePicker} role="button" tabIndex={0} onKeyDown={e => { if (e.key === "Enter" || e.key === " ") onOpenFilePicker(); }}>
              <div className="upload-icon">↥</div>
              <strong>Drop multiple images here</strong>
              <span>or click + Add images above · PNG, JPG, WEBP, BMP</span>
            </div>
          ) : (
            items.map(item => {
              const isProcessing = item.status === "processing";
              const isDone = item.status === "done";
              const isError = item.status === "error";
              const isCancelled = item.status === "cancelled";

              return (
                <div
                  key={item.id}
                  className={`batch-row ${isProcessing ? "active" : ""} ${isError ? "error" : ""}`}
                >
                  <div className="batch-row-left">
                    {item.thumbnailUrl ? (
                      <img
                        src={item.thumbnailUrl}
                        alt={`${item.name} thumbnail`}
                        className="batch-thumb"
                      />
                    ) : (
                      <div className="batch-thumb batch-thumb-placeholder">IMG</div>
                    )}
                    <div className="batch-row-meta">
                      <div className="batch-row-name" title={item.name}>
                        {item.name}
                      </div>
                      <div className="batch-row-dims">
                        {item.width > 0 && item.height > 0
                          ? `${item.width}×${item.height}`
                          : "Unknown size"}
                        {" · "}
                        {formatBytes(item.fileSize)}
                      </div>
                      {isError && item.error && (
                        <div className="batch-row-error-msg" role="alert">
                          {item.error}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="batch-row-right">
                    {isDone && (
                      <span className="batch-status done">
                        <span className="batch-dot done" />
                        Done · {item.outputWidth}×{item.outputHeight}
                      </span>
                    )}

                    {isProcessing && (
                      <div className="batch-progress-wrap">
                        <span className="batch-status processing">
                          {item.stageLabel || `Processing · ${item.progress}%`}
                        </span>
                        <div className="batch-progress-track">
                          <div
                            className="batch-progress-fill"
                            style={{ width: `${Math.max(4, Math.min(100, item.progress))}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {item.status === "queued" && (
                      <span className="batch-status queued">Queued</span>
                    )}

                    {isCancelled && (
                      <span className="batch-status cancelled">Cancelled</span>
                    )}

                    {isError && (
                      <span className="batch-status error">
                        <span className="batch-dot error" />
                        Failed
                      </span>
                    )}

                    {(isError || isCancelled) && (
                      <button
                        type="button"
                        className="subtle batch-retry-btn"
                        onClick={() => onRetryItem(item.id)}
                        disabled={running}
                        title={`Retry ${item.name}`}
                      >
                        Retry
                      </button>
                    )}

                    <button
                      type="button"
                      className="batch-remove-btn"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => onRemoveItem(item.id)}
                      disabled={isProcessing}
                      title={isProcessing ? "Cancel batch to remove active item" : `Remove ${item.name}`}
                    >
                      ×
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="batch-stage-foot">
          <span>Processing locally · {engine === "webgpu" ? "WebGPU" : "WebAssembly"}</span>
          <span>
            {completedCount} of {items.length} completed
            {failedCount > 0 ? ` · ${failedCount} failed` : ""}
          </span>
        </div>
      </section>

      {/* Right: Batch Recipe Inspector */}
      <aside className="inspector batch-inspector" aria-label="Batch recipe settings">
        <div className="batch-recipe-scroll">
          <div className="batch-recipe-heading">BATCH RECIPE</div>

          {/* Card 1: Enhancement */}
          <div className="insp-section batch-card">
            <div className="batch-card-head">
              <span className="insp-title">Enhancement</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.enhancement.enabled}
                aria-label="Toggle Enhancement"
                className={`batch-switch ${recipe.enhancement.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("enhancement", { enabled: !recipe.enhancement.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            <select
              aria-label="Enhancement model"
              className="full-select"
              value={recipe.enhancement.mode}
              onChange={e => updateRecipe("enhancement", { mode: e.target.value as BatchEnhanceMode })}
              disabled={running || !recipe.enhancement.enabled}
            >
              <option value="span2x">2× AI Upscale (SPAN)</option>
              <option value="span4x">4× AI Upscale (ClearReality)</option>
              <option value="sharpen">Sharpen (CPU, No Grain)</option>
              <option value="sharpen_grain">Sharpen + Grain (CPU)</option>
            </select>
            {recipe.enhancement.enabled &&
              (recipe.enhancement.mode === "sharpen" || recipe.enhancement.mode === "sharpen_grain") && (
                <div className="insp-sub">
                  <label className="slider-field">
                    <span>
                      Strength <b>{recipe.enhancement.detailAmount}%</b>
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={recipe.enhancement.detailAmount}
                      disabled={running}
                      onChange={e => updateRecipe("enhancement", { detailAmount: Number(e.target.value) })}
                    />
                  </label>
                  {recipe.enhancement.mode === "sharpen_grain" && (
                    <label className="slider-field">
                      <span>
                        Grain <b>{recipe.enhancement.grainAmount}%</b>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={recipe.enhancement.grainAmount}
                        disabled={running}
                        onChange={e => updateRecipe("enhancement", { grainAmount: Number(e.target.value) })}
                      />
                    </label>
                  )}
                </div>
              )}
          </div>

          {/* Card 2: Color & Tone */}
          <div className="insp-section batch-card">
            <div className="batch-card-head">
              <span className="insp-title">Color &amp; Tone</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.color.enabled}
                aria-label="Toggle Color & Tone"
                className={`batch-switch ${recipe.color.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("color", { enabled: !recipe.color.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            <p className="batch-card-summary">{summarizeAdjustments(recipe.color.adjustments)}</p>
            <div className="preset-bar">
              <select
                aria-label="Batch color preset"
                className="full-select"
                value={findMatchingPresetId(recipe.color.adjustments, presets)}
                disabled={running}
                onChange={e => {
                  const id = e.target.value;
                  if (!id) {
                    updateRecipe("color", { adjustments: { ...DEFAULT_ADJUSTMENTS } });
                    return;
                  }
                  const preset = presets.find(p => p.id === id);
                  if (preset) {
                    updateRecipe("color", {
                      enabled: true,
                      adjustments: { ...preset.adjustments }
                    });
                  }
                }}
              >
                <option value="">
                  {isDefaultAdjustments(recipe.color.adjustments) ? "Preset: Default" : "Preset: Custom"}
                </option>
                <optgroup label="Built-in Presets">
                  {presets.filter(p => p.builtIn).map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </optgroup>
                {presets.some(p => !p.builtIn) && (
                  <optgroup label="Saved Presets">
                    {presets.filter(p => !p.builtIn).map(p => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </div>
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowColorSliders(v => !v)}
              disabled={running}
            >
              {showColorSliders ? "▾ Hide color controls" : "▸ Edit color & tone"}
            </button>
            {showColorSliders && (
              <div className="insp-sub">
                <div className="row-inputs">
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={recipe.color.adjustments.grayscale}
                      disabled={running}
                      onChange={e => updateAdj({ grayscale: e.target.checked })}
                    />
                    Grayscale
                  </label>
                  <button
                    type="button"
                    className="subtle small-btn"
                    disabled={running}
                    onClick={() => updateRecipe("color", { adjustments: { ...DEFAULT_ADJUSTMENTS } })}
                  >
                    Reset
                  </button>
                </div>
                <div className="tone-group-label">Tone Recovery</div>
                <div className="adj-sliders">
                  <label>
                    Shadows <b>{recipe.color.adjustments.shadows}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.shadows} disabled={running} onChange={e => updateAdj({ shadows: Number(e.target.value) })} />
                  </label>
                  <label>
                    Highlights <b>{recipe.color.adjustments.highlights}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.highlights} disabled={running} onChange={e => updateAdj({ highlights: Number(e.target.value) })} />
                  </label>
                  <label>
                    Whites <b>{recipe.color.adjustments.whites}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.whites} disabled={running} onChange={e => updateAdj({ whites: Number(e.target.value) })} />
                  </label>
                  <label>
                    Blacks <b>{recipe.color.adjustments.blacks}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.blacks} disabled={running} onChange={e => updateAdj({ blacks: Number(e.target.value) })} />
                  </label>
                  <label>
                    Vibrance <b>{recipe.color.adjustments.vibrance}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.vibrance} disabled={running} onChange={e => updateAdj({ vibrance: Number(e.target.value) })} />
                  </label>
                </div>
                <div className="adj-sliders">
                  <label>
                    Brightness <b>{recipe.color.adjustments.brightness}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.brightness} disabled={running} onChange={e => updateAdj({ brightness: Number(e.target.value) })} />
                  </label>
                  <label>
                    Contrast <b>{recipe.color.adjustments.contrast}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.contrast} disabled={running} onChange={e => updateAdj({ contrast: Number(e.target.value) })} />
                  </label>
                  <label>
                    Saturation <b>{recipe.color.adjustments.saturation}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.saturation} disabled={running} onChange={e => updateAdj({ saturation: Number(e.target.value) })} />
                  </label>
                  <label>
                    Exposure <b>{recipe.color.adjustments.exposure}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.exposure} disabled={running} onChange={e => updateAdj({ exposure: Number(e.target.value) })} />
                  </label>
                  <label>
                    Warmth <b>{recipe.color.adjustments.temperature}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.temperature} disabled={running} onChange={e => updateAdj({ temperature: Number(e.target.value) })} />
                  </label>
                  <label>
                    Tint <b>{recipe.color.adjustments.tint}</b>
                    <input type="range" min={-100} max={100} value={recipe.color.adjustments.tint} disabled={running} onChange={e => updateAdj({ tint: Number(e.target.value) })} />
                  </label>
                  <label>
                    Vignette <b>{recipe.color.adjustments.vignette}%</b>
                    <input type="range" min={0} max={100} value={recipe.color.adjustments.vignette} disabled={running} onChange={e => updateAdj({ vignette: Number(e.target.value) })} />
                  </label>
                  <label>
                    Blur <b>{recipe.color.adjustments.blur}px</b>
                    <input type="range" min={0} max={20} value={recipe.color.adjustments.blur} disabled={running} onChange={e => updateAdj({ blur: Number(e.target.value) })} />
                  </label>
                  <label>
                    Pixelate <b>{recipe.color.adjustments.pixelate}px</b>
                    <input type="range" min={1} max={40} value={recipe.color.adjustments.pixelate} disabled={running} onChange={e => updateAdj({ pixelate: Number(e.target.value) })} />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Card 3: Resize & Rotate */}
          <div className="insp-section batch-card">
            <div className="batch-card-head">
              <span className="insp-title">Resize &amp; Rotate</span>
              <button
                type="button"
                role="switch"
                aria-checked={recipe.transform.enabled}
                aria-label="Toggle Resize & Rotate"
                className={`batch-switch ${recipe.transform.enabled ? "on" : ""}`}
                onClick={() => updateRecipe("transform", { enabled: !recipe.transform.enabled })}
                disabled={running}
              >
                <span className="batch-switch-knob" />
              </button>
            </div>
            <p className="batch-card-summary">{transformSummary}</p>
            <button
              type="button"
              className="link-btn"
              onClick={() => setShowTransformControls(v => !v)}
              disabled={running}
            >
              {showTransformControls ? "▾ Hide resize & rotate" : "▸ Edit dimensions & rotation"}
            </button>
            {showTransformControls && (
              <div className="insp-sub">
                <label className="check-pill">
                  <input
                    type="checkbox"
                    checked={recipe.transform.resizeEnabled}
                    disabled={running}
                    onChange={e => updateRecipe("transform", { resizeEnabled: e.target.checked })}
                  />
                  Resize output
                </label>
                {recipe.transform.resizeEnabled && (
                  <>
                    <div className="row-inputs">
                      <input
                        type="number"
                        aria-label="Resize width"
                        min={1}
                        max={8192}
                        value={recipe.transform.width}
                        disabled={running}
                        onChange={e => updateRecipe("transform", { width: Math.max(1, Number(e.target.value) || 1) })}
                      />
                      <span>×</span>
                      <input
                        type="number"
                        aria-label="Resize height"
                        min={1}
                        max={8192}
                        value={recipe.transform.height}
                        disabled={running}
                        onChange={e => updateRecipe("transform", { height: Math.max(1, Number(e.target.value) || 1) })}
                      />
                    </div>
                    <select
                      aria-label="Resize mode"
                      className="full-select"
                      value={recipe.transform.mode}
                      disabled={running}
                      onChange={e => updateRecipe("transform", { mode: e.target.value as ResizeMode })}
                    >
                      <option value="fit">Fit (preserve aspect)</option>
                      <option value="fill">Fill (cover &amp; crop)</option>
                      <option value="stretch">Stretch</option>
                    </select>
                  </>
                )}
                <div className="row-inputs">
                  <select
                    aria-label="Rotation angle"
                    value={recipe.transform.rotateDeg}
                    disabled={running}
                    onChange={e => updateRecipe("transform", { rotateDeg: Number(e.target.value) as BatchRotateDeg })}
                  >
                    <option value={0}>Rotate 0°</option>
                    <option value={90}>Rotate 90°</option>
                    <option value={180}>Rotate 180°</option>
                    <option value={270}>Rotate 270°</option>
                  </select>
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={recipe.transform.flipH}
                      disabled={running}
                      onChange={e => updateRecipe("transform", { flipH: e.target.checked })}
                    />
                    Flip H
                  </label>
                  <label className="check-pill">
                    <input
                      type="checkbox"
                      checked={recipe.transform.flipV}
                      disabled={running}
                      onChange={e => updateRecipe("transform", { flipV: e.target.checked })}
                    />
                    Flip V
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Card 4: Export Settings */}
          <div className="insp-section batch-card">
            <div className="batch-card-head">
              <span className="insp-title">Export Settings</span>
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowExportControls(v => !v)}
                disabled={running}
              >
                {showExportControls ? "Done" : "Edit"}
              </button>
            </div>
            <div className="batch-kv-list">
              <div className="batch-kv">
                <span>Format</span>
                <b>{formatLabel(recipe.export.format, recipe.export.quality)}</b>
              </div>
              <div className="batch-kv">
                <span>Dimensions</span>
                <b>
                  {recipe.transform.enabled && recipe.transform.resizeEnabled
                    ? `${recipe.transform.width} × ${recipe.transform.height}`
                    : "Source"}
                </b>
              </div>
              <div className="batch-kv">
                <span>Suffix</span>
                <b className="accent">{recipe.export.suffix || "(none)"}</b>
              </div>
              {recipe.export.targetKb && (
                <div className="batch-kv">
                  <span>Target size</span>
                  <b>Under {recipe.export.targetKb} KB</b>
                </div>
              )}
            </div>

            {showExportControls && (
              <div className="insp-sub">
                <label className="field">
                  Format
                  <select
                    aria-label="Export format"
                    value={recipe.export.format}
                    disabled={running}
                    onChange={e => updateRecipe("export", { format: e.target.value as ExportFormat })}
                  >
                    <option value="image/webp">WebP (Modern · Alpha)</option>
                    <option value="image/jpeg">JPEG (Smallest photos)</option>
                    <option value="image/png">PNG (Lossless · Alpha)</option>
                  </select>
                </label>

                {recipe.export.format !== "image/png" && (
                  <label className="slider-field">
                    <span>
                      Quality <b>{recipe.export.quality}%</b>
                    </span>
                    <input
                      type="range"
                      min={10}
                      max={100}
                      value={recipe.export.quality}
                      disabled={running}
                      onChange={e => updateRecipe("export", { quality: Number(e.target.value) })}
                    />
                  </label>
                )}

                <label className="field">
                  Target file size
                  <select
                    aria-label="Target file size"
                    value={recipe.export.targetKb}
                    disabled={running}
                    onChange={e => updateRecipe("export", { targetKb: e.target.value })}
                  >
                    <option value="">No limit</option>
                    <option value="500">Under 500 KB</option>
                    <option value="1024">Under 1 MB</option>
                    <option value="2048">Under 2 MB</option>
                  </select>
                </label>

                <label className="field">
                  Background / Alpha
                  <select
                    aria-label="Background fill"
                    value={recipe.export.bgMode}
                    disabled={running}
                    onChange={e => updateRecipe("export", { bgMode: e.target.value as BatchBgMode })}
                  >
                    <option value="transparent">Preserve transparency</option>
                    <option value="white">White</option>
                    <option value="black">Black</option>
                  </select>
                </label>

                <label className="field">
                  Filename suffix
                  <input
                    type="text"
                    aria-label="Filename suffix"
                    value={recipe.export.suffix}
                    disabled={running}
                    placeholder="-restored"
                    onChange={e => updateRecipe("export", { suffix: e.target.value })}
                  />
                </label>
              </div>
            )}
          </div>
        </div>

        {/* Sticky Bottom Batch Actions */}
        <div className="insp-actions batch-actions">
          {running ? (
            <button type="button" className="subtle full-btn batch-cancel-btn" onClick={onCancelBatch}>
              ✕ Cancel
            </button>
          ) : (
            <button
              type="button"
              className="primary full-btn"
              onClick={onRunBatch}
              disabled={items.length === 0}
            >
              {pendingCount === 0 && items.length > 0
                ? `Re-run batch (${items.length})`
                : `Run batch (${runCount})`}
            </button>
          )}
          <button
            type="button"
            className="subtle full-btn"
            onClick={onDownloadZip}
            disabled={completedCount === 0 || zipping}
          >
            {zipping ? "Building ZIP…" : `Download ZIP (${completedCount} ready)`}
          </button>
        </div>
      </aside>
    </div>
  );
}

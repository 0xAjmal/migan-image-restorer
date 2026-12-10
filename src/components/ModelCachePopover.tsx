import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatCacheSize,
  inspectModelCache,
  MODEL_CACHE_NAME,
  type ModelCacheInspection,
  type ModelKey
} from "../utils/modelCache";

export type RuntimeEngine = "webgpu" | "wasm";
export type RuntimeProcRes = "2048" | "1024" | "4096";

interface ModelCachePopoverProps {
  busy: boolean;
  refreshToken: number;
  engine: RuntimeEngine;
  webGpuSupported: boolean;
  onEngineChange: (engine: RuntimeEngine) => void;
  procRes: RuntimeProcRes;
  onProcResChange: (procRes: RuntimeProcRes) => void;
  onClearModel: (key: ModelKey) => Promise<void>;
  onClearAll: () => Promise<void>;
}

export function ModelCachePopover({
  busy,
  refreshToken,
  engine,
  webGpuSupported,
  onEngineChange,
  procRes,
  onProcResChange,
  onClearModel,
  onClearAll
}: ModelCachePopoverProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearingKey, setClearingKey] = useState<ModelKey | "all" | null>(null);
  const [inspection, setInspection] = useState<ModelCacheInspection | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await inspectModelCache();
      setInspection(next);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open, refreshToken, refresh]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleClearOne = async (key: ModelKey) => {
    setClearingKey(key);
    try {
      await onClearModel(key);
      await refresh();
    } finally {
      setClearingKey(null);
    }
  };

  const handleClearAll = async () => {
    setClearingKey("all");
    try {
      await onClearAll();
      await refresh();
    } finally {
      setClearingKey(null);
    }
  };

  const cachedCount = inspection ? inspection.entries.filter(e => e.cached).length : 0;

  return (
    <div className="models-popover-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`subtle small-btn models-trigger-btn ${open ? "active" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="models-cache-popover"
        onClick={() => setOpen(v => !v)}
        title="Configure inference engine, ROI budget, and locally cached AI models"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
        </svg>
        <span className="models-trigger-label">Engine &amp; Models</span>
      </button>

      {open && (
        <div
          id="models-cache-popover"
          className="models-popover"
          role="dialog"
          aria-label="Engine and AI models"
        >
          <div className="models-popover-head">
            <div>
              <strong>Engine &amp; Models</strong>
              <span className="models-popover-sub">
                {!inspection || loading
                  ? "Checking Cache Storage…"
                  : !inspection.supported
                  ? "Browser Cache Storage unavailable"
                  : cachedCount > 0
                  ? `${cachedCount} cached · ${formatCacheSize(inspection.totalCachedBytes)}`
                  : "No models cached yet"}
              </span>
            </div>
            <button
              type="button"
              className="models-popover-close"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
              }}
              aria-label="Close engine and models popover"
              title="Close"
            >
              ×
            </button>
          </div>

          <div className="models-runtime-section">
            <div className="models-section-label">Runtime settings</div>
            <div className="models-runtime-grid">
              <label className="models-runtime-field">
                <span>Engine</span>
                <select
                  value={engine}
                  onChange={e => onEngineChange(e.target.value as RuntimeEngine)}
                  disabled={busy}
                >
                  <option value="webgpu" disabled={!webGpuSupported}>
                    {webGpuSupported ? "WebGPU (GPU)" : "WebGPU (Unavailable)"}
                  </option>
                  <option value="wasm">WASM (CPU)</option>
                </select>
              </label>
              <label className="models-runtime-field" title="Caps per-ROI inference dimensions">
                <span>ROI budget</span>
                <select
                  value={procRes}
                  onChange={e => onProcResChange(e.target.value as RuntimeProcRes)}
                  disabled={busy}
                >
                  <option value="2048">Max 2048px</option>
                  <option value="1024">Max 1024px</option>
                  <option value="4096">Max 4096px</option>
                </select>
              </label>
            </div>
          </div>

          <div className="models-section-head">
            <span className="models-section-label">AI Model Cache</span>
          </div>

          <div className="models-popover-list">
            {(inspection?.entries ?? []).map(entry => {
              const sizeText = entry.cached
                ? entry.sizeBytes !== null
                  ? formatCacheSize(entry.sizeBytes)
                  : entry.approxSize
                : entry.approxSize;
              return (
                <div className="models-popover-row" key={entry.key}>
                  <div className="models-row-meta">
                    <span className="models-row-name">{entry.name}</span>
                    <span className="models-row-info">
                      <span className={`models-status-pill ${entry.cached ? "cached" : "uncached"}`}>
                        {entry.cached ? "Cached" : "Not cached"}
                      </span>
                      <span>{sizeText}</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    className="subtle small-btn models-clear-btn"
                    onClick={() => void handleClearOne(entry.key)}
                    disabled={!entry.cached || busy || clearingKey !== null}
                  >
                    {clearingKey === entry.key ? "Clearing…" : "Clear"}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="models-popover-foot">
            <span className="models-cache-name">{MODEL_CACHE_NAME}</span>
            <button
              type="button"
              className="subtle small-btn models-clear-all-btn"
              onClick={() => void handleClearAll()}
              disabled={cachedCount === 0 || busy || clearingKey !== null}
            >
              {clearingKey === "all" ? "Clearing…" : "Clear all"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

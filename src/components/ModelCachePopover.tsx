import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatCacheSize,
  inspectModelCache,
  MODEL_CACHE_NAME,
  type ModelCacheInspection,
  type ModelKey
} from "../utils/modelCache";
import { isAbortError } from "../worker/requestController";
import { RUNTIME_COPY } from "../utils/uiCopy";

export interface ModelDownloadProgress {
  loaded: number;
  total: number;
  statusText?: string;
}

interface ActiveModelDownload {
  key: ModelKey;
  loaded: number;
  total: number;
  statusText: string;
}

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
  onDownloadModel: (
    key: ModelKey,
    onProgress: (info: ModelDownloadProgress) => void
  ) => Promise<void>;
  onCancelDownload: () => void;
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
  onClearAll,
  onDownloadModel,
  onCancelDownload
}: ModelCachePopoverProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [clearingKey, setClearingKey] = useState<ModelKey | "all" | null>(null);
  const [activeDownload, setActiveDownload] = useState<ActiveModelDownload | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<ModelCacheInspection | null>(null);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const cancelAllRef = useRef(false);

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
    setDownloadError(null);
    setClearingKey(key);
    try {
      await onClearModel(key);
      await refresh();
    } finally {
      setClearingKey(null);
    }
  };

  const handleClearAll = async () => {
    setDownloadError(null);
    setClearingKey("all");
    try {
      await onClearAll();
      await refresh();
    } finally {
      setClearingKey(null);
    }
  };

  const updateDownloadProgress = useCallback((key: ModelKey, info: ModelDownloadProgress) => {
    setActiveDownload(prev => {
      if (!prev || prev.key !== key) return prev;
      return {
        key,
        loaded: info.loaded >= 0 ? info.loaded : prev.loaded,
        total: info.total >= 0 ? info.total : prev.total,
        statusText: info.statusText ?? prev.statusText
      };
    });
  }, []);

  const handleDownloadOne = async (key: ModelKey) => {
    setDownloadError(null);
    setActiveDownload({
      key,
      loaded: 0,
      total: 0,
      statusText: "Downloading…"
    });
    try {
      await onDownloadModel(key, info => updateDownloadProgress(key, info));
      await refresh();
    } catch (err) {
      if (!isAbortError(err)) {
        setDownloadError(err instanceof Error ? err.message : String(err));
      }
      await refresh();
    } finally {
      setActiveDownload(null);
    }
  };

  const handleDownloadAll = async () => {
    const uncached = (inspection?.entries ?? []).filter(entry => !entry.cached);
    if (uncached.length === 0) return;

    cancelAllRef.current = false;
    setDownloadError(null);
    setDownloadingAll(true);
    try {
      for (const entry of uncached) {
        if (cancelAllRef.current) break;
        setActiveDownload({
          key: entry.key,
          loaded: 0,
          total: 0,
          statusText: "Downloading…"
        });
        await onDownloadModel(entry.key, info => updateDownloadProgress(entry.key, info));
        await refresh();
      }
    } catch (err) {
      if (!isAbortError(err)) {
        setDownloadError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      cancelAllRef.current = false;
      setActiveDownload(null);
      setDownloadingAll(false);
      await refresh();
    }
  };

  const handleCancelDownload = () => {
    cancelAllRef.current = true;
    onCancelDownload();
  };

  const totalCount = inspection?.entries.length ?? 0;
  const cachedCount = inspection ? inspection.entries.filter(e => e.cached).length : 0;
  const uncachedCount = totalCount - cachedCount;
  const isDownloading = activeDownload !== null || downloadingAll;
  const isActionLocked = busy || clearingKey !== null || isDownloading;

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
        title={RUNTIME_COPY.triggerTitle}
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
                {!inspection || (loading && !isDownloading)
                  ? "Checking Cache Storage…"
                  : !inspection.supported
                  ? "Browser Cache Storage unavailable"
                  : cachedCount > 0
                  ? `${cachedCount}/${totalCount} cached · ${formatCacheSize(inspection.totalCachedBytes)}`
                  : `0/${totalCount} cached · No models cached yet`}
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
            <div className="models-section-label">{RUNTIME_COPY.sectionTitle}</div>
            <div className="models-runtime-grid">
              <label className="models-runtime-field">
                <span>{RUNTIME_COPY.engineLabel}</span>
                <select
                  value={engine}
                  onChange={e => onEngineChange(e.target.value as RuntimeEngine)}
                  disabled={busy}
                >
                  <option value="webgpu" disabled={!webGpuSupported}>
                    {webGpuSupported ? RUNTIME_COPY.engineGpu : RUNTIME_COPY.engineGpuUnavailable}
                  </option>
                  <option value="wasm">{RUNTIME_COPY.engineCpu}</option>
                </select>
              </label>
              <label className="models-runtime-field" title={RUNTIME_COPY.maxSizeTitle}>
                <span>{RUNTIME_COPY.maxSizeLabel}</span>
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

          {downloadError && (
            <div className="models-popover-error" role="alert">
              <span>{downloadError}</span>
              <button
                type="button"
                className="models-popover-error-dismiss"
                onClick={() => setDownloadError(null)}
                aria-label="Dismiss download error"
              >
                ×
              </button>
            </div>
          )}

          <div className="models-popover-list">
            {(inspection?.entries ?? []).map(entry => {
              const isRowDownloading = activeDownload?.key === entry.key;
              const sizeText = entry.cached
                ? entry.sizeBytes !== null
                  ? formatCacheSize(entry.sizeBytes)
                  : entry.approxSize
                : entry.approxSize;
              const pct =
                isRowDownloading && activeDownload.total > 0
                  ? Math.min(100, Math.round((activeDownload.loaded / activeDownload.total) * 100))
                  : null;
              const progressDetail = isRowDownloading
                ? activeDownload.total > 0
                  ? `${formatCacheSize(activeDownload.loaded)} / ${formatCacheSize(activeDownload.total)} (${pct}%)`
                  : activeDownload.loaded > 0
                  ? `${formatCacheSize(activeDownload.loaded)} downloaded…`
                  : activeDownload.statusText
                : "";

              return (
                <div
                  className={`models-popover-row ${isRowDownloading ? "downloading" : ""}`}
                  key={entry.key}
                >
                  <div className="models-row-top">
                    <div className="models-row-meta">
                      <span className="models-row-name">{entry.displayName}</span>
                      <span className="models-row-summary" title={entry.taskSummary}>
                        {entry.taskSummary}
                      </span>
                      {showTechnicalDetails && (
                        <span className="models-row-tech">{entry.technicalName}</span>
                      )}
                      <span className="models-row-info">
                        <span
                          className={`models-status-pill ${
                            isRowDownloading ? "downloading" : entry.cached ? "cached" : "uncached"
                          }`}
                        >
                          {isRowDownloading
                            ? pct !== null
                              ? `${pct}%`
                              : "Downloading"
                            : entry.cached
                            ? "Cached"
                            : "Not cached"}
                        </span>
                        <span>{sizeText}</span>
                      </span>
                    </div>
                    <div className="models-row-actions">
                      {isRowDownloading ? (
                        <button
                          type="button"
                          className="subtle small-btn models-cancel-btn"
                          onClick={handleCancelDownload}
                        >
                          Cancel
                        </button>
                      ) : entry.cached ? (
                        <button
                          type="button"
                          className="subtle small-btn models-clear-btn"
                          onClick={() => void handleClearOne(entry.key)}
                          disabled={isActionLocked}
                        >
                          {clearingKey === entry.key ? "Clearing…" : "Clear"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="subtle small-btn models-download-btn"
                          onClick={() => void handleDownloadOne(entry.key)}
                          disabled={!inspection?.supported || isActionLocked}
                        >
                          Download
                        </button>
                      )}
                    </div>
                  </div>
                  {isRowDownloading && (
                    <div className="models-row-progress">
                      <div
                        className="models-row-progress-track"
                        role="progressbar"
                        aria-label={`Downloading ${entry.displayName}`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={pct ?? undefined}
                      >
                        <div
                          className={`models-row-progress-fill ${pct === null ? "indeterminate" : ""}`}
                          style={pct !== null ? { width: `${pct}%` } : undefined}
                        />
                      </div>
                      <span className="models-row-progress-text">{progressDetail}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="models-tech-section">
            <button
              type="button"
              className="models-tech-toggle"
              aria-expanded={showTechnicalDetails}
              onClick={() => setShowTechnicalDetails(v => !v)}
            >
              <svg
                className={`models-tech-chevron ${showTechnicalDetails ? "open" : ""}`}
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
              <span>{RUNTIME_COPY.technicalDetailsToggle}</span>
            </button>
            {showTechnicalDetails && (
              <div className="models-tech-panel">
                <div className="models-tech-row">
                  <span>{RUNTIME_COPY.cacheKeyLabel}</span>
                  <code>{MODEL_CACHE_NAME}</code>
                </div>
                <div className="models-tech-row">
                  <span>Engine key</span>
                  <code>{engine} · {procRes}px</code>
                </div>
              </div>
            )}
          </div>

          <div className="models-popover-foot">
            <span className="models-cache-name">{RUNTIME_COPY.storageFooter}</span>
            <div className="models-popover-foot-actions">
              <button
                type="button"
                className="subtle small-btn models-download-all-btn"
                onClick={() => void handleDownloadAll()}
                disabled={!inspection?.supported || uncachedCount === 0 || isActionLocked}
              >
                {downloadingAll ? "Downloading…" : "Download all"}
              </button>
              <button
                type="button"
                className="subtle small-btn models-clear-all-btn"
                onClick={() => void handleClearAll()}
                disabled={cachedCount === 0 || isActionLocked}
              >
                {clearingKey === "all" ? "Clearing…" : "Clear all"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

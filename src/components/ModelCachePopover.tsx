import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  formatCacheSize,
  inspectModelCache,
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  summarizeUncachedModels,
  type ModelCacheEntryStatus,
  type ModelCacheInspection,
  type ModelKey
} from "../utils/modelCache";
import { isAbortError } from "../worker/requestController";
import { RUNTIME_COPY } from "../utils/uiCopy";
import { resolveReturnFocusTarget } from "../utils/focusTrap";
import { resolvePopoverFocusTarget, usePopoverDismiss } from "../utils/usePopoverDismiss";

export interface ModelDownloadProgress {
  loaded: number;
  total: number;
  statusText?: string;
}

export interface ModelDownloadOptions {
  suppressCacheRefresh?: boolean;
}

export function applyDownloadedModelToInspection(
  prev: ModelCacheInspection | null,
  key: ModelKey,
  sizeBytes: number | null
): ModelCacheInspection | null {
  if (!prev) return prev;
  const normalizedSize =
    typeof sizeBytes === "number" && Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : null;
  let changed = false;
  const entries = prev.entries.map(entry => {
    if (entry.key !== key) return entry;
    changed = true;
    return {
      ...entry,
      status: "cached" as const,
      cached: true,
      cachedAssetCount: entry.assetCount,
      assets: entry.assets.map(asset => ({
        ...asset,
        cached: true,
        sizeBytes: asset.sizeBytes ?? asset.maxBytes
      })),
      sizeBytes: normalizedSize ?? entry.sizeBytes
    };
  });
  if (!changed) return prev;
  const totalCachedBytes = entries.reduce(
    (sum, entry) => (typeof entry.sizeBytes === "number" ? sum + entry.sizeBytes : sum),
    0
  );
  return {
    ...prev,
    entries,
    totalCachedBytes
  };
}

export async function runBatchModelDownload(params: {
  entries: readonly ModelCacheEntryStatus[];
  isCancelled: () => boolean;
  onStep: (step: DownloadBatchStep, key: ModelKey) => void;
  onDownloadModel: (
    key: ModelKey,
    onProgress: (info: ModelDownloadProgress) => void,
    options?: ModelDownloadOptions
  ) => Promise<number | null | void>;
  onProgress: (key: ModelKey, info: ModelDownloadProgress) => void;
  onModelDownloaded: (key: ModelKey, sizeBytes: number | null) => void;
  onError: (err: unknown) => void;
  onFinally: () => Promise<void>;
}): Promise<void> {
  const uncached = params.entries.filter(entry => !entry.cached);
  if (uncached.length === 0) return;

  try {
    for (let idx = 0; idx < uncached.length; idx++) {
      const entry = uncached[idx];
      if (params.isCancelled()) break;
      params.onStep({ current: idx + 1, total: uncached.length }, entry.key);
      const sizeBytes = await params.onDownloadModel(
        entry.key,
        info => params.onProgress(entry.key, info),
        { suppressCacheRefresh: true }
      );
      params.onModelDownloaded(entry.key, sizeBytes ?? null);
    }
  } catch (err) {
    params.onError(err);
  } finally {
    await params.onFinally();
  }
}

export interface ActiveModelDownload {
  key: ModelKey;
  loaded: number;
  total: number;
  statusText: string;
}

export interface DownloadBatchStep {
  current: number;
  total: number;
}

export type ConfirmingClearTarget = ModelKey | "all" | null;

export interface TriggerDownloadSummary {
  badgeText: string;
  pct: number | null;
  ariaLabel: string;
  title: string;
}

export const DEFAULT_TRIGGER_TITLE =
  "Configure inference engine, ROI budget, and locally cached AI models";

export function formatTriggerDownloadSummary(
  activeDownload: ActiveModelDownload | null,
  batchStep: DownloadBatchStep | null,
  downloadingAll: boolean
): TriggerDownloadSummary | null {
  if (!activeDownload && !downloadingAll) return null;

  const pct =
    activeDownload && activeDownload.total > 0
      ? Math.min(100, Math.round((activeDownload.loaded / activeDownload.total) * 100))
      : null;

  const isMultiBatch = batchStep !== null && batchStep.total > 1;
  const modelName = activeDownload
    ? MODEL_CATALOG[activeDownload.key]?.name ?? activeDownload.key
    : "AI models";
  const loadedText =
    pct === null && activeDownload && activeDownload.loaded > 0
      ? formatCacheSize(activeDownload.loaded)
      : null;

  const badgeText = isMultiBatch
    ? pct !== null
      ? `${batchStep.current}/${batchStep.total} · ${pct}%`
      : loadedText
      ? `${batchStep.current}/${batchStep.total} · ${loadedText}`
      : `${batchStep.current}/${batchStep.total}`
    : pct !== null
    ? `Downloading ${pct}%`
    : loadedText
    ? `Downloading… (${loadedText})`
    : "Downloading…";

  const statusDetail = isMultiBatch
    ? pct !== null
      ? `Downloading ${modelName} (${batchStep.current} of ${batchStep.total}, ${pct}%)`
      : loadedText
      ? `Downloading ${modelName} (${batchStep.current} of ${batchStep.total}, ${loadedText})`
      : `Downloading ${modelName} (${batchStep.current} of ${batchStep.total})`
    : pct !== null
    ? `Downloading ${modelName} (${pct}%)`
    : loadedText
    ? `Downloading ${modelName} (${loadedText})`
    : `Downloading ${modelName}`;

  const label = `Engine & Models — ${statusDetail}`;
  return {
    badgeText,
    pct,
    ariaLabel: label,
    title: label
  };
}

export interface DownloadAllLabel {
  label: string;
  title: string;
  ariaLabel: string;
}

export function formatDownloadAllLabel(
  uncachedCount: number,
  remainingBytes: number,
  downloadingAll: boolean
): DownloadAllLabel {
  if (downloadingAll) {
    return {
      label: "Downloading…",
      title: "Downloading remaining AI models",
      ariaLabel: "Downloading remaining AI models"
    };
  }
  if (uncachedCount > 0 && remainingBytes > 0) {
    const sizeText = `~${formatCacheSize(remainingBytes)}`;
    const noun = uncachedCount === 1 ? "model" : "models";
    const detail = `Download all ${uncachedCount} uncached ${noun} (${sizeText})`;
    return {
      label: `Download all (${uncachedCount} · ${sizeText})`,
      title: detail,
      ariaLabel: detail
    };
  }
  if (uncachedCount > 0) {
    const noun = uncachedCount === 1 ? "model" : "models";
    const detail = `Download all ${uncachedCount} uncached ${noun}`;
    return {
      label: `Download all (${uncachedCount})`,
      title: detail,
      ariaLabel: detail
    };
  }
  return {
    label: "Download all",
    title: "All AI models are already cached",
    ariaLabel: "Download all"
  };
}

export function formatClearAllPrompt(cachedCount: number, totalCachedBytes: number): string {
  const noun = cachedCount === 1 ? "model" : "models";
  if (totalCachedBytes > 0) {
    return `Clear ${cachedCount} cached ${noun} (${formatCacheSize(totalCachedBytes)})?`;
  }
  return `Clear ${cachedCount} cached ${noun}?`;
}

export function resolvePopoverEscapeAction(
  confirmingClear: ConfirmingClearTarget
): "cancel-confirm" | "close-popover" {
  return confirmingClear !== null ? "cancel-confirm" : "close-popover";
}

export type ModelRowAction =
  | "download"
  | "resume"
  | "clear"
  | "clearing"
  | "cancel-download"
  | "confirm-clear"
  | "cancel-clear";

export function formatModelRowActionAriaLabel(
  action: ModelRowAction,
  displayName: string,
  sizeText?: string
): string {
  switch (action) {
    case "download":
      return `Download ${displayName}`;
    case "resume":
      return `Resume ${displayName}`;
    case "clear":
      return `Clear ${displayName}`;
    case "clearing":
      return `Clearing… ${displayName}`;
    case "cancel-download":
      return `Cancel ${displayName} download`;
    case "confirm-clear":
      return sizeText
        ? `Confirm clear ${displayName} (${sizeText})`
        : `Confirm clear ${displayName}`;
    case "cancel-clear":
      return `Cancel clearing ${displayName}`;
  }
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
    onProgress: (info: ModelDownloadProgress) => void,
    options?: ModelDownloadOptions
  ) => Promise<number | null | void>;
  onCancelDownload: () => void;
  initialOpen?: boolean;
  initialInspection?: ModelCacheInspection | null;
  initialShowTechnicalDetails?: boolean;
  initialConfirmingClear?: ConfirmingClearTarget;
  initialActiveDownload?: ActiveModelDownload | null;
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
  onCancelDownload,
  initialOpen = false,
  initialInspection = null,
  initialShowTechnicalDetails = false,
  initialConfirmingClear = null,
  initialActiveDownload = null
}: ModelCachePopoverProps) {
  const [open, setOpen] = useState(initialOpen);
  const [loading, setLoading] = useState(false);
  const [clearingKey, setClearingKey] = useState<ModelKey | "all" | null>(null);
  const [confirmingClear, setConfirmingClear] = useState<ConfirmingClearTarget>(initialConfirmingClear);
  const [activeDownload, setActiveDownload] = useState<ActiveModelDownload | null>(initialActiveDownload);
  const [downloadBatch, setDownloadBatch] = useState<DownloadBatchStep | null>(null);
  const [downloadingAll, setDownloadingAll] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [inspection, setInspection] = useState<ModelCacheInspection | null>(initialInspection);
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(initialShowTechnicalDetails);
  const [mobilePopoverStyle, setMobilePopoverStyle] = useState<CSSProperties | undefined>(undefined);
  const wrapRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const confirmCancelBtnRef = useRef<HTMLButtonElement>(null);
  const clearAllBtnRef = useRef<HTMLButtonElement>(null);
  const rowActionBtnRefs = useRef<Map<ModelKey, HTMLButtonElement | null>>(new Map());
  const pendingFocusTargetRef = useRef<ConfirmingClearTarget>(null);
  const cancelAllRef = useRef(false);

  const setRowActionBtnRef = useCallback((key: ModelKey) => {
    return (el: HTMLButtonElement | null) => {
      if (el) {
        rowActionBtnRefs.current.set(key, el);
      } else {
        rowActionBtnRefs.current.delete(key);
      }
    };
  }, []);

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
    if (!open) {
      pendingFocusTargetRef.current = null;
      setConfirmingClear(null);
      return;
    }
    void refresh();
  }, [open, refreshToken, refresh]);

  useEffect(() => {
    if (!open || !confirmingClear || !inspection) return;
    if (confirmingClear === "all") {
      if (!inspection.entries.some(e => e.status !== "uncached")) {
        pendingFocusTargetRef.current = "all";
        setConfirmingClear(null);
      }
      return;
    }
    const target = inspection.entries.find(e => e.key === confirmingClear);
    if (!target || target.status === "uncached") {
      pendingFocusTargetRef.current = confirmingClear;
      setConfirmingClear(null);
    }
  }, [open, confirmingClear, inspection]);

  useEffect(() => {
    if (!open) return;
    if (confirmingClear !== null) {
      resolvePopoverFocusTarget(confirmCancelBtnRef.current, popoverRef.current)?.focus();
      return;
    }
    const pendingTarget = pendingFocusTargetRef.current;
    if (!pendingTarget) return;
    if (clearingKey !== null) {
      resolvePopoverFocusTarget(popoverRef.current)?.focus();
      return;
    }
    pendingFocusTargetRef.current = null;
    const primary =
      pendingTarget === "all"
        ? clearAllBtnRef.current
        : rowActionBtnRefs.current.get(pendingTarget);
    resolvePopoverFocusTarget(primary, popoverRef.current)?.focus();
  }, [open, confirmingClear, clearingKey, inspection]);

  const dismissPopover = useCallback(() => {
    pendingFocusTargetRef.current = null;
    setConfirmingClear(null);
    setOpen(false);
  }, []);

  const cancelClearConfirmation = useCallback((target: Exclude<ConfirmingClearTarget, null>) => {
    pendingFocusTargetRef.current = target;
    setConfirmingClear(null);
  }, []);

  const handleBeforeEscape = useCallback(() => {
    if (resolvePopoverEscapeAction(confirmingClear) === "cancel-confirm" && confirmingClear !== null) {
      pendingFocusTargetRef.current = confirmingClear;
      setConfirmingClear(null);
      return true;
    }
    return false;
  }, [confirmingClear]);

  usePopoverDismiss({
    open,
    containerRef: wrapRef,
    triggerRef,
    initialFocusRef: closeBtnRef,
    onDismiss: dismissPopover,
    onBeforeEscape: handleBeforeEscape
  });

  useLayoutEffect(() => {
    if (!open || typeof window === "undefined") {
      setMobilePopoverStyle(undefined);
      return;
    }

    const updateMobilePosition = () => {
      if (window.innerWidth > 760 || !triggerRef.current) {
        setMobilePopoverStyle(undefined);
        return;
      }
      const rect = triggerRef.current.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const maxTop = Math.max(12, viewportHeight - 200);
      const top = Math.max(12, Math.min(Math.round(rect.bottom + 8), maxTop));
      const maxHeight = Math.max(160, Math.round(viewportHeight - top - 12));
      setMobilePopoverStyle({ top: `${top}px`, maxHeight: `${maxHeight}px` });
    };

    updateMobilePosition();
    window.addEventListener("resize", updateMobilePosition);
    window.addEventListener("scroll", updateMobilePosition, { passive: true });
    return () => {
      window.removeEventListener("resize", updateMobilePosition);
      window.removeEventListener("scroll", updateMobilePosition);
    };
  }, [open]);

  const handleClearOne = async (key: ModelKey) => {
    pendingFocusTargetRef.current = key;
    setConfirmingClear(null);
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
    pendingFocusTargetRef.current = "all";
    setConfirmingClear(null);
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
    setConfirmingClear(null);
    setDownloadError(null);
    setDownloadBatch(null);
    setActiveDownload({
      key,
      loaded: 0,
      total: 0,
      statusText: "Downloading…"
    });
    try {
      const sizeBytes = await onDownloadModel(
        key,
        info => updateDownloadProgress(key, info),
        { suppressCacheRefresh: true }
      );
      setInspection(prev => applyDownloadedModelToInspection(prev, key, sizeBytes ?? null));
      if (!inspection || typeof sizeBytes !== "number") {
        await refresh();
      }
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
    const entries = inspection?.entries ?? [];
    if (!entries.some(entry => !entry.cached)) return;

    cancelAllRef.current = false;
    setConfirmingClear(null);
    setDownloadError(null);
    setDownloadingAll(true);
    await runBatchModelDownload({
      entries,
      isCancelled: () => cancelAllRef.current,
      onStep: (step, key) => {
        setDownloadBatch(step);
        setActiveDownload({
          key,
          loaded: 0,
          total: 0,
          statusText: "Downloading…"
        });
      },
      onDownloadModel,
      onProgress: updateDownloadProgress,
      onModelDownloaded: (key, sizeBytes) => {
        setInspection(prev => applyDownloadedModelToInspection(prev, key, sizeBytes));
      },
      onError: err => {
        if (!isAbortError(err)) {
          setDownloadError(err instanceof Error ? err.message : String(err));
        }
      },
      onFinally: async () => {
        cancelAllRef.current = false;
        setActiveDownload(null);
        setDownloadBatch(null);
        setDownloadingAll(false);
        await refresh();
      }
    });
  };

  const handleCancelDownload = () => {
    cancelAllRef.current = true;
    onCancelDownload();
  };

  const totalCount = inspection?.entries.length ?? 0;
  const cachedCount = inspection ? inspection.entries.filter(e => e.cached).length : 0;
  const clearableCount = inspection
    ? inspection.entries.filter(e => e.status !== "uncached").length
    : 0;
  const { count: uncachedCount, totalBytes: remainingDownloadBytes } = summarizeUncachedModels(
    inspection?.entries ?? []
  );
  const isDownloading = activeDownload !== null || downloadingAll;
  const isActionLocked = busy || clearingKey !== null || isDownloading;
  const triggerDownload = formatTriggerDownloadSummary(activeDownload, downloadBatch, downloadingAll);
  const downloadAllCopy = formatDownloadAllLabel(uncachedCount, remainingDownloadBytes, downloadingAll);

  return (
    <div className="models-popover-wrap" ref={wrapRef}>
      {isDownloading && !open && (
        <button
          type="button"
          className="subtle small-btn models-cancel-btn models-trigger-cancel-btn"
          onClick={handleCancelDownload}
          aria-label="Cancel model download"
          title="Cancel active model download"
        >
          Cancel
        </button>
      )}
      <button
        ref={triggerRef}
        type="button"
        className={`subtle small-btn models-trigger-btn ${open ? "active" : ""} ${
          triggerDownload ? "downloading" : ""
        }`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls="models-cache-popover"
        aria-busy={isDownloading || undefined}
        aria-label={triggerDownload ? triggerDownload.ariaLabel : undefined}
        onClick={() => setOpen(v => !v)}
        title={triggerDownload ? triggerDownload.title : DEFAULT_TRIGGER_TITLE}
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
        {triggerDownload && (
          <>
            <span className="models-trigger-badge" aria-hidden="true">
              {triggerDownload.badgeText}
            </span>
            <span className="models-trigger-progress" aria-hidden="true">
              <span
                className={`models-trigger-progress-fill ${
                  triggerDownload.pct === null ? "indeterminate" : ""
                }`}
                style={triggerDownload.pct !== null ? { width: `${triggerDownload.pct}%` } : undefined}
              />
            </span>
          </>
        )}
      </button>

      {open && (
        <div
          ref={popoverRef}
          id="models-cache-popover"
          className="models-popover"
          role="dialog"
          aria-label="Engine and AI models"
          tabIndex={-1}
          style={mobilePopoverStyle}
        >
          <div className="models-popover-head">
            <div>
              <strong>Engine &amp; Models</strong>
              <span className="models-popover-sub">
                {!inspection || (loading && !isDownloading)
                  ? "Checking Cache Storage…"
                  : !inspection.supported
                  ? "Browser Cache Storage unavailable"
                  : cachedCount > 0 || clearableCount > 0
                  ? `${cachedCount}/${totalCount} cached · ${formatCacheSize(inspection.totalCachedBytes)}`
                  : `0/${totalCount} cached · No models cached yet`}
              </span>
            </div>
            <button
              ref={closeBtnRef}
              type="button"
              className="models-popover-close"
              onClick={() => {
                dismissPopover();
                resolveReturnFocusTarget(triggerRef.current)?.focus();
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

          <ul className="models-popover-list" aria-label="AI models">
            {(inspection?.entries ?? []).map(entry => {
              const isRowDownloading = activeDownload?.key === entry.key;
              const isRowConfirming = confirmingClear === entry.key;
              const isBundle = entry.assetCount > 1;
              const isPartial = entry.status === "partial";
              const summaryText = isBundle
                ? `${entry.taskSummary} · ${entry.assetCount} files`
                : entry.taskSummary;
              const technicalText = isBundle
                ? `${entry.technicalName} · ${entry.assetCount} files (${entry.assets
                    .map(asset => asset.localFile)
                    .join(", ")})`
                : entry.technicalName;
              const sizeText =
                entry.status === "cached"
                  ? entry.sizeBytes !== null
                    ? formatCacheSize(entry.sizeBytes)
                    : entry.approxSize
                  : isPartial
                  ? `${formatCacheSize(entry.sizeBytes ?? 0)} / ${formatCacheSize(entry.maxBytes)}`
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
                <li
                  className={`models-popover-row ${isRowDownloading ? "downloading" : ""}`}
                  key={entry.key}
                >
                  <div className="models-row-top">
                    <div className="models-row-meta">
                      <span className="models-row-name">{entry.displayName}</span>
                      <span className="models-row-summary" title={summaryText}>
                        {summaryText}
                      </span>
                      {showTechnicalDetails && (
                        <span className="models-row-tech" title={technicalText}>
                          {technicalText}
                        </span>
                      )}
                      <span className="models-row-info">
                        <span
                          className={`models-status-pill ${
                            isRowDownloading
                              ? "downloading"
                              : entry.status === "cached"
                              ? "cached"
                              : isPartial
                              ? "partial"
                              : "uncached"
                          }`}
                        >
                          {isRowDownloading
                            ? pct !== null
                              ? `${pct}%`
                              : "Downloading"
                            : entry.status === "cached"
                            ? "Cached"
                            : isPartial
                            ? `Partially cached (${entry.cachedAssetCount}/${entry.assetCount})`
                            : "Not cached"}
                        </span>
                        <span>{sizeText}</span>
                      </span>
                    </div>
                    <div className="models-row-actions">
                      {isRowDownloading ? (
                        <button
                          ref={setRowActionBtnRef(entry.key)}
                          type="button"
                          className="subtle small-btn models-cancel-btn"
                          onClick={handleCancelDownload}
                          aria-label={formatModelRowActionAriaLabel("cancel-download", entry.displayName)}
                        >
                          Cancel
                        </button>
                      ) : isRowConfirming ? (
                        <>
                          <button
                            type="button"
                            className="small-btn models-confirm-clear-btn"
                            onClick={() => void handleClearOne(entry.key)}
                            disabled={isActionLocked}
                            aria-label={formatModelRowActionAriaLabel(
                              "confirm-clear",
                              entry.displayName,
                              isBundle ? `${entry.assetCount} files, ${sizeText}` : sizeText
                            )}
                            title={`Free ${
                              isBundle ? `${entry.assetCount} files (${sizeText})` : sizeText
                            } from local cache`}
                          >
                            Confirm clear
                          </button>
                          <button
                            ref={confirmCancelBtnRef}
                            type="button"
                            className="subtle small-btn models-confirm-cancel-btn"
                            onClick={() => cancelClearConfirmation(entry.key)}
                            disabled={isActionLocked}
                            aria-label={formatModelRowActionAriaLabel("cancel-clear", entry.displayName)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : entry.status === "cached" ? (
                        <button
                          ref={setRowActionBtnRef(entry.key)}
                          type="button"
                          className="subtle small-btn models-clear-btn"
                          onClick={() => setConfirmingClear(entry.key)}
                          disabled={isActionLocked}
                          aria-label={formatModelRowActionAriaLabel(
                            clearingKey === entry.key ? "clearing" : "clear",
                            entry.displayName
                          )}
                        >
                          {clearingKey === entry.key ? "Clearing…" : "Clear"}
                        </button>
                      ) : isPartial ? (
                        <>
                          <button
                            type="button"
                            className="subtle small-btn models-download-btn"
                            onClick={() => void handleDownloadOne(entry.key)}
                            disabled={!inspection?.supported || isActionLocked}
                            aria-label={formatModelRowActionAriaLabel("resume", entry.displayName)}
                            title={`Resume downloading missing files for ${entry.displayName}`}
                          >
                            Resume
                          </button>
                          <button
                            ref={setRowActionBtnRef(entry.key)}
                            type="button"
                            className="subtle small-btn models-clear-btn"
                            onClick={() => setConfirmingClear(entry.key)}
                            disabled={isActionLocked}
                            aria-label={formatModelRowActionAriaLabel(
                              clearingKey === entry.key ? "clearing" : "clear",
                              entry.displayName
                            )}
                          >
                            {clearingKey === entry.key ? "Clearing…" : "Clear"}
                          </button>
                        </>
                      ) : (
                        <button
                          ref={setRowActionBtnRef(entry.key)}
                          type="button"
                          className="subtle small-btn models-download-btn"
                          onClick={() => void handleDownloadOne(entry.key)}
                          disabled={!inspection?.supported || isActionLocked}
                          aria-label={formatModelRowActionAriaLabel("download", entry.displayName)}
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
                </li>
              );
            })}
          </ul>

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

          <div className={`models-popover-foot ${confirmingClear === "all" ? "confirming" : ""}`}>
            {confirmingClear === "all" ? (
              <>
                <span className="models-confirm-prompt">
                  {formatClearAllPrompt(clearableCount, inspection?.totalCachedBytes ?? 0)}
                </span>
                <div className="models-popover-foot-actions">
                  <button
                    type="button"
                    className="small-btn models-confirm-clear-btn"
                    onClick={() => void handleClearAll()}
                    disabled={clearableCount === 0 || isActionLocked}
                  >
                    Confirm clear
                  </button>
                  <button
                    ref={confirmCancelBtnRef}
                    type="button"
                    className="subtle small-btn models-confirm-cancel-btn"
                    onClick={() => cancelClearConfirmation("all")}
                    disabled={isActionLocked}
                  >
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <>
                <span className="models-cache-name">{RUNTIME_COPY.storageFooter}</span>
                <div className="models-popover-foot-actions">
                  <button
                    type="button"
                    className="subtle small-btn models-download-all-btn"
                    onClick={() => void handleDownloadAll()}
                    disabled={!inspection?.supported || uncachedCount === 0 || isActionLocked}
                    title={downloadAllCopy.title}
                    aria-label={downloadAllCopy.ariaLabel}
                  >
                    {downloadAllCopy.label}
                  </button>
                  <button
                    ref={clearAllBtnRef}
                    type="button"
                    className="subtle small-btn models-clear-all-btn"
                    onClick={() => setConfirmingClear("all")}
                    disabled={clearableCount === 0 || isActionLocked}
                  >
                    {clearingKey === "all" ? "Clearing…" : "Clear all"}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

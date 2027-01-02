import { useEffect, useState } from "react";
import type { InferenceErrorState } from "../types/inference";
import { MODEL_CATALOG } from "../utils/modelCache";
import { ERROR_ACTION_COPY } from "../utils/uiCopy";

interface InferenceErrorBannerProps {
  error: InferenceErrorState;
  busy: boolean;
  onRetry: () => void;
  onSwitchToWasmAndRetry: () => void;
  onLowerRoiAndRetry: () => void;
  onClearCacheAndRetry: () => void;
  onDismiss: () => void;
}

function getModelDisplayName(error: InferenceErrorState): string {
  if (error.modelKey && MODEL_CATALOG[error.modelKey]) {
    const entry = MODEL_CATALOG[error.modelKey];
    return `${entry.displayName} (${entry.approxSize})`;
  }
  return "AI model";
}

function getOperationLabel(operation: InferenceErrorState["operation"]): string {
  if (operation === "enhance") return "Enhance";
  if (operation === "cutout") return "Cutout";
  if (operation === "segment") return "Object selection";
  if (operation === "face_detect") return "Face detection";
  if (operation === "generate") return "Generate";
  return "Restore";
}

function getErrorCopy(error: InferenceErrorState): { title: string; detail: string } {
  const modelLabel = getModelDisplayName(error);
  const opLabel = getOperationLabel(error.operation);
  const sizeSuffix =
    error.operation === "restore" && error.procRes
      ? ` at the ${error.procRes}px processing limit`
      : "";
  const batchSuffix = error.batchItemName ? ` on ${error.batchItemName}` : "";
  const preservedCopy = error.batchItemName
    ? "Completed outputs are preserved."
    : error.operation === "generate"
    ? "Your prompt and settings are preserved."
    : "Your image and mask are preserved.";

  switch (error.code) {
    case "webgpu_oom":
      return {
        title: "Graphics memory limit reached",
        detail:
          error.operation === "generate"
            ? `${modelLabel} ran out of graphics memory. Switch to CPU mode and try again. ${preservedCopy}`
            : `${modelLabel} ran out of graphics memory${batchSuffix || sizeSuffix}. Switch to CPU mode or use a smaller processing size. ${preservedCopy}`
      };
    case "download_timeout":
      return {
        title: "Model download timed out",
        detail: `${modelLabel} took too long to download${batchSuffix}. Retry or clear the local cache and try again.`
      };
    case "network_error":
      return {
        title: "Could not download AI model",
        detail: `${modelLabel} could not be downloaded${batchSuffix}. Check your connection and retry or clear the local cache.`
      };
    case "integrity_mismatch":
      return {
        title: "Downloaded model file could not be verified",
        detail: `${modelLabel} appears incomplete or corrupted${batchSuffix}. Clear the cached file and retry the download.`
      };
    case "memory_guard":
      return {
        title: "Output size exceeds browser memory limit",
        detail: "This output is too large for browser memory. Try a lower upscale factor or smaller canvas size."
      };
    case "inference_error":
    default:
      return {
        title: `${opLabel} could not complete`,
        detail: `Something went wrong while running ${opLabel.toLowerCase()}${batchSuffix}. ${preservedCopy}`
      };
  }
}

export function InferenceErrorBanner({
  error,
  busy,
  onRetry,
  onSwitchToWasmAndRetry,
  onLowerRoiAndRetry,
  onClearCacheAndRetry,
  onDismiss
}: InferenceErrorBannerProps) {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  useEffect(() => {
    setShowTechnicalDetails(false);
  }, [error]);

  const { title, detail } = getErrorCopy(error);
  const technicalModelName =
    error.modelKey && MODEL_CATALOG[error.modelKey]
      ? MODEL_CATALOG[error.modelKey].technicalName
      : null;

  const showWasmFallback = error.engine === "webgpu";
  const showLowerRoi =
    error.operation === "restore" &&
    error.procRes !== undefined &&
    Number(error.procRes) > 1024;
  const showClearCache =
    error.code === "download_timeout" ||
    error.code === "network_error" ||
    error.code === "integrity_mismatch" ||
    (error.code === "inference_error" &&
      /model|onnx|protobuf|session|load|cache/i.test(error.rawMessage));

  const primaryAction: "wasm" | "clear" | "retry" = showWasmFallback
    ? "wasm"
    : showClearCache
    ? "clear"
    : "retry";

  return (
    <section
      className="inference-error-banner"
      role="alert"
      aria-label="Error recovery"
    >
      <div className="inference-error-info">
        <div className="inference-error-icon" aria-hidden="true">
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        </div>
        <div className="inference-error-meta">
          <strong className="inference-error-title">{title}</strong>
          <span className="inference-error-details">{detail}</span>
          <button
            type="button"
            className="inference-error-tech-toggle"
            aria-expanded={showTechnicalDetails}
            onClick={() => setShowTechnicalDetails(v => !v)}
          >
            <svg
              className={`models-tech-chevron ${showTechnicalDetails ? "open" : ""}`}
              width="11"
              height="11"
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
            <span>{ERROR_ACTION_COPY.technicalDetails}</span>
          </button>
          {showTechnicalDetails && (
            <div className="inference-error-tech-panel">
              <div className="inference-error-tech-meta">
                <span>Code: {error.code}</span>
                <span>Engine: {error.engine}</span>
                {technicalModelName && <span>Model: {technicalModelName}</span>}
                {error.procRes && <span>Limit: {error.procRes}px</span>}
              </div>
              <code className="inference-error-raw">{error.rawMessage}</code>
            </div>
          )}
        </div>
      </div>

      <div className="inference-error-actions">
        {showWasmFallback && (
          <button
            type="button"
            className={`${primaryAction === "wasm" ? "primary" : "subtle"} small-btn`}
            onClick={onSwitchToWasmAndRetry}
            disabled={busy}
          >
            {ERROR_ACTION_COPY.switchToCpuAndRetry}
          </button>
        )}
        {showLowerRoi && (
          <button
            type="button"
            className="subtle small-btn"
            onClick={onLowerRoiAndRetry}
            disabled={busy}
          >
            {ERROR_ACTION_COPY.use1024LimitAndRetry}
          </button>
        )}
        {showClearCache && (
          <button
            type="button"
            className={`${primaryAction === "clear" ? "primary" : "subtle"} small-btn`}
            onClick={onClearCacheAndRetry}
            disabled={busy}
          >
            {ERROR_ACTION_COPY.clearCacheAndRetry}
          </button>
        )}
        <button
          type="button"
          className={`${primaryAction === "retry" ? "primary" : "subtle"} small-btn`}
          onClick={onRetry}
          disabled={busy}
        >
          {ERROR_ACTION_COPY.retry}
        </button>
        <button
          type="button"
          className="inference-error-dismiss"
          onClick={onDismiss}
          aria-label="Dismiss error banner"
          title="Dismiss"
        >
          ×
        </button>
      </div>
    </section>
  );
}

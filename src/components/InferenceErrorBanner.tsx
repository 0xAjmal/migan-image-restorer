import type { InferenceErrorState } from "../types/inference";
import { MODEL_CATALOG } from "../utils/modelCache";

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
    return `${entry.name} (${entry.approxSize})`;
  }
  return "AI model";
}

function getOperationLabel(operation: InferenceErrorState["operation"]): string {
  if (operation === "enhance") return "Enhance";
  if (operation === "cutout") return "Cutout";
  if (operation === "segment") return "Object selection";
  return "Restore";
}

function getErrorCopy(error: InferenceErrorState): { title: string; detail: string } {
  const modelLabel = getModelDisplayName(error);
  const opLabel = getOperationLabel(error.operation);
  const roiSuffix =
    error.operation === "restore" && error.procRes
      ? ` on the ${error.procRes}px region`
      : "";
  const batchSuffix = error.batchItemName ? ` on ${error.batchItemName}` : "";
  const preservedCopy = error.batchItemName
    ? "Completed outputs are preserved."
    : "Your image and mask are preserved.";

  switch (error.code) {
    case "webgpu_oom":
      return {
        title: "WebGPU inference failed — out of memory",
        detail: `${modelLabel} ran out of GPU memory${batchSuffix || roiSuffix}. ${preservedCopy}`
      };
    case "download_timeout":
      return {
        title: "Model download timed out",
        detail: `${modelLabel} took too long to download${batchSuffix}. Retry or clear the cached entry and try again.`
      };
    case "network_error":
      return {
        title: "Model download failed",
        detail: `Could not download ${modelLabel}${batchSuffix} (${error.rawMessage}). Check your connection and retry or clear the cache.`
      };
    case "integrity_mismatch":
      return {
        title: "Model cache verification failed",
        detail: `${modelLabel} failed SHA-256 verification${batchSuffix}. Clear the cached file and retry the download.`
      };
    case "memory_guard":
      return {
        title: "Output exceeds browser memory guard",
        detail: error.rawMessage
      };
    case "inference_error":
    default:
      return {
        title: `${opLabel} inference failed`,
        detail: `${error.rawMessage}${batchSuffix}. ${preservedCopy}`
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
  const { title, detail } = getErrorCopy(error);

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
      aria-label="Inference error recovery"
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
            Switch to WASM &amp; Retry
          </button>
        )}
        {showLowerRoi && (
          <button
            type="button"
            className="subtle small-btn"
            onClick={onLowerRoiAndRetry}
            disabled={busy}
          >
            Lower ROI to 1024px &amp; Retry
          </button>
        )}
        {showClearCache && (
          <button
            type="button"
            className={`${primaryAction === "clear" ? "primary" : "subtle"} small-btn`}
            onClick={onClearCacheAndRetry}
            disabled={busy}
          >
            Clear cache &amp; Retry
          </button>
        )}
        <button
          type="button"
          className={`${primaryAction === "retry" ? "primary" : "subtle"} small-btn`}
          onClick={onRetry}
          disabled={busy}
        >
          Retry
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

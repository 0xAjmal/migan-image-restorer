import type { ErrorFeedback } from "../utils/errorClassification";

interface DockedFeedbackProps {
  status: "idle" | "loading" | "ready" | "running" | "error";
  message: string;
  progress: number | null;
  errorFeedback: ErrorFeedback | null;
  engine: "webgpu" | "wasm";
  onRetry: () => void;
  onSwitchToWasm: () => void;
  onDismiss: () => void;
}

export function DockedFeedback({
  status,
  message,
  progress,
  errorFeedback,
  engine,
  onRetry,
  onSwitchToWasm,
  onDismiss
}: DockedFeedbackProps) {
  if (status === "error" && errorFeedback) {
    const showRetry =
      (errorFeedback.category === "network" ||
        errorFeedback.category === "integrity" ||
        errorFeedback.category === "unknown") &&
      Boolean(errorFeedback.retryTask);
    const showSwitchWasm = errorFeedback.category === "webgpu_oom" && engine !== "wasm";
    const showOomRetry = errorFeedback.category === "webgpu_oom" && engine === "wasm" && Boolean(errorFeedback.retryTask);

    return (
      <div className="feedback-card feedback-card--error" role="alert">
        <div className="feedback-title">{errorFeedback.title}</div>
        <p className="feedback-detail">{errorFeedback.detail}</p>
        <div className="feedback-actions">
          {showRetry && (
            <button type="button" className="feedback-btn-primary" onClick={onRetry}>
              Retry
            </button>
          )}
          {showSwitchWasm && (
            <button type="button" className="feedback-btn-primary" onClick={onSwitchToWasm}>
              Switch to WASM
            </button>
          )}
          {showOomRetry && (
            <button type="button" className="feedback-btn-primary" onClick={onRetry}>
              Retry
            </button>
          )}
          <button type="button" className="feedback-btn-dismiss" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
    );
  }

  const isActive = status === "loading" || status === "running" || progress !== null;

  if (!message && !isActive) {
    return null;
  }

  return (
    <div
      className={`feedback-card ${isActive ? "feedback-card--active" : "feedback-card--info"}`}
      role="status"
      aria-live="polite"
    >
      <div className="feedback-status-row">
        <span className={`status-dot ${isActive ? "status-dot--active" : ""}`} />
        <span className="feedback-status-text">{message}</span>
        {progress !== null && <span className="feedback-pct">{progress}%</span>}
      </div>
      {progress !== null && (
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${progress}%` }} />
        </div>
      )}
    </div>
  );
}

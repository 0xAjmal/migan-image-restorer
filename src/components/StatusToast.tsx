import { useEffect, useRef, useState } from "react";
import type { CSSProperties, FocusEvent } from "react";
import {
  DEFAULT_STATUS_TOAST_TIMING_MODE,
  resolveStatusToastDurationMs,
  type StatusToastTimingMode,
  type StatusToastTone
} from "../utils/statusToast";

interface StatusToastProps {
  id: number;
  message: string;
  tone: StatusToastTone;
  timingMode?: StatusToastTimingMode;
  durationMs?: number | null;
  onDismiss: () => void;
}

export function StatusToast({
  id,
  message,
  tone,
  timingMode = DEFAULT_STATUS_TOAST_TIMING_MODE,
  durationMs,
  onDismiss
}: StatusToastProps) {
  const resolvedDurationMs =
    durationMs !== undefined ? durationMs : resolveStatusToastDurationMs(timingMode);

  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;

  const remainingMsRef = useRef<number | null>(resolvedDurationMs);
  const startedAtRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // Reset countdown whenever a new toast id or duration arrives.
  useEffect(() => {
    remainingMsRef.current = resolvedDurationMs;
    startedAtRef.current = null;
  }, [id, resolvedDurationMs]);

  useEffect(() => {
    if (resolvedDurationMs === null) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      startedAtRef.current = null;
      remainingMsRef.current = null;
      return;
    }

    if (paused) {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (startedAtRef.current !== null && remainingMsRef.current !== null) {
        const elapsed = Date.now() - startedAtRef.current;
        remainingMsRef.current = Math.max(0, remainingMsRef.current - elapsed);
        startedAtRef.current = null;
      }
      return;
    }

    const delay = Math.max(0, remainingMsRef.current ?? resolvedDurationMs);
    startedAtRef.current = Date.now();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      startedAtRef.current = null;
      remainingMsRef.current = 0;
      onDismissRef.current();
    }, delay);

    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [id, resolvedDurationMs, paused]);

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setFocused(false);
    }
  };

  const progressStyle =
    resolvedDurationMs !== null
      ? ({
          "--status-toast-duration": `${resolvedDurationMs}ms`
        } as CSSProperties)
      : undefined;

  return (
    <div
      className={`status-toast status-toast--${tone}${paused ? " paused" : ""}`}
      data-tone={tone}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={handleBlur}
    >
      <div className="status-toast-body">
        <span className="status-toast-icon" aria-hidden="true">
          {tone === "success" ? (
            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z"
              />
            </svg>
          ) : tone === "warning" ? (
            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M8.485 2.495c.673-1.167 2.357-1.167 3.03 0l6.28 10.875c.673 1.167-.17 2.625-1.516 2.625H3.72c-1.347 0-2.189-1.458-1.515-2.625L8.485 2.495zM10 6a.75.75 0 01.75.75v3.5a.75.75 0 01-1.5 0v-3.5A.75.75 0 0110 6zm0 9a1 1 0 100-2 1 1 0 000 2z"
              />
            </svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a.75.75 0 000 1.5h.253a.25.25 0 01.244.304l-.459 2.066A1.75 1.75 0 0010.747 15H11a.75.75 0 000-1.5h-.253a.25.25 0 01-.244-.304l.459-2.066A1.75 1.75 0 009.253 9H9z"
              />
            </svg>
          )}
        </span>
        <span className="status-toast-msg">{message}</span>
        <button
          type="button"
          className="status-toast-close"
          aria-label="Dismiss notification"
          onClick={onDismiss}
        >
          ×
        </button>
      </div>
      {resolvedDurationMs !== null && (
        <div className="status-toast-progress" aria-hidden="true">
          <div
            key={`${id}-${resolvedDurationMs}`}
            className="status-toast-progress-bar"
            style={progressStyle}
          />
        </div>
      )}
    </div>
  );
}

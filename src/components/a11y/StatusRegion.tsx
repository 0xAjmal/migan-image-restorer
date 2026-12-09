import { useEffect, useRef, useState, type ReactNode } from "react";

export type LivePoliteness = "polite" | "assertive";

export interface ProgressThrottleInput {
  progress: number;
  lastProgress: number | null;
  now: number;
  lastAnnouncedAt: number;
  minStep?: number;
  minIntervalMs?: number;
}

/**
 * Determines whether a high-frequency progress update should be announced
 * to a polite live region without flooding the screen reader speech queue.
 */
export function shouldAnnounceProgress({
  progress,
  lastProgress,
  now,
  lastAnnouncedAt,
  minStep = 25,
  minIntervalMs = 2000
}: ProgressThrottleInput): boolean {
  if (lastProgress === null) return true;
  if (progress < lastProgress) return true;
  if (progress >= 100 && lastProgress < 100) return true;
  if (progress - lastProgress >= minStep) return true;
  if (now - lastAnnouncedAt >= minIntervalMs) return true;
  return false;
}

export interface ThrottledStatusAnnouncement {
  politeMessage: string;
  assertiveMessage: string;
}

/**
 * Separates polite status updates from assertive error alerts and throttles
 * high-frequency progress messages while never suppressing completion or errors.
 */
export function useThrottledStatusAnnouncement(
  isError: boolean,
  message: string,
  progress: number | null,
  options?: { minStep?: number; minIntervalMs?: number }
): ThrottledStatusAnnouncement {
  const [politeMessage, setPoliteMessage] = useState(() => (isError ? "" : message));
  const [assertiveMessage, setAssertiveMessage] = useState(() => (isError ? message : ""));
  const lastProgressRef = useRef<number | null>(progress);
  const lastAnnouncedAtRef = useRef<number>(0);

  const minStep = options?.minStep ?? 25;
  const minIntervalMs = options?.minIntervalMs ?? 2000;

  useEffect(() => {
    if (isError) {
      lastProgressRef.current = null;
      lastAnnouncedAtRef.current = 0;
      setPoliteMessage("");
      setAssertiveMessage(message);
      return;
    }

    setAssertiveMessage("");

    if (progress === null) {
      lastProgressRef.current = null;
      lastAnnouncedAtRef.current = 0;
      setPoliteMessage(message);
      return;
    }

    const now = Date.now();
    if (
      shouldAnnounceProgress({
        progress,
        lastProgress: lastProgressRef.current,
        now,
        lastAnnouncedAt: lastAnnouncedAtRef.current,
        minStep,
        minIntervalMs
      })
    ) {
      lastProgressRef.current = progress;
      lastAnnouncedAtRef.current = now;
      setPoliteMessage(message);
    }
  }, [isError, message, progress, minStep, minIntervalMs]);

  return { politeMessage, assertiveMessage };
}

export interface StatusRegionProps {
  /** Single-channel wrapper mode (e.g. ExportModal .est-meta). */
  politeness?: LivePoliteness;
  /** Dual-channel persistent live region messages (e.g. App status banner). */
  politeMessage?: string;
  assertiveMessage?: string;
  /** Render dual-channel containers as visually hidden .sr-only elements. */
  visuallyHidden?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * Renders persistently mounted ARIA live region container(s).
 * - With `children`: wraps content in a single persistent `role="status"` (polite)
 *   or `role="alert"` (assertive) live region.
 * - With `politeMessage` / `assertiveMessage`: keeps both polite (`role="status"`)
 *   and assertive (`role="alert"`) containers mounted at all times so assistive
 *   technologies do not drop announcements when roles change dynamically.
 */
export function StatusRegion({
  politeness = "polite",
  politeMessage,
  assertiveMessage,
  visuallyHidden = false,
  className,
  children
}: StatusRegionProps) {
  if (children !== undefined) {
    const role = politeness === "assertive" ? "alert" : "status";
    return (
      <div
        role={role}
        aria-live={politeness}
        aria-atomic="true"
        className={className}
      >
        {children}
      </div>
    );
  }

  const regionClass = [visuallyHidden ? "sr-only" : undefined, className]
    .filter(Boolean)
    .join(" ") || undefined;

  return (
    <>
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={regionClass}
      >
        {politeMessage ?? ""}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        className={regionClass}
      >
        {assertiveMessage ?? ""}
      </div>
    </>
  );
}

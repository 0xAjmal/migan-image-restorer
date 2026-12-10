import { useEffect, useState } from "react";
import type { SessionSummary } from "../types/document";
import { formatRelativeTime } from "../utils/sessionStorage";

interface RecoveryBannerProps {
  summary: SessionSummary;
  restoring: boolean;
  onResume: () => void;
  onDiscard: () => void;
}

export function RecoveryBanner({
  summary,
  restoring,
  onResume,
  onDiscard
}: RecoveryBannerProps) {
  const [thumbUrl, setThumbUrl] = useState<string>("");
  const [now, setNow] = useState<number>(() => Date.now());
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  useEffect(() => {
    if (!summary.thumbnailBlob) {
      setThumbUrl("");
      return;
    }
    const url = URL.createObjectURL(summary.thumbnailBlob);
    setThumbUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [summary.thumbnailBlob]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!confirmingDiscard) return;
    const timer = setTimeout(() => setConfirmingDiscard(false), 5000);
    return () => clearTimeout(timer);
  }, [confirmingDiscard]);

  useEffect(() => {
    if (restoring) setConfirmingDiscard(false);
  }, [restoring]);

  const strokeLabel =
    summary.maskActionCount === 1
      ? "1 mask stroke"
      : `${summary.maskActionCount} mask strokes`;

  const savedLabel = formatRelativeTime(summary.savedAt, now);

  return (
    <section
      className="recovery-banner"
      aria-label="Recovered Session Notification"
      role="region"
    >
      <div className="recovery-info">
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={`${summary.fileName} session thumbnail`}
            className="recovery-thumb"
          />
        ) : (
          <div className="recovery-thumb recovery-thumb-fallback" aria-hidden="true">
            ✦
          </div>
        )}
        <div className="recovery-meta">
          <strong className="recovery-title">Unsaved session recovered</strong>
          <span className="recovery-details">
            {summary.fileName} · {summary.width.toLocaleString()} × {summary.height.toLocaleString()} · {strokeLabel} · Saved {savedLabel}
          </span>
        </div>
      </div>
      <div className="recovery-actions">
        {confirmingDiscard ? (
          <div className="batch-confirm-group">
            <button
              type="button"
              className="small-btn confirm-danger-btn"
              onClick={() => {
                setConfirmingDiscard(false);
                onDiscard();
              }}
              disabled={restoring}
            >
              Confirm discard
            </button>
            <button
              type="button"
              className="subtle small-btn"
              onClick={() => setConfirmingDiscard(false)}
              disabled={restoring}
            >
              Cancel
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="subtle small-btn"
            onClick={() => setConfirmingDiscard(true)}
            disabled={restoring}
          >
            Discard
          </button>
        )}
        <button
          type="button"
          className="primary small-btn"
          onClick={onResume}
          disabled={restoring}
        >
          {restoring ? "Resuming…" : "Resume session"}
        </button>
      </div>
    </section>
  );
}

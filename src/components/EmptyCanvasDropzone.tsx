import type { KeyboardEvent, MouseEvent } from "react";
import type { SampleImage } from "../data/sampleImages";

export interface EmptyCanvasDropzoneProps {
  samples: readonly SampleImage[];
  dragOver: boolean;
  disabled: boolean;
  loadingSampleId: string | null;
  onBrowse: () => void;
  onSelectSample: (sample: SampleImage) => void;
}

export function EmptyCanvasDropzone({
  samples,
  dragOver,
  disabled,
  loadingSampleId,
  onBrowse,
  onSelectSample
}: EmptyCanvasDropzoneProps) {
  function handleDropzoneClick() {
    if (disabled) return;
    onBrowse();
  }

  function handleDropzoneKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onBrowse();
    }
  }

  function handleSampleClick(e: MouseEvent<HTMLButtonElement>, sample: SampleImage) {
    e.stopPropagation();
    if (disabled) return;
    onSelectSample(sample);
  }

  return (
    <div className="empty-state">
      <div className="empty-state-inner">
        <div
          className={`empty-dropzone-card${dragOver ? " drag-over" : ""}${disabled ? " disabled" : ""}`}
          role="button"
          tabIndex={disabled ? -1 : 0}
          aria-label="Drop an image here or click to browse"
          aria-disabled={disabled || undefined}
          onClick={handleDropzoneClick}
          onKeyDown={handleDropzoneKeyDown}
        >
          <div className="upload-icon" aria-hidden="true">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
              <path d="M12 15V4" />
              <path d="m8 8 4-4 4 4" />
            </svg>
          </div>
          <strong>Drop an image here or click to browse</strong>
          <span>Paste with Ctrl+V · PNG, JPG, WEBP, BMP</span>
        </div>

        {samples.length > 0 && (
          <div className="sample-picker" aria-label="Sample images">
            <div className="sample-picker-title">Or try a sample</div>
            <div className="sample-grid">
              {samples.map(sample => {
                const isLoading = loadingSampleId === sample.id;
                return (
                  <button
                    key={sample.id}
                    type="button"
                    className={`sample-card${isLoading ? " loading" : ""}`}
                    disabled={disabled}
                    aria-busy={isLoading || undefined}
                    onClick={e => handleSampleClick(e, sample)}
                  >
                    <div className="sample-thumb-wrap">
                      <img
                        src={sample.src}
                        alt={sample.alt}
                        className="sample-thumb"
                        loading="eager"
                        draggable={false}
                      />
                      {isLoading && (
                        <span className="sample-loading-overlay" aria-hidden="true">
                          <span className="sample-spinner" />
                        </span>
                      )}
                    </div>
                    <span className="sample-label">
                      {isLoading ? "Loading…" : sample.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

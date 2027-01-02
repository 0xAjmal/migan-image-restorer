import { useState } from "react";
import type { ChangeEvent, KeyboardEvent, MouseEvent, SubmitEvent } from "react";
import type { SampleImage } from "../data/sampleImages";
import type { WorkspaceTab } from "../types/document";
import { formatPrimaryShortcut } from "../utils/platform";

const WORKSPACE_BADGE_LABELS: Record<WorkspaceTab, string> = {
  restore: "Restore",
  edit: "Edit",
  expand: "Outpaint",
  enhance: "Enhance",
  cutout: "Cutout",
  generate: "Generate",
  batch: "Batch",
  collage: "Collage"
};

export interface EmptyCanvasDropzoneProps {
  samples: readonly SampleImage[];
  dragOver: boolean;
  disabled: boolean;
  loadingSampleId: string | null;
  loadingUrl?: boolean;
  urlError?: string | null;
  onBrowse: () => void;
  onSelectSample: (sample: SampleImage) => void;
  onOpenUrl?: (url: string) => void;
  onClearUrlError?: () => void;
}

export function EmptyCanvasDropzone({
  samples,
  dragOver,
  disabled,
  loadingSampleId,
  loadingUrl = false,
  urlError = null,
  onBrowse,
  onSelectSample,
  onOpenUrl,
  onClearUrlError
}: EmptyCanvasDropzoneProps) {
  const [urlValue, setUrlValue] = useState("");
  const pasteShortcut = formatPrimaryShortcut("V");
  const isBusy = disabled || loadingUrl;

  function handleDropzoneClick() {
    if (isBusy) return;
    onBrowse();
  }

  function handleDropzoneKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (isBusy) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onBrowse();
    }
  }

  function handleSampleClick(e: MouseEvent<HTMLButtonElement>, sample: SampleImage) {
    e.stopPropagation();
    if (isBusy) return;
    onSelectSample(sample);
  }

  function handleUrlChange(e: ChangeEvent<HTMLInputElement>) {
    setUrlValue(e.target.value);
    if (urlError) {
      onClearUrlError?.();
    }
  }

  function handleUrlSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = urlValue.trim();
    if (!trimmed || isBusy) return;
    onOpenUrl?.(trimmed);
  }

  return (
    <div className="empty-state">
      <div className="empty-state-inner">
        <div
          className={`empty-dropzone-card${dragOver ? " drag-over" : ""}${isBusy ? " disabled" : ""}`}
          role="button"
          tabIndex={isBusy ? -1 : 0}
          aria-disabled={isBusy || undefined}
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
          <strong>Drop an image or .kroma project here, or click to browse</strong>
          <span>
            Paste image or URL with <kbd className="dropzone-kbd">{pasteShortcut}</kbd> · PNG, JPG, WEBP, BMP, RAW, TIFF, SVG, .kroma · Drop multiple images for Batch
          </span>
        </div>

        <form className="empty-url-form" onSubmit={handleUrlSubmit} noValidate>
          <div className="empty-url-row">
            <div className="empty-url-input-wrap">
              <label htmlFor="empty-url-input" className="sr-only">
                Image URL
              </label>
              <span className="empty-url-icon" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M13.828 10.172a4 4 0 0 0-5.656 0l-4 4a4 4 0 1 0 5.656 5.656l1.102-1.101m-.758-4.899a4 4 0 0 0 5.656 0l4-4a4 4 0 0 0-5.656-5.656l-1.1 1.1" />
                </svg>
              </span>
              <input
                id="empty-url-input"
                type="url"
                className={`empty-url-input${urlError ? " has-error" : ""}`}
                value={urlValue}
                onChange={handleUrlChange}
                placeholder="Paste an https:// image URL to open…"
                autoComplete="off"
                spellCheck={false}
                disabled={isBusy}
                aria-invalid={urlError ? true : undefined}
                aria-describedby={urlError ? "empty-url-error" : undefined}
              />
            </div>
            <button
              type="submit"
              className="empty-url-submit"
              disabled={isBusy || urlValue.trim().length === 0}
              aria-busy={loadingUrl || undefined}
            >
              {loadingUrl ? "Loading…" : "Open URL"}
            </button>
          </div>
          {urlError && (
            <p id="empty-url-error" className="empty-url-error" role="alert">
              {urlError}
            </p>
          )}
        </form>

        {samples.length > 0 && (
          <div className="sample-picker" aria-label="Sample images">
            <div className="sample-picker-title">Or try a sample</div>
            <div className="sample-grid">
              {samples.map(sample => {
                const isLoading = loadingSampleId === sample.id;
                const badgeLabel = WORKSPACE_BADGE_LABELS[sample.workspace];
                return (
                  <button
                    key={sample.id}
                    type="button"
                    className={`sample-card${isLoading ? " loading" : ""}`}
                    disabled={isBusy}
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
                      <span
                        className={`sample-workspace-badge sample-workspace-badge--${sample.workspace}`}
                      >
                        {badgeLabel}
                      </span>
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

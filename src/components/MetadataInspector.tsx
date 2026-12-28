import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ExportFormat } from "../utils/exportImage";
import {
  countAuthoredMetadataTags,
  type ExtractedMetadata,
  type MetadataPolicy,
  type UserMetadataOverrides
} from "../utils/imageMetadata";
import {
  createAttributionPreset,
  deleteAttributionPreset,
  loadAttributionPresets,
  subscribeAttributionPresets,
  tagsMatchPreset,
  updateAttributionPreset,
  type AttributionPreset
} from "../utils/attributionPresets";

interface MetadataInspectorProps {
  metadata: ExtractedMetadata | null;
  policy?: MetadataPolicy;
  dpi?: number;
  format?: ExportFormat;
  collapsible?: boolean;
  defaultOpen?: boolean;
  autoFocusClose?: boolean;
  onClose?: () => void;
  className?: string;
  onChangeOverrides?: (overrides: UserMetadataOverrides) => void;
  stampAuthoredOnStripAll?: boolean;
  disabled?: boolean;
}

function formatPrintResolutionValue(
  dpi: number,
  format: ExportFormat | undefined,
  policy: MetadataPolicy | undefined,
  hasExif: boolean,
  hasAuthoredTags: boolean,
  stampAuthoredOnStripAll?: boolean
): string {
  if (format === "image/jpeg") return `${dpi} DPI (JFIF)`;
  if (format === "image/png") return `${dpi} DPI (pHYs)`;
  if (format === "image/webp") {
    const willHaveExif =
      (policy !== "strip_all" && (hasExif || hasAuthoredTags)) ||
      (policy === "strip_all" && Boolean(stampAuthoredOnStripAll) && hasAuthoredTags);
    return willHaveExif ? `${dpi} DPI (EXIF)` : `${dpi} DPI (no native header)`;
  }
  return `${dpi} DPI`;
}

function parseKeywordsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function keywordsEqual(a: string[] | undefined, b: string[] | undefined): boolean {
  const la = a ?? [];
  const lb = b ?? [];
  if (la.length !== lb.length) return false;
  for (let i = 0; i < la.length; i++) {
    if (la[i] !== lb[i]) return false;
  }
  return true;
}

export function MetadataInspector({
  metadata,
  policy,
  dpi,
  format,
  collapsible = true,
  defaultOpen = true,
  autoFocusClose = false,
  onClose,
  className,
  onChangeOverrides,
  stampAuthoredOnStripAll = false,
  disabled = false
}: MetadataInspectorProps) {
  const [open, setOpen] = useState(defaultOpen);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const presetNameInputRef = useRef<HTMLInputElement>(null);
  const idPrefix = useId();

  const editable = Boolean(onChangeOverrides);
  const summary = metadata?.summary;
  const overrides = metadata?.overrides;

  const creatorValue = overrides?.creator !== undefined ? overrides.creator : (summary?.creator ?? "");
  const copyrightValue =
    overrides?.copyright !== undefined ? overrides.copyright : (summary?.copyright ?? "");
  const dateTakenValue =
    overrides?.dateTaken !== undefined ? overrides.dateTaken : (summary?.dateTaken ?? "");
  const captionValue = overrides?.caption !== undefined ? overrides.caption : (summary?.caption ?? "");
  const effectiveKeywords = useMemo(
    () => (overrides?.keywords !== undefined ? overrides.keywords : (summary?.keywords ?? [])),
    [overrides?.keywords, summary?.keywords]
  );

  const [keywordsDraft, setKeywordsDraft] = useState(() => effectiveKeywords.join(", "));
  const [presets, setPresets] = useState<AttributionPreset[]>(() => loadAttributionPresets());
  const [selectedPresetId, setSelectedPresetId] = useState<string>("");
  const [savingPreset, setSavingPreset] = useState(false);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetFeedback, setPresetFeedback] = useState<string | null>(null);

  useEffect(() => {
    const parsedDraft = parseKeywordsInput(keywordsDraft);
    if (!keywordsEqual(parsedDraft, effectiveKeywords)) {
      setKeywordsDraft(effectiveKeywords.join(", "));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveKeywords]);

  useEffect(() => {
    return subscribeAttributionPresets(() => {
      setPresets(loadAttributionPresets());
    });
  }, []);

  useEffect(() => {
    if (!collapsible && autoFocusClose) {
      closeBtnRef.current?.focus();
    }
  }, [collapsible, autoFocusClose]);

  useEffect(() => {
    if (savingPreset) {
      presetNameInputRef.current?.focus();
    }
  }, [savingPreset]);

  const currentTags = useMemo<UserMetadataOverrides>(
    () => ({
      creator: creatorValue,
      copyright: copyrightValue,
      caption: captionValue,
      dateTaken: dateTakenValue,
      keywords: effectiveKeywords
    }),
    [creatorValue, copyrightValue, captionValue, dateTakenValue, effectiveKeywords]
  );

  const selectedPreset = useMemo(
    () => presets.find(p => p.id === selectedPresetId) ?? null,
    [presets, selectedPresetId]
  );

  useEffect(() => {
    if (selectedPresetId && !presets.some(p => p.id === selectedPresetId)) {
      setSelectedPresetId("");
    }
  }, [presets, selectedPresetId]);

  const authoredCount = countAuthoredMetadataTags(overrides);
  const hasAnyTags = Boolean(
    authoredCount > 0 ||
      (summary &&
        (summary.camera ||
          summary.dateTaken ||
          summary.colorProfile ||
          summary.attribution ||
          summary.caption ||
          (summary.keywords && summary.keywords.length > 0) ||
          summary.hasGps ||
          summary.hasExif ||
          summary.hasIptc ||
          summary.hasIcc ||
          summary.hasXmp))
  );

  let locationText = "No GPS data";
  let locationTone: "muted" | "warn" = "muted";
  if (summary?.hasGps) {
    locationTone = "warn";
    if (policy === "strip_gps" || policy === "strip_all") {
      locationText = "GPS detected (will be stripped)";
    } else if (policy === "preserve_all") {
      locationText = "GPS detected (will be preserved)";
    } else {
      locationText = "GPS coordinates detected";
    }
  }

  function emitFieldChange(patch: Partial<UserMetadataOverrides>) {
    if (!onChangeOverrides) return;
    setPresetFeedback(null);
    const next: UserMetadataOverrides = {
      ...(overrides ?? {}),
      ...patch
    };
    onChangeOverrides(next);
  }

  function handleSelectPreset(presetId: string) {
    setSelectedPresetId(presetId);
    setPresetFeedback(null);
    if (!presetId || !onChangeOverrides) return;
    const preset = presets.find(p => p.id === presetId);
    if (!preset) return;
    const next: UserMetadataOverrides = {
      creator: preset.tags.creator ?? "",
      copyright: preset.tags.copyright ?? "",
      caption: preset.tags.caption ?? "",
      dateTaken: preset.tags.dateTaken ?? "",
      keywords: preset.tags.keywords ? [...preset.tags.keywords] : []
    };
    setKeywordsDraft((next.keywords ?? []).join(", "));
    onChangeOverrides(next);
  }

  function handleConfirmSavePreset() {
    const cleanName = presetNameDraft.trim();
    if (!cleanName) return;
    try {
      const { preset, presets: updated } = createAttributionPreset(cleanName, currentTags);
      setPresets(updated);
      setSelectedPresetId(preset.id);
      setPresetNameDraft("");
      setSavingPreset(false);
      setPresetFeedback(`Saved "${preset.name}"`);
    } catch {
      setPresetFeedback("Could not save preset.");
    }
  }

  function handleUpdateSelectedPreset() {
    if (!selectedPreset) return;
    const { preset, presets: updated } = updateAttributionPreset(selectedPreset.id, {
      tags: currentTags
    });
    setPresets(updated);
    if (preset) {
      setPresetFeedback(`Updated "${preset.name}"`);
    }
  }

  function handleDeleteSelectedPreset() {
    if (!selectedPreset) return;
    const name = selectedPreset.name;
    const updated = deleteAttributionPreset(selectedPreset.id);
    setPresets(updated);
    setSelectedPresetId("");
    setPresetFeedback(`Deleted "${name}"`);
  }

  const presetModified = Boolean(selectedPreset && !tagsMatchPreset(selectedPreset.tags, currentTags));

  return (
    <div className={`metadata-inspector${className ? ` ${className}` : ""}`}>
      {collapsible ? (
        <button
          type="button"
          className="metadata-inspector-head"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          <span className="metadata-inspector-title">Metadata Inspector</span>
          <span className="metadata-inspector-head-right">
            {editable && <span className="metadata-inspector-mode">Editing</span>}
            <span className="metadata-inspector-chevron" aria-hidden="true">
              {open ? "▴" : "▾"}
            </span>
          </span>
        </button>
      ) : (
        <div className="metadata-inspector-head static">
          <span className="metadata-inspector-title">Metadata Inspector</span>
          <span className="metadata-inspector-head-right">
            {editable && <span className="metadata-inspector-mode">Editing</span>}
            {onClose && (
              <button
                ref={closeBtnRef}
                type="button"
                className="subtle small-btn"
                onClick={onClose}
                aria-label="Close metadata inspector"
              >
                ✕
              </button>
            )}
          </span>
        </div>
      )}

      {(!collapsible || open) && (
        <div className="metadata-inspector-body">
          {editable && (
            <>
              <div className="metadata-preset-bar">
                <select
                  aria-label="Metadata preset"
                  className="metadata-preset-select"
                  value={selectedPresetId}
                  disabled={disabled}
                  onChange={e => handleSelectPreset(e.target.value)}
                >
                  <option value="">
                    {presets.length > 0 ? "Select attribution preset…" : "No saved presets"}
                  </option>
                  {presets.map(preset => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name} (Preset)
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="subtle small-btn metadata-preset-btn"
                  disabled={disabled}
                  onClick={() => {
                    setSavingPreset(v => !v);
                    setPresetNameDraft(selectedPreset ? `${selectedPreset.name} copy` : "");
                    setPresetFeedback(null);
                  }}
                >
                  Save preset
                </button>
              </div>

              {selectedPreset && !savingPreset && (
                <div className="metadata-preset-actions">
                  <button
                    type="button"
                    className="subtle small-btn metadata-preset-btn"
                    disabled={disabled || !presetModified}
                    onClick={handleUpdateSelectedPreset}
                  >
                    Update preset
                  </button>
                  <button
                    type="button"
                    className="subtle small-btn metadata-preset-btn danger-text"
                    disabled={disabled}
                    onClick={handleDeleteSelectedPreset}
                  >
                    Delete
                  </button>
                </div>
              )}

              {savingPreset && (
                <div className="metadata-preset-save-row">
                  <input
                    ref={presetNameInputRef}
                    type="text"
                    className="metadata-edit-input"
                    aria-label="New preset name"
                    placeholder="Preset name (e.g. Studio Archive)"
                    maxLength={80}
                    value={presetNameDraft}
                    disabled={disabled}
                    onChange={e => setPresetNameDraft(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleConfirmSavePreset();
                      } else if (e.key === "Escape") {
                        e.preventDefault();
                        setSavingPreset(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="subtle small-btn metadata-preset-btn"
                    disabled={disabled || !presetNameDraft.trim()}
                    onClick={handleConfirmSavePreset}
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    className="subtle small-btn metadata-preset-btn"
                    disabled={disabled}
                    onClick={() => setSavingPreset(false)}
                  >
                    Cancel
                  </button>
                </div>
              )}

              {presetFeedback && (
                <div className="metadata-preset-feedback" role="status" aria-live="polite">
                  {presetFeedback}
                </div>
              )}

              <div className="metadata-edit-fields">
                <div className="metadata-edit-row">
                  <label className="metadata-inspector-label" htmlFor={`${idPrefix}-creator`}>
                    Creator
                  </label>
                  <input
                    id={`${idPrefix}-creator`}
                    type="text"
                    className="metadata-edit-input"
                    placeholder="Photographer or studio"
                    maxLength={256}
                    value={creatorValue}
                    disabled={disabled}
                    onChange={e => emitFieldChange({ creator: e.target.value })}
                  />
                </div>
                <div className="metadata-edit-row">
                  <label className="metadata-inspector-label" htmlFor={`${idPrefix}-copyright`}>
                    Copyright
                  </label>
                  <input
                    id={`${idPrefix}-copyright`}
                    type="text"
                    className="metadata-edit-input"
                    placeholder="© 2026 Studio Name"
                    maxLength={256}
                    value={copyrightValue}
                    disabled={disabled}
                    onChange={e => emitFieldChange({ copyright: e.target.value })}
                  />
                </div>
                <div className="metadata-edit-row">
                  <label className="metadata-inspector-label" htmlFor={`${idPrefix}-date`}>
                    Date Taken
                  </label>
                  <input
                    id={`${idPrefix}-date`}
                    type="text"
                    className="metadata-edit-input mono"
                    placeholder="YYYY-MM-DD HH:MM"
                    maxLength={64}
                    value={dateTakenValue}
                    disabled={disabled}
                    onChange={e => emitFieldChange({ dateTaken: e.target.value })}
                  />
                </div>
                <div className="metadata-edit-row">
                  <label className="metadata-inspector-label" htmlFor={`${idPrefix}-caption`}>
                    Caption
                  </label>
                  <input
                    id={`${idPrefix}-caption`}
                    type="text"
                    className="metadata-edit-input"
                    placeholder="Short description or caption"
                    maxLength={1024}
                    value={captionValue}
                    disabled={disabled}
                    onChange={e => emitFieldChange({ caption: e.target.value })}
                  />
                </div>
                <div className="metadata-edit-row">
                  <label className="metadata-inspector-label" htmlFor={`${idPrefix}-keywords`}>
                    Keywords
                  </label>
                  <input
                    id={`${idPrefix}-keywords`}
                    type="text"
                    className="metadata-edit-input"
                    placeholder="portrait, archival, restored"
                    maxLength={512}
                    value={keywordsDraft}
                    disabled={disabled}
                    onChange={e => {
                      const raw = e.target.value;
                      setKeywordsDraft(raw);
                      emitFieldChange({ keywords: parseKeywordsInput(raw) });
                    }}
                  />
                </div>
              </div>
            </>
          )}

          <div className="metadata-readonly-section">
            <div className="metadata-inspector-row">
              <span className="metadata-inspector-label">Camera</span>
              <span className="metadata-inspector-value" title={summary?.camera || undefined}>
                {summary?.camera || "Not recorded"}
              </span>
            </div>
            {!editable && (
              <>
                <div className="metadata-inspector-row">
                  <span className="metadata-inspector-label">Date Taken</span>
                  <span className="metadata-inspector-value" title={summary?.dateTaken || undefined}>
                    {summary?.dateTaken || "Not recorded"}
                  </span>
                </div>
                <div className="metadata-inspector-row">
                  <span className="metadata-inspector-label">Attribution</span>
                  <span className="metadata-inspector-value" title={summary?.attribution || undefined}>
                    {summary?.attribution || "None"}
                  </span>
                </div>
              </>
            )}
            <div className="metadata-inspector-row">
              <span className="metadata-inspector-label">Color Profile</span>
              <span className="metadata-inspector-value" title={summary?.colorProfile || undefined}>
                {summary?.colorProfile || "sRGB (default)"}
              </span>
            </div>
            <div className="metadata-inspector-row">
              <span className="metadata-inspector-label">Location</span>
              <span
                className={`metadata-inspector-value${
                  locationTone === "warn" ? " metadata-gps-warn" : " metadata-muted"
                }`}
              >
                {locationText}
              </span>
            </div>
            {dpi !== undefined && (
              <div className="metadata-inspector-row">
                <span className="metadata-inspector-label">Print Resolution</span>
                <span className="metadata-inspector-value metadata-accent">
                  {formatPrintResolutionValue(
                    dpi,
                    format,
                    policy,
                    Boolean(summary?.hasExif),
                    authoredCount > 0,
                    stampAuthoredOnStripAll
                  )}
                </span>
              </div>
            )}
          </div>

          {policy === "strip_all" && authoredCount > 0 && !stampAuthoredOnStripAll && (
            <div className="metadata-inspector-note warn">
              Strip All is active — {authoredCount} authored {authoredCount === 1 ? "tag" : "tags"}{" "}
              will be suppressed unless you enable stamping authored tags only.
            </div>
          )}
          {policy === "strip_all" && authoredCount > 0 && stampAuthoredOnStripAll && (
            <div className="metadata-inspector-note">
              Source metadata stripped · {authoredCount} authored{" "}
              {authoredCount === 1 ? "tag" : "tags"} will be stamped on export.
            </div>
          )}
          {format === "image/avif" && authoredCount > 0 && (
            <div className="metadata-inspector-note">
              AVIF outputs clean pixels until ISOBMFF metadata box writing is added.
            </div>
          )}
          {!hasAnyTags && (
            <div className="metadata-inspector-note">
              No embedded EXIF, IPTC, or ICC metadata found in source image.
            </div>
          )}
          {metadata?.malformed && (
            <div className="metadata-inspector-note warn">
              Some source metadata headers were malformed; export will fall back safely if needed.
            </div>
          )}
          {metadata?.truncated && (
            <div className="metadata-inspector-note">
              Metadata payload was compacted to fit the 256 KB project storage budget.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

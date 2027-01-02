import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import {
  MAX_PROJECT_SNAPSHOTS,
  type ProjectSnapshot
} from "../types/document";
import { resolveReturnFocusTarget } from "../utils/focusTrap";
import { isSafeRasterMimeType } from "../utils/projectArchive";
import {
  DEFAULT_STORAGE_BUDGET_BYTES,
  estimateSnapshotsBytes,
  formatRelativeTime
} from "../utils/sessionStorage";
import { usePopoverDismiss } from "../utils/usePopoverDismiss";

export function formatSnapshotStorageMb(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return "0.1 MB";
  return `${mb.toFixed(1)} MB`;
}

export function formatSnapshotBudgetLabel(
  snapshotCount: number,
  usedBytes: number,
  budgetBytes: number = DEFAULT_STORAGE_BUDGET_BYTES
): string {
  const safeBudget = Math.max(1, budgetBytes);
  const budgetMb = Math.round(safeBudget / (1024 * 1024));
  const noun = snapshotCount === 1 ? "checkpoint" : "checkpoints";
  return `${snapshotCount} ${noun} · ${formatSnapshotStorageMb(usedBytes)} of ${budgetMb} MB local budget`;
}

export function sortSnapshotsReverseChrono(snapshots: ProjectSnapshot[]): ProjectSnapshot[] {
  return [...snapshots].sort((a, b) => b.createdAt - a.createdAt);
}

export function resolveSnapshotsEscapeAction(state: {
  creating: boolean;
  renamingId: string | null;
}): "cancel-create" | "cancel-rename" | "close-popover" {
  if (state.creating) return "cancel-create";
  if (state.renamingId !== null) return "cancel-rename";
  return "close-popover";
}

function SnapshotThumb({ blob, name }: { blob?: Blob; name: string }) {
  const [url, setUrl] = useState("");

  useEffect(() => {
    if (!blob || !isSafeRasterMimeType(blob.type)) {
      setUrl("");
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);

  if (url) {
    return <img src={url} alt={`${name} thumbnail`} className="snapshot-row-thumb" />;
  }
  return (
    <div className="snapshot-row-thumb snapshot-row-thumb-fallback" aria-hidden="true">
      ✦
    </div>
  );
}

export interface SnapshotsPopoverProps {
  snapshots: ProjectSnapshot[];
  totalUsedBytes: number;
  budgetBytes: number;
  disabled: boolean;
  hasDocument: boolean;
  defaultCheckpointName: string;
  activeCompareBeforeId: string | null;
  activeCompareAfterId: string | null;
  hasUncommittedPreview?: boolean;
  uncommittedPreviewLabel?: string;
  canApplyBeforeSave?: boolean;
  defaultCreating?: boolean;
  open: boolean;
  fallbackTriggerRef?: RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
  onCreateSnapshot: (options: {
    name: string;
    pinned: boolean;
    note?: string;
    applyLiveEditsFirst?: boolean;
  }) => Promise<void> | void;
  onRenameSnapshot: (id: string, name: string) => void;
  onTogglePinSnapshot: (id: string) => void;
  onCompareSnapshot: (id: string) => void;
  onRestoreSnapshot: (id: string) => void;
  onDeleteSnapshot: (id: string) => void;
}

export function SnapshotsPopover({
  snapshots,
  totalUsedBytes,
  budgetBytes,
  disabled,
  hasDocument,
  defaultCheckpointName,
  activeCompareBeforeId,
  activeCompareAfterId,
  hasUncommittedPreview = false,
  uncommittedPreviewLabel,
  canApplyBeforeSave = false,
  defaultCreating = false,
  open,
  fallbackTriggerRef,
  onOpenChange,
  onCreateSnapshot,
  onRenameSnapshot,
  onTogglePinSnapshot,
  onCompareSnapshot,
  onRestoreSnapshot,
  onDeleteSnapshot
}: SnapshotsPopoverProps) {
  const [creating, setCreating] = useState(defaultCreating);
  const [draftName, setDraftName] = useState("");
  const [draftNote, setDraftNote] = useState("");
  const [draftPinned, setDraftPinned] = useState(true);
  const [saving, setSaving] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [now, setNow] = useState<number>(() => Date.now());

  const wrapRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const createInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const renameEndedRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setCreating(false);
      setRenamingId(null);
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (creating) {
      createInputRef.current?.focus();
      createInputRef.current?.select();
    }
  }, [creating]);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const restoreFocusToSaveButton = useCallback(() => {
    const target = resolveReturnFocusTarget(saveButtonRef.current);
    if (target) {
      target.focus();
    } else {
      dialogRef.current?.focus();
    }
  }, []);

  const restoreFocusToRenameButton = useCallback((id: string) => {
    const target = resolveReturnFocusTarget(renameButtonRefs.current.get(id) ?? null);
    if (target) {
      target.focus();
    } else {
      dialogRef.current?.focus();
    }
  }, []);

  const cancelCreate = useCallback(() => {
    setCreating(false);
    restoreFocusToSaveButton();
  }, [restoreFocusToSaveButton]);

  const cancelRename = useCallback(
    (id: string) => {
      renameEndedRef.current = true;
      setRenamingId(null);
      restoreFocusToRenameButton(id);
    },
    [restoreFocusToRenameButton]
  );

  const dismissPopover = useCallback(() => {
    onOpenChange(false);
  }, [onOpenChange]);

  const closeAndRestoreFocus = useCallback(() => {
    onOpenChange(false);
    resolveReturnFocusTarget(triggerRef.current, fallbackTriggerRef?.current)?.focus();
  }, [onOpenChange, fallbackTriggerRef]);

  const handleBeforeEscape = useCallback(() => {
    const action = resolveSnapshotsEscapeAction({ creating, renamingId });
    if (action === "cancel-create") {
      cancelCreate();
      return true;
    }
    if (action === "cancel-rename" && renamingId !== null) {
      cancelRename(renamingId);
      return true;
    }
    return false;
  }, [creating, renamingId, cancelCreate, cancelRename]);

  usePopoverDismiss({
    open,
    containerRef: wrapRef,
    triggerRef,
    fallbackTriggerRef,
    initialFocusRef: dialogRef,
    onDismiss: dismissPopover,
    onBeforeEscape: handleBeforeEscape
  });

  const sorted = sortSnapshotsReverseChrono(snapshots);
  const atCap = snapshots.length >= MAX_PROJECT_SNAPSHOTS;
  const snapshotsBytes = estimateSnapshotsBytes(snapshots);
  const displayBytes = Math.max(totalUsedBytes, snapshotsBytes);
  const safeBudget = Math.max(1, budgetBytes || DEFAULT_STORAGE_BUDGET_BYTES);
  const usedPct = Math.min(100, (displayBytes / safeBudget) * 100);
  const nearLimit = usedPct >= 85;
  const isComparing = activeCompareBeforeId !== null;

  const startCreate = useCallback(() => {
    setRenamingId(null);
    setDraftName(defaultCheckpointName || `Checkpoint ${snapshots.length + 1}`);
    setDraftNote("");
    setDraftPinned(true);
    setCreating(true);
  }, [defaultCheckpointName, snapshots.length]);

  const submitCreate = useCallback(
    async (applyLiveEditsFirst = false) => {
      if (saving || atCap || !hasDocument) return;
      const name = draftName.trim() || defaultCheckpointName || `Checkpoint ${snapshots.length + 1}`;
      const note = draftNote.trim() || undefined;
      setSaving(true);
      try {
        await onCreateSnapshot({ name, pinned: draftPinned, note, applyLiveEditsFirst });
        setCreating(false);
        setDraftName("");
        setDraftNote("");
        restoreFocusToSaveButton();
      } finally {
        setSaving(false);
      }
    },
    [
      saving,
      atCap,
      hasDocument,
      draftName,
      draftNote,
      draftPinned,
      defaultCheckpointName,
      snapshots.length,
      onCreateSnapshot,
      restoreFocusToSaveButton
    ]
  );

  const commitRename = useCallback(
    (id: string, restoreFocus = true) => {
      if (renameEndedRef.current) return;
      renameEndedRef.current = true;
      const next = renameDraft.trim();
      if (next) {
        onRenameSnapshot(id, next);
      }
      setRenamingId(null);
      if (restoreFocus) {
        restoreFocusToRenameButton(id);
      }
    },
    [renameDraft, onRenameSnapshot, restoreFocusToRenameButton]
  );

  return (
    <div className="snapshots-popover-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`subtle small-btn snapshots-trigger-btn toolbar-desktop-only${
          open || isComparing ? " active" : ""
        }`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls="snapshots-popover"
        disabled={!hasDocument}
        title="Save, pin, restore, and compare named project checkpoints"
        onClick={() => onOpenChange(!open)}
      >
        <svg
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z" />
        </svg>
        <span>{snapshots.length > 0 ? `Snapshots (${snapshots.length})` : "Snapshots"}</span>
      </button>

      {open && (
        <div
          ref={dialogRef}
          id="snapshots-popover"
          className="snapshots-popover"
          role="dialog"
          aria-label="Project Snapshots"
          tabIndex={-1}
        >
          <div className="snapshots-popover-head">
            <h2 className="snapshots-popover-title">Project Snapshots</h2>
            <div className="snapshots-popover-head-actions">
              <button
                ref={saveButtonRef}
                type="button"
                className="primary small-btn snapshots-save-btn"
                disabled={disabled || !hasDocument || atCap || saving}
                title={
                  atCap
                    ? `Maximum of ${MAX_PROJECT_SNAPSHOTS} checkpoints reached`
                    : "Save current canvas state as a named checkpoint"
                }
                onClick={startCreate}
              >
                + Save checkpoint
              </button>
              <button
                type="button"
                className="snapshots-popover-close"
                onClick={closeAndRestoreFocus}
                aria-label="Close project snapshots popover"
                title="Close"
              >
                ×
              </button>
            </div>
          </div>

          {creating && (
            <form
              className="snapshots-create-form"
              onSubmit={e => {
                e.preventDefault();
                void submitCreate(hasUncommittedPreview && canApplyBeforeSave);
              }}
            >
              <label className="snapshots-field-label" htmlFor="snapshot-name-input">
                Checkpoint name
              </label>
              <input
                ref={createInputRef}
                id="snapshot-name-input"
                type="text"
                className="snapshots-input"
                maxLength={64}
                placeholder="e.g. Clean sign removal"
                value={draftName}
                onChange={e => setDraftName(e.target.value)}
              />
              <input
                type="text"
                className="snapshots-input snapshots-note-input"
                maxLength={120}
                placeholder="Optional note…"
                aria-label="Optional checkpoint note"
                value={draftNote}
                onChange={e => setDraftNote(e.target.value)}
              />
              {hasUncommittedPreview && (
                <div className="snapshots-preview-notice" role="status">
                  <p className="snapshots-preview-notice-text">
                    Checkpoints save the committed canvas. Uncommitted live edits
                    {uncommittedPreviewLabel ? ` (${uncommittedPreviewLabel})` : ""} are excluded
                    unless applied first.
                  </p>
                </div>
              )}
              <div className="snapshots-create-foot">
                <label className="snapshots-pin-check">
                  <input
                    type="checkbox"
                    checked={draftPinned}
                    onChange={e => setDraftPinned(e.target.checked)}
                  />
                  <span>Pin to protect from trimming</span>
                </label>
                <div className="snapshots-create-actions">
                  <button
                    type="button"
                    className="subtle small-btn"
                    onClick={cancelCreate}
                    disabled={saving}
                  >
                    Cancel
                  </button>
                  {hasUncommittedPreview && canApplyBeforeSave ? (
                    <>
                      <button
                        type="button"
                        className="subtle small-btn"
                        disabled={saving || !hasDocument}
                        onClick={() => {
                          void submitCreate(false);
                        }}
                      >
                        {saving ? "Saving…" : "Save base"}
                      </button>
                      <button
                        type="submit"
                        className="primary small-btn"
                        disabled={saving || !hasDocument}
                      >
                        {saving ? "Saving…" : "Apply & save"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="submit"
                      className="primary small-btn"
                      disabled={saving || !hasDocument}
                    >
                      {saving ? "Saving…" : "Save"}
                    </button>
                  )}
                </div>
              </div>
            </form>
          )}

          <div className="snapshots-budget-box">
            <div className="snapshots-budget-label">
              {formatSnapshotBudgetLabel(snapshots.length, displayBytes, safeBudget)}
            </div>
            <div
              className="snapshots-budget-track"
              role="progressbar"
              aria-label="Local snapshot storage budget"
              aria-valuenow={Math.round(usedPct)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className={`snapshots-budget-fill${nearLimit ? " warning" : ""}`}
                style={{ width: `${usedPct.toFixed(1)}%` }}
              />
            </div>
            <p className="snapshots-budget-hint">
              {atCap
                ? `Checkpoint limit reached (${MAX_PROJECT_SNAPSHOTS}/${MAX_PROJECT_SNAPSHOTS}) · Delete an older checkpoint to save more`
                : "Pinned checkpoints are protected from trimming"}
            </p>
          </div>

          {sorted.length === 0 ? (
            <div className="snapshots-empty">
              <strong>No checkpoints saved yet</strong>
              <p>
                Save a named milestone before trying alternate edits, then compare or restore
                anytime without leaving the editor.
              </p>
            </div>
          ) : (
            <div className="snapshots-list" role="list">
              {sorted.map(snap => {
                const isBeforeRef = activeCompareBeforeId === snap.id;
                const isAfterRef = activeCompareAfterId === snap.id;
                const isRenaming = renamingId === snap.id;
                const relTime = formatRelativeTime(snap.createdAt, now);

                return (
                  <div
                    key={snap.id}
                    role="listitem"
                    className={`snapshot-row${
                      isBeforeRef
                        ? " compare-primary"
                        : isAfterRef
                        ? " compare-secondary"
                        : ""
                    }`}
                  >
                    <SnapshotThumb blob={snap.thumbnailBlob} name={snap.name} />
                    <div className="snapshot-row-meta">
                      {isRenaming ? (
                        <form
                          className="snapshot-rename-form"
                          onSubmit={e => {
                            e.preventDefault();
                            commitRename(snap.id, true);
                          }}
                        >
                          <input
                            ref={renameInputRef}
                            type="text"
                            className="snapshots-input snapshot-rename-input"
                            maxLength={64}
                            aria-label="Rename checkpoint"
                            value={renameDraft}
                            onChange={e => setRenameDraft(e.target.value)}
                            onBlur={() => commitRename(snap.id, false)}
                          />
                        </form>
                      ) : (
                        <div className="snapshot-row-name" title={snap.note ? `${snap.name} — ${snap.note}` : snap.name}>
                          {snap.name}
                        </div>
                      )}
                      <div className="snapshot-row-sub">
                        <span>{relTime}</span>
                        {snap.pinned && <span className="snapshot-pinned-badge">Pinned</span>}
                        {snap.note && !isRenaming && (
                          <span className="snapshot-note-preview" title={snap.note}>
                            · {snap.note}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="snapshot-row-actions">
                      <button
                        type="button"
                        className={`snapshot-icon-btn${snap.pinned ? " pinned" : ""}`}
                        aria-label={snap.pinned ? `Unpin ${snap.name}` : `Pin ${snap.name}`}
                        aria-pressed={snap.pinned}
                        title={snap.pinned ? "Pinned — click to unpin" : "Pin checkpoint"}
                        disabled={disabled}
                        onClick={() => onTogglePinSnapshot(snap.id)}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill={snap.pinned ? "currentColor" : "none"}
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M12 17v5M9 10.76a2 2 0 01-1.11 1.79l-1.78.9A2 2 0 005 15.24V16a1 1 0 001 1h12a1 1 0 001-1v-.76a2 2 0 00-1.11-1.79l-1.78-.9A2 2 0 0115 10.76V7a1 1 0 011-1 2 2 0 000-4H8a2 2 0 000 4 1 1 0 011 1v3.76z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className={`snapshot-icon-btn${
                          isBeforeRef
                            ? " compare-active"
                            : isAfterRef
                            ? " compare-secondary-btn"
                            : ""
                        }`}
                        aria-label={`Compare ${snap.name}`}
                        aria-pressed={isBeforeRef || isAfterRef}
                        title={
                          isBeforeRef
                            ? "Active comparison reference"
                            : "Compare against active canvas"
                        }
                        disabled={disabled}
                        onClick={() => onCompareSnapshot(snap.id)}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M9 3H5a2 2 0 00-2 2v14a2 2 0 002 2h4M15 3h4a2 2 0 012 2v14a2 2 0 01-2 2h-4M12 2v20" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="snapshot-icon-btn"
                        aria-label={`Restore ${snap.name}`}
                        title="Restore onto working canvas (undoable)"
                        disabled={disabled}
                        onClick={() => onRestoreSnapshot(snap.id)}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8" />
                          <path d="M3 3v5h5" />
                        </svg>
                      </button>
                      <button
                        ref={el => {
                          if (el) {
                            renameButtonRefs.current.set(snap.id, el);
                          } else {
                            renameButtonRefs.current.delete(snap.id);
                          }
                        }}
                        type="button"
                        className="snapshot-icon-btn"
                        aria-label={`Rename ${snap.name}`}
                        title="Rename checkpoint"
                        disabled={disabled}
                        onClick={() => {
                          renameEndedRef.current = false;
                          setCreating(false);
                          setRenamingId(snap.id);
                          setRenameDraft(snap.name);
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M12 20h9M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="snapshot-icon-btn snapshot-delete-btn"
                        aria-label={`Delete ${snap.name}`}
                        title="Delete checkpoint"
                        disabled={disabled}
                        onClick={() => onDeleteSnapshot(snap.id)}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

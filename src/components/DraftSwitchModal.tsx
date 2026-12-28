import { useEffect, useId, useRef } from "react";
import type { WorkspaceTab } from "../types/document";
import {
  getWorkspaceTabLabel,
  type ActiveWorkspaceDraft,
  type PendingDraftAction
} from "../utils/workspaceDrafts";

interface DraftSwitchModalProps {
  draft: ActiveWorkspaceDraft;
  currentTab: WorkspaceTab;
  action: PendingDraftAction;
  onStay: () => void;
  onDiscardAndSwitch: () => void;
  onApplyAndSwitch: () => void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function DraftSwitchModal({
  draft,
  currentTab,
  action,
  onStay,
  onDiscardAndSwitch,
  onApplyAndSwitch
}: DraftSwitchModalProps) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const applyBtnRef = useRef<HTMLButtonElement | null>(null);
  const discardBtnRef = useRef<HTMLButtonElement | null>(null);
  const stayBtnRef = useRef<HTMLButtonElement | null>(null);

  const currentTabLabel = getWorkspaceTabLabel(currentTab);
  const targetTabLabel =
    action.kind === "switch-tab" ? getWorkspaceTabLabel(action.targetTab) : null;
  const cancelLabel =
    action.kind === "switch-tab" ? `Stay on ${currentTabLabel}` : "Cancel";
  const discardLabel =
    action.kind === "switch-tab"
      ? "Discard & switch"
      : action.kind === "snapshot-compare"
      ? "Discard & compare"
      : "Discard & restore";
  const applyLabel =
    action.kind === "switch-tab"
      ? "Apply & switch"
      : action.kind === "snapshot-compare"
      ? "Apply & compare"
      : "Apply & restore";

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const initialFocus = draft.canApply ? applyBtnRef.current : discardBtnRef.current;
    initialFocus?.focus();

    return () => {
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus();
      }
    };
  }, [draft.canApply]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onStay();
        return;
      }

      if (e.key === "Enter") {
        const dialog = dialogRef.current;
        const active = document.activeElement;
        if (dialog && active instanceof HTMLButtonElement && dialog.contains(active)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (draft.canApply) {
          onApplyAndSwitch();
        } else {
          onDiscardAndSwitch();
        }
        return;
      }

      if (e.key === "Tab") {
        const dialog = dialogRef.current;
        if (!dialog) return;
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
        );
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (e.shiftKey) {
          if (active === first || !dialog.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [draft.canApply, onApplyAndSwitch, onDiscardAndSwitch, onStay]);

  return (
    <div
      className="modal-backdrop"
      onClick={e => {
        if (e.target === e.currentTarget) onStay();
      }}
    >
      <div
        ref={dialogRef}
        className="modal-card draft-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
      >
        <div className="modal-head">
          <strong id={titleId}>{draft.title}</strong>
          <button
            type="button"
            className="subtle small-btn"
            aria-label="Close dialog"
            onClick={onStay}
          >
            ✕
          </button>
        </div>

        <div className="draft-modal-body">
          <p id={descId} className="draft-modal-desc">
            {draft.description}
          </p>
          <p className="draft-modal-meta">
            {action.kind === "switch-tab" ? (
              <>
                Switching from <strong>{currentTabLabel}</strong> to{" "}
                <strong>{targetTabLabel}</strong>.
              </>
            ) : action.kind === "snapshot-compare" ? (
              <>
                Comparing checkpoint <strong>{action.snapshotName}</strong>.
              </>
            ) : (
              <>
                Restoring checkpoint <strong>{action.snapshotName}</strong>.
              </>
            )}
          </p>
        </div>

        <div className="modal-foot">
          <div className="draft-modal-actions">
            <button
              ref={stayBtnRef}
              type="button"
              className="subtle"
              onClick={onStay}
            >
              {cancelLabel}
            </button>
            <div className="draft-modal-primary-actions">
              <button
                ref={discardBtnRef}
                type="button"
                className="danger-btn"
                onClick={onDiscardAndSwitch}
              >
                {discardLabel}
              </button>
              {draft.canApply && (
                <button
                  ref={applyBtnRef}
                  type="button"
                  className="primary"
                  onClick={onApplyAndSwitch}
                >
                  {applyLabel}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

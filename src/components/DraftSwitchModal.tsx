import { useEffect, useId, useRef } from "react";
import type { WorkspaceTab } from "../types/document";
import { resolveReturnFocusTarget, trapFocusOnTab } from "../utils/focusTrap";
import { getWorkspaceTabLabel, type ActiveWorkspaceDraft } from "../utils/workspaceDrafts";

interface DraftSwitchModalProps {
  draft: ActiveWorkspaceDraft;
  currentTab: WorkspaceTab;
  targetTab: WorkspaceTab;
  onStay: () => void;
  onDiscardAndSwitch: () => void;
  onApplyAndSwitch: () => void;
}

export function DraftSwitchModal({
  draft,
  currentTab,
  targetTab,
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
  const targetTabLabel = getWorkspaceTabLabel(targetTab);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const initialFocus = draft.canApply ? applyBtnRef.current : discardBtnRef.current;
    initialFocus?.focus();

    return () => {
      resolveReturnFocusTarget(previouslyFocused)?.focus();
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
        trapFocusOnTab(e, dialogRef.current);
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
            Switching from <strong>{currentTabLabel}</strong> to{" "}
            <strong>{targetTabLabel}</strong>.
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
              Stay on {currentTabLabel}
            </button>
            <div className="draft-modal-primary-actions">
              <button
                ref={discardBtnRef}
                type="button"
                className="danger-btn"
                onClick={onDiscardAndSwitch}
              >
                Discard &amp; switch
              </button>
              {draft.canApply && (
                <button
                  ref={applyBtnRef}
                  type="button"
                  className="primary"
                  onClick={onApplyAndSwitch}
                >
                  Apply &amp; switch
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

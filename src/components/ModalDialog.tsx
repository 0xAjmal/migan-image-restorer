import { type MouseEvent, type ReactNode, useEffect, useId, useRef } from "react";

export interface ModalDialogProps {
  title: string;
  closeLabel: string;
  onClose: () => void;
  disableClose?: boolean;
  children: ReactNode;
}

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])'
].join(", ");

export function ModalDialog({
  title,
  closeLabel,
  onClose,
  disableClose = false,
  children
}: ModalDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  const disableCloseRef = useRef(disableClose);

  onCloseRef.current = onClose;
  disableCloseRef.current = disableClose;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    if (!dialog.open) {
      dialog.showModal();
    }

    if (!dialog.contains(document.activeElement)) {
      const firstFocusable = dialog.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        dialog.focus();
      }
    }

    const handleCancel = (event: Event) => {
      event.preventDefault();
      if (!disableCloseRef.current) {
        onCloseRef.current();
      }
    };

    dialog.addEventListener("cancel", handleCancel);

    return () => {
      dialog.removeEventListener("cancel", handleCancel);
      if (dialog.open) {
        dialog.close();
      }
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  function handleBackdropClick(event: MouseEvent<HTMLDialogElement>) {
    if (event.target === dialogRef.current && !disableClose) {
      onClose();
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="modal-dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      onClick={handleBackdropClick}
    >
      <div className="modal-card">
        <div className="modal-head">
          <h2 id={titleId} className="modal-title">{title}</h2>
          <button
            type="button"
            className="subtle small-btn"
            aria-label={closeLabel}
            onClick={() => {
              if (!disableClose) onClose();
            }}
            disabled={disableClose}
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

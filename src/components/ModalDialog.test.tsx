// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ModalDialog } from "./ModalDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("ModalDialog", () => {
  let container: HTMLDivElement;
  let root: Root;
  let showModalSpy: ReturnType<typeof vi.fn>;
  let closeSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    showModalSpy = vi.fn(function (this: HTMLDialogElement) {
      if (this.hasAttribute("open")) {
        throw new DOMException("Dialog is already open", "InvalidStateError");
      }
      this.setAttribute("open", "");
    });
    closeSpy = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    });

    HTMLDialogElement.prototype.showModal = showModalSpy as unknown as () => void;
    HTMLDialogElement.prototype.close = closeSpy as unknown as (returnValue?: string) => void;
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it("opens native dialog via showModal with accessible title and close button", () => {
    const onClose = vi.fn();

    act(() => {
      root.render(
        <ModalDialog title="Export Image" closeLabel="Close export dialog" onClose={onClose}>
          <p>Export options</p>
        </ModalDialog>
      );
    });

    const dialog = container.querySelector("dialog");
    expect(dialog).not.toBeNull();
    expect(showModalSpy).toHaveBeenCalledTimes(1);
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute("aria-modal")).toBe("true");

    const titleId = dialog?.getAttribute("aria-labelledby");
    expect(titleId).toBeTruthy();
    const heading = document.getElementById(titleId!);
    expect(heading?.tagName).toBe("H2");
    expect(heading?.textContent).toBe("Export Image");

    const closeBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="Close export dialog"]');
    expect(closeBtn).not.toBeNull();
    expect(closeBtn?.type).toBe("button");
    const icon = closeBtn?.querySelector("span");
    expect(icon?.textContent).toBe("✕");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("dismisses on close button click and backdrop click, but not on card click", () => {
    const onClose = vi.fn();

    act(() => {
      root.render(
        <ModalDialog title="Export Image" closeLabel="Close export dialog" onClose={onClose}>
          <button type="button">Inner action</button>
        </ModalDialog>
      );
    });

    const dialog = container.querySelector("dialog")!;
    const card = dialog.querySelector(".modal-card")!;
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close export dialog"]')!;

    act(() => {
      card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => {
      closeBtn.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("intercepts the cancel event (Escape) with preventDefault and invokes onClose", () => {
    const onClose = vi.fn();

    act(() => {
      root.render(
        <ModalDialog title="Export Image" closeLabel="Close export dialog" onClose={onClose}>
          <p>Body</p>
        </ModalDialog>
      );
    });

    const dialog = container.querySelector("dialog")!;
    const cancelEvent = new Event("cancel", { cancelable: true });

    act(() => {
      dialog.dispatchEvent(cancelEvent);
    });

    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("blocks dismissal while disableClose is true", () => {
    const onClose = vi.fn();

    act(() => {
      root.render(
        <ModalDialog
          title="Export Image"
          closeLabel="Close export dialog"
          onClose={onClose}
          disableClose
        >
          <p>Exporting...</p>
        </ModalDialog>
      );
    });

    const dialog = container.querySelector("dialog")!;
    const closeBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close export dialog"]')!;
    expect(closeBtn.disabled).toBe(true);

    const cancelEvent = new Event("cancel", { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancelEvent);
      dialog.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      closeBtn.click();
    });

    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("moves focus inside the dialog and restores focus to trigger on unmount, including under StrictMode", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "↓ Export";
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const onClose = vi.fn();
    act(() => {
      root.render(
        <StrictMode>
          <ModalDialog title="Export Image" closeLabel="Close export dialog" onClose={onClose}>
            <button type="button">Download</button>
          </ModalDialog>
        </StrictMode>
      );
    });

    const dialog = container.querySelector("dialog")!;
    expect(dialog.open).toBe(true);
    expect(dialog.contains(document.activeElement)).toBe(true);

    act(() => {
      root.render(<StrictMode>{null}</StrictMode>);
    });

    expect(closeSpy).toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);

    trigger.remove();
  });

  it("skips focus restoration safely when the saved trigger is disconnected", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    const focusSpy = vi.spyOn(trigger, "focus");

    act(() => {
      root.render(
        <ModalDialog title="Export Image" closeLabel="Close export dialog" onClose={() => {}}>
          <p>Body</p>
        </ModalDialog>
      );
    });

    trigger.remove();

    act(() => {
      root.render(null);
    });

    expect(focusSpy).not.toHaveBeenCalled();
  });
});

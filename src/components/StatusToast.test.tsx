import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusToast } from "./StatusToast";

describe("StatusToast", () => {
  it("renders message, tone class, dismiss button, and progress bar without duplicate live-region roles", () => {
    const html = renderToStaticMarkup(
      <StatusToast
        id={1}
        message="Copied image to clipboard as PNG."
        tone="success"
        onDismiss={() => {}}
      />
    );

    expect(html).toContain('class="status-toast status-toast--success"');
    expect(html).toContain('data-tone="success"');
    expect(html).toContain("Copied image to clipboard as PNG.");
    expect(html).toContain('aria-label="Dismiss notification"');
    expect(html).toContain('class="status-toast-progress-bar"');
    expect(html).toContain("--status-toast-duration:5000ms");

    // Must not duplicate App.tsx's single role="status" / role="alert" live-region contract
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("aria-live=");
  });

  it("renders warning and info tone modifiers cleanly", () => {
    const warningHtml = renderToStaticMarkup(
      <StatusToast
        id={2}
        message="Set a source point first: Alt+click on the canvas or click Pick source."
        tone="warning"
        onDismiss={() => {}}
      />
    );
    expect(warningHtml).toContain('class="status-toast status-toast--warning"');
    expect(warningHtml).toContain('data-tone="warning"');

    const infoHtml = renderToStaticMarkup(
      <StatusToast
        id={3}
        message="Crop active: drag handles to resize."
        tone="info"
        onDismiss={() => {}}
      />
    );
    expect(infoHtml).toContain('class="status-toast status-toast--info"');
    expect(infoHtml).toContain('data-tone="info"');
  });
});

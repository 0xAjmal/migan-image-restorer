import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StatusToast } from "./StatusToast";

describe("StatusToast", () => {
  it("defaults to persistent Stay open mode with no progress bar and no duplicate live-region roles", () => {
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
    expect(html).not.toContain('class="status-toast-progress"');
    expect(html).not.toContain('class="status-toast-progress-bar"');

    // Must not duplicate App.tsx's single role="status" / role="alert" live-region contract
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("aria-live=");
  });

  it("renders a 50000ms countdown progress bar in extended timing mode without live-region roles", () => {
    const html = renderToStaticMarkup(
      <StatusToast
        id={2}
        message="Adjustments applied to working image."
        tone="success"
        timingMode="extended"
        onDismiss={() => {}}
      />
    );

    expect(html).toContain('class="status-toast-progress"');
    expect(html).toContain('class="status-toast-progress-bar"');
    expect(html).toContain("--status-toast-duration:50000ms");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("aria-live=");
  });

  it("renders a 5000ms countdown progress bar in auto timing mode", () => {
    const html = renderToStaticMarkup(
      <StatusToast
        id={3}
        message="Copied image to clipboard as PNG."
        tone="success"
        timingMode="auto"
        onDismiss={() => {}}
      />
    );

    expect(html).toContain('class="status-toast-progress"');
    expect(html).toContain('class="status-toast-progress-bar"');
    expect(html).toContain("--status-toast-duration:5000ms");
  });

  it("respects explicit nullable durationMs overrides", () => {
    const persistentHtml = renderToStaticMarkup(
      <StatusToast
        id={4}
        message="Saved locally."
        tone="info"
        timingMode="auto"
        durationMs={null}
        onDismiss={() => {}}
      />
    );
    expect(persistentHtml).not.toContain("status-toast-progress");

    const customTimedHtml = renderToStaticMarkup(
      <StatusToast
        id={5}
        message="Saved locally."
        tone="info"
        timingMode="off"
        durationMs={12000}
        onDismiss={() => {}}
      />
    );
    expect(customTimedHtml).toContain("--status-toast-duration:12000ms");
  });

  it("renders warning and info tone modifiers cleanly", () => {
    const warningHtml = renderToStaticMarkup(
      <StatusToast
        id={6}
        message="Set a source point first: Alt+click on the canvas or click Pick source."
        tone="warning"
        onDismiss={() => {}}
      />
    );
    expect(warningHtml).toContain('class="status-toast status-toast--warning"');
    expect(warningHtml).toContain('data-tone="warning"');

    const infoHtml = renderToStaticMarkup(
      <StatusToast
        id={7}
        message="Crop active: drag handles to resize."
        tone="info"
        onDismiss={() => {}}
      />
    );
    expect(infoHtml).toContain('class="status-toast status-toast--info"');
    expect(infoHtml).toContain('data-tone="info"');
  });
});

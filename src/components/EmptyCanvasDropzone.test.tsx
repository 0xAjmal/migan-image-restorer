import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyCanvasDropzone } from "./EmptyCanvasDropzone";

describe("EmptyCanvasDropzone accessible name", () => {
  it("omits aria-label on .empty-dropzone-card and renders both visible text nodes", () => {
    const html = renderToStaticMarkup(
      <EmptyCanvasDropzone
        samples={[]}
        dragOver={false}
        disabled={false}
        loadingSampleId={null}
        onBrowse={() => {}}
        onSelectSample={() => {}}
      />
    );

    const dropzoneTagMatch = html.match(
      /<div\b[^>]*class="[^"]*\bempty-dropzone-card\b[^"]*"[^>]*>/
    );
    expect(dropzoneTagMatch).not.toBeNull();

    const dropzoneTag = dropzoneTagMatch![0];
    expect(dropzoneTag).toContain('role="button"');
    expect(dropzoneTag).not.toContain("aria-label=");

    expect(html).toContain("<strong>Drop an image or .kroma project here, or click to browse</strong>");
    expect(html).toContain('<span>Paste image or URL with <kbd class="dropzone-kbd">Ctrl+V</kbd> · PNG, JPG, WEBP, BMP, RAW, TIFF, SVG, .kroma · Drop multiple images for Batch</span>');
    expect(html).toContain('<div class="upload-icon" aria-hidden="true">');
  });

  it("renders a labeled Open from URL form outside .empty-dropzone-card", () => {
    const html = renderToStaticMarkup(
      <EmptyCanvasDropzone
        samples={[]}
        dragOver={false}
        disabled={false}
        loadingSampleId={null}
        loadingUrl={false}
        urlError={null}
        onBrowse={() => {}}
        onSelectSample={() => {}}
        onOpenUrl={() => {}}
        onClearUrlError={() => {}}
      />
    );

    const dropzoneCloseIdx = html.indexOf("</div><form");
    expect(dropzoneCloseIdx).toBeGreaterThan(-1);

    expect(html).toContain('<form class="empty-url-form" noValidate="">');
    expect(html).toContain('<label for="empty-url-input" class="sr-only">Image URL</label>');
    expect(html).toContain('id="empty-url-input"');
    expect(html).toContain('type="url"');
    expect(html).toContain('placeholder="Paste an https:// image URL to open…"');
    expect(html).toContain('<button type="submit" class="empty-url-submit" disabled="">Open URL</button>');
    expect(html).not.toContain('role="alert"');
  });

  it("renders loading state on the URL form when loadingUrl is true", () => {
    const html = renderToStaticMarkup(
      <EmptyCanvasDropzone
        samples={[]}
        dragOver={false}
        disabled={false}
        loadingSampleId={null}
        loadingUrl={true}
        urlError={null}
        onBrowse={() => {}}
        onSelectSample={() => {}}
        onOpenUrl={() => {}}
        onClearUrlError={() => {}}
      />
    );

    expect(html).toContain('class="empty-dropzone-card disabled"');
    expect(html).toContain('aria-busy="true">Loading…</button>');
    const inputMatch = html.match(/<input\b[^>]*id="empty-url-input"[^>]*>/);
    expect(inputMatch).not.toBeNull();
    expect(inputMatch![0]).toContain("disabled");
  });

  it("renders an inline role=alert error when urlError is set", () => {
    const errorMessage = "Only https:// image URLs can be pasted.";
    const html = renderToStaticMarkup(
      <EmptyCanvasDropzone
        samples={[]}
        dragOver={false}
        disabled={false}
        loadingSampleId={null}
        loadingUrl={false}
        urlError={errorMessage}
        onBrowse={() => {}}
        onSelectSample={() => {}}
        onOpenUrl={() => {}}
        onClearUrlError={() => {}}
      />
    );

    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('aria-describedby="empty-url-error"');
    expect(html).toContain(`<p id="empty-url-error" class="empty-url-error" role="alert">${errorMessage}</p>`);
  });
});

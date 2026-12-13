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
    expect(html).toContain('<span>Paste with <kbd class="dropzone-kbd">Ctrl+V</kbd> · PNG, JPG, WEBP, BMP, RAW, TIFF, SVG, .kroma · Drop multiple images for Batch</span>');
    expect(html).toContain('<div class="upload-icon" aria-hidden="true">');
  });
});

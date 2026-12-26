import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MetadataInspector } from "./MetadataInspector";
import type { ExtractedMetadata } from "../utils/imageMetadata";

const SAMPLE_METADATA: ExtractedMetadata = {
  sourceFormat: "image/jpeg",
  totalBytes: 4096,
  summary: {
    camera: "Fujifilm X-T5",
    dateTaken: "2026:03:10 14:22:00",
    colorProfile: "Display P3",
    attribution: "Jane Doe",
    hasGps: true,
    hasExif: true,
    hasIptc: true,
    hasIcc: true,
    hasXmp: false
  }
};

describe("MetadataInspector markup", () => {
  it("renders static popover mode with close button and metadata fields", () => {
    const html = renderToStaticMarkup(
      <MetadataInspector
        metadata={SAMPLE_METADATA}
        policy="strip_gps"
        collapsible={false}
        autoFocusClose
        onClose={() => {}}
      />
    );

    expect(html).toContain('class="metadata-inspector-head static"');
    expect(html).toContain('aria-label="Close metadata inspector"');
    expect(html).not.toContain("aria-expanded=");
    expect(html).toContain("Fujifilm X-T5");
    expect(html).toContain("2026:03:10 14:22:00");
    expect(html).toContain("Display P3");
    expect(html).toContain("Jane Doe");
    expect(html).toContain("GPS detected (will be stripped)");
  });

  it("renders collapsible export-modal mode with expanded toggle button and no close button", () => {
    const html = renderToStaticMarkup(
      <MetadataInspector
        metadata={SAMPLE_METADATA}
        policy="preserve_all"
        collapsible
        defaultOpen
      />
    );

    expect(html).toContain('class="metadata-inspector-head"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).not.toContain('aria-label="Close metadata inspector"');
    expect(html).toContain("GPS detected (will be preserved)");
  });

  it("renders collapsed export-modal mode without body when defaultOpen is false", () => {
    const html = renderToStaticMarkup(
      <MetadataInspector
        metadata={SAMPLE_METADATA}
        collapsible
        defaultOpen={false}
      />
    );

    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("metadata-inspector-body");
  });

  it("renders fallback values and empty/warning notes when metadata is absent or flagged", () => {
    const emptyHtml = renderToStaticMarkup(
      <MetadataInspector metadata={null} collapsible={false} onClose={() => {}} />
    );
    expect(emptyHtml).toContain("Not recorded");
    expect(emptyHtml).toContain("sRGB (default)");
    expect(emptyHtml).toContain("No GPS data");
    expect(emptyHtml).toContain("No embedded EXIF, IPTC, or ICC metadata found in source image.");

    const flaggedHtml = renderToStaticMarkup(
      <MetadataInspector
        metadata={{
          ...SAMPLE_METADATA,
          malformed: true,
          truncated: true
        }}
        collapsible={false}
      />
    );
    expect(flaggedHtml).toContain("Some source metadata headers were malformed");
    expect(flaggedHtml).toContain("Metadata payload was compacted");
    expect(flaggedHtml).not.toContain('aria-label="Close metadata inspector"');
  });
});

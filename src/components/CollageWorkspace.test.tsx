import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_COLLAGE_OPTIONS } from "../utils/collageLayout";
import { CollageWorkspace, type CollageWorkspaceItem } from "./CollageWorkspace";

function makeItem(id: string, name: string): CollageWorkspaceItem {
  return {
    id,
    name,
    naturalWidth: 800,
    naturalHeight: 600,
    fit: "cover",
    zoom: 1,
    panX: 0,
    panY: 0,
    file: new File(["x"], name, { type: "image/png" }),
    thumbUrl: `blob:${id}`
  };
}

const baseProps = {
  options: DEFAULT_COLLAGE_OPTIONS,
  exporting: false,
  getProxySource: () => null,
  onAddFiles: () => {},
  onRemoveItem: () => {},
  onClearAll: () => {},
  onSwapItems: () => {},
  onUpdateItem: () => {},
  onOptionsChange: () => {},
  onOpenFilePicker: () => {},
  onExportCollage: () => {}
};

describe("CollageWorkspace accessibility", () => {
  it("renders non-nested empty dropzone and accurate aria-pressed on mode toggles and swatches", () => {
    const html = renderToStaticMarkup(<CollageWorkspace {...baseProps} items={[]} />);

    const dropzoneMatch = html.match(/<div\b[^>]*class="collage-empty-dropzone"[^>]*>/);
    expect(dropzoneMatch).not.toBeNull();
    expect(dropzoneMatch![0]).not.toContain('role="button"');
    expect(dropzoneMatch![0]).not.toContain("tabindex");
    expect(html).toContain(">+ Add Images</button>");

    // Mode toggle buttons expose aria-pressed
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Swap Cells<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Pan Image<\/button>/);

    // All 4 background swatches expose aria-pressed
    const swatchMatches = html.match(/<button[^>]*class="collage-swatch-btn[^"]*"[^>]*>/g) ?? [];
    expect(swatchMatches).toHaveLength(4);
    expect(swatchMatches.filter(tag => tag.includes('aria-pressed="true"'))).toHaveLength(1);
    expect(swatchMatches.filter(tag => tag.includes('aria-pressed="false"'))).toHaveLength(3);

    // Polite status live region is present
    expect(html).toContain('role="status" aria-live="polite" aria-atomic="true"');
  });

  it("renders accessible tray rows with reorder/remove buttons and Selected Cell Position controls", () => {
    const items = [makeItem("a", "first.png"), makeItem("b", "second.png")];
    const html = renderToStaticMarkup(<CollageWorkspace {...baseProps} items={items} />);

    expect(html).toContain('class="collage-tray-list" role="list"');
    expect(html).toContain('aria-label="Select cell 1: first.png"');
    expect(html).toContain('aria-label="Select cell 2: second.png"');
    expect(html).toContain('aria-label="Move first.png earlier"');
    expect(html).toContain('aria-label="Move first.png later"');
    expect(html).toContain('aria-label="Remove first.png"');
    expect(html).toContain('aria-label="Move second.png earlier"');
    expect(html).toContain('aria-label="Move second.png later"');
    expect(html).toContain('aria-label="Remove second.png"');

    // Inspector Cell Position controls
    expect(html).toContain("Cell Position");
    expect(html).toContain(">Move Earlier</button>");
    expect(html).toContain(">Move Later</button>");
    expect(html).toContain('aria-label="Swap with cell"');
    expect(html).toContain(">Cell #2</option>");
  });
});

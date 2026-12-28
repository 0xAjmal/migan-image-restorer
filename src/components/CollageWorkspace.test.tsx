import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_COLLAGE_OPTIONS } from "../utils/collageLayout";
import { CollageWorkspace, type CollageWorkspaceItem } from "./CollageWorkspace";

function makeWorkspaceItem(index: number): CollageWorkspaceItem {
  return {
    id: `item-${index}`,
    name: `photo-${index}.jpg`,
    naturalWidth: 2000,
    naturalHeight: 1500,
    fit: "cover",
    zoom: 1,
    panX: 0,
    panY: 0,
    file: new File(["x"], `photo-${index}.jpg`, { type: "image/jpeg" }),
    thumbUrl: `blob:photo-${index}`
  };
}

describe("CollageWorkspace", () => {
  it("lists PNG, JPG, WEBP, BMP, RAW, TIFF, and SVG in empty dropzone helper text", () => {
    const html = renderToStaticMarkup(
      <CollageWorkspace
        items={[]}
        options={DEFAULT_COLLAGE_OPTIONS}
        exporting={false}
        getProxySource={() => null}
        onAddFiles={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onSwapItems={vi.fn()}
        onUpdateItem={vi.fn()}
        onOptionsChange={vi.fn()}
        onOpenFilePicker={vi.fn()}
        onExportCollage={vi.fn()}
      />
    );

    expect(html).toContain("PNG, JPG, WEBP, BMP, RAW, TIFF, SVG");
  });

  it("dims overflow tray items, renders Hidden badges, and shows inline preset switch notice for 6 photos in 2x2", () => {
    const items = [1, 2, 3, 4, 5, 6].map(makeWorkspaceItem);
    const html = renderToStaticMarkup(
      <CollageWorkspace
        items={items}
        options={{ ...DEFAULT_COLLAGE_OPTIONS, preset: "2x2" }}
        exporting={false}
        getProxySource={() => null}
        onAddFiles={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onSwapItems={vi.fn()}
        onUpdateItem={vi.fn()}
        onOptionsChange={vi.fn()}
        onOpenFilePicker={vi.fn()}
        onExportCollage={vi.fn()}
      />
    );

    // Inline notice explains 2 photos are outside the 2x2 (4-slot) limit and offers Switch to 3x2
    expect(html).toContain('class="collage-tray-overflow-notice"');
    expect(html).toContain("2 photos are outside the 2×2 (4-slot) limit and hidden from export.");
    expect(html).toContain("Switch to 3×2");

    // Exactly items 5 and 6 get the overflow class and Hidden badge
    const overflowMatches = html.match(/collage-tray-item[^"]*overflow/g) ?? [];
    expect(overflowMatches).toHaveLength(2);
    const badgeMatches = html.match(/class="collage-tray-overflow-badge">Hidden</g) ?? [];
    expect(badgeMatches).toHaveLength(2);
    expect(html).toContain("photo-5.jpg — hidden from export (outside 2×2 4-slot limit)");
    expect(html).toContain("photo-6.jpg — hidden from export (outside 2×2 4-slot limit)");
  });

  it("omits overflow indicators and notice when all tray photos fit the active preset", () => {
    const items = [1, 2, 3, 4].map(makeWorkspaceItem);
    const html = renderToStaticMarkup(
      <CollageWorkspace
        items={items}
        options={{ ...DEFAULT_COLLAGE_OPTIONS, preset: "2x2" }}
        exporting={false}
        getProxySource={() => null}
        onAddFiles={vi.fn()}
        onRemoveItem={vi.fn()}
        onClearAll={vi.fn()}
        onSwapItems={vi.fn()}
        onUpdateItem={vi.fn()}
        onOptionsChange={vi.fn()}
        onOpenFilePicker={vi.fn()}
        onExportCollage={vi.fn()}
      />
    );

    expect(html).not.toContain("collage-tray-overflow-notice");
    expect(html).not.toContain("collage-tray-overflow-badge");
    expect(html).not.toContain("hidden from export");
  });
});

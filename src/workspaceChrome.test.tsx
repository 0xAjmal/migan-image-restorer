import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { WORKSPACE_CHROME_MANIFEST } from "./App";
import { CollageWorkspace } from "./components/CollageWorkspace";
import type { WorkspaceTab } from "./types/document";
import { DEFAULT_COLLAGE_OPTIONS } from "./utils/collageLayout";

const SINGLE_IMAGE_TABS: readonly WorkspaceTab[] = [
  "restore",
  "edit",
  "expand",
  "enhance",
  "cutout"
];

describe("WORKSPACE_CHROME_MANIFEST", () => {
  it("configures Generate to hide single-image chrome and keep ModelCachePopover", () => {
    expect(WORKSPACE_CHROME_MANIFEST.generate).toEqual({
      showTopbarCopy: false,
      showTopbarExport: false,
      toolbarVariant: "generate",
      showModelCachePopover: true,
      showMobileOverflowMenu: false,
      showUndoRedo: false
    });
  });

  it("configures Collage to hide ModelCachePopover, Copy, and mobile overflow while keeping topbar Export", () => {
    expect(WORKSPACE_CHROME_MANIFEST.collage).toEqual({
      showTopbarCopy: false,
      showTopbarExport: true,
      toolbarVariant: "collage",
      showModelCachePopover: false,
      showMobileOverflowMenu: false,
      showUndoRedo: false
    });
  });

  it("preserves Batch and single-image workspace chrome configurations", () => {
    expect(WORKSPACE_CHROME_MANIFEST.batch).toEqual({
      showTopbarCopy: false,
      showTopbarExport: false,
      toolbarVariant: "batch",
      showModelCachePopover: true,
      showMobileOverflowMenu: false,
      showUndoRedo: false
    });

    for (const tab of SINGLE_IMAGE_TABS) {
      expect(WORKSPACE_CHROME_MANIFEST[tab]).toEqual({
        showTopbarCopy: true,
        showTopbarExport: true,
        toolbarVariant: "single-image",
        showModelCachePopover: true,
        showMobileOverflowMenu: true,
        showUndoRedo: true
      });
    }
  });
});

describe("CollageWorkspace chrome and styling contracts", () => {
  it("omits the duplicate Export Collage footer button and keeps a single empty-state Add Images CTA", () => {
    const html = renderToStaticMarkup(
      <CollageWorkspace
        items={[]}
        options={DEFAULT_COLLAGE_OPTIONS}
        getProxySource={() => null}
        onAddFiles={() => {}}
        onRemoveItem={() => {}}
        onClearAll={() => {}}
        onSwapItems={() => {}}
        onUpdateItem={() => {}}
        onOptionsChange={() => {}}
        onOpenFilePicker={() => {}}
      />
    );

    expect(html).not.toContain("Export Collage");
    expect(html).not.toContain("collage-export-footer");
    expect(html).toContain("+ Add Images");
  });

  it("keeps .gen-shortcut-badge at 10px monospace with --text-on-accent contrast", () => {
    const css = readFileSync(resolve(__dirname, "style.css"), "utf8");
    const match = css.match(/\.gen-shortcut-badge\s*\{([^}]+)\}/);
    expect(match).not.toBeNull();
    const body = match![1];
    expect(body).toContain("color: var(--text-on-accent)");
    expect(body).toContain("font: 600 10px 'DM Mono', monospace");
    expect(body).not.toContain("var(--text-secondary)");
    expect(body).not.toContain("font-size: 12px");
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { createBatchEnhanceStep, DEFAULT_BATCH_RECIPE, type BatchQueueItem, type BatchRecipe } from "../utils/batchRunner";
import { type BatchStatusFilter } from "../utils/batchSelection";
import {
  BatchWorkspace,
  bindPreviewAfterObjectUrl,
  handleBatchClearConfirmKeyDown,
  type BatchConfirmKeyEventLike
} from "./BatchWorkspace";

function makeItem(
  id: string,
  name: string,
  status: BatchQueueItem["status"],
  overrides: Partial<BatchQueueItem> = {}
): BatchQueueItem {
  const file = new File(["img"], name, { type: "image/png" });
  return {
    id,
    file,
    name,
    fileSize: file.size,
    width: 100,
    height: 100,
    thumbnailUrl: `blob:${id}`,
    included: true,
    status,
    progress: status === "processing" ? 40 : status === "done" ? 100 : 0,
    stageLabel: status,
    ...(status === "done"
      ? {
          outputBlob: new Blob(["out"], { type: "image/png" }),
          outputName: name,
          outputThumbnailUrl: `blob:out-${id}`
        }
      : {}),
    ...(status === "error" ? { error: "Decode failed" } : {}),
    ...overrides
  };
}

function renderWorkspace(
  items: BatchQueueItem[],
  overrides: {
    running?: boolean;
    busy?: boolean;
    initialStatusFilter?: BatchStatusFilter;
    initialSelectedIds?: string[];
  } = {}
): string {
  return renderToStaticMarkup(
    <BatchWorkspace
      items={items}
      recipe={DEFAULT_BATCH_RECIPE}
      presets={[]}
      activePresetId=""
      colorPresets={[]}
      lutLibrary={[]}
      onExportRecipeBundle={async () => {}}
      onImportRecipeBundle={async () => {}}
      onImportLutFile={async () => {}}
      engine="wasm"
      running={overrides.running ?? false}
      busy={overrides.busy ?? false}
      zipping={false}
      progressPct={null}
      etaLabel={null}
      onAddFiles={() => {}}
      onRemoveItem={() => {}}
      onRetryItem={() => {}}
      onRetryFailed={() => {}}
      onOpenInStudio={() => {}}
      onPreviewItem={async () => false}
      onClearQueue={() => {}}
      onRecipeChange={() => {}}
      onSelectPreset={() => {}}
      onSavePreset={() => {}}
      onDeletePreset={() => {}}
      onDownloadItem={() => {}}
      onRunBatch={() => {}}
      onCancelBatch={() => {}}
      onDownloadZip={() => {}}
      onOpenFilePicker={() => {}}
      initialStatusFilter={overrides.initialStatusFilter}
      initialSelectedIds={overrides.initialSelectedIds}
    />
  );
}

describe("BatchWorkspace Studio handoff and bulk retry", () => {
  it("renders Open in Studio on every non-processing row and omits it on processing rows", () => {
    const html = renderWorkspace([
      makeItem("1", "done.png", "done"),
      makeItem("2", "queued.png", "queued"),
      makeItem("3", "failed.png", "error"),
      makeItem("4", "cancelled.png", "cancelled"),
      makeItem("5", "active.png", "processing")
    ]);

    const studioButtons = Array.from(
      html.matchAll(/<button\b[^>]*class="[^"]*\bbatch-studio-btn\b[^"]*"[^>]*>[\s\S]*?<\/button>/g),
      m => m[0]
    );
    expect(studioButtons).toHaveLength(4);
    for (const buttonHtml of studioButtons) {
      expect(buttonHtml).not.toContain("aria-label=");
    }

    expect(html).toContain('Open in Studio<span class="sr-only">: done.png</span>');
    expect(html).toContain('Open in Studio<span class="sr-only">: queued.png</span>');
    expect(html).toContain('Open in Studio<span class="sr-only">: failed.png</span>');
    expect(html).toContain('Open in Studio<span class="sr-only">: cancelled.png</span>');
    expect(html).not.toContain('Open in Studio<span class="sr-only">: active.png</span>');
  });

  it("renders Retry failed (N) whenever failedCount > 0 and omits it when failedCount === 0", () => {
    const htmlWithFailed = renderWorkspace([
      makeItem("1", "a.png", "error"),
      makeItem("2", "b.png", "error"),
      makeItem("3", "c.png", "done")
    ]);
    expect(htmlWithFailed).toContain("Retry failed (2)");

    const htmlWithoutFailed = renderWorkspace([
      makeItem("1", "c.png", "done"),
      makeItem("2", "d.png", "queued")
    ]);
    expect(htmlWithoutFailed).not.toContain("Retry failed");
  });

  it("disables Open in Studio and Retry failed while batch running or Studio inference is busy", () => {
    const items = [makeItem("1", "failed.png", "error")];

    for (const flags of [{ running: true, busy: false }, { running: false, busy: true }]) {
      const html = renderWorkspace(items, flags);
      const retryFailedTag = html.match(/<button\b[^>]*class="[^"]*\bbatch-retry-failed-btn\b[^"]*"[^>]*>/);
      const studioTag = html.match(/<button\b[^>]*class="[^"]*\bbatch-studio-btn\b[^"]*"[^>]*>/);
      expect(retryFailedTag?.[0]).toContain("disabled");
      expect(studioTag?.[0]).toContain("disabled");
    }
  });
});

const styleCss = readFileSync(new URL("../style.css", import.meta.url), "utf8");

function extractCssRule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  if (!match) {
    throw new Error(`Missing CSS rule for selector: ${selector}`);
  }
  return match[1];
}

describe("BatchWorkspace step button target size and responsive wrapping", () => {
  it("applies --target-min-size (24px default, 28px coarse) to .batch-step-icon-btn", () => {
    expect(styleCss).toMatch(/--target-min-size\s*:\s*24px/);
    expect(styleCss).toMatch(
      /@media\s*\(\s*pointer\s*:\s*coarse\s*\)\s*\{[\s\S]*?:root\s*\{[\s\S]*?--target-min-size\s*:\s*28px/
    );

    const iconBtnRule = extractCssRule(styleCss, ".batch-step-icon-btn");
    expect(iconBtnRule).toMatch(/min-width\s*:\s*var\(--target-min-size\)/);
    expect(iconBtnRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);
    expect(iconBtnRule).not.toMatch(/(^|;)\s*width\s*:\s*20px/);
    expect(iconBtnRule).not.toMatch(/(^|;)\s*height\s*:\s*20px/);
  });

  it("configures responsive flex wrapping and spacing on .batch-step-row and .batch-logo-chip", () => {
    const stepRowRule = extractCssRule(styleCss, ".batch-step-row");
    expect(stepRowRule).toMatch(/flex-wrap\s*:\s*wrap/);
    expect(stepRowRule).toMatch(/row-gap\s*:\s*4px/);

    const titleBtnRule = extractCssRule(styleCss, ".batch-step-title-btn");
    expect(titleBtnRule).toMatch(/flex\s*:\s*1\s+1\s+110px/);
    expect(titleBtnRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);

    const actionsRule = extractCssRule(styleCss, ".batch-step-actions");
    expect(actionsRule).toMatch(/gap\s*:\s*4px/);
    expect(actionsRule).toMatch(/margin-left\s*:\s*auto/);

    const logoChipRule = extractCssRule(styleCss, ".batch-logo-chip");
    expect(logoChipRule).toMatch(/flex-wrap\s*:\s*wrap/);

    const logoChipActionsRule = extractCssRule(styleCss, ".batch-logo-chip-actions");
    expect(logoChipActionsRule).toMatch(/margin-left\s*:\s*auto/);
  });

  it("renders enhancement step action buttons and watermark logo clear button with .batch-step-icon-btn", () => {
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      enhancement: {
        enabled: true,
        steps: [
          createBatchEnhanceStep("span4x", { id: "step-upscale" }),
          createBatchEnhanceStep("denoise", { id: "step-denoise" })
        ]
      },
      watermark: {
        ...DEFAULT_BATCH_RECIPE.watermark,
        enabled: true,
        kind: "logo",
        logoDataUrl: "data:image/png;base64,iVBORw0KGgo=",
        logoName: "company-watermark-logo-very-long-filename.png"
      }
    };

    const html = renderToStaticMarkup(
      <BatchWorkspace
        items={[]}
        recipe={recipe}
        presets={[]}
        activePresetId=""
        colorPresets={[]}
        lutLibrary={[]}
        onExportRecipeBundle={async () => {}}
        onImportRecipeBundle={async () => {}}
        onImportLutFile={async () => {}}
        engine="wasm"
        running={false}
        busy={false}
        zipping={false}
        progressPct={null}
        etaLabel={null}
        onAddFiles={() => {}}
        onRemoveItem={() => {}}
        onRetryItem={() => {}}
        onRetryFailed={() => {}}
        onOpenInStudio={() => {}}
        onPreviewItem={async () => false}
        onClearQueue={() => {}}
        onRecipeChange={() => {}}
        onSelectPreset={() => {}}
        onSavePreset={() => {}}
        onDeletePreset={() => {}}
        onDownloadItem={() => {}}
        onRunBatch={() => {}}
        onCancelBatch={() => {}}
        onDownloadZip={() => {}}
        onOpenFilePicker={() => {}}
      />
    );

    expect(html).toContain('class="batch-step-row"');
    expect(html).toContain('class="batch-step-actions"');
    expect(html).toContain('aria-label="Move step 1 up"');
    expect(html).toContain('aria-label="Move step 1 down"');
    expect(html).toContain('aria-label="Remove step 1"');
    expect(html).toContain('class="batch-logo-chip"');
    expect(html).toContain('class="batch-logo-chip-actions"');
    expect(html).toContain('aria-label="Clear watermark logo"');

    const iconBtnMatches = html.match(/class="batch-step-icon-btn(?:\s+danger)?"/g) ?? [];
    // 2 enhancement steps * 3 action buttons + 1 watermark logo clear button = 7
    expect(iconBtnMatches).toHaveLength(7);
  });

  it("renders Output template summary row and expanded inline naming template builder with live preview", () => {
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      export: {
        ...DEFAULT_BATCH_RECIPE.export,
        format: "image/webp",
        namingTemplate: "{preset}/{name}_{seq}_{w}x{h}",
        sequenceStart: 5,
        sequencePad: 3
      }
    };
    const firstItem: BatchQueueItem = {
      ...makeItem("1", "sneaker-front.jpg", "queued"),
      width: 1200,
      height: 900
    };

    const html = renderToStaticMarkup(
      <BatchWorkspace
        items={[firstItem]}
        recipe={recipe}
        presets={[
          {
            id: "builtin-ecommerce-cutout",
            name: "E-commerce Cutout",
            builtIn: true,
            recipe
          }
        ]}
        activePresetId="builtin-ecommerce-cutout"
        colorPresets={[]}
        lutLibrary={[]}
        onExportRecipeBundle={async () => {}}
        onImportRecipeBundle={async () => {}}
        onImportLutFile={async () => {}}
        engine="wasm"
        running={false}
        busy={false}
        zipping={false}
        progressPct={null}
        etaLabel={null}
        onAddFiles={() => {}}
        onRemoveItem={() => {}}
        onRetryItem={() => {}}
        onRetryFailed={() => {}}
        onOpenInStudio={() => {}}
        onPreviewItem={async () => false}
        onClearQueue={() => {}}
        onRecipeChange={() => {}}
        onSelectPreset={() => {}}
        onSavePreset={() => {}}
        onDeletePreset={() => {}}
        onDownloadItem={() => {}}
        onRunBatch={() => {}}
        onCancelBatch={() => {}}
        onDownloadZip={() => {}}
        onOpenFilePicker={() => {}}
        initialShowExportControls
      />
    );

    // Output summary row
    expect(html).toContain("<span>Output</span>");
    expect(html).toContain("{preset}/{name}_{seq}_{w}x{h}");
    // Naming template input and token chips
    expect(html).toContain('aria-label="Naming template"');
    expect(html).toContain("+ Name");
    expect(html).toContain("+ Seq");
    expect(html).toContain("+ Date");
    expect(html).toContain("+ Preset");
    expect(html).toContain("+ W×H");
    expect(html).toContain("+ Format");
    // Sequence controls
    expect(html).toContain('Start at<span class="sr-only"> sequence number</span>');
    expect(html).not.toContain('aria-label="Sequence start"');
    expect(html).not.toContain('aria-label="Background fill"');
    expect(html).toContain('aria-label="Sequence padding"');
    // Live ZIP path preview resolves first queued item's name, sequence, preset, and dimensions
    expect(html).toContain("e-commerce-cutout/sneaker-front_005_1200x900.webp");
  });

  it("applies --target-min-size to .batch-switch via Technique C42 while preserving the 34x19px pill track", () => {
    const switchRule = extractCssRule(styleCss, ".batch-switch");
    expect(switchRule).toMatch(/position\s*:\s*relative/);
    expect(switchRule).toMatch(/min-width\s*:\s*max\(34px\s*,\s*var\(--target-min-size\)\)/);
    expect(switchRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);
    expect(switchRule).toMatch(/background\s*:\s*transparent/);
    expect(switchRule).toMatch(/border\s*:\s*0/);
    expect(switchRule).toMatch(/border-radius\s*:\s*99px/);
    expect(switchRule).not.toMatch(/(^|;)\s*height\s*:\s*19px/);

    const trackRule = extractCssRule(styleCss, ".batch-switch::before");
    expect(trackRule).toMatch(/width\s*:\s*34px/);
    expect(trackRule).toMatch(/height\s*:\s*19px/);
    expect(trackRule).toMatch(/border-radius\s*:\s*99px/);

    const activeTrackRule = extractCssRule(styleCss, ".batch-switch.on::before");
    expect(activeTrackRule).toMatch(/background\s*:\s*var\(--accent-primary\)/);
    expect(activeTrackRule).toMatch(/border-color\s*:\s*var\(--accent-primary\)/);

    const knobRule = extractCssRule(styleCss, ".batch-switch-knob");
    expect(knobRule).toMatch(/position\s*:\s*relative/);
    expect(knobRule).toMatch(/z-index\s*:\s*1/);
  });

  it("applies --target-min-size to sibling sub-24px Batch controls", () => {
    const textBtnRule = extractCssRule(styleCss, ".batch-text-btn");
    expect(textBtnRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);

    const replaceBtnRule = extractCssRule(styleCss, ".batch-logo-replace-btn");
    expect(replaceBtnRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);

    const hexTextRule = extractCssRule(styleCss, ".batch-hex-text");
    expect(hexTextRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);

    const colorInputRule = extractCssRule(
      styleCss,
      '.batch-color-chip input[type="color"],.batch-swatch-input'
    );
    expect(colorInputRule).toMatch(/min-width\s*:\s*var\(--target-min-size\)/);
    expect(colorInputRule).toMatch(/min-height\s*:\s*var\(--target-min-size\)/);
    expect(colorInputRule).not.toMatch(/(^|;)\s*width\s*:\s*22px/);
    expect(colorInputRule).not.toMatch(/(^|;)\s*height\s*:\s*22px/);
  });

  it("reserves desktop and mobile bottom clearance above .batch-actions", () => {
    const scrollRule = extractCssRule(styleCss, ".batch-recipe-scroll");
    expect(scrollRule).toMatch(/padding-bottom\s*:\s*4px/);

    expect(styleCss).toMatch(
      /@media\s*\(\s*max-width\s*:\s*760px\s*\)\s*\{[\s\S]*?\.app-shell\s*\{[^}]*padding\s*:\s*0\s+8px\s+calc\(var\(--mobile-action-bar-height,\s*76px\)\s*\+\s*24px\)/
    );
    expect(styleCss).not.toMatch(
      /@media\s*\(\s*max-width\s*:\s*760px\s*\)\s*\{[\s\S]*?\.batch-inspector\s*\{[^}]*padding-bottom\s*:\s*calc\(120px/
    );
  });
});

function makeConfirmKeyEvent(key: string): BatchConfirmKeyEventLike & {
  preventDefault: ReturnType<typeof vi.fn<() => void>>;
  stopPropagation: ReturnType<typeof vi.fn<() => void>>;
} {
  return {
    key,
    preventDefault: vi.fn<() => void>(),
    stopPropagation: vi.fn<() => void>()
  };
}

describe("BatchWorkspace untimed clear queue confirmation", () => {
  it("cancels clear confirmation on Escape when preview modal is closed", () => {
    const onCancelClear = vi.fn<() => void>();
    const event = makeConfirmKeyEvent("Escape");

    const handled = handleBatchClearConfirmKeyDown(event, {
      confirmingClear: true,
      previewOpen: false,
      onCancelClear
    });

    expect(handled).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
    expect(onCancelClear).toHaveBeenCalledTimes(1);
  });

  it("ignores Escape when not confirming or when the preview modal is open", () => {
    const onCancelClear = vi.fn<() => void>();
    const eventClosed = makeConfirmKeyEvent("Escape");
    expect(
      handleBatchClearConfirmKeyDown(eventClosed, {
        confirmingClear: false,
        previewOpen: false,
        onCancelClear
      })
    ).toBe(false);

    const eventPreview = makeConfirmKeyEvent("Escape");
    expect(
      handleBatchClearConfirmKeyDown(eventPreview, {
        confirmingClear: true,
        previewOpen: true,
        onCancelClear
      })
    ).toBe(false);

    const eventEnter = makeConfirmKeyEvent("Enter");
    expect(
      handleBatchClearConfirmKeyDown(eventEnter, {
        confirmingClear: true,
        previewOpen: false,
        onCancelClear
      })
    ).toBe(false);

    expect(onCancelClear).not.toHaveBeenCalled();
  });

  it("does not schedule an auto-reset timeout for confirmingClear", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/components/BatchWorkspace.tsx"),
      "utf8"
    );
    expect(source).not.toMatch(/setTimeout\s*\([^)]*setConfirmingClear/);
  });

  it("exposes Presence Clarity and Dehaze in Batch Color recipe summary and controls", () => {
    const recipe: BatchRecipe = {
      ...DEFAULT_BATCH_RECIPE,
      color: {
        enabled: true,
        adjustments: {
          ...DEFAULT_BATCH_RECIPE.color.adjustments,
          clarity: 34,
          dehaze: -18
        }
      }
    };
    const html = renderToStaticMarkup(
      <BatchWorkspace
        items={[]}
        recipe={recipe}
        presets={[]}
        activePresetId=""
        colorPresets={[]}
        lutLibrary={[]}
        onExportRecipeBundle={async () => {}}
        onImportRecipeBundle={async () => {}}
        onImportLutFile={async () => {}}
        engine="wasm"
        running={false}
        busy={false}
        zipping={false}
        progressPct={null}
        etaLabel={null}
        onAddFiles={() => {}}
        onRemoveItem={() => {}}
        onRetryItem={() => {}}
        onRetryFailed={() => {}}
        onOpenInStudio={() => {}}
        onPreviewItem={async () => false}
        onClearQueue={() => {}}
        onRecipeChange={() => {}}
        onSelectPreset={() => {}}
        onSavePreset={() => {}}
        onDeletePreset={() => {}}
        onDownloadItem={() => {}}
        onRunBatch={() => {}}
        onCancelBatch={() => {}}
        onDownloadZip={() => {}}
        onOpenFilePicker={() => {}}
      />
    );
    expect(html).toContain("Clarity +34 · Dehaze -18");

    const source = readFileSync(
      resolve(process.cwd(), "src/components/BatchWorkspace.tsx"),
      "utf8"
    );
    expect(source).toContain('<div className="tone-group-label">Presence</div>');
    expect(source).toContain('resetBatchAdj("clarity")');
    expect(source).toContain('resetBatchAdj("dehaze")');
  });
});

describe("BatchWorkspace inline selection, status filter bar, and scoped footer actions", () => {
  it("renders decoupled selection counts, per-row inclusion toggles, skipped rows, and scoped footer buttons", () => {
    const items = [
      makeItem("1", "shoe-01.png", "done", { included: true, appliedRecipeHash: "match" }),
      makeItem("2", "shoe-02.png", "done", { included: true, appliedRecipeHash: "match" }),
      makeItem("3", "bottle.webp", "done", { included: true, appliedRecipeHash: "match" }),
      makeItem("4", "watch.jpg", "queued", { included: true }),
      makeItem("5", "lifestyle.png", "queued", { included: false }),
      makeItem("6", "corrupt.png", "error", { included: false })
    ];

    const html = renderWorkspace(items, { initialSelectedIds: ["1", "4", "5"] });
    expect(html).toContain("3 of 6 selected");
    expect(html).toContain("All 6");
    expect(html).toContain("Queued 1");
    expect(html).toContain("Done 3");
    expect(html).toContain("Failed 1");
    expect(html).toContain("Skipped 2");
    expect(html).toContain("Include (1)");
    expect(html).toContain("Skip (2)");
    expect(html).toContain("Remove (3)");
    expect(html).toContain('class="batch-checkbox indeterminate"');
    expect(html).toContain('aria-label="Select shoe-01.png"');
    expect(html).toContain('aria-label="Select lifestyle.png"');
    expect(html).toContain('aria-label="Skip shoe-01.png"');
    expect(html).toContain('aria-label="Include lifestyle.png"');
    expect(html).toContain('class="batch-status-pill skipped">Skipped</span>');
    expect(html).toContain('class="batch-row   skipped"');
    expect(html).toContain("Run selected (4)");
  });

  it("enables Include (N) and Remove (N) for checked rows on the Skipped tab without changing skipped status", () => {
    const items = [
      makeItem("1", "included.png", "queued", { included: true }),
      makeItem("2", "skip-a.png", "queued", { included: false }),
      makeItem("3", "skip-b.png", "error", { included: false }),
      makeItem("4", "skip-c.png", "queued", { included: false })
    ];

    const html = renderWorkspace(items, {
      initialStatusFilter: "skipped",
      initialSelectedIds: ["1", "2", "3"]
    });
    expect(html).toContain("2 of 3 selected");
    expect(html).toContain("Include (2)");
    expect(html).toContain("Skip (0)");
    expect(html).toContain("Remove (2)");

    const includeBtn = html.match(
      /<button\b[^>]*class="[^"]*\bbatch-include-selected-btn\b[^"]*"[^>]*>/
    );
    const skipBtn = html.match(
      /<button\b[^>]*class="[^"]*\bbatch-skip-selected-btn\b[^"]*"[^>]*>/
    );
    const removeBtn = html.match(
      /<button\b[^>]*class="[^"]*\bbatch-remove-selected-btn\b[^"]*"[^>]*>/
    );
    expect(includeBtn?.[0]).not.toContain("disabled");
    expect(skipBtn?.[0]).toContain("disabled");
    expect(removeBtn?.[0]).not.toContain("disabled");
  });

  it("disables row checkboxes, inclusion toggles, per-row remove buttons, and bulk actions while batch is running", () => {
    const items = [
      makeItem("1", "a.png", "queued", { included: true }),
      makeItem("2", "b.png", "queued", { included: false })
    ];

    const html = renderWorkspace(items, { running: true, initialSelectedIds: ["1", "2"] });
    const rowCheckboxes = Array.from(
      html.matchAll(/<input\b[^>]*class="[^"]*\bbatch-row-checkbox\b[^"]*"[^>]*>/g),
      m => m[0]
    );
    expect(rowCheckboxes).toHaveLength(2);
    for (const cb of rowCheckboxes) {
      expect(cb).toContain("disabled");
    }

    const includeToggles = Array.from(
      html.matchAll(/<button\b[^>]*class="[^"]*\bbatch-include-toggle-btn\b[^"]*"[^>]*>/g),
      m => m[0]
    );
    expect(includeToggles).toHaveLength(2);
    for (const toggle of includeToggles) {
      expect(toggle).toContain("disabled");
    }

    const rowRemoveButtons = Array.from(
      html.matchAll(/<button\b[^>]*class="[^"]*\bbatch-remove-btn\b[^"]*"[^>]*>/g),
      m => m[0]
    );
    expect(rowRemoveButtons).toHaveLength(2);
    for (const btn of rowRemoveButtons) {
      expect(btn).toContain("disabled");
    }

    const bulkButtons = Array.from(
      html.matchAll(/<button\b[^>]*class="[^"]*\bbatch-bulk-action-btn\b[^"]*"[^>]*>/g),
      m => m[0]
    );
    expect(bulkButtons).toHaveLength(3);
    for (const btn of bulkButtons) {
      expect(btn).toContain("disabled");
    }
  });

  it("disables Run selected and Download ZIP when zero items are included", () => {
    const items = [
      makeItem("1", "a.png", "queued", { included: false }),
      makeItem("2", "b.png", "done", { included: false })
    ];

    const html = renderWorkspace(items);
    expect(html).toContain("0 of 2 selected");
    expect(html).toContain("Run selected (0)");
    expect(html).toContain("Download ZIP (0 selected)");
    const runBtn = html.match(/<button\b[^>]*>Run selected \(0\)<\/button>/);
    const zipBtn = html.match(/<button\b[^>]*>Download ZIP \(0 selected\)<\/button>/);
    expect(runBtn?.[0]).toContain("disabled");
    expect(zipBtn?.[0]).toContain("disabled");
  });

  it("renders folder-ready empty dropzone copy and Choose images / Choose folder buttons", () => {
    const html = renderToStaticMarkup(
      <BatchWorkspace
        items={[]}
        recipe={DEFAULT_BATCH_RECIPE}
        presets={[]}
        activePresetId=""
        colorPresets={[]}
        lutLibrary={[]}
        onExportRecipeBundle={async () => {}}
        onImportRecipeBundle={async () => {}}
        onImportLutFile={async () => {}}
        engine="wasm"
        running={false}
        busy={false}
        zipping={false}
        progressPct={null}
        etaLabel={null}
        onAddFiles={() => {}}
        onRemoveItem={() => {}}
        onRetryItem={() => {}}
        onRetryFailed={() => {}}
        onOpenInStudio={() => {}}
        onPreviewItem={async () => false}
        onClearQueue={() => {}}
        onRecipeChange={() => {}}
        onSelectPreset={() => {}}
        onSavePreset={() => {}}
        onDeletePreset={() => {}}
        onDownloadItem={() => {}}
        onRunBatch={() => {}}
        onCancelBatch={() => {}}
        onDownloadZip={() => {}}
        onOpenFilePicker={() => {}}
        onOpenFolderPicker={() => {}}
      />
    );

    expect(html).toContain("Drop images or folders here");
    expect(html).toContain("+ Add images");
    expect(html).toContain("Add folder");
    expect(html).toContain("Choose images");
    expect(html).toContain("Choose folder");
  });
});

describe("BatchWorkspace queue thumbnails and on-demand preview After URL", () => {
  it("renders outputThumbnailUrl in queue rows for done items and falls back to thumbnailUrl when empty", () => {
    const html = renderWorkspace([
      makeItem("1", "done-with-thumb.png", "done", {
        thumbnailUrl: "blob:input-1",
        outputThumbnailUrl: "blob:output-thumb-96-1"
      }),
      makeItem("2", "done-no-output-thumb.png", "done", {
        thumbnailUrl: "blob:input-2",
        outputThumbnailUrl: undefined
      })
    ]);

    expect(html).toContain('src="blob:output-thumb-96-1"');
    expect(html).toContain('alt="done-with-thumb.png output thumbnail"');
    expect(html).toContain('src="blob:input-2"');
    expect(html).toContain('alt="done-no-output-thumb.png output thumbnail"');
    expect(html).not.toContain("batch-preview-modal");
  });

  it("creates an on-demand object URL from outputBlob when preview opens and revokes it on cleanup", () => {
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    const created: Blob[] = [];
    const revoked: string[] = [];

    URL.createObjectURL = (obj: Blob | MediaSource) => {
      created.push(obj as Blob);
      return `blob:preview-after-${created.length}`;
    };
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };

    try {
      const received: Array<string | null> = [];

      // Closed state: no object URL created
      const noopCleanup = bindPreviewAfterObjectUrl(null, url => received.push(url));
      expect(received).toEqual([null]);
      expect(created).toHaveLength(0);
      noopCleanup();
      expect(revoked).toHaveLength(0);

      // Opened state: object URL created from outputBlob and revoked on close/unmount
      const outputBlob = new Blob(["full-res-4k-output"], { type: "image/png" });
      const cleanup = bindPreviewAfterObjectUrl(outputBlob, url => received.push(url));
      expect(created).toEqual([outputBlob]);
      expect(received).toEqual([null, "blob:preview-after-1"]);
      expect(revoked).toHaveLength(0);

      cleanup();
      expect(revoked).toEqual(["blob:preview-after-1"]);
    } finally {
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});

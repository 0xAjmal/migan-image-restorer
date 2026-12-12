import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createBatchEnhanceStep, DEFAULT_BATCH_RECIPE, type BatchRecipe } from "../utils/batchRunner";
import { BatchWorkspace } from "./BatchWorkspace";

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
        engine="wasm"
        running={false}
        zipping={false}
        progressPct={null}
        etaLabel={null}
        onAddFiles={() => {}}
        onRemoveItem={() => {}}
        onRetryItem={() => {}}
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
});

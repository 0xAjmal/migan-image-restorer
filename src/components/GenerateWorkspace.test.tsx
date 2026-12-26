import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GenerateHistoryItem } from "../utils/generateHistory";
import {
  NITRO_EXAMPLE_PROMPTS,
  NITRO_PROMPT_PRESETS,
  NITRO_STYLE_PRESETS,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/nitroConfig";
import {
  GenerateWorkspace,
  generateRandomSeed,
  resolveRunSeed,
  shouldTriggerPromptSubmit
} from "./GenerateWorkspace";

function makeBatchHistory(count: 1 | 2 | 4, batchId = "batch-1", baseSeed = 42): GenerateHistoryItem[] {
  const items: GenerateHistoryItem[] = [];
  for (let i = 0; i < count; i++) {
    items.unshift({
      id: `${batchId}-${i}-${baseSeed + i}`,
      batchId,
      variationIndex: i,
      variationTotal: count,
      prompt: "a futuristic greenhouse inside a misty pine forest, photorealistic",
      seed: baseSeed + i,
      steps: 4,
      width: 512,
      height: 512,
      engineUsed: "wasm",
      vaeEngineUsed: "wasm",
      ditMs: 1100,
      decodeMs: 420,
      elapsedMs: 1520,
      matchedTokens: 11,
      matchedWholeWords: 9,
      unmatchedWords: [],
      blob: new Blob(["img"], { type: "image/png" }),
      objectUrl: `blob:seed-${baseSeed + i}`,
      createdAt: 1_700_000_000_000 + i
    });
  }
  return items;
}

describe("GenerateWorkspace", () => {
  it("renders Variations (1, 2, 4) selector, prompt presets, style chips, live token counter, seed lock, and shortcut badge", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace defaultEngine="wasm" onOpenInEditor={() => {}} />
    );

    expect(html).toContain("GENERATION SETTINGS");
    expect(html).toContain('aria-label="Variations count"');
    expect(html).toContain(">1</button>");
    expect(html).toContain(">2</button>");
    expect(html).toContain(">4</button>");
    expect(html).not.toContain('data-testid="generate-history-strip"');
    expect(html).not.toContain('aria-label="Canvas view mode"');

    expect(html).toContain("10 / 128 tokens");
    expect(html).toContain("Pine Greenhouse");
    expect(html).toContain("Sunset Lighthouse");
    expect(html).toContain("Lavender Teacup");
    expect(html).toContain("Aurora Corgi");
    expect(html).not.toContain("Example 1");

    expect(html).toContain("STYLES");
    expect(html).toContain("Photorealistic");
    expect(html).toContain("Watercolor");
    expect(html).toContain("Minimalist");
    expect(html).toContain("Cinematic");

    // Default prompt includes "photorealistic", so Photorealistic chip starts active
    expect(html).toMatch(/class="gen-style-chip active"[^>]*aria-pressed="true"[^>]*>Photorealistic</);

    // Seed lock button defaults to unlocked ("Auto") with helper note
    expect(html).toContain("Auto");
    expect(html).toContain("Random");
    expect(html).toContain("Auto-randomizes each run. Lock to reuse seed.");

    // Primary button includes keyboard submit shortcut badge
    expect(html).toContain("Generate 512×512");
    expect(html).toContain("Ctrl+Enter");
  });

  it("renders 2x2 variation grid, view toggle, and docked session history strip for a 4-variation batch", () => {
    const history = makeBatchHistory(4, "batch-4", 42);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onOpenInEditor={() => {}}
        initialHistory={history}
        initialVariations={4}
      />
    );

    expect(html).toContain('aria-label="Canvas view mode"');
    expect(html).toContain(">2x2 Grid</button>");
    expect(html).toContain(">Focus</button>");
    expect(html).toContain('data-testid="generate-variation-grid"');
    expect(html).toContain("Seed 42");
    expect(html).toContain("Seed 43");
    expect(html).toContain("Seed 44");
    expect(html).toContain("Seed 45");
    expect(html).toContain("SESSION HISTORY (4)");
    expect(html).toContain("Reuse Prompt &amp; Seed");
    expect(html).toContain("Download PNG");
    expect(html).toContain("Open in Editor");
    expect(html).toContain('aria-label="Remove Seed 42 from history"');
  });

  it("renders Focus view without 2x2 Grid toggle for a single-variation output while showing history strip", () => {
    const history = makeBatchHistory(1, "batch-1", 77);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onOpenInEditor={() => {}}
        initialHistory={history}
        initialVariations={1}
      />
    );

    expect(html).not.toContain('aria-label="Canvas view mode"');
    expect(html).not.toContain('data-testid="generate-variation-grid"');
    expect(html).toContain("SESSION HISTORY (1)");
    expect(html).toContain("Active: Seed 77");
  });

  it("encodes prompt embeddings once outside the variation loop in nitroWorker.ts", () => {
    const workerSrc = readFileSync(
      resolve(__dirname, "../worker/nitroWorker.ts"),
      "utf8"
    );
    const encodeIdx = workerSrc.indexOf("encodePromptFromLut(");
    const loopIdx = workerSrc.indexOf("for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++)");
    const embedIdx = workerSrc.indexOf("const embedTensor = new ort.Tensor(");

    expect(encodeIdx).toBeGreaterThan(-1);
    expect(embedIdx).toBeGreaterThan(encodeIdx);
    expect(loopIdx).toBeGreaterThan(embedIdx);
  });

  it("preserves NITRO_EXAMPLE_PROMPTS as a string array matching NITRO_PROMPT_PRESETS", () => {
    expect(NITRO_EXAMPLE_PROMPTS).toHaveLength(NITRO_PROMPT_PRESETS.length);
    expect(NITRO_EXAMPLE_PROMPTS).toEqual(NITRO_PROMPT_PRESETS.map(p => p.prompt));
  });

  it("auto-randomizes seed when unlocked and reuses seed when locked", () => {
    const unlocked1 = resolveRunSeed(42, false, () => 0.25);
    const unlocked2 = resolveRunSeed(unlocked1, false, () => 0.75);
    expect(unlocked1).toBe(250_000);
    expect(unlocked2).toBe(750_000);
    expect(unlocked1).not.toBe(unlocked2);

    const locked = resolveRunSeed(482917, true, () => 0.99);
    expect(locked).toBe(482917);

    const generated = generateRandomSeed(() => 0.123456);
    expect(generated).toBe(123456);
  });

  it("triggers prompt submit on Ctrl+Enter or Cmd+Enter only when idle", () => {
    expect(
      shouldTriggerPromptSubmit({ key: "Enter", ctrlKey: true, metaKey: false }, false)
    ).toBe(true);
    expect(
      shouldTriggerPromptSubmit({ key: "Enter", ctrlKey: false, metaKey: true }, false)
    ).toBe(true);
    expect(
      shouldTriggerPromptSubmit({ key: "Enter", ctrlKey: false, metaKey: false }, false)
    ).toBe(false);
    expect(
      shouldTriggerPromptSubmit({ key: "a", ctrlKey: true, metaKey: false }, false)
    ).toBe(false);
    expect(
      shouldTriggerPromptSubmit({ key: "Enter", ctrlKey: true, metaKey: false }, true)
    ).toBe(false);
  });

  it("toggles style chips cleanly on and off", () => {
    expect(NITRO_STYLE_PRESETS.map(s => s.label)).toEqual([
      "Photorealistic",
      "Watercolor",
      "Minimalist",
      "Cinematic"
    ]);

    const base = "a futuristic greenhouse inside a misty pine forest";
    expect(hasStyleInPrompt(base, "photorealistic")).toBe(false);

    const added = toggleStyleInPrompt(base, "photorealistic");
    expect(added).toBe("a futuristic greenhouse inside a misty pine forest, photorealistic");
    expect(hasStyleInPrompt(added, "photorealistic")).toBe(true);

    const addedSecond = toggleStyleInPrompt(added, "cinematic");
    expect(addedSecond).toBe(
      "a futuristic greenhouse inside a misty pine forest, photorealistic, cinematic"
    );

    const removedFirst = toggleStyleInPrompt(addedSecond, "photorealistic");
    expect(removedFirst).toBe("a futuristic greenhouse inside a misty pine forest, cinematic");
    expect(hasStyleInPrompt(removedFirst, "photorealistic")).toBe(false);
    expect(hasStyleInPrompt(removedFirst, "cinematic")).toBe(true);

    const removedSecond = toggleStyleInPrompt(removedFirst, "cinematic");
    expect(removedSecond).toBe(base);
  });
});

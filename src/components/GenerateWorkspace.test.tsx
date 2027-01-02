import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { GenerateHistoryItem } from "../utils/generateHistory";
import {
  GENERATE_STYLE_PRESETS,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/dreamlite2Config";
import {
  embedPngParametersBlob,
  readPngTextChunks
} from "../utils/pngMetadata";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";
import {
  GENERATE_HANDOFF_ACTIONS,
  GenerateHandoffDock,
  GenerateWorkspace,
  clampProgressValue,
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
      <GenerateWorkspace defaultEngine="wasm" onHandoffToWorkspace={() => {}} />
    );

    expect(html).toContain("GENERATION SETTINGS");
    expect(html).toContain('aria-label="Variations count"');
    expect(html).toContain(">1</button>");
    expect(html).toContain(">2</button>");
    expect(html).toContain(">4</button>");
    expect(html).toContain("Output Upscale");
    expect(html).toContain('aria-label="Output upscale"');
    expect(html).toContain(">Off (512px)</button>");
    expect(html).toContain(">2× (1024px)</button>");
    expect(html).toContain(">4× (2048px)</button>");
    expect(html).not.toContain('data-testid="generate-history-strip"');
    expect(html).not.toContain('aria-label="Canvas view mode"');

    expect(html).toContain("10 / 256 tokens");
    expect(html).toContain('aria-label="Generation model"');
    expect(html).toContain("MiniT2I-B-16-MF (Default · ~314 MB · MIT)");
    expect(html).toContain("DreamLite2-mobile (HQ Backup · ~727 MB · NC)");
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
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialVariations={4}
      />
    );

    expect(html).toContain('aria-label="Canvas view mode"');
    expect(html).toContain(">2×2 Grid</button>");
    expect(html).toContain(">Focus</button>");
    expect(html).toContain('data-testid="generate-variation-grid"');
    expect(html).toContain("Seed 42");
    expect(html).toContain("Seed 43");
    expect(html).toContain("Seed 44");
    expect(html).toContain("Seed 45");
    expect(html).toContain("SESSION HISTORY (4)");
    expect(html).toContain("Reuse Prompt &amp; Seed");
    expect(html).toContain('role="toolbar"');
    expect(html).toContain(">Upscale 2×</button>");
    expect(html).toContain(">Upscale 4×</button>");
    expect(html).toContain(">Open in Enhance</button>");
    expect(html).toContain(">Edit</button>");
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
    expect(html).toContain(">512px</span>");
    expect(html).toContain('aria-label="Remove Seed 42 from history"');
  });

  it("renders Focus view without 2x2 Grid toggle for a single-variation output while showing history strip", () => {
    const history = makeBatchHistory(1, "batch-1", 77);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialVariations={1}
      />
    );

    expect(html).not.toContain('aria-label="Canvas view mode"');
    expect(html).not.toContain('data-testid="generate-variation-grid"');
    expect(html).toContain("SESSION HISTORY (1)");
    expect(html).toContain("Active: Seed 77");
  });

  it("encodes prompt embeddings once outside the variation loop in generateWorker.ts", () => {
    const workerSrc = readFileSync(
      resolve(__dirname, "../worker/generateWorker.ts"),
      "utf8"
    );
    const dl2Src = workerSrc.slice(
      workerSrc.indexOf("async function handleDreamLite2Generate("),
      workerSrc.indexOf("export interface GenerateWorkerRuntime")
    );
    const encodeIdx = dl2Src.indexOf("dl2Tokenizer!.encodePadded(");
    const loopIdx = dl2Src.indexOf("for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++)");
    const embedIdx = dl2Src.indexOf("const encHiddenTensor = new ort.Tensor(");

    expect(encodeIdx).toBeGreaterThan(-1);
    expect(embedIdx).toBeGreaterThan(encodeIdx);
    expect(loopIdx).toBeGreaterThan(embedIdx);
    expect(workerSrc).toContain('graphOptimizationLevel: "basic"');

    const miniSrc = workerSrc.slice(
      workerSrc.indexOf("async function handleMiniT2iGenerate("),
      workerSrc.indexOf("async function ensureDl2Sessions(")
    );
    const miniEncodeIdx = miniSrc.indexOf("minit2iTokenizer!.encodePadded(");
    const miniLoopIdx = miniSrc.indexOf("for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++)");
    expect(miniEncodeIdx).toBeGreaterThan(-1);
    expect(miniLoopIdx).toBeGreaterThan(miniEncodeIdx);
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
    expect(GENERATE_STYLE_PRESETS.map(s => s.label)).toEqual([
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

describe("GENERATE_HANDOFF_ACTIONS", () => {
  it("exposes all five workspace handoff targets mapped to WORKSPACE_TAB_LABELS", () => {
    expect(GENERATE_HANDOFF_ACTIONS.map(action => action.label)).toEqual([
      "Outpaint",
      "Cutout",
      "Edit",
      "Open in Enhance",
      "Restore"
    ]);
    expect(GENERATE_HANDOFF_ACTIONS.map(action => action.tab)).toEqual([
      "expand",
      "cutout",
      "edit",
      "enhance",
      "restore"
    ]);
    for (const action of GENERATE_HANDOFF_ACTIONS) {
      expect(action.workspaceLabel).toBe(WORKSPACE_TAB_LABELS[action.tab]);
    }
  });
});

describe("GenerateHandoffDock", () => {
  it("renders in-place Upscale 2x/4x buttons, five handoff buttons including Open in Enhance, plus Copy and Download PNG in an accessible toolbar", () => {
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onUpscale={() => {}}
        currentUpscaleFactor={1}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={null}
      />
    );

    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="Post-generation actions"');
    expect(html).toContain(">Upscale 2×</button>");
    expect(html).toContain(">Upscale 4×</button>");
    expect(html).toContain(">Outpaint</button>");
    expect(html).toContain(">Cutout</button>");
    expect(html).toContain(">Edit</button>");
    expect(html).toContain(">Open in Enhance</button>");
    expect(html).toContain(">Restore</button>");
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
    expect(html).toContain("generate-handoff-btn--accent");
    expect(html).toContain("generate-handoff-divider");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });

  it("disables Upscale 2x with checkmark when already at 2x and disables both when at 4x or busy", () => {
    const at2x = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onUpscale={() => {}}
        currentUpscaleFactor={2}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={null}
      />
    );
    expect(at2x).toMatch(/disabled=""[^>]*>✓ Upscale 2×<\/button>/);
    expect(at2x).toContain(">Upscale 4×</button>");
    expect(at2x).not.toMatch(/disabled=""[^>]*>Upscale 4×<\/button>/);

    const at4x = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onUpscale={() => {}}
        currentUpscaleFactor={4}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={null}
      />
    );
    expect(at4x).toMatch(/disabled=""[^>]*>Upscale 2×<\/button>/);
    expect(at4x).toMatch(/disabled=""[^>]*>✓ Upscale 4×<\/button>/);

    const busy = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onUpscale={() => {}}
        currentUpscaleFactor={1}
        upscalingFactor={2}
        busy={true}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={null}
      />
    );
    expect(busy).toMatch(/disabled=""[^>]*>Upscaling 2×…<\/button>/);
    expect(busy).toMatch(/disabled=""[^>]*>Upscale 4×<\/button>/);
  });

  it("renders inline confirmation when copyState is copied", () => {
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="copied"
        copyError={null}
      />
    );

    expect(html).toContain(">Copied</button>");
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain("Copied PNG to clipboard.");
  });

  it("renders inline fallback alert when clipboard copy fails while keeping Download PNG enabled", () => {
    const fallbackError =
      "Clipboard image copy is unavailable in this browser. Use Export to save a file.";
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={fallbackError}
      />
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain(fallbackError);
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
  });
});

describe("GenerateWorkspace initial layout", () => {
  it("keeps inspector actions focused on Generate 512×512 without duplicate Open in Editor or Download PNG buttons", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(html).toContain("Generate 512×512");
    expect(html).not.toContain("Open in Editor");
    expect(html).not.toContain("Download PNG");
    expect(html).not.toContain('role="toolbar"');
  });

  it("updates primary button label and canvas header resolution when Output Upscale is 2x or 4x", () => {
    const html2x = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialOutputUpscale={2}
      />
    );
    expect(html2x).toContain("GENERATE · MINIT2I 1024PX");
    expect(html2x).toContain("1024 × 1024 · 2× SPAN · On-device");
    expect(html2x).toContain("Generate 1024×1024");

    const html4x = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialOutputUpscale={4}
      />
    );
    expect(html4x).toContain("GENERATE · MINIT2I 2048PX");
    expect(html4x).toContain("2048 × 2048 · 4× SPAN · On-device");
    expect(html4x).toContain("Generate 2048×2048");
  });

  it("renders upscaled resolution badges in focus view and history strip and embeds accurate upscaled dimensions in PNG metadata", async () => {
    const upscaledHistory: GenerateHistoryItem[] = [
      {
        ...makeBatchHistory(1, "batch-up", 482910)[0],
        width: 1024,
        height: 1024,
        upscaleFactor: 2
      }
    ];
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={upscaledHistory}
      />
    );
    expect(html).toContain("GENERATE · MINIT2I 1024PX");
    expect(html).toContain("1024 × 1024 · 2× SPAN · On-device");
    expect(html).toContain("Seed 482910 · 1024×1024");
    expect(html).toContain("generate-tile-res-badge--upscaled");
    expect(html).toContain("generate-history-res-badge--upscaled");
    expect(html).toContain(">1024px</span>");
    expect(html).toContain("✓ Upscale 2×");
    expect(html).toContain("2× SPAN (1024×1024)");

    // Minimal valid 1x1 PNG (signature + IHDR + IEND) to test embedPngParametersBlob
    const minimalPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
      0xae, 0x42, 0x60, 0x82
    ]);
    const embedded = await embedPngParametersBlob(
      new Blob([minimalPng], { type: "image/png" }),
      {
        prompt: upscaledHistory[0].prompt,
        steps: 4,
        seed: upscaledHistory[0].seed,
        width: upscaledHistory[0].width,
        height: upscaledHistory[0].height,
        model: "cfahlgren1/MiniT2I-B-16-MF-compact-webgpu-int8"
      }
    );
    const chunks = readPngTextChunks(new Uint8Array(await embedded.arrayBuffer()));
    expect(chunks.parameters).toContain("Size: 1024x1024");
    expect(chunks.parameters).toContain("Seed: 482910");
  });
});

describe("GenerateWorkspace accessibility semantics", () => {
  it("omits nested role=main and aria-label on studio-body", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace defaultEngine="wasm" onHandoffToWorkspace={() => {}} />
    );

    expect(html).toContain('<div class="studio-body">');
    expect(html).not.toContain('role="main"');
    expect(html).not.toContain('aria-label="Text-to-Image Generator"');
  });

  it("exposes role=status and aria-live=polite on post-generation OOV warnings", () => {
    const history = makeBatchHistory(1, "batch-oov", 99);
    history[0].unmatchedWords = ["cyberpunk", "vaporwave"];

    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialVariations={1}
      />
    );

    expect(html).toContain(
      '<span class="generate-oov-warning" role="status" aria-live="polite">Skipped OOV: cyberpunk, vaporwave</span>'
    );
  });

  it("exposes progressbar ARIA attributes and polite status live region in focus view", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialVariations={1}
        initialRunning={true}
        initialStatusMessage="Sampling step 2 of 4..."
        initialProgressPct={47.6}
      />
    );

    expect(html).toContain(
      '<div class="generate-progress-text" role="status" aria-live="polite">Sampling step 2 of 4...</div>'
    );
    expect(html).toContain(
      '<div class="generate-progress-bar" role="progressbar" aria-label="Image generation progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="48">'
    );
    expect(html).toContain('style="width:48%"');
  });

  it("applies role=status and progressbar only to the active pending slot in variation grid", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialVariations={4}
        initialRunning={true}
        initialActiveVariationIndex={1}
        initialStatusMessage="Variation 2 of 4 · Step 3/4"
        initialProgressPct={125}
      />
    );

    // Active slot (index 1 => Variation 2 of 4) gets live status and clamped progressbar
    expect(html).toContain(
      '<div class="generate-tile-pending-title" role="status" aria-live="polite">Variation 2 of 4 · Step 3/4</div>'
    );
    expect(html).toContain(
      '<div class="generate-progress-bar" role="progressbar" aria-label="Generation progress for variation 2 of 4" aria-valuemin="0" aria-valuemax="100" aria-valuenow="100">'
    );
    // Queued slots do not expose role="status"
    expect(html).toContain('<div class="generate-tile-pending-title">Queued · Variation 1</div>');
    expect(html).toContain('<div class="generate-tile-pending-title">Queued · Variation 3</div>');
    expect(html).toContain('<div class="generate-tile-pending-title">Queued · Variation 4</div>');
    expect(html.match(/role="status"/g)).toHaveLength(1);
    expect(html.match(/role="progressbar"/g)).toHaveLength(1);
  });

  it("clamps progress values to integers between 0 and 100", () => {
    expect(clampProgressValue(-15)).toBe(0);
    expect(clampProgressValue(0)).toBe(0);
    expect(clampProgressValue(33.4)).toBe(33);
    expect(clampProgressValue(33.6)).toBe(34);
    expect(clampProgressValue(140)).toBe(100);
    expect(clampProgressValue(Number.NaN)).toBe(0);
    expect(clampProgressValue(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("keeps a persistent role=alert container when idle and wraps error cards when an error occurs", () => {
    const idleHtml = renderToStaticMarkup(
      <GenerateWorkspace defaultEngine="wasm" onHandoffToWorkspace={() => {}} />
    );

    expect(idleHtml).toContain('<div role="alert" class="sr-only"></div>');
    expect(idleHtml).not.toContain("generate-error-card");

    const errorHtml = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
        initialErrorMsg="Enter a prompt first."
      />
    );

    expect(errorHtml).toContain(
      '<div role="alert" style="flex-shrink:0"><div class="insp-section generate-error-card"><div class="generate-error-text">Enter a prompt first.</div></div></div>'
    );
  });
});

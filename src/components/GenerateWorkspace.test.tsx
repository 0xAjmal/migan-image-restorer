import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerateHistoryItem } from "../utils/generateHistory";
import {
  MINIT2I_ASSETS,
  MINIT2I_HF_REPO,
  MINIT2I_STEPS
} from "../utils/minit2iConfig";
import {
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  type ModelCacheEntryStatus
} from "../utils/modelCache";
import {
  DL2_ASSETS,
  DL2_HF_REPO,
  DL2_SCHEDULER,
  GENERATE_STYLE_PRESETS,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/dreamlite2Config";
import {
  applyReuseHistoryItem,
  buildGenerationPngMetadata,
  createInitialSeedState,
  embedGeneratedPngMetadata,
  getFocusProgressMode,
  getFocusReturnTooltip,
  getGridModeLabel,
  resolveSeedStateForRun,
  resolveViewModeOnHistorySelect,
  rollRandomSeed,
  selectCanvasHeaderInfo,
  toggleSeedMode,
  updateSeedInput
} from "../utils/generateState";
import {
  crc32,
  embedPngTextChunks,
  formatAutomatic1111Parameters,
  readPngTextChunks
} from "../utils/pngMetadata";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";
import {
  GENERATE_HANDOFF_ACTIONS,
  GenerateHandoffDock,
  GenerateWorkspace,
  buildGenerateInferenceError,
  clampProgressValue,
  clearGenerateModelCache,
  createGenerateRecoveryHandlers,
  generateRandomSeed,
  importPngParametersFromBytes,
  resolveReuseHistoryItem,
  resolveRunSeed,
  shouldTriggerPromptSubmit
} from "./GenerateWorkspace";

function buildMinimalPng(): Uint8Array {
  const buildChunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length, false);
    for (let i = 0; i < 4; i++) {
      out[4 + i] = type.charCodeAt(i);
    }
    out.set(data, 8);
    view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length), false);
    return out;
  };
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdrData = new Uint8Array(13);
  const ihdrView = new DataView(ihdrData.buffer);
  ihdrView.setUint32(0, 1, false);
  ihdrView.setUint32(4, 1, false);
  ihdrData[8] = 8;
  ihdrData[9] = 6;
  const ihdr = buildChunk("IHDR", ihdrData);
  const idat = buildChunk("IDAT", new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]));
  const iend = buildChunk("IEND", new Uint8Array(0));
  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let off = 0;
  for (const part of [sig, ihdr, idat, iend]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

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
      <GenerateWorkspace engine="wasm" onHandoffToWorkspace={() => {}} />
    );

    expect(html).toContain("GENERATION SETTINGS");
    expect(html).toContain('aria-label="Variations count"');
    expect(html).toContain(">1</button>");
    expect(html).toContain(">2</button>");
    expect(html).toContain(">4</button>");
    expect(html).not.toContain('data-testid="generate-history-strip"');
    expect(html).not.toContain('aria-label="Canvas view mode"');

    expect(html).toContain("10 / 256 tokens");
    expect(html).toContain('aria-label="Generation model"');
    expect(html).toContain("Fast Local Model (Default · ~314 MB)");
    expect(html).toContain("Alternate Local Model (Backup · ~727 MB)");
    expect(html).not.toContain("Execution Engine");
    expect(html).toContain("Processing locally · CPU");
    expect(html).toContain("First run downloads ~314 MB and caches locally.");
    expect(html).toContain("Technical details");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("MeanFlow graph");
    expect(html).toContain("generate-studio-body--idle");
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
        engine="wasm"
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
    expect(html).toContain(">Upscale</button>");
    expect(html).toContain(">Edit</button>");
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
    expect(html).toContain('aria-label="Remove Seed 42 from history"');
  });

  it("renders Focus view without 2x2 Grid toggle for a single-variation output while showing history strip", () => {
    const history = makeBatchHistory(1, "batch-1", 77);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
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
      "Upscale",
      "Outpaint",
      "Cutout",
      "Edit",
      "Restore"
    ]);
    expect(GENERATE_HANDOFF_ACTIONS.map(action => action.tab)).toEqual([
      "enhance",
      "expand",
      "cutout",
      "edit",
      "restore"
    ]);
    for (const action of GENERATE_HANDOFF_ACTIONS) {
      expect(action.workspaceLabel).toBe(WORKSPACE_TAB_LABELS[action.tab]);
    }
    expect(GENERATE_HANDOFF_ACTIONS[0].accent).toBe(true);
  });
});

describe("GenerateHandoffDock", () => {
  it("renders all five handoff buttons plus Copy and Download PNG in an accessible toolbar", () => {
    const html = renderToStaticMarkup(
      <GenerateHandoffDock
        onHandoff={() => {}}
        onCopy={() => {}}
        onDownload={() => {}}
        copyState="idle"
        copyError={null}
      />
    );

    expect(html).toContain('role="toolbar"');
    expect(html).toContain('aria-label="Post-generation actions"');
    expect(html).toContain(">Upscale</button>");
    expect(html).toContain(">Outpaint</button>");
    expect(html).toContain(">Cutout</button>");
    expect(html).toContain(">Edit</button>");
    expect(html).toContain(">Restore</button>");
    expect(html).toContain(">Copy</button>");
    expect(html).toContain(">Download PNG</button>");
    expect(html).toContain("generate-handoff-btn--accent");
    expect(html).toContain("generate-handoff-divider");
    expect(html).not.toContain('role="status"');
    expect(html).not.toContain('role="alert"');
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
        engine="wasm"
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(html).toContain("Generate 512×512");
    expect(html).not.toContain("Open in Editor");
    expect(html).not.toContain("Download PNG");
    expect(html).not.toContain('role="toolbar"');
    expect(html).toContain("Import PNG");
    expect(html).toContain('data-testid="generate-png-input"');
    expect(html).toContain('accept=".png,image/png"');
    expect(html).toContain("Drop a generated PNG anywhere on the canvas to restore prompt, seed, steps, and model");
    expect(html).toContain(">Choose PNG</button>");
    expect(html).not.toContain('data-testid="generate-import-banner"');
    expect(html).not.toContain('data-testid="generate-drop-overlay"');
    expect(html).not.toContain(">Unload Model</button>");
    // Never renders hardcoded "Cached locally" before Cache Storage confirms all files
    expect(html).not.toContain("Cached locally");
  });

  it("renders Clear History button and SAVED LOCALLY indicator in Session History header", () => {
    const history = makeBatchHistory(4, "batch-4", 418201);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialVariations={4}
      />
    );

    expect(html).toContain("SESSION HISTORY (4) · SAVED LOCALLY");
    expect(html).toContain(">Reuse Prompt &amp; Seed</button>");
    expect(html).toContain(">Clear History</button>");
    expect(html).not.toContain(">Unload Model</button>");
    expect(html).not.toContain("Model warm in memory");
  });

  it("renders Unload Model button and Model warm in memory indicator when a model session is loaded", () => {
    const history = makeBatchHistory(4, "batch-4", 418201);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialVariations={4}
        initialModelLoaded={true}
      />
    );

    expect(html).toContain(">Unload Model</button>");
    expect(html).toContain("Model warm in memory");
    expect(html).not.toContain("GPU/WASM");
  });

  it("lazy-mounts GenerateWorkspace in App.tsx and keeps it mounted with display: none and inert across tab switches", () => {
    const appSrc = readFileSync(resolve(__dirname, "../App.tsx"), "utf8");
    expect(appSrc).toContain("const [generateVisited, setGenerateVisited] = useState<boolean>");
    expect(appSrc).toContain('{(generateVisited || workspace === "generate") && (');
    expect(appSrc).toContain('style={{ display: workspace === "generate" ? "contents" : "none" }}');
    expect(appSrc).toContain('inert={workspace !== "generate" || showProjectsDrawer}');
  });

  it("renders live uncached, partial, and cached MODEL BUNDLE states with per-file indicators and Download bundle action", () => {
    const miniCatalog = MODEL_CATALOG.minit2i;
    const uncachedStatus: ModelCacheEntryStatus = {
      ...miniCatalog,
      status: "uncached",
      cached: false,
      sizeBytes: null,
      assetCount: 3,
      cachedAssetCount: 0,
      assets: miniCatalog.assets.map(a => ({
        localFile: a.localFile,
        url: a.url,
        label: a.label,
        maxBytes: a.maxBytes,
        cached: false,
        sizeBytes: null
      }))
    };

    const uncachedHtml = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        onDownloadModel={async () => {}}
        initialBundleStatus={uncachedStatus}
        initialShowTechnicalDetails={true}
      />
    );
    expect(uncachedHtml).toContain("3 files");
    expect(uncachedHtml).toContain("minit2i.onnx");
    expect(uncachedHtml).toContain("minit2i.onnx.data");
    expect(uncachedHtml).toContain("minit2i_vocab.json");
    expect(uncachedHtml).toContain("Not cached locally · 0 B / 299.4 MB");
    expect(uncachedHtml).toContain(">Download bundle</button>");
    expect(uncachedHtml).not.toContain("Cached locally");

    const partialStatus: ModelCacheEntryStatus = {
      ...uncachedStatus,
      status: "partial",
      cached: false,
      sizeBytes: miniCatalog.assets[0].maxBytes,
      cachedAssetCount: 1,
      assets: miniCatalog.assets.map((a, idx) => ({
        localFile: a.localFile,
        url: a.url,
        label: a.label,
        maxBytes: a.maxBytes,
        cached: idx === 0,
        sizeBytes: idx === 0 ? a.maxBytes : null
      }))
    };

    const partialHtml = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        onDownloadModel={async () => {}}
        initialBundleStatus={partialStatus}
        initialShowTechnicalDetails={true}
      />
    );
    expect(partialHtml).toContain("Partially cached · 2.2 MB / 299.4 MB");
    expect(partialHtml).toContain(">Resume bundle</button>");
    expect(partialHtml).not.toContain("Cached locally");

    const cachedStatus: ModelCacheEntryStatus = {
      ...uncachedStatus,
      status: "cached",
      cached: true,
      sizeBytes: miniCatalog.maxBytes,
      cachedAssetCount: 3,
      assets: miniCatalog.assets.map(a => ({
        localFile: a.localFile,
        url: a.url,
        label: a.label,
        maxBytes: a.maxBytes,
        cached: true,
        sizeBytes: a.maxBytes
      }))
    };

    const cachedHtml = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        onDownloadModel={async () => {}}
        initialBundleStatus={cachedStatus}
        initialShowTechnicalDetails={true}
      />
    );
    expect(cachedHtml).toContain("Cached locally · 299.4 MB");
    expect(cachedHtml).not.toContain(">Download bundle</button>");
    expect(cachedHtml).not.toContain(">Resume bundle</button>");
  });

  it("reflects live GPU/CPU studio engine in footer and omits ML jargon from default view", () => {
    const gpuHtml = renderToStaticMarkup(
      <GenerateWorkspace engine="webgpu" onHandoffToWorkspace={() => {}} />
    );

    expect(gpuHtml).toContain("GENERATE · 512×512");
    expect(gpuHtml).toContain("Fast Local Model · On-device");
    expect(gpuHtml).toContain("On-device Image Generator");
    expect(gpuHtml).toContain("Processing locally · GPU");
    expect(gpuHtml).not.toContain("Execution Engine");

    const forbiddenDefaultTerms = [
      "MeanFlow",
      "FLAN-T5-Large",
      "DiT (Q4)",
      "BoPTW",
      "CFG-distilled",
      "CFG-free",
      "DreamLite2",
      "Qwen3.5",
      "TAEF2",
      "GPTQ",
      "LUT tokens",
      "Skipped OOV",
      "flat/NaN",
      "cfahlgren1/",
      "ajmalpy575/"
    ];
    for (const term of forbiddenDefaultTerms) {
      expect(gpuHtml).not.toContain(term);
    }
  });

  it("uses plain-language unrecognized words warning instead of Skipped OOV", () => {
    const history = makeBatchHistory(1, "batch-oov", 99);
    history[0].unmatchedWords = ["zyxwvut", "qwerty"];
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="webgpu"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
      />
    );

    expect(html).toContain("Some words are not recognized by this model: zyxwvut, qwerty");
    expect(html).not.toContain("Skipped OOV");
    expect(html).not.toContain("LUT tokens");
  });

  it("reveals model bundle, architecture metadata, repo slug, and run timings when Technical details is expanded", () => {
    const history = makeBatchHistory(1, "batch-tech", 77);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="webgpu"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialShowTechnicalDetails={true}
      />
    );

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("MODEL BUNDLE");
    expect(html).toContain("MeanFlow");
    expect(html).toContain("FLAN-T5-Large");
    expect(html).toContain("cfahlgren1/MiniT2I-B-16-MF-compact-webgpu-int8");
    expect(html).toContain("Engine key");
    expect(html).toContain("<code>webgpu</code>");
    expect(html).toContain("RUN TIMINGS");
    expect(html).toContain("Seed 77 · Total: 1.52s (WASM) · FLAN-T5-Large · 11 tokens");
  });
});

describe("GenerateWorkspace PNG parameter import and history reuse", () => {
  it("restores prompt, locked seed, steps, and model from a Kroma Studio MiniT2I PNG", () => {
    const png = embedPngTextChunks(buildMinimalPng(), {
      parameters: formatAutomatic1111Parameters({
        prompt: "a coastal lighthouse on rocky cliffs at golden sunset, dramatic sky",
        steps: 4,
        seed: 482910,
        width: 512,
        height: 512,
        model: MINIT2I_HF_REPO
      })
    });

    const result = importPngParametersFromBytes(png, "minit2i-482910.png", "dreamlite2");
    expect(result.kind).toBe("imported");
    if (result.kind !== "imported") return;

    expect(result.prompt).toBe("a coastal lighthouse on rocky cliffs at golden sunset, dramatic sky");
    expect(result.seed).toBe(482910);
    expect(result.seedLocked).toBe(true);
    expect(result.steps).toBe(4);
    expect(result.model).toBe("minit2i");
    expect(result.skippedFields).toEqual([]);
    expect(result.banner).toEqual({
      tone: "success",
      fileName: "minit2i-482910.png",
      summary: "Prompt, Seed 482910 (locked), 4 steps, MiniT2I-B-16-MF",
      skipped: undefined
    });
  });

  it("restores prompt, locked seed, supported steps, and DreamLite2 model from a Kroma Studio DreamLite2 PNG", () => {
    const png = embedPngTextChunks(buildMinimalPng(), {
      parameters: formatAutomatic1111Parameters({
        prompt: "a ceramic teacup beside fresh lavender",
        steps: 4,
        seed: 12345,
        width: 512,
        height: 512,
        model: DL2_HF_REPO
      })
    });

    const result = importPngParametersFromBytes(png, "dreamlite2-12345.png", "minit2i");
    expect(result.kind).toBe("imported");
    if (result.kind !== "imported") return;

    expect(result.prompt).toBe("a ceramic teacup beside fresh lavender");
    expect(result.seed).toBe(12345);
    expect(result.seedLocked).toBe(true);
    expect(result.steps).toBe(4);
    expect(result.model).toBe("dreamlite2");
    expect(result.skippedFields).toEqual([]);
    expect(result.banner).toEqual({
      tone: "success",
      fileName: "dreamlite2-12345.png",
      summary: "Prompt, Seed 12345 (locked), 4 steps, DreamLite2-mobile v2",
      skipped: undefined
    });
  });

  it("imports prompt and locked seed from an external Automatic1111 PNG while keeping current model and reporting skipped fields", () => {
    const png = embedPngTextChunks(buildMinimalPng(), {
      parameters: [
        "mountain lake at dawn, photorealistic",
        "Negative prompt: blurry, watermark",
        "Steps: 20, Sampler: Euler a, CFG scale: 7, Seed: 998877, Size: 512x512, Model: dreamshaper_8"
      ].join("\n")
    });

    const result = importPngParametersFromBytes(png, "a1111-export.png", "minit2i");
    expect(result.kind).toBe("imported");
    if (result.kind !== "imported") return;

    expect(result.prompt).toBe("mountain lake at dawn, photorealistic");
    expect(result.seed).toBe(998877);
    expect(result.seedLocked).toBe(true);
    expect(result.model).toBeUndefined();
    expect(result.steps).toBeUndefined();
    expect(result.skippedFields).toEqual(["steps (20)", "model (dreamshaper_8)", "negative prompt"]);
    expect(result.banner.tone).toBe("success");
    expect(result.banner.skipped).toContain("model (dreamshaper_8)");
    expect(result.banner.skipped).toContain("steps (20)");
  });

  it("imports supported 4 steps from an external Automatic1111 PNG when DreamLite2 is active", () => {
    const png = embedPngTextChunks(buildMinimalPng(), {
      parameters: "neon alley in rain\nSteps: 4, Seed: 777, Model: sd_xl_base_1.0"
    });

    const result = importPngParametersFromBytes(png, "sdxl.png", "dreamlite2");
    expect(result.kind).toBe("imported");
    if (result.kind !== "imported") return;

    expect(result.steps).toBe(4);
    expect(result.model).toBeUndefined();
    expect(result.skippedFields).toEqual(["model (sd_xl_base_1.0)"]);
  });

  it("returns an error without modifying settings for non-PNG files", () => {
    const notPng = new TextEncoder().encode("not a png file");
    const result = importPngParametersFromBytes(notPng, "photo.jpg", "minit2i");
    expect(result.kind).toBe("error");
    expect(result.banner.tone).toBe("error");
    expect(result.banner.fileName).toBe("photo.jpg");
    expect(result.banner.message).toContain("not a valid PNG");
  });

  it("returns an informative notice without modifying settings for PNGs without parameters metadata", () => {
    const plainPng = buildMinimalPng();
    const result = importPngParametersFromBytes(plainPng, "plain.png", "minit2i");
    expect(result.kind).toBe("notice");
    expect(result.banner.tone).toBe("notice");
    expect(result.banner.fileName).toBe("plain.png");
    expect(result.banner.message).toContain("no generation parameters metadata");
  });

  it("restores modelUsed alongside prompt, locked seed, and steps in resolveReuseHistoryItem", () => {
    const [item] = makeBatchHistory(1, "batch-reuse", 555);
    item.modelUsed = "dreamlite2";
    item.steps = 4;

    expect(resolveReuseHistoryItem(item)).toEqual({
      prompt: item.prompt,
      seed: 555,
      seedLocked: true,
      model: "dreamlite2",
      steps: 4
    });

    item.modelUsed = "minit2i";
    item.steps = 4;
    expect(resolveReuseHistoryItem(item)).toEqual({
      prompt: item.prompt,
      seed: 555,
      seedLocked: true,
      model: "minit2i",
      steps: 4
    });
  });
});

describe("generateState pure transitions and selectors", () => {
  it("locks seed on Random and uses that exact seed on the next run", () => {
    const initial = createInitialSeedState(42);
    expect(initial).toEqual({ seedInput: "42", mode: "auto" });

    const rolled = rollRandomSeed(() => 0.314159);
    expect(rolled).toEqual({ seedInput: "314159", mode: "locked" });

    const runResult = resolveSeedStateForRun(rolled, () => 0.999999);
    expect(runResult.runSeed).toBe(314159);
    expect(runResult.nextState).toEqual({ seedInput: "314159", mode: "locked" });
  });

  it("clears seed input to Auto mode without locking 0, and locks valid non-negative integers", () => {
    const cleared = updateSeedInput("");
    expect(cleared).toEqual({ seedInput: "", mode: "auto" });

    const whitespaceCleared = updateSeedInput("   ");
    expect(whitespaceCleared).toEqual({ seedInput: "", mode: "auto" });

    const autoRun = resolveSeedStateForRun(cleared, () => 0.54321);
    expect(autoRun.runSeed).toBe(543210);
    expect(autoRun.nextState).toEqual({ seedInput: "543210", mode: "auto" });

    const explicitZero = updateSeedInput("0");
    expect(explicitZero).toEqual({ seedInput: "0", mode: "locked" });

    const typed = updateSeedInput("88421");
    expect(typed).toEqual({ seedInput: "88421", mode: "locked" });

    const unlocked = toggleSeedMode(typed);
    expect(unlocked).toEqual({ seedInput: "88421", mode: "auto" });

    const relockedFromEmpty = toggleSeedMode({ seedInput: "", mode: "auto" }, () => 0.2);
    expect(relockedFromEmpty).toEqual({ seedInput: "200000", mode: "locked" });
  });

  it("restores prompt, seed, locked mode, and modelUsed on Reuse", () => {
    const startState = {
      prompt: "old prompt",
      seedState: { seedInput: "10", mode: "auto" as const },
      model: "minit2i" as const
    };

    const reusedDl2 = applyReuseHistoryItem(startState, {
      prompt: "sunset lighthouse, cinematic",
      seed: 777123,
      modelUsed: "dreamlite2"
    });
    expect(reusedDl2).toEqual({
      prompt: "sunset lighthouse, cinematic",
      seedState: { seedInput: "777123", mode: "locked" },
      model: "dreamlite2"
    });

    const reusedMini = applyReuseHistoryItem(reusedDl2, {
      prompt: "aurora corgi",
      seed: 9001,
      modelUsed: "minit2i"
    });
    expect(reusedMini).toEqual({
      prompt: "aurora corgi",
      seedState: { seedInput: "9001", mode: "locked" },
      model: "minit2i"
    });
  });

  it("derives canvas header from selectedItem, then activeBatch, then inspector form state", () => {
    const displayedDl2Header = selectCanvasHeaderInfo({
      selectedItem: {
        modelUsed: "dreamlite2",
        width: 512,
        height: 512,
        steps: DL2_SCHEDULER.steps
      },
      running: false,
      activeBatch: null,
      inspectorModel: "minit2i"
    });
    expect(displayedDl2Header.model).toBe("dreamlite2");
    expect(displayedDl2Header.title).toBe("GENERATE · 512×512");
    expect(displayedDl2Header.metaText).toBe("512 × 512 · Alternate Local Model · On-device");

    const firstRunHeader = selectCanvasHeaderInfo({
      selectedItem: null,
      running: true,
      activeBatch: {
        model: "minit2i",
        steps: MINIT2I_STEPS,
        total: 4
      },
      inspectorModel: "dreamlite2"
    });
    expect(firstRunHeader.model).toBe("minit2i");
    expect(firstRunHeader.title).toBe("GENERATE · 512×512");
    expect(firstRunHeader.metaText).toBe("512 × 512 · Fast Local Model · On-device");

    const emptyCanvasHeader = selectCanvasHeaderInfo({
      selectedItem: null,
      running: false,
      activeBatch: null,
      inspectorModel: "dreamlite2"
    });
    expect(emptyCanvasHeader.model).toBe("dreamlite2");
    expect(emptyCanvasHeader.title).toBe("GENERATE · 512×512");
    expect(emptyCanvasHeader.metaText).toBe("512 × 512 · Alternate Local Model · On-device");
  });

  it("shares grid labels and Focus tooltips for 2-variation and 4-variation batches", () => {
    expect(getGridModeLabel(2)).toBe("1×2 Grid");
    expect(getFocusReturnTooltip(2)).toBe("Click to return to 1×2 Grid");
    expect(getGridModeLabel(4)).toBe("2×2 Grid");
    expect(getFocusReturnTooltip(4)).toBe("Click to return to 2×2 Grid");

    const twoBatch = makeBatchHistory(2, "batch-two", 100);
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={twoBatch}
        initialVariations={2}
      />
    );
    expect(html).toContain(">1×2 Grid</button>");
  });

  it("uses compact banner in Focus mode when running with a selected image and overlay only when empty", () => {
    expect(getFocusProgressMode(false, false)).toBe("none");
    expect(getFocusProgressMode(false, true)).toBe("none");
    expect(getFocusProgressMode(true, true)).toBe("banner");
    expect(getFocusProgressMode(true, false)).toBe("overlay");
  });

  it("preserves Grid mode when switching to another multi-variation batch and switches to Focus for single-item batches", () => {
    const batchA = makeBatchHistory(4, "batch-a", 10);
    const batchB = makeBatchHistory(2, "batch-b", 20);
    const batchSingle = makeBatchHistory(1, "batch-single", 30);
    const history = [...batchSingle, ...batchB, ...batchA];

    expect(
      resolveViewModeOnHistorySelect({
        currentViewMode: "grid",
        activeBatchId: "batch-a",
        selectedItem: batchB[0],
        history
      })
    ).toBe("grid");

    expect(
      resolveViewModeOnHistorySelect({
        currentViewMode: "grid",
        activeBatchId: "batch-a",
        selectedItem: batchSingle[0],
        history
      })
    ).toBe("focus");

    expect(
      resolveViewModeOnHistorySelect({
        currentViewMode: "focus",
        activeBatchId: "batch-a",
        selectedItem: batchB[0],
        history
      })
    ).toBe("focus");
  });

  it("embeds Automatic1111 parameters metadata at encode time and falls back to raw blob on failure", async () => {
    const rawPng = buildMinimalPng();
    const rawBlob = new Blob([rawPng.buffer as ArrayBuffer], { type: "image/png" });

    const embeddedBlob = await embedGeneratedPngMetadata(rawBlob, {
      prompt: "a futuristic greenhouse inside a misty pine forest, photorealistic",
      steps: DL2_SCHEDULER.steps,
      seed: 482917,
      width: 512,
      height: 512,
      modelUsed: "dreamlite2"
    });

    // Download, Copy, and Handoff all consume this exact blob without re-encoding
    const handoffFile = new File([embeddedBlob], "dreamlite2-482917.png", { type: "image/png" });
    const blobBytes = new Uint8Array(await embeddedBlob.arrayBuffer());
    const fileBytes = new Uint8Array(await handoffFile.arrayBuffer());
    expect(fileBytes).toEqual(blobBytes);

    const chunks = readPngTextChunks(blobBytes);
    expect(chunks.parameters).toBe(
      `a futuristic greenhouse inside a misty pine forest, photorealistic\nSteps: 4, Seed: 482917, Size: 512x512, Model: ${DL2_HF_REPO}`
    );

    const miniMeta = buildGenerationPngMetadata({
      prompt: "aurora corgi",
      seed: 99,
      width: 512,
      height: 512,
      modelUsed: "minit2i"
    });
    expect(miniMeta).toEqual({
      prompt: "aurora corgi",
      steps: MINIT2I_STEPS,
      seed: 99,
      width: 512,
      height: 512,
      model: MINIT2I_HF_REPO
    });

    const fallbackBlob = await embedGeneratedPngMetadata(
      rawBlob,
      {
        prompt: "fallback test",
        steps: 4,
        seed: 1,
        width: 512,
        height: 512,
        modelUsed: "minit2i"
      },
      async () => {
        throw new Error("encode metadata failed");
      }
    );
    expect(fallbackBlob).toBe(rawBlob);
  });
});

describe("GenerateWorkspace error recovery and WebGPU capability checks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("clamps effective engine to CPU when webGpuSupported is false and uses GPU when supported", () => {
    const unsupportedHtml = renderToStaticMarkup(
      <GenerateWorkspace
        engine="webgpu"
        webGpuSupported={false}
        initialShowTechnicalDetails={true}
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(unsupportedHtml).toContain("Processing locally · CPU");
    expect(unsupportedHtml).toContain("<code>wasm</code>");
    expect(unsupportedHtml).not.toContain("Execution Engine");

    const supportedHtml = renderToStaticMarkup(
      <GenerateWorkspace
        engine="webgpu"
        webGpuSupported={true}
        initialShowTechnicalDetails={true}
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(supportedHtml).toContain("Processing locally · GPU");
    expect(supportedHtml).toContain("<code>webgpu</code>");
    expect(supportedHtml).not.toContain("Execution Engine");
  });

  it("renders InferenceErrorBanner with recovery actions and fallback notice instead of static generate-error-card", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="webgpu"
        webGpuSupported={true}
        onHandoffToWorkspace={() => {}}
        initialError={{
          code: "webgpu_oom",
          operation: "generate",
          modelKey: "dreamlite2",
          engine: "webgpu",
          rawMessage: "GPUDevice lost: out of memory"
        }}
        initialFallbackNotice="WebGPU initialization failed for MiniT2I; switched to CPU (WASM) mode for this run."
      />
    );

    expect(html).toContain("inference-error-banner");
    expect(html).toContain("Graphics memory limit reached");
    expect(html).toContain("Your prompt and settings are preserved.");
    expect(html).toContain("Switch to CPU mode &amp; Retry");
    expect(html).toContain("Retry");
    expect(html).toContain("Technical details");
    expect(html).toContain('aria-label="Dismiss error banner"');
    expect(html).toContain("generate-fallback-notice");
    expect(html).not.toContain("generate-error-card");
  });

  it("renders Clear cache & Retry action for download and integrity errors in GenerateWorkspace", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        webGpuSupported={false}
        onHandoffToWorkspace={() => {}}
        initialError={{
          code: "download_timeout",
          operation: "generate",
          engine: "wasm",
          rawMessage: "Download timed out for MiniT2I Graph after 120000ms"
        }}
      />
    );

    expect(html).toContain("Model download timed out");
    expect(html).toContain("Clear cache &amp; Retry");
    expect(html).toContain("Retry");
    expect(html).not.toContain("Switch to CPU mode &amp; Retry");
  });

  it("normalizes structured worker error payloads via buildGenerateInferenceError", () => {
    const dl2Err = buildGenerateInferenceError({
      code: "webgpu_oom",
      engine: "webgpu",
      model: "dreamlite2",
      message: "GPUDevice lost",
      fallbackEngine: "wasm",
      fallbackModel: "minit2i"
    });
    expect(dl2Err).toEqual({
      code: "webgpu_oom",
      operation: "generate",
      modelKey: "dreamlite2",
      engine: "webgpu",
      rawMessage: "GPUDevice lost"
    });

    const fallbackErr = buildGenerateInferenceError({
      code: "unknown_code",
      engine: undefined,
      model: "minit2i",
      message: "",
      fallbackEngine: "wasm",
      fallbackModel: "minit2i"
    });
    expect(fallbackErr).toEqual({
      code: "inference_error",
      operation: "generate",
      modelKey: "minit2i",
      engine: "wasm",
      rawMessage: "Generation failed."
    });
  });

  it("deletes active model assets from CacheStorage in clearGenerateModelCache and tolerates missing CacheStorage", async () => {
    const deleted: string[] = [];
    const openSpy = vi.fn(async (name: string) => {
      expect(name).toBe(MODEL_CACHE_NAME);
      return {
        delete: vi.fn(async (url: string) => {
          deleted.push(url);
          return true;
        })
      };
    });
    vi.stubGlobal("caches", { open: openSpy });

    await clearGenerateModelCache("minit2i");
    expect(deleted).toEqual(Object.values(MINIT2I_ASSETS).map(a => a.url));

    deleted.length = 0;
    await clearGenerateModelCache("dreamlite2");
    expect(deleted).toEqual(Object.values(DL2_ASSETS).map(a => a.url));

    // When CacheStorage is unavailable, clearGenerateModelCache resolves cleanly without throwing.
    vi.stubGlobal("caches", undefined);
    await expect(clearGenerateModelCache("minit2i")).resolves.toBeUndefined();
  });

  it("wires recovery callbacks for retry, switch to CPU mode & retry, clear cache & retry, and dismiss", async () => {
    const events: string[] = [];
    const setEngine = vi.fn((next: "webgpu" | "wasm") => {
      events.push(`setEngine:${next}`);
    });
    const clearError = vi.fn(() => {
      events.push("clearError");
    });
    const postClearSessions = vi.fn(() => {
      events.push("clearSessions");
    });
    const startGeneration = vi.fn((override?: { engine?: "webgpu" | "wasm" }) => {
      events.push(`start:${override?.engine ?? "current"}`);
    });
    const deleted: string[] = [];
    vi.stubGlobal("caches", {
      open: vi.fn(async () => ({
        delete: vi.fn(async (url: string) => {
          deleted.push(url);
          return true;
        })
      }))
    });

    const handlers = createGenerateRecoveryHandlers({
      getModel: () => "dreamlite2",
      isBusy: () => false,
      isMounted: () => true,
      setEngine,
      clearError,
      postClearSessions,
      startGeneration
    });

    handlers.onRetry();
    handlers.onSwitchToWasmAndRetry();
    await handlers.onClearCacheAndRetry();
    handlers.onDismiss();

    expect(deleted).toEqual(Object.values(DL2_ASSETS).map(a => a.url));
    expect(events).toEqual([
      "start:current",
      "setEngine:wasm",
      "start:wasm",
      "clearSessions",
      "start:current",
      "clearError"
    ]);

    // When CacheStorage is unavailable, Clear cache & Retry still clears worker sessions and retries.
    events.length = 0;
    vi.stubGlobal("caches", undefined);
    await handlers.onClearCacheAndRetry();
    expect(events).toEqual(["clearSessions", "start:current"]);
  });
});

describe("GenerateWorkspace accessibility semantics", () => {
  it("omits nested role=main and aria-label on studio-body", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace engine="wasm" onHandoffToWorkspace={() => {}} />
    );

    expect(html).toContain(
      '<div class="studio-body generate-studio-body generate-studio-body--idle">'
    );
    expect(html).not.toContain('role="main"');
    expect(html).not.toContain('aria-label="Text-to-Image Generator"');
  });

  it("exposes role=status and aria-live=polite on post-generation OOV warnings", () => {
    const history = makeBatchHistory(1, "batch-oov", 99);
    history[0].unmatchedWords = ["cyberpunk", "vaporwave"];

    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        initialHistory={history}
        initialVariations={1}
      />
    );

    expect(html).toContain(
      '<span class="generate-oov-warning" role="status" aria-live="polite">Some words are not recognized by this model: cyberpunk, vaporwave</span>'
    );
  });

  it("exposes progressbar ARIA attributes and polite status live region in focus view", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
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
        engine="wasm"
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

  it("keeps a persistent role=alert container when idle and wraps InferenceErrorBanner when an error occurs", () => {
    const idleHtml = renderToStaticMarkup(
      <GenerateWorkspace engine="wasm" onHandoffToWorkspace={() => {}} />
    );

    expect(idleHtml).toContain('<div role="alert" class="sr-only"></div>');
    expect(idleHtml).not.toContain("inference-error-banner");

    const errorHtml = renderToStaticMarkup(
      <GenerateWorkspace
        engine="wasm"
        onHandoffToWorkspace={() => {}}
        initialError={{
          code: "network_error",
          operation: "generate",
          engine: "wasm",
          rawMessage: "Failed to fetch model weights"
        }}
      />
    );

    expect(errorHtml).toContain('<div role="alert" class="generate-error-banner-wrap">');
    expect(errorHtml).toContain("inference-error-banner");
  });
});

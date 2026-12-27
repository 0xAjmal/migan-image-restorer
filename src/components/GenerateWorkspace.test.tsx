import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GenerateHistoryItem } from "../utils/generateHistory";
import { MINIT2I_ASSETS } from "../utils/minit2iConfig";
import { MODEL_CACHE_NAME } from "../utils/modelCache";
import {
  NITRO_ASSETS,
  NITRO_EXAMPLE_PROMPTS,
  NITRO_PROMPT_PRESETS,
  NITRO_STYLE_PRESETS,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/nitroConfig";
import { RUNTIME_COPY } from "../utils/uiCopy";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";
import {
  GENERATE_HANDOFF_ACTIONS,
  GenerateHandoffDock,
  GenerateWorkspace,
  buildGenerateInferenceError,
  clearGenerateModelCache,
  createGenerateRecoveryHandlers,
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
    expect(html).not.toContain('data-testid="generate-history-strip"');
    expect(html).not.toContain('aria-label="Canvas view mode"');

    expect(html).toContain("10 / 256 tokens");
    expect(html).toContain('aria-label="Generation model"');
    expect(html).toContain("MiniT2I-B-16-MF (Default · ~314 MB)");
    expect(html).toContain("Nitro-E 512px (Backup · ~605 MB)");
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

  it("encodes prompt embeddings once outside the variation loop in nitroWorker.ts", () => {
    const workerSrc = readFileSync(
      resolve(__dirname, "../worker/nitroWorker.ts"),
      "utf8"
    );
    const handleGenSrc = workerSrc.slice(workerSrc.indexOf("async function handleGenerate("));
    const encodeIdx = handleGenSrc.indexOf("encodePromptFromLut(");
    const loopIdx = handleGenSrc.indexOf("for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++)");
    const embedIdx = handleGenSrc.indexOf("const embedTensor = new ort.Tensor(");

    expect(encodeIdx).toBeGreaterThan(-1);
    expect(embedIdx).toBeGreaterThan(encodeIdx);
    expect(loopIdx).toBeGreaterThan(embedIdx);

    const miniSrc = workerSrc.slice(
      workerSrc.indexOf("async function handleMiniT2iGenerate("),
      workerSrc.indexOf("async function ensureSessions(")
    );
    const miniEncodeIdx = miniSrc.indexOf("minit2iTokenizer!.encodePadded(");
    const miniLoopIdx = miniSrc.indexOf("for (let variationIndex = 0; variationIndex < variationTotal; variationIndex++)");
    expect(miniEncodeIdx).toBeGreaterThan(-1);
    expect(miniLoopIdx).toBeGreaterThan(miniEncodeIdx);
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
        defaultEngine="wasm"
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(html).toContain("Generate 512×512");
    expect(html).not.toContain("Open in Editor");
    expect(html).not.toContain("Download PNG");
    expect(html).not.toContain('role="toolbar"');
  });
});

describe("GenerateWorkspace error recovery and WebGPU capability checks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("disables and labels the WebGPU option when webGpuSupported is false", () => {
    const unsupportedHtml = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="webgpu"
        webGpuSupported={false}
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(unsupportedHtml).toContain(`value="webgpu" disabled=""`);
    expect(unsupportedHtml).toContain(RUNTIME_COPY.engineGpuUnavailable);
    expect(unsupportedHtml).toContain("WASM (CPU fallback)");

    const supportedHtml = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="webgpu"
        webGpuSupported={true}
        onHandoffToWorkspace={() => {}}
      />
    );

    expect(supportedHtml).not.toContain(`value="webgpu" disabled=""`);
    expect(supportedHtml).toContain("WebGPU (recommended)");
  });

  it("renders InferenceErrorBanner with recovery actions and fallback notice instead of static generate-error-card", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace
        defaultEngine="webgpu"
        webGpuSupported={true}
        onHandoffToWorkspace={() => {}}
        initialError={{
          code: "webgpu_oom",
          operation: "generate",
          modelKey: "nitroDit",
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
        defaultEngine="wasm"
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
    const nitroErr = buildGenerateInferenceError({
      code: "webgpu_oom",
      engine: "webgpu",
      model: "nitro-e",
      message: "GPUDevice lost",
      fallbackEngine: "wasm",
      fallbackModel: "minit2i"
    });
    expect(nitroErr).toEqual({
      code: "webgpu_oom",
      operation: "generate",
      modelKey: "nitroDit",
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
    await clearGenerateModelCache("nitro-e");
    expect(deleted).toEqual(Object.values(NITRO_ASSETS).map(a => a.url));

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
      getModel: () => "nitro-e",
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

    expect(deleted).toEqual(Object.values(NITRO_ASSETS).map(a => a.url));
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

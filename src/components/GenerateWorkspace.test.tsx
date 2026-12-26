import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  NITRO_EXAMPLE_PROMPTS,
  NITRO_PROMPT_PRESETS,
  NITRO_STYLE_PRESETS,
  hasStyleInPrompt,
  toggleStyleInPrompt
} from "../utils/nitroConfig";
import { WORKSPACE_TAB_LABELS } from "../utils/workspaceDrafts";
import {
  GENERATE_HANDOFF_ACTIONS,
  GenerateHandoffDock,
  GenerateWorkspace,
  generateRandomSeed,
  resolveRunSeed,
  shouldTriggerPromptSubmit
} from "./GenerateWorkspace";

describe("GenerateWorkspace", () => {
  it("renders descriptive prompt presets, style chips, live token counter, seed lock, and shortcut badge", () => {
    const html = renderToStaticMarkup(
      <GenerateWorkspace defaultEngine="wasm" onHandoffToWorkspace={() => {}} />
    );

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

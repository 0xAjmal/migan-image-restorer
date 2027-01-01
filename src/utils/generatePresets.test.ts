import { describe, expect, it } from "vitest";
import {
  GENERATE_PRESETS_STORAGE_KEY,
  GENERATE_PRESET_BUNDLE_KIND,
  GENERATE_PRESET_BUNDLE_VERSION,
  MAX_GENERATE_PRESET_BUNDLE_BYTES,
  collectSavedPromptTags,
  createCustomStyle,
  createSavedPrompt,
  deleteCustomStyle,
  deleteSavedPrompt,
  derivePromptTitle,
  exportGeneratePresetsBundle,
  filterSavedPrompts,
  findMatchingSavedPrompt,
  importGeneratePresetsBundle,
  loadGenerateLibrary,
  normalizeTag,
  parseTagsInput,
  saveGenerateLibrary,
  toggleSavedPromptStar,
  updateCustomStyle,
  updateSavedPrompt,
  type StorageLike
} from "./generatePresets";
import { GENERATE_PROMPT_PRESETS, GENERATE_STYLE_PRESETS } from "./dreamlite2Config";

function makeMemoryStorage(initial: Record<string, string> = {}): StorageLike & {
  data: Record<string, string>;
} {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem(key: string) {
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    }
  };
}

describe("generatePresets", () => {
  it("normalizes and parses tags cleanly", () => {
    expect(normalizeTag("  #Nature Photo! ")).toBe("nature-photo");
    expect(parseTagsInput("#nature, portrait, #Nature, cyber punk")).toEqual([
      "nature",
      "portrait",
      "cyber",
      "punk"
    ]);
    expect(derivePromptTitle("a futuristic greenhouse inside a misty pine forest, photorealistic")).toBe(
      "A futuristic greenhouse inside a"
    );
    expect(derivePromptTitle("")).toBe("Untitled Prompt");
  });

  it("supports prompt CRUD, star toggling, and matching", () => {
    const first = createSavedPrompt({
      title: "Misty Greenhouse",
      prompt: "a futuristic greenhouse inside a misty pine forest",
      tags: ["#Nature", "scifi"],
      seed: 42,
      seedLocked: true,
      starred: true
    });
    expect(first.tags).toEqual(["nature", "scifi"]);
    expect(first.seed).toBe(42);
    expect(first.seedLocked).toBe(true);
    expect(first.starred).toBe(true);

    const updated = updateSavedPrompt([first], first.id, {
      title: "Forest Greenhouse",
      tags: ["nature", "architecture"],
      seed: 99
    });
    expect(updated[0].title).toBe("Forest Greenhouse");
    expect(updated[0].tags).toEqual(["nature", "architecture"]);
    expect(updated[0].seed).toBe(99);

    const unstarred = toggleSavedPromptStar(updated, first.id);
    expect(unstarred[0].starred).toBe(false);

    expect(
      findMatchingSavedPrompt(unstarred, "A FUTURISTIC GREENHOUSE INSIDE A MISTY PINE FOREST", 99)
    ).toEqual(unstarred[0]);
    expect(
      findMatchingSavedPrompt(unstarred, "a futuristic greenhouse inside a misty pine forest", 100)
    ).toBeNull();

    const deleted = deleteSavedPrompt(unstarred, first.id);
    expect(deleted).toHaveLength(0);
  });

  it("supports custom style CRUD and protects built-in IDs", () => {
    const film = createCustomStyle("35mm Film", "35mm film grain, analog");
    expect(film.label).toBe("35mm Film");
    expect(film.suffix).toBe("35mm film grain, analog");

    const updated = updateCustomStyle([film], film.id, {
      label: "Kodak 35mm",
      suffix: "kodak portra 400, 35mm film"
    });
    expect(updated[0].label).toBe("Kodak 35mm");
    expect(updated[0].suffix).toBe("kodak portra 400, 35mm film");

    const deleted = deleteCustomStyle(updated, film.id);
    expect(deleted).toHaveLength(0);

    // Built-in IDs are ignored by mutators
    const builtInPromptId = GENERATE_PROMPT_PRESETS[0].id;
    const builtInStyleId = GENERATE_STYLE_PRESETS[0].id;
    expect(deleteSavedPrompt([createSavedPrompt({ prompt: "x" })], builtInPromptId)).toHaveLength(1);
    expect(deleteCustomStyle([film], builtInStyleId)).toHaveLength(1);
  });

  it("filters saved prompts by query and tag without mutating stored data", () => {
    const a = {
      ...createSavedPrompt({
        title: "Misty Greenhouse",
        prompt: "a futuristic greenhouse inside a misty pine forest",
        tags: ["nature"],
        starred: false
      }),
      updatedAt: 1000
    };
    const b = {
      ...createSavedPrompt({
        title: "Neon Alley Rain",
        prompt: "rainy cyberpunk alley with neon reflections",
        tags: ["cyberpunk", "night"],
        starred: true
      }),
      updatedAt: 500
    };
    const c = {
      ...createSavedPrompt({
        title: "Ceramic Studio",
        prompt: "minimalist sunlit ceramic pottery studio",
        tags: ["minimal", "nature"],
        starred: false
      }),
      updatedAt: 2000
    };

    const original = [a, b, c];
    const snapshot = JSON.stringify(original);

    expect(collectSavedPromptTags(original)).toEqual(["nature", "cyberpunk", "minimal", "night"]);

    // Starred items sort first, then updatedAt descending
    expect(filterSavedPrompts(original, "", null).map(p => p.title)).toEqual([
      "Neon Alley Rain",
      "Ceramic Studio",
      "Misty Greenhouse"
    ]);

    // Tag filter
    expect(filterSavedPrompts(original, "", "nature").map(p => p.title)).toEqual([
      "Ceramic Studio",
      "Misty Greenhouse"
    ]);

    // Text search across title/prompt
    expect(filterSavedPrompts(original, "pottery", null).map(p => p.title)).toEqual([
      "Ceramic Studio"
    ]);

    // Hashtag query search
    expect(filterSavedPrompts(original, "#cyber", null).map(p => p.title)).toEqual([
      "Neon Alley Rain"
    ]);

    // Original array is untouched
    expect(JSON.stringify(original)).toBe(snapshot);
  });

  it("persists to localStorage and handles malformed JSON and quota errors gracefully", () => {
    const storage = makeMemoryStorage();
    const prompt = createSavedPrompt({
      title: "Golden Cliffs",
      prompt: "coastal lighthouse at golden sunset",
      tags: ["coastal"],
      seed: 77,
      seedLocked: true,
      starred: true
    });
    const style = createCustomStyle("Ink Sketch", "black ink line art, crosshatching");

    expect(saveGenerateLibrary({ prompts: [prompt], styles: [style] }, storage)).toBe(true);
    expect(storage.data[GENERATE_PRESETS_STORAGE_KEY]).toBeTruthy();

    const loaded = loadGenerateLibrary(storage);
    expect(loaded.prompts).toHaveLength(1);
    expect(loaded.prompts[0].title).toBe("Golden Cliffs");
    expect(loaded.prompts[0].seed).toBe(77);
    expect(loaded.styles).toHaveLength(1);
    expect(loaded.styles[0].label).toBe("Ink Sketch");

    // Malformed JSON returns empty library instead of throwing
    const badStorage = makeMemoryStorage({
      [GENERATE_PRESETS_STORAGE_KEY]: "{not valid json"
    });
    expect(loadGenerateLibrary(badStorage)).toEqual({ prompts: [], styles: [] });

    // QuotaExceededError on setItem returns false instead of throwing
    const quotaStorage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      }
    };
    expect(saveGenerateLibrary({ prompts: [prompt], styles: [style] }, quotaStorage)).toBe(false);
    expect(loadGenerateLibrary(null)).toEqual({ prompts: [], styles: [] });
  });

  it("exports and imports versioned JSON bundles with merge, duplicate ID handling, and validation", () => {
    const existingPrompt = createSavedPrompt({
      title: "Existing Prompt",
      prompt: "warm studio portrait",
      tags: ["portrait"]
    });
    const existingStyle = createCustomStyle("Oil Paint", "oil painting on canvas");

    const exportedPrompt = createSavedPrompt({
      title: "Aurora Ridge",
      prompt: "snowy ridge under green aurora",
      tags: ["nature", "night"],
      seed: 1234,
      seedLocked: true,
      starred: true
    });
    const exportedStyle = createCustomStyle("35mm Film", "35mm film grain");

    const bundle = exportGeneratePresetsBundle({
      prompts: [exportedPrompt],
      styles: [exportedStyle]
    });
    expect(bundle.kind).toBe(GENERATE_PRESET_BUNDLE_KIND);
    expect(bundle.version).toBe(GENERATE_PRESET_BUNDLE_VERSION);

    const json = JSON.stringify(bundle);
    const imported = importGeneratePresetsBundle(json, {
      prompts: [existingPrompt],
      styles: [existingStyle]
    });
    expect(imported.importedPromptCount).toBe(1);
    expect(imported.importedStyleCount).toBe(1);
    expect(imported.skippedCount).toBe(0);
    expect(imported.library.prompts).toHaveLength(2);
    expect(imported.library.styles).toHaveLength(2);
    expect(imported.library.prompts.some(p => p.title === "Aurora Ridge" && p.seed === 1234)).toBe(
      true
    );

    // Duplicate IDs within a single import file or colliding with built-in IDs get fresh unique IDs
    const dupBundle = {
      kind: GENERATE_PRESET_BUNDLE_KIND,
      version: GENERATE_PRESET_BUNDLE_VERSION,
      exportedAt: new Date().toISOString(),
      prompts: [
        { id: GENERATE_PROMPT_PRESETS[0].id, title: "BuiltIn Collide", prompt: "prompt one" },
        { id: "same-id", title: "Dup 1", prompt: "prompt two" },
        { id: "same-id", title: "Dup 2", prompt: "prompt three" }
      ],
      styles: [{ id: GENERATE_STYLE_PRESETS[0].id, label: "Custom Photo", suffix: "custom photo" }]
    };
    const dupResult = importGeneratePresetsBundle(JSON.stringify(dupBundle), {
      prompts: [],
      styles: []
    });
    expect(dupResult.importedPromptCount).toBe(3);
    expect(dupResult.importedStyleCount).toBe(1);
    const ids = new Set(dupResult.library.prompts.map(p => p.id));
    expect(ids.size).toBe(3);
    expect(ids.has(GENERATE_PROMPT_PRESETS[0].id)).toBe(false);
    expect(dupResult.library.styles[0].id).not.toBe(GENERATE_STYLE_PRESETS[0].id);

    // Rejects malformed JSON
    expect(() =>
      importGeneratePresetsBundle("{bad json", { prompts: [], styles: [] })
    ).toThrow(/Invalid JSON/i);

    // Rejects wrong kind/version
    expect(() =>
      importGeneratePresetsBundle(
        JSON.stringify({ kind: "other", version: 1, prompts: [], styles: [] }),
        { prompts: [], styles: [] }
      )
    ).toThrow(/Unsupported bundle format/i);

    // Rejects empty/no valid entries
    expect(() =>
      importGeneratePresetsBundle(
        JSON.stringify({
          kind: GENERATE_PRESET_BUNDLE_KIND,
          version: GENERATE_PRESET_BUNDLE_VERSION,
          prompts: [],
          styles: []
        }),
        { prompts: [], styles: [] }
      )
    ).toThrow(/No valid prompts or custom styles/i);

    // Rejects oversized bundle
    const oversized = "x".repeat(MAX_GENERATE_PRESET_BUNDLE_BYTES + 10);
    expect(() =>
      importGeneratePresetsBundle(oversized, { prompts: [], styles: [] })
    ).toThrow(/too large/i);
  });
});

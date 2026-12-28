import { describe, expect, it, vi } from "vitest";
import type { ProjectSnapshotSummary, SessionSummary } from "../types/document";
import { TOOL_SHORTCUT_KEYS, type ShortcutStorageLike } from "./keyboardShortcuts";
import {
  buildCommandPaletteItems,
  COMMAND_PALETTE_RECENT_STORAGE_KEY,
  filterAndRankCommands,
  loadRecentCommandIds,
  MAX_RECENT_COMMANDS,
  recordRecentCommandId,
  saveRecentCommandIds,
  scoreCommandMatch,
  type CommandPaletteBuildContext
} from "./commandPalette";
import {
  COLOR_TABS,
  EDIT_SECTIONS,
  ENHANCE_MODES,
  RESTORE_TOOLS,
  WORKSPACES
} from "./urlCommands";

function createMemoryStorage(): ShortcutStorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    }
  };
}

function createSampleContext(
  overrides: Partial<CommandPaletteBuildContext> = {}
): CommandPaletteBuildContext {
  const sampleProject: SessionSummary = {
    id: "proj-1",
    fileName: "sample-remove-sign.webp",
    width: 1280,
    height: 720,
    maskActionCount: 2,
    editCount: 1,
    savedAt: 1_700_000_000_000,
    workspace: "restore",
    estimatedBytes: 180_000
  };
  const sampleSnapshot: ProjectSnapshotSummary = {
    id: "snap-1",
    name: "Before color grade",
    createdAt: 1_700_000_000_000,
    pinned: true,
    width: 1280,
    height: 720,
    estimatedBytes: 120_000
  };

  return {
    workspace: "restore",
    hasImage: true,
    busy: false,
    collageItemCount: 0,
    collageExporting: false,
    primaryMod: "⌘",
    singleKeyShortcutMode: "single",
    canUndo: true,
    canRedo: false,
    undoLabel: "Crop",
    redoLabel: null,
    colorPresets: [
      { id: "warm-film", name: "Warm Film", builtIn: true },
      { id: "custom-neon", name: "Neon Night", builtIn: false }
    ],
    batchPresets: [
      { id: "web-webp", name: "Web Ready WebP", builtIn: true },
      { id: "custom-social", name: "Social Square", builtIn: false }
    ],
    recentProjects: [sampleProject],
    activeProjectId: null,
    snapshots: [sampleSnapshot],
    actions: {
      navigateWorkspace: vi.fn(),
      navigateRestoreTool: vi.fn(),
      navigateEditSection: vi.fn(),
      navigateColorTab: vi.fn(),
      navigateEnhanceMode: vi.fn(),
      goHome: vi.fn(),
      applyColorPreset: vi.fn(),
      applyBatchPreset: vi.fn(),
      openProject: vi.fn(),
      openSnapshots: vi.fn(),
      restoreSnapshot: vi.fn(),
      openProjectsDrawer: vi.fn(),
      copyImage: vi.fn(),
      exportImage: vi.fn(),
      undo: vi.fn(),
      redo: vi.fn(),
      toggleShortcuts: vi.fn()
    },
    ...overrides
  };
}

describe("buildCommandPaletteItems", () => {
  it("derives all workspaces, restore tools, edit sections, color tabs, and enhance modes from urlCommands", () => {
    const items = buildCommandPaletteItems(createSampleContext());
    const ids = new Set(items.map(item => item.id));

    for (const ws of WORKSPACES) {
      expect(ids.has(`workspace:${ws}`)).toBe(true);
    }
    for (const tool of RESTORE_TOOLS) {
      expect(ids.has(`tool:${tool}`)).toBe(true);
    }
    for (const section of EDIT_SECTIONS) {
      expect(ids.has(`edit:${section}`)).toBe(true);
    }
    for (const tab of COLOR_TABS) {
      expect(ids.has(`color:${tab}`)).toBe(true);
    }
    for (const mode of ENHANCE_MODES) {
      expect(ids.has(`enhance:${mode}`)).toBe(true);
    }

    expect(ids.has("color-preset:warm-film")).toBe(true);
    expect(ids.has("color-preset:custom-neon")).toBe(true);
    expect(ids.has("batch-preset:web-webp")).toBe(true);
    expect(ids.has("project:proj-1")).toBe(true);
    expect(ids.has("snapshot:snap-1")).toBe(true);
    expect(ids.has("action:export")).toBe(true);
    expect(ids.has("action:copy")).toBe(true);
    expect(ids.has("action:undo")).toBe(true);
    expect(ids.has("action:redo")).toBe(true);
    expect(ids.has("action:snapshots")).toBe(true);
    expect(ids.has("action:shortcuts")).toBe(true);
  });

  it("respects singleKeyShortcutMode for tool badges and shortcuts toggle", () => {
    const singleItems = buildCommandPaletteItems(
      createSampleContext({ singleKeyShortcutMode: "single" })
    );
    const dustSingle = singleItems.find(i => i.id === "tool:dustScratch");
    expect(dustSingle?.shortcut).toBe(TOOL_SHORTCUT_KEYS.dustScratch);

    const altShiftItems = buildCommandPaletteItems(
      createSampleContext({ singleKeyShortcutMode: "alt-shift" })
    );
    const dustAltShift = altShiftItems.find(i => i.id === "tool:dustScratch");
    expect(dustAltShift?.shortcut).toBe(`Alt+Shift+${TOOL_SHORTCUT_KEYS.dustScratch}`);

    const offItems = buildCommandPaletteItems(
      createSampleContext({ singleKeyShortcutMode: "off" })
    );
    const dustOff = offItems.find(i => i.id === "tool:dustScratch");
    const helpOff = offItems.find(i => i.id === "action:shortcuts");
    const exportOff = offItems.find(i => i.id === "action:export");
    expect(dustOff?.shortcut).toBeNull();
    expect(helpOff?.shortcut).toBeNull();
    // Modifier shortcuts stay visible even when single-key shortcuts are off
    expect(exportOff?.shortcut).toBe("⌘S");
  });

  it("marks image-dependent and busy commands as disabled with clear reasons", () => {
    const noImageItems = buildCommandPaletteItems(createSampleContext({ hasImage: false }));
    const exportItem = noImageItems.find(i => i.id === "action:export");
    const copyItem = noImageItems.find(i => i.id === "action:copy");
    const presetItem = noImageItems.find(i => i.id === "color-preset:warm-film");
    const snapItem = noImageItems.find(i => i.id === "action:snapshots");

    expect(exportItem?.disabled).toBe(true);
    expect(exportItem?.disabledReason).toBe("Requires open image");
    expect(copyItem?.disabled).toBe(true);
    expect(copyItem?.disabledReason).toBe("Requires open image");
    expect(presetItem?.disabled).toBe(true);
    expect(presetItem?.disabledReason).toBe("Requires open image");
    expect(snapItem?.disabled).toBe(true);
    expect(snapItem?.disabledReason).toBe("Requires open image");

    const busyItems = buildCommandPaletteItems(createSampleContext({ busy: true }));
    expect(busyItems.find(i => i.id === "workspace:edit")?.disabled).toBe(true);
    expect(busyItems.find(i => i.id === "workspace:edit")?.disabledReason).toBe("Studio busy");
  });
});

describe("filterAndRankCommands & fuzzy search", () => {
  it("ranks 'curv', 'dust', 'up4', and saved preset names at the top of results", () => {
    const items = buildCommandPaletteItems(createSampleContext());

    const curv = filterAndRankCommands(items, "curv");
    expect(curv.flatItems[0]?.id).toBe("color:curves");

    const dust = filterAndRankCommands(items, "dust");
    expect(dust.flatItems[0]?.id).toBe("tool:dustScratch");

    const up4 = filterAndRankCommands(items, "up4");
    expect(up4.flatItems[0]?.id).toBe("enhance:span4x");

    const preset = filterAndRankCommands(items, "Warm Film");
    expect(preset.flatItems[0]?.id).toBe("color-preset:warm-film");

    const customPreset = filterAndRankCommands(items, "neon");
    expect(customPreset.flatItems[0]?.id).toBe("color-preset:custom-neon");

    const project = filterAndRankCommands(items, "remove-sign");
    expect(project.flatItems[0]?.id).toBe("project:proj-1");
  });

  it("shows Recent section at the top when query is empty without duplicating IDs", () => {
    const items = buildCommandPaletteItems(createSampleContext());
    const recentIds = ["color:curves", "enhance:span4x", "unknown:id"];
    const result = filterAndRankCommands(items, "", "all", recentIds);

    expect(result.groups[0]?.id).toBe("recent");
    expect(result.groups[0]?.items.map(i => i.id)).toEqual(["color:curves", "enhance:span4x"]);

    const allIds = result.flatItems.map(i => i.id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("filters by category pill", () => {
    const items = buildCommandPaletteItems(createSampleContext());
    const presetsOnly = filterAndRankCommands(items, "", "presets", ["color:curves", "color-preset:warm-film"]);
    expect(presetsOnly.flatItems.every(item => item.category === "presets")).toBe(true);
    expect(presetsOnly.groups[0]?.id).toBe("recent");
    expect(presetsOnly.groups[0]?.items.map(i => i.id)).toEqual(["color-preset:warm-film"]);
  });

  it("scores exact title matches above partial and subsequence matches", () => {
    const items = buildCommandPaletteItems(createSampleContext());
    const curves = items.find(i => i.id === "color:curves")!;
    expect(scoreCommandMatch(curves, "curves")).toBeGreaterThan(scoreCommandMatch(curves, "curv"));
    expect(scoreCommandMatch(curves, "curv")).toBeGreaterThan(scoreCommandMatch(curves, "cvs"));
  });
});

describe("recent command persistence", () => {
  it("records up to MAX_RECENT_COMMANDS unique IDs in most-recent-first order", () => {
    let ids: string[] = [];
    for (let i = 1; i <= MAX_RECENT_COMMANDS + 2; i++) {
      ids = recordRecentCommandId(ids, `cmd:${i}`);
    }
    expect(ids).toHaveLength(MAX_RECENT_COMMANDS);
    expect(ids[0]).toBe(`cmd:${MAX_RECENT_COMMANDS + 2}`);

    ids = recordRecentCommandId(ids, "cmd:4");
    expect(ids[0]).toBe("cmd:4");
    expect(new Set(ids).size).toBe(MAX_RECENT_COMMANDS);
  });

  it("persists and reloads recent command IDs from storage and ignores malformed payloads", () => {
    const storage = createMemoryStorage();
    saveRecentCommandIds(["color:curves", "tool:dustScratch", "color:curves"], storage);
    expect(loadRecentCommandIds(storage)).toEqual(["color:curves", "tool:dustScratch"]);

    storage.setItem(COMMAND_PALETTE_RECENT_STORAGE_KEY, "{bad json");
    expect(loadRecentCommandIds(storage)).toEqual([]);
  });
});

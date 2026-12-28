import type { SessionSummary, WorkspaceTab } from "../types/document";
import {
  formatCharacterShortcutHint,
  TOOL_SHORTCUT_KEYS,
  type EditorTool,
  type ShortcutStorageLike,
  type SingleKeyShortcutMode
} from "./keyboardShortcuts";
import { ENHANCE_MODE_COPY } from "./uiCopy";
import {
  COLOR_TABS,
  EDIT_SECTIONS,
  ENHANCE_MODES,
  RESTORE_TOOLS,
  SLUG_ALIASES,
  WORKSPACES,
  type ColorTabKey,
  type EditSectionKey,
  type EnhanceModeKey,
  type RouteCommand
} from "./urlCommands";
import { getWorkspaceTabLabel } from "./workspaceDrafts";

export type CommandPaletteFilter = "all" | "navigate" | "tools" | "presets" | "actions";
export type CommandPaletteCategory = Exclude<CommandPaletteFilter, "all">;

export interface CommandPalettePresetSummary {
  id: string;
  name: string;
  builtIn?: boolean;
}

export interface CommandPaletteSnapshotSummary {
  id: string;
  name: string;
  pinned?: boolean;
}

export interface CommandPaletteItem {
  id: string;
  title: string;
  subtitle: string;
  category: CommandPaletteCategory;
  keywords: string[];
  shortcut?: string | null;
  disabled?: boolean;
  disabledReason?: string;
  execute: () => void;
}

export interface CommandPaletteGroup {
  id: string;
  label: string;
  items: CommandPaletteItem[];
}

export interface CommandPaletteFilterResult {
  groups: CommandPaletteGroup[];
  flatItems: CommandPaletteItem[];
}

export interface CommandPaletteBuildContext {
  workspace: WorkspaceTab;
  hasImage: boolean;
  busy: boolean;
  collageItemCount: number;
  collageExporting: boolean;
  primaryMod: string;
  singleKeyShortcutMode: SingleKeyShortcutMode;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string | null;
  redoLabel?: string | null;
  colorPresets: readonly CommandPalettePresetSummary[];
  batchPresets: readonly CommandPalettePresetSummary[];
  recentProjects: readonly SessionSummary[];
  activeProjectId: string | null;
  snapshots: readonly CommandPaletteSnapshotSummary[];
  actions: {
    navigateWorkspace: (workspace: WorkspaceTab) => void;
    navigateRestoreTool: (tool: EditorTool) => void;
    navigateEditSection: (section: EditSectionKey) => void;
    navigateColorTab: (tab: ColorTabKey) => void;
    navigateEnhanceMode: (mode: EnhanceModeKey) => void;
    goHome: () => void;
    applyColorPreset: (presetId: string) => void;
    applyBatchPreset: (presetId: string) => void;
    openProject: (projectId: string) => void;
    openSnapshots: () => void;
    restoreSnapshot: (snapshotId: string) => void;
    openProjectsDrawer: () => void;
    copyImage: () => void;
    exportImage: () => void;
    undo: () => void;
    redo: () => void;
    toggleShortcuts: () => void;
  };
}

export const COMMAND_PALETTE_RECENT_STORAGE_KEY = "kroma:command-palette:recent:v1";
export const MAX_RECENT_COMMANDS = 5;

export const COMMAND_PALETTE_FILTERS: readonly { id: CommandPaletteFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "navigate", label: "Navigate" },
  { id: "tools", label: "Tools" },
  { id: "presets", label: "Presets" },
  { id: "actions", label: "Actions" }
] as const;

const RESTORE_TOOL_LABELS: Record<EditorTool, string> = {
  brush: "Mask Brush",
  eraser: "Mask Eraser",
  box: "Box Select",
  lasso: "Lasso Select",
  object: "Smart Select",
  wand: "Magic Wand",
  colorRange: "Color Range",
  clone: "Clone Stamp",
  heal: "Healing Brush",
  dustScratch: "Dust & Scratches",
  hand: "Hand / Pan"
};

const EDIT_SECTION_LABELS: Record<EditSectionKey, string> = {
  crop: "Crop",
  resize: "Resize",
  rotate: "Rotate & Perspective",
  color: "Color & Tone",
  text: "Text & Watermark",
  overlay: "Image Overlay",
  frame: "Frame & Border",
  annotate: "Annotate & Shapes",
  redact: "Blur & Redact"
};

const COLOR_TAB_LABELS: Record<ColorTabKey, string> = {
  basic: "Basic Tone",
  levels: "Levels",
  curves: "Curves",
  hsl: "HSL Color",
  lut: "3D LUTs"
};

const WORKSPACE_DESCRIPTIONS: Record<WorkspaceTab, string> = {
  restore: "Object removal & inpainting",
  edit: "Crop, resize, color, text & redact",
  expand: "Outpaint & extend canvas borders",
  enhance: "Sharpen, denoise, colorize & upscale",
  cutout: "Remove background & refine edges",
  generate: "Text-to-image studio",
  batch: "Process multiple images with recipes",
  collage: "Multi-image grids & contact sheets"
};

function formatPrimaryCombo(primaryMod: string, key: string): string {
  return primaryMod === "⌘" ? `⌘${key}` : `${primaryMod}+${key}`;
}

function collectSlugAliases(matcher: (cmd: RouteCommand) => boolean): string[] {
  const out: string[] = [];
  for (const [slug, cmd] of Object.entries(SLUG_ALIASES)) {
    if (matcher(cmd)) {
      out.push(slug);
      if (slug.includes("-")) {
        out.push(slug.replace(/-/g, " "));
      }
    }
  }
  return out;
}

function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/×/g, "x")
    .replace(/[_/›·-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveStorage(storage?: ShortcutStorageLike | null): ShortcutStorageLike | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function sanitizeRecentCommandIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_RECENT_COMMANDS) break;
  }
  return out;
}

export function loadRecentCommandIds(storage?: ShortcutStorageLike | null): string[] {
  const store = resolveStorage(storage);
  if (!store) return [];
  try {
    const raw = store.getItem(COMMAND_PALETTE_RECENT_STORAGE_KEY);
    if (!raw) return [];
    return sanitizeRecentCommandIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function saveRecentCommandIds(
  ids: readonly string[],
  storage?: ShortcutStorageLike | null
): void {
  const store = resolveStorage(storage);
  if (!store) return;
  try {
    store.setItem(
      COMMAND_PALETTE_RECENT_STORAGE_KEY,
      JSON.stringify(sanitizeRecentCommandIds(ids))
    );
  } catch {
    // Ignore storage quota / security errors.
  }
}

export function recordRecentCommandId(
  existing: readonly string[],
  commandId: string,
  maxCount: number = MAX_RECENT_COMMANDS
): string[] {
  const trimmed = commandId.trim();
  if (!trimmed) return sanitizeRecentCommandIds(existing);
  const next = [trimmed, ...existing.filter(id => id !== trimmed)];
  return next.slice(0, Math.max(1, maxCount));
}

export function buildCommandPaletteItems(ctx: CommandPaletteBuildContext): CommandPaletteItem[] {
  const items: CommandPaletteItem[] = [];
  const busyReason = ctx.busy ? "Studio busy" : undefined;

  // 1. Workspaces (derived from urlCommands.WORKSPACES + SLUG_ALIASES)
  for (const ws of WORKSPACES) {
    const label = getWorkspaceTabLabel(ws);
    const aliases = collectSlugAliases(
      cmd =>
        !cmd.home &&
        cmd.workspace === ws &&
        !cmd.tool &&
        !cmd.editSection &&
        !cmd.colorTab &&
        !cmd.enhanceMode
    );
    items.push({
      id: `workspace:${ws}`,
      title: ws === "cutout" ? "Remove Background" : `${label} Workspace`,
      subtitle: `${label} workspace · ${WORKSPACE_DESCRIPTIONS[ws]}`,
      category: "navigate",
      keywords: [ws, label, "workspace", ...aliases],
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.navigateWorkspace(ws)
    });
  }

  // Home route from SLUG_ALIASES
  items.push({
    id: "workspace:home",
    title: "Home & Start Screen",
    subtitle: "Navigate · Return to start screen",
    category: "navigate",
    keywords: ["home", "start", "welcome", ...collectSlugAliases(cmd => Boolean(cmd.home))],
    disabled: ctx.busy,
    disabledReason: busyReason,
    execute: () => ctx.actions.goHome()
  });

  // 2. Restore Tools (derived from urlCommands.RESTORE_TOOLS + TOOL_SHORTCUT_KEYS + SLUG_ALIASES)
  for (const tool of RESTORE_TOOLS) {
    const label = RESTORE_TOOL_LABELS[tool];
    const keyChar = TOOL_SHORTCUT_KEYS[tool];
    const shortcutHint = formatCharacterShortcutHint(keyChar, ctx.singleKeyShortcutMode);
    const aliases = collectSlugAliases(cmd => cmd.tool === tool);
    items.push({
      id: `tool:${tool}`,
      title: label,
      subtitle: "Restore › Tool",
      category: "tools",
      keywords: [tool, label, "restore", "tool", ...aliases],
      shortcut: shortcutHint,
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.navigateRestoreTool(tool)
    });
  }

  // 3. Edit Sections (derived from urlCommands.EDIT_SECTIONS + SLUG_ALIASES)
  for (const section of EDIT_SECTIONS) {
    const label = EDIT_SECTION_LABELS[section];
    const aliases = collectSlugAliases(cmd => cmd.editSection === section && !cmd.colorTab);
    items.push({
      id: `edit:${section}`,
      title: label,
      subtitle: "Edit › Section",
      category: "navigate",
      keywords: [section, label, "edit", ...aliases],
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.navigateEditSection(section)
    });
  }

  // 4. Color Tabs (derived from urlCommands.COLOR_TABS + SLUG_ALIASES)
  for (const tab of COLOR_TABS) {
    const label = COLOR_TAB_LABELS[tab];
    const aliases = collectSlugAliases(cmd => cmd.colorTab === tab);
    items.push({
      id: `color:${tab}`,
      title: label,
      subtitle: "Edit › Color",
      category: "navigate",
      keywords: [tab, label, "color", "tone", "edit", ...aliases],
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.navigateColorTab(tab)
    });
  }

  // 5. Enhance Modes (derived from urlCommands.ENHANCE_MODES + ENHANCE_MODE_COPY + SLUG_ALIASES)
  for (const mode of ENHANCE_MODES) {
    const copy = ENHANCE_MODE_COPY[mode];
    const aliases = collectSlugAliases(cmd => cmd.enhanceMode === mode);
    items.push({
      id: `enhance:${mode}`,
      title: copy.label,
      subtitle: "Enhance",
      category: "navigate",
      keywords: [mode, copy.label, "enhance", ...aliases],
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.navigateEnhanceMode(mode)
    });
  }

  // 6. Core Studio Actions
  const exportDisabled =
    ctx.busy ||
    ctx.collageExporting ||
    ctx.workspace === "batch" ||
    (ctx.workspace === "collage" ? ctx.collageItemCount === 0 : !ctx.hasImage);
  const exportDisabledReason = ctx.busy || ctx.collageExporting
    ? "Studio busy"
    : ctx.workspace === "batch"
    ? "Use Batch export panel"
    : ctx.workspace === "collage"
    ? "Add images to collage"
    : !ctx.hasImage
    ? "Requires open image"
    : undefined;

  items.push({
    id: "action:export",
    title: ctx.workspace === "collage" ? "Export Collage" : "Export Image",
    subtitle: "Action",
    category: "actions",
    keywords: ["export", "save", "download", "png", "jpeg", "webp", "avif"],
    shortcut: formatPrimaryCombo(ctx.primaryMod, "S"),
    disabled: exportDisabled,
    disabledReason: exportDisabledReason,
    execute: () => ctx.actions.exportImage()
  });

  const copyDisabled =
    ctx.busy || !ctx.hasImage || ctx.workspace === "batch" || ctx.workspace === "collage";
  const copyDisabledReason = ctx.busy
    ? "Studio busy"
    : ctx.workspace === "batch" || ctx.workspace === "collage"
    ? `Unavailable in ${getWorkspaceTabLabel(ctx.workspace)}`
    : !ctx.hasImage
    ? "Requires open image"
    : undefined;

  items.push({
    id: "action:copy",
    title: "Copy Image to Clipboard",
    subtitle: "Action",
    category: "actions",
    keywords: ["copy", "clipboard", "png"],
    shortcut: formatPrimaryCombo(ctx.primaryMod, "C"),
    disabled: copyDisabled,
    disabledReason: copyDisabledReason,
    execute: () => ctx.actions.copyImage()
  });

  items.push({
    id: "action:undo",
    title: ctx.undoLabel ? `Undo: ${ctx.undoLabel}` : "Undo",
    subtitle: "Action · History",
    category: "actions",
    keywords: ["undo", "revert", "back", "history"],
    shortcut: formatPrimaryCombo(ctx.primaryMod, "Z"),
    disabled: ctx.busy || !ctx.canUndo,
    disabledReason: ctx.busy ? "Studio busy" : !ctx.canUndo ? "Nothing to undo" : undefined,
    execute: () => ctx.actions.undo()
  });

  items.push({
    id: "action:redo",
    title: ctx.redoLabel ? `Redo: ${ctx.redoLabel}` : "Redo",
    subtitle: "Action · History",
    category: "actions",
    keywords: ["redo", "forward", "history"],
    shortcut: formatPrimaryCombo(ctx.primaryMod, "Y"),
    disabled: ctx.busy || !ctx.canRedo,
    disabledReason: ctx.busy ? "Studio busy" : !ctx.canRedo ? "Nothing to redo" : undefined,
    execute: () => ctx.actions.redo()
  });

  const snapshotsUnavailableWorkspace =
    ctx.workspace === "batch" || ctx.workspace === "collage" || ctx.workspace === "generate";
  const snapshotsDisabled = ctx.busy || !ctx.hasImage || snapshotsUnavailableWorkspace;
  const snapshotsDisabledReason = ctx.busy
    ? "Studio busy"
    : snapshotsUnavailableWorkspace
    ? `Unavailable in ${getWorkspaceTabLabel(ctx.workspace)}`
    : !ctx.hasImage
    ? "Requires open image"
    : undefined;

  items.push({
    id: "action:snapshots",
    title: "Open Snapshots",
    subtitle: "Action · Version history",
    category: "actions",
    keywords: ["snapshots", "checkpoints", "versions", "history", "compare"],
    disabled: snapshotsDisabled,
    disabledReason: snapshotsDisabledReason,
    execute: () => ctx.actions.openSnapshots()
  });

  items.push({
    id: "action:projects",
    title: "Open Projects Drawer",
    subtitle: "Action · Saved sessions",
    category: "actions",
    keywords: ["projects", "recent", "sessions", "open", "kroma"],
    disabled: ctx.busy,
    disabledReason: busyReason,
    execute: () => ctx.actions.openProjectsDrawer()
  });

  items.push({
    id: "action:shortcuts",
    title: "Keyboard Shortcuts",
    subtitle: "Action · Help & preferences",
    category: "actions",
    keywords: ["shortcuts", "keyboard", "hotkeys", "help", "keys"],
    shortcut: formatCharacterShortcutHint("?", ctx.singleKeyShortcutMode),
    execute: () => ctx.actions.toggleShortcuts()
  });

  // 7. Saved Color Presets (metadata only)
  const colorPresetDisabled = ctx.busy || !ctx.hasImage;
  const colorPresetReason = ctx.busy
    ? "Studio busy"
    : !ctx.hasImage
    ? "Requires open image"
    : undefined;

  for (const preset of ctx.colorPresets) {
    items.push({
      id: `color-preset:${preset.id}`,
      title: preset.name,
      subtitle: preset.builtIn ? "Color Preset" : "Custom Color Preset",
      category: "presets",
      keywords: [preset.name, "preset", "color", "filter", "look", preset.builtIn ? "built-in" : "custom"],
      disabled: colorPresetDisabled,
      disabledReason: colorPresetReason,
      execute: () => ctx.actions.applyColorPreset(preset.id)
    });
  }

  // 8. Batch Presets (metadata only)
  for (const preset of ctx.batchPresets) {
    items.push({
      id: `batch-preset:${preset.id}`,
      title: preset.name,
      subtitle: preset.builtIn ? "Batch Preset" : "Custom Batch Preset",
      category: "presets",
      keywords: [preset.name, "batch", "preset", "recipe", preset.builtIn ? "built-in" : "custom"],
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.applyBatchPreset(preset.id)
    });
  }

  // 9. Saved Snapshots (metadata only — no blobs)
  for (const snap of ctx.snapshots) {
    items.push({
      id: `snapshot:${snap.id}`,
      title: snap.name,
      subtitle: snap.pinned ? "Snapshot · Pinned" : "Snapshot · Restore version",
      category: "actions",
      keywords: [snap.name, "snapshot", "checkpoint", "restore", "version"],
      disabled: snapshotsDisabled,
      disabledReason: snapshotsDisabledReason,
      execute: () => ctx.actions.restoreSnapshot(snap.id)
    });
  }

  // 10. Recent Projects (metadata only — no blobs or EXIF)
  for (const project of ctx.recentProjects) {
    const isCurrent = project.id === ctx.activeProjectId;
    items.push({
      id: `project:${project.id}`,
      title: project.fileName,
      subtitle: isCurrent
        ? `Recent Project · Current (${project.width}×${project.height})`
        : `Recent Project · ${getWorkspaceTabLabel(project.workspace)} (${project.width}×${project.height})`,
      category: "navigate",
      keywords: [project.fileName, "project", "recent", "session", project.workspace],
      disabled: ctx.busy,
      disabledReason: busyReason,
      execute: () => ctx.actions.openProject(project.id)
    });
  }

  return items;
}

function scoreSubsequence(text: string, query: string): number {
  if (!query || query.length > text.length) return 0;
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let firstMatchIndex = -1;

  for (let ti = 0; ti < text.length && qi < query.length; ti++) {
    if (text[ti] === query[qi]) {
      if (firstMatchIndex === -1) firstMatchIndex = ti;
      consecutive += 1;
      const isWordStart = ti === 0 || text[ti - 1] === " " || text[ti - 1] === "-";
      score += 10 + consecutive * 6 + (isWordStart ? 14 : 0);
      qi += 1;
    } else {
      consecutive = 0;
    }
  }

  if (qi < query.length) return 0;
  const spanPenalty = Math.max(0, text.length - query.length) * 0.25;
  const startPenalty = Math.min(20, firstMatchIndex * 1.5);
  return Math.max(1, Math.round(score - spanPenalty - startPenalty));
}

function scoreFieldMatch(
  rawField: string,
  normQuery: string,
  compactQuery: string,
  weights: {
    exact: number;
    prefix: number;
    wordPrefix: number;
    substring: number;
    subsequenceBase: number;
  }
): number {
  const normField = normalizeSearchText(rawField);
  if (!normField) return 0;

  if (normField === normQuery) return weights.exact;
  if (normField.startsWith(normQuery)) {
    return weights.prefix + Math.max(0, 20 - (normField.length - normQuery.length));
  }

  const words = normField.split(" ");
  for (let i = 0; i < words.length; i++) {
    if (words[i].startsWith(normQuery)) {
      return weights.wordPrefix + Math.max(0, 12 - i * 2);
    }
  }

  const subIdx = normField.indexOf(normQuery);
  if (subIdx !== -1) {
    return weights.substring + Math.max(0, 15 - subIdx);
  }

  const subseq = scoreSubsequence(normField, normQuery);
  if (subseq > 0) {
    return weights.subsequenceBase + subseq;
  }

  if (compactQuery && compactQuery !== normQuery) {
    const compactField = normField.replace(/\s+/g, "");
    if (compactField.includes(compactQuery)) {
      return weights.substring - 10;
    }
    const compactSubseq = scoreSubsequence(compactField, compactQuery);
    if (compactSubseq > 0) {
      return weights.subsequenceBase + compactSubseq - 5;
    }
  }

  return 0;
}

export function scoreCommandMatch(item: CommandPaletteItem, rawQuery: string): number {
  const normQuery = normalizeSearchText(rawQuery);
  if (!normQuery) return 1;
  const compactQuery = normQuery.replace(/\s+/g, "");

  let best = scoreFieldMatch(item.title, normQuery, compactQuery, {
    exact: 1000,
    prefix: 860,
    wordPrefix: 770,
    substring: 690,
    subsequenceBase: 380
  });

  for (const kw of item.keywords) {
    const kwScore = scoreFieldMatch(kw, normQuery, compactQuery, {
      exact: 720,
      prefix: 650,
      wordPrefix: 600,
      substring: 540,
      subsequenceBase: 340
    });
    if (kwScore > best) best = kwScore;
  }

  const subtitleScore = scoreFieldMatch(item.subtitle, normQuery, compactQuery, {
    exact: 500,
    prefix: 460,
    wordPrefix: 430,
    substring: 380,
    subsequenceBase: 220
  });
  if (subtitleScore > best) best = subtitleScore;

  // Support multi-word queries matching across title + keywords + subtitle
  const tokens = normQuery.split(" ").filter(Boolean);
  if (tokens.length > 1) {
    const haystack = normalizeSearchText(
      `${item.title} ${item.keywords.join(" ")} ${item.subtitle}`
    );
    let allMatched = true;
    let tokenTotal = 0;
    for (const token of tokens) {
      if (haystack.includes(token)) {
        tokenTotal += 120;
      } else {
        const sub = scoreSubsequence(haystack, token);
        if (sub > 0) {
          tokenTotal += 60 + Math.min(40, sub);
        } else {
          allMatched = false;
          break;
        }
      }
    }
    if (allMatched) {
      best = Math.max(best, 480 + tokenTotal);
    }
  }

  return best;
}

export function filterAndRankCommands(
  items: readonly CommandPaletteItem[],
  query: string,
  filter: CommandPaletteFilter = "all",
  recentIds: readonly string[] = []
): CommandPaletteFilterResult {
  const categoryFiltered =
    filter === "all" ? items : items.filter(item => item.category === filter);

  const trimmedQuery = query.trim();
  if (trimmedQuery) {
    const scored: { item: CommandPaletteItem; score: number; index: number }[] = [];
    for (let i = 0; i < categoryFiltered.length; i++) {
      const item = categoryFiltered[i];
      const score = scoreCommandMatch(item, trimmedQuery);
      if (score > 0) {
        scored.push({ item, score, index: i });
      }
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      // Prefer enabled items on exact tie
      if (Boolean(a.item.disabled) !== Boolean(b.item.disabled)) {
        return a.item.disabled ? 1 : -1;
      }
      return a.index - b.index;
    });
    const ranked = scored.map(entry => entry.item);
    return {
      groups: ranked.length > 0 ? [{ id: "results", label: "Results", items: ranked }] : [],
      flatItems: ranked
    };
  }

  const byId = new Map<string, CommandPaletteItem>();
  for (const item of categoryFiltered) {
    byId.set(item.id, item);
  }

  const recentItems: CommandPaletteItem[] = [];
  const recentSet = new Set<string>();
  for (const id of recentIds) {
    const found = byId.get(id);
    if (found && !recentSet.has(id)) {
      recentItems.push(found);
      recentSet.add(id);
      if (recentItems.length >= MAX_RECENT_COMMANDS) break;
    }
  }

  const remaining = categoryFiltered.filter(item => !recentSet.has(item.id));
  const groups: CommandPaletteGroup[] = [];

  if (recentItems.length > 0) {
    groups.push({ id: "recent", label: "Recent", items: recentItems });
  }

  if (filter === "all") {
    const toolsAndNav = remaining.filter(
      item =>
        (item.category === "tools" || item.category === "navigate") &&
        !item.id.startsWith("project:")
    );
    const actionsAndPresets = remaining.filter(
      item =>
        item.category === "actions" ||
        item.category === "presets" ||
        item.id.startsWith("project:")
    );
    if (toolsAndNav.length > 0) {
      groups.push({ id: "tools-navigation", label: "Tools & Navigation", items: toolsAndNav });
    }
    if (actionsAndPresets.length > 0) {
      groups.push({
        id: "actions-presets",
        label: "Actions & Presets",
        items: actionsAndPresets
      });
    }
  } else if (remaining.length > 0) {
    const labelMap: Record<CommandPaletteCategory, string> = {
      navigate: "Navigation",
      tools: "Restore Tools",
      presets: "Presets",
      actions: "Actions"
    };
    groups.push({ id: filter, label: labelMap[filter], items: remaining });
  }

  const flatItems = groups.flatMap(g => g.items);
  return { groups, flatItems };
}

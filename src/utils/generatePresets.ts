import { GENERATE_PROMPT_PRESETS, GENERATE_STYLE_PRESETS } from "./dreamlite2Config";

export const GENERATE_PRESETS_STORAGE_KEY = "kroma_generate_presets_v1";
export const GENERATE_PRESET_BUNDLE_KIND = "kroma-generate-presets";
export const GENERATE_PRESET_BUNDLE_VERSION = 1;
export const MAX_GENERATE_PRESET_BUNDLE_BYTES = 1 * 1024 * 1024; // 1 MB

export const MAX_SAVED_PROMPTS = 500;
export const MAX_CUSTOM_STYLES = 100;
export const MAX_PROMPT_TITLE_LENGTH = 64;
export const MAX_PROMPT_TEXT_LENGTH = 2000;
export const MAX_TAGS_PER_PROMPT = 10;
export const MAX_TAG_LENGTH = 24;
export const MAX_STYLE_LABEL_LENGTH = 32;
export const MAX_STYLE_SUFFIX_LENGTH = 120;

export type StorageLike = Pick<Storage, "getItem" | "setItem">;

export interface SavedPromptPreset {
  id: string;
  title: string;
  prompt: string;
  tags: string[];
  starred: boolean;
  seed?: number;
  seedLocked?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CustomStylePreset {
  id: string;
  label: string;
  suffix: string;
  createdAt: number;
  updatedAt: number;
}

export interface GeneratePresetLibrary {
  prompts: SavedPromptPreset[];
  styles: CustomStylePreset[];
}

export interface GeneratePresetBundle {
  kind: typeof GENERATE_PRESET_BUNDLE_KIND;
  version: typeof GENERATE_PRESET_BUNDLE_VERSION;
  exportedAt: string;
  prompts: SavedPromptPreset[];
  styles: CustomStylePreset[];
}

export interface CreateSavedPromptInput {
  title?: string;
  prompt: string;
  tags?: string[];
  starred?: boolean;
  seed?: number;
  seedLocked?: boolean;
}

export interface UpdateSavedPromptInput {
  title?: string;
  prompt?: string;
  tags?: string[];
  starred?: boolean;
  seed?: number | undefined;
  seedLocked?: boolean;
}

export interface ImportGeneratePresetsResult {
  library: GeneratePresetLibrary;
  importedPromptCount: number;
  importedStyleCount: number;
  skippedCount: number;
}

const BUILT_IN_PROMPT_IDS = new Set<string>(GENERATE_PROMPT_PRESETS.map(p => p.id));
const BUILT_IN_STYLE_IDS = new Set<string>(GENERATE_STYLE_PRESETS.map(s => s.id));

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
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

function generateId(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeSeed(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.floor(value));
}

function sanitizeTimestamp(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}

export function normalizeTag(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, MAX_TAG_LENGTH);
}

export function parseTagsInput(input: string | readonly string[] | undefined): string[] {
  if (!input) return [];
  const rawList = Array.isArray(input) ? input : String(input).split(/[,\s]+/);
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const tag = normalizeTag(item);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
    if (result.length >= MAX_TAGS_PER_PROMPT) break;
  }
  return result;
}

export function derivePromptTitle(prompt: string): string {
  const cleaned = prompt.trim().replace(/\s+/g, " ");
  if (!cleaned) return "Untitled Prompt";
  const firstClause = cleaned.split(",")[0]?.trim() || cleaned;
  if (firstClause.length <= 36) {
    return firstClause.charAt(0).toUpperCase() + firstClause.slice(1);
  }
  const truncated = firstClause.slice(0, 36).replace(/\s+\S*$/, "").trim() || firstClause.slice(0, 36);
  return truncated.charAt(0).toUpperCase() + truncated.slice(1);
}

function sanitizePromptEntry(
  entry: unknown,
  usedIds: Set<string>,
  regenerateOnCollision: boolean,
  now: number
): SavedPromptPreset | null {
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;
  const promptText =
    typeof obj.prompt === "string" ? obj.prompt.trim().slice(0, MAX_PROMPT_TEXT_LENGTH) : "";
  if (!promptText) return null;

  const rawTitle =
    typeof obj.title === "string" ? obj.title.trim().slice(0, MAX_PROMPT_TITLE_LENGTH) : "";
  const title = rawTitle || derivePromptTitle(promptText);

  let id = typeof obj.id === "string" ? obj.id.trim().slice(0, 80) : "";
  if (!id || BUILT_IN_PROMPT_IDS.has(id)) {
    id = generateId("prompt");
  }
  if (usedIds.has(id)) {
    if (!regenerateOnCollision) return null;
    id = generateId("prompt");
    while (usedIds.has(id)) {
      id = generateId("prompt");
    }
  }
  usedIds.add(id);

  const seed = sanitizeSeed(obj.seed);
  const seedLocked = seed !== undefined ? Boolean(obj.seedLocked) : undefined;
  const createdAt = sanitizeTimestamp(obj.createdAt, now);
  const updatedAt = sanitizeTimestamp(obj.updatedAt, createdAt);

  return {
    id,
    title,
    prompt: promptText,
    tags: parseTagsInput(Array.isArray(obj.tags) ? (obj.tags as string[]) : undefined),
    starred: Boolean(obj.starred),
    ...(seed !== undefined ? { seed, seedLocked } : {}),
    createdAt,
    updatedAt
  };
}

function sanitizeStyleEntry(
  entry: unknown,
  usedIds: Set<string>,
  regenerateOnCollision: boolean,
  now: number
): CustomStylePreset | null {
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;
  const label =
    typeof obj.label === "string" ? obj.label.trim().slice(0, MAX_STYLE_LABEL_LENGTH) : "";
  const suffix =
    typeof obj.suffix === "string" ? obj.suffix.trim().slice(0, MAX_STYLE_SUFFIX_LENGTH) : "";
  if (!label || !suffix) return null;

  let id = typeof obj.id === "string" ? obj.id.trim().slice(0, 80) : "";
  if (!id || BUILT_IN_STYLE_IDS.has(id)) {
    id = generateId("style");
  }
  if (usedIds.has(id)) {
    if (!regenerateOnCollision) return null;
    id = generateId("style");
    while (usedIds.has(id)) {
      id = generateId("style");
    }
  }
  usedIds.add(id);

  const createdAt = sanitizeTimestamp(obj.createdAt, now);
  const updatedAt = sanitizeTimestamp(obj.updatedAt, createdAt);

  return {
    id,
    label,
    suffix,
    createdAt,
    updatedAt
  };
}

export function createEmptyGenerateLibrary(): GeneratePresetLibrary {
  return { prompts: [], styles: [] };
}

export function loadGenerateLibrary(storage?: StorageLike | null): GeneratePresetLibrary {
  const store = resolveStorage(storage);
  if (!store) return createEmptyGenerateLibrary();
  try {
    const raw = store.getItem(GENERATE_PRESETS_STORAGE_KEY);
    if (!raw) return createEmptyGenerateLibrary();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyGenerateLibrary();

    const obj = parsed as Record<string, unknown>;
    const now = Date.now();
    const promptIds = new Set<string>(BUILT_IN_PROMPT_IDS);
    const styleIds = new Set<string>(BUILT_IN_STYLE_IDS);

    const prompts: SavedPromptPreset[] = [];
    if (Array.isArray(obj.prompts)) {
      for (const entry of obj.prompts) {
        const sanitized = sanitizePromptEntry(entry, promptIds, false, now);
        if (sanitized) {
          prompts.push(sanitized);
          if (prompts.length >= MAX_SAVED_PROMPTS) break;
        }
      }
    }

    const styles: CustomStylePreset[] = [];
    if (Array.isArray(obj.styles)) {
      for (const entry of obj.styles) {
        const sanitized = sanitizeStyleEntry(entry, styleIds, false, now);
        if (sanitized) {
          styles.push(sanitized);
          if (styles.length >= MAX_CUSTOM_STYLES) break;
        }
      }
    }

    return { prompts, styles };
  } catch {
    return createEmptyGenerateLibrary();
  }
}

export function saveGenerateLibrary(
  library: GeneratePresetLibrary,
  storage?: StorageLike | null
): boolean {
  const store = resolveStorage(storage);
  if (!store) return false;
  try {
    const payload = {
      version: GENERATE_PRESET_BUNDLE_VERSION,
      prompts: library.prompts.slice(0, MAX_SAVED_PROMPTS).map(p => ({
        id: p.id,
        title: p.title.trim().slice(0, MAX_PROMPT_TITLE_LENGTH) || derivePromptTitle(p.prompt),
        prompt: p.prompt.trim().slice(0, MAX_PROMPT_TEXT_LENGTH),
        tags: parseTagsInput(p.tags),
        starred: Boolean(p.starred),
        ...(sanitizeSeed(p.seed) !== undefined
          ? { seed: sanitizeSeed(p.seed), seedLocked: Boolean(p.seedLocked) }
          : {}),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt
      })),
      styles: library.styles.slice(0, MAX_CUSTOM_STYLES).map(s => ({
        id: s.id,
        label: s.label.trim().slice(0, MAX_STYLE_LABEL_LENGTH),
        suffix: s.suffix.trim().slice(0, MAX_STYLE_SUFFIX_LENGTH),
        createdAt: s.createdAt,
        updatedAt: s.updatedAt
      }))
    };
    store.setItem(GENERATE_PRESETS_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function createSavedPrompt(input: CreateSavedPromptInput): SavedPromptPreset {
  const now = Date.now();
  const prompt = input.prompt.trim().slice(0, MAX_PROMPT_TEXT_LENGTH);
  const title =
    input.title && input.title.trim()
      ? input.title.trim().slice(0, MAX_PROMPT_TITLE_LENGTH)
      : derivePromptTitle(prompt);
  const seed = sanitizeSeed(input.seed);
  return {
    id: generateId("prompt"),
    title,
    prompt,
    tags: parseTagsInput(input.tags),
    starred: Boolean(input.starred),
    ...(seed !== undefined ? { seed, seedLocked: input.seedLocked ?? true } : {}),
    createdAt: now,
    updatedAt: now
  };
}

export function updateSavedPrompt(
  prompts: SavedPromptPreset[],
  id: string,
  updates: UpdateSavedPromptInput
): SavedPromptPreset[] {
  if (BUILT_IN_PROMPT_IDS.has(id)) return prompts;
  const now = Date.now();
  return prompts.map(item => {
    if (item.id !== id) return item;
    const nextPrompt =
      updates.prompt !== undefined
        ? updates.prompt.trim().slice(0, MAX_PROMPT_TEXT_LENGTH) || item.prompt
        : item.prompt;
    const nextTitle =
      updates.title !== undefined
        ? updates.title.trim().slice(0, MAX_PROMPT_TITLE_LENGTH) || item.title
        : item.title;
    const nextTags = updates.tags !== undefined ? parseTagsInput(updates.tags) : item.tags;
    const nextStarred = updates.starred !== undefined ? Boolean(updates.starred) : item.starred;
    const hasSeedUpdate = "seed" in updates;
    const nextSeed = hasSeedUpdate ? sanitizeSeed(updates.seed) : item.seed;
    const nextSeedLocked =
      nextSeed !== undefined
        ? updates.seedLocked !== undefined
          ? Boolean(updates.seedLocked)
          : item.seedLocked ?? true
        : undefined;

    const updated: SavedPromptPreset = {
      id: item.id,
      title: nextTitle,
      prompt: nextPrompt,
      tags: nextTags,
      starred: nextStarred,
      ...(nextSeed !== undefined ? { seed: nextSeed, seedLocked: nextSeedLocked } : {}),
      createdAt: item.createdAt,
      updatedAt: now
    };
    return updated;
  });
}

export function toggleSavedPromptStar(
  prompts: SavedPromptPreset[],
  id: string
): SavedPromptPreset[] {
  if (BUILT_IN_PROMPT_IDS.has(id)) return prompts;
  const now = Date.now();
  return prompts.map(item =>
    item.id === id ? { ...item, starred: !item.starred, updatedAt: now } : item
  );
}

export function deleteSavedPrompt(prompts: SavedPromptPreset[], id: string): SavedPromptPreset[] {
  if (BUILT_IN_PROMPT_IDS.has(id)) return prompts;
  return prompts.filter(item => item.id !== id);
}

export function findMatchingSavedPrompt(
  prompts: readonly SavedPromptPreset[],
  promptText: string,
  seed?: number
): SavedPromptPreset | null {
  const normalizedPrompt = promptText.trim().toLowerCase();
  if (!normalizedPrompt) return null;
  const normalizedSeed = sanitizeSeed(seed);
  return (
    prompts.find(item => {
      if (item.prompt.trim().toLowerCase() !== normalizedPrompt) return false;
      if (normalizedSeed !== undefined) {
        return item.seed === normalizedSeed;
      }
      return true;
    }) ?? null
  );
}

export function collectSavedPromptTags(prompts: readonly SavedPromptPreset[]): string[] {
  const counts = new Map<string, number>();
  for (const item of prompts) {
    for (const tag of item.tags) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag);
}

export function filterSavedPrompts(
  prompts: readonly SavedPromptPreset[],
  query: string,
  activeTag: string | null
): SavedPromptPreset[] {
  const normalizedTag = activeTag ? normalizeTag(activeTag) : null;
  const trimmedQuery = query.trim().toLowerCase();
  const tagToken = trimmedQuery.startsWith("#") ? normalizeTag(trimmedQuery) : null;

  return prompts
    .filter(item => {
      if (normalizedTag && !item.tags.includes(normalizedTag)) {
        return false;
      }
      if (!trimmedQuery) return true;
      if (tagToken) {
        return item.tags.some(t => t.includes(tagToken));
      }
      return (
        item.title.toLowerCase().includes(trimmedQuery) ||
        item.prompt.toLowerCase().includes(trimmedQuery) ||
        item.tags.some(t => t.includes(trimmedQuery))
      );
    })
    .sort((a, b) => {
      if (a.starred !== b.starred) return a.starred ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
}

export function createCustomStyle(label: string, suffix: string): CustomStylePreset {
  const now = Date.now();
  return {
    id: generateId("style"),
    label: label.trim().slice(0, MAX_STYLE_LABEL_LENGTH),
    suffix: suffix.trim().slice(0, MAX_STYLE_SUFFIX_LENGTH),
    createdAt: now,
    updatedAt: now
  };
}

export function updateCustomStyle(
  styles: CustomStylePreset[],
  id: string,
  updates: { label?: string; suffix?: string }
): CustomStylePreset[] {
  if (BUILT_IN_STYLE_IDS.has(id)) return styles;
  const now = Date.now();
  return styles.map(style => {
    if (style.id !== id) return style;
    const nextLabel =
      updates.label !== undefined
        ? updates.label.trim().slice(0, MAX_STYLE_LABEL_LENGTH) || style.label
        : style.label;
    const nextSuffix =
      updates.suffix !== undefined
        ? updates.suffix.trim().slice(0, MAX_STYLE_SUFFIX_LENGTH) || style.suffix
        : style.suffix;
    return {
      ...style,
      label: nextLabel,
      suffix: nextSuffix,
      updatedAt: now
    };
  });
}

export function deleteCustomStyle(styles: CustomStylePreset[], id: string): CustomStylePreset[] {
  if (BUILT_IN_STYLE_IDS.has(id)) return styles;
  return styles.filter(style => style.id !== id);
}

export function exportGeneratePresetsBundle(
  library: GeneratePresetLibrary
): GeneratePresetBundle {
  return {
    kind: GENERATE_PRESET_BUNDLE_KIND,
    version: GENERATE_PRESET_BUNDLE_VERSION,
    exportedAt: new Date().toISOString(),
    prompts: library.prompts.map(p => ({
      ...p,
      tags: [...p.tags]
    })),
    styles: library.styles.map(s => ({ ...s }))
  };
}

export function importGeneratePresetsBundle(
  rawInput: string | unknown,
  existing: GeneratePresetLibrary
): ImportGeneratePresetsResult {
  let parsed: unknown = rawInput;
  if (typeof rawInput === "string") {
    const byteLength = new TextEncoder().encode(rawInput).byteLength;
    if (byteLength > MAX_GENERATE_PRESET_BUNDLE_BYTES) {
      throw new Error(
        `Prompt library file is too large (${(byteLength / (1024 * 1024)).toFixed(2)} MB). Maximum supported size is ${MAX_GENERATE_PRESET_BUNDLE_BYTES / (1024 * 1024)} MB.`
      );
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new Error("Invalid JSON file. Could not parse prompt library bundle.");
    }
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid prompt library bundle format.");
  }

  const obj = parsed as Record<string, unknown>;
  if (
    obj.kind !== GENERATE_PRESET_BUNDLE_KIND ||
    obj.version !== GENERATE_PRESET_BUNDLE_VERSION
  ) {
    throw new Error(
      "Unsupported bundle format. Expected a Kroma Studio prompt & style library JSON file."
    );
  }

  const rawPrompts = Array.isArray(obj.prompts) ? obj.prompts : null;
  const rawStyles = Array.isArray(obj.styles) ? obj.styles : null;
  if (!rawPrompts && !rawStyles) {
    throw new Error("Bundle must contain a prompts or styles array.");
  }

  const now = Date.now();
  const mergedPrompts = [...existing.prompts];
  const mergedStyles = [...existing.styles];

  const batchPromptIds = new Set<string>(BUILT_IN_PROMPT_IDS);
  const batchStyleIds = new Set<string>(BUILT_IN_STYLE_IDS);

  let importedPromptCount = 0;
  let importedStyleCount = 0;
  let skippedCount = 0;

  if (rawPrompts) {
    for (const entry of rawPrompts) {
      const sanitized = sanitizePromptEntry(entry, batchPromptIds, true, now);
      if (!sanitized) {
        skippedCount += 1;
        continue;
      }
      const existingIdx = mergedPrompts.findIndex(p => p.id === sanitized.id);
      if (existingIdx >= 0) {
        mergedPrompts[existingIdx] = sanitized;
        importedPromptCount += 1;
      } else if (mergedPrompts.length < MAX_SAVED_PROMPTS) {
        mergedPrompts.unshift(sanitized);
        importedPromptCount += 1;
      } else {
        skippedCount += 1;
      }
    }
  }

  if (rawStyles) {
    for (const entry of rawStyles) {
      const sanitized = sanitizeStyleEntry(entry, batchStyleIds, true, now);
      if (!sanitized) {
        skippedCount += 1;
        continue;
      }
      const existingIdx = mergedStyles.findIndex(s => s.id === sanitized.id);
      if (existingIdx >= 0) {
        mergedStyles[existingIdx] = sanitized;
        importedStyleCount += 1;
      } else if (mergedStyles.length < MAX_CUSTOM_STYLES) {
        mergedStyles.push(sanitized);
        importedStyleCount += 1;
      } else {
        skippedCount += 1;
      }
    }
  }

  if (importedPromptCount === 0 && importedStyleCount === 0) {
    throw new Error("No valid prompts or custom styles were found in the bundle.");
  }

  return {
    library: {
      prompts: mergedPrompts,
      styles: mergedStyles
    },
    importedPromptCount,
    importedStyleCount,
    skippedCount
  };
}

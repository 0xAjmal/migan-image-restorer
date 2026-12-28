import type { UserMetadataOverrides } from "./imageMetadata";

export interface AttributionPreset {
  id: string;
  name: string;
  tags: UserMetadataOverrides;
  createdAt: number;
  updatedAt: number;
}

export const ATTRIBUTION_PRESETS_STORAGE_KEY = "kroma.attributionPresets.v1";
export const MAX_ATTRIBUTION_PRESETS = 50;
const PRESETS_CHANGED_EVENT = "kroma:attribution-presets-changed";

function cleanString(value: unknown, maxLen = 512): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, maxLen);
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanKeywords(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().slice(0, 120);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 64) break;
  }
  return out.length > 0 ? out : undefined;
}

export function sanitizePresetTags(tags: UserMetadataOverrides | undefined): UserMetadataOverrides {
  if (!tags || typeof tags !== "object") return {};
  const result: UserMetadataOverrides = {};
  const creator = cleanString(tags.creator, 256);
  const copyright = cleanString(tags.copyright, 256);
  const caption = cleanString(tags.caption, 1024);
  const dateTaken = cleanString(tags.dateTaken, 64);
  const keywords = cleanKeywords(tags.keywords);

  if (creator) result.creator = creator;
  if (copyright) result.copyright = copyright;
  if (caption) result.caption = caption;
  if (dateTaken) result.dateTaken = dateTaken;
  if (keywords) result.keywords = keywords;
  return result;
}

function isValidPreset(raw: unknown): raw is AttributionPreset {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Partial<AttributionPreset>;
  return (
    typeof obj.id === "string" &&
    obj.id.trim().length > 0 &&
    typeof obj.name === "string" &&
    obj.name.trim().length > 0 &&
    Boolean(obj.tags && typeof obj.tags === "object")
  );
}

function emitPresetsChanged(): void {
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    window.dispatchEvent(new CustomEvent(PRESETS_CHANGED_EVENT));
  }
}

export function loadAttributionPresets(): AttributionPreset[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(ATTRIBUTION_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seenIds = new Set<string>();
    const presets: AttributionPreset[] = [];
    for (const entry of parsed) {
      if (!isValidPreset(entry)) continue;
      if (seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      const now = Date.now();
      presets.push({
        id: entry.id,
        name: entry.name.trim().slice(0, 80),
        tags: sanitizePresetTags(entry.tags),
        createdAt: typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt) ? entry.createdAt : now,
        updatedAt: typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) ? entry.updatedAt : now
      });
      if (presets.length >= MAX_ATTRIBUTION_PRESETS) break;
    }
    return presets;
  } catch {
    return [];
  }
}

export function saveAttributionPresets(presets: AttributionPreset[]): AttributionPreset[] {
  const normalized = presets.slice(0, MAX_ATTRIBUTION_PRESETS).map(preset => ({
    ...preset,
    name: preset.name.trim().slice(0, 80),
    tags: sanitizePresetTags(preset.tags)
  }));
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(ATTRIBUTION_PRESETS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }
  emitPresetsChanged();
  return normalized;
}

function generatePresetId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `attr-${crypto.randomUUID()}`;
  }
  return `attr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createAttributionPreset(
  name: string,
  tags: UserMetadataOverrides
): { preset: AttributionPreset; presets: AttributionPreset[] } {
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) {
    throw new Error("Preset name cannot be empty.");
  }
  const existing = loadAttributionPresets();
  const now = Date.now();
  const preset: AttributionPreset = {
    id: generatePresetId(),
    name: cleanName,
    tags: sanitizePresetTags(tags),
    createdAt: now,
    updatedAt: now
  };
  const next = saveAttributionPresets([preset, ...existing]);
  return { preset, presets: next };
}

export function updateAttributionPreset(
  id: string,
  patch: { name?: string; tags?: UserMetadataOverrides }
): { preset: AttributionPreset | null; presets: AttributionPreset[] } {
  const existing = loadAttributionPresets();
  let updated: AttributionPreset | null = null;
  const nextList = existing.map(item => {
    if (item.id !== id) return item;
    const nextName =
      patch.name !== undefined ? patch.name.trim().slice(0, 80) || item.name : item.name;
    const nextTags = patch.tags !== undefined ? sanitizePresetTags(patch.tags) : item.tags;
    updated = {
      ...item,
      name: nextName,
      tags: nextTags,
      updatedAt: Date.now()
    };
    return updated;
  });
  const saved = updated ? saveAttributionPresets(nextList) : existing;
  return { preset: updated, presets: saved };
}

export function deleteAttributionPreset(id: string): AttributionPreset[] {
  const existing = loadAttributionPresets();
  const next = existing.filter(item => item.id !== id);
  if (next.length === existing.length) return existing;
  return saveAttributionPresets(next);
}

export function tagsMatchPreset(
  a: UserMetadataOverrides | undefined,
  b: UserMetadataOverrides | undefined
): boolean {
  const na = sanitizePresetTags(a);
  const nb = sanitizePresetTags(b);
  if (
    (na.creator ?? "") !== (nb.creator ?? "") ||
    (na.copyright ?? "") !== (nb.copyright ?? "") ||
    (na.caption ?? "") !== (nb.caption ?? "") ||
    (na.dateTaken ?? "") !== (nb.dateTaken ?? "")
  ) {
    return false;
  }
  const ka = na.keywords ?? [];
  const kb = nb.keywords ?? [];
  if (ka.length !== kb.length) return false;
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return false;
  }
  return true;
}

export function subscribeAttributionPresets(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const handleCustom = () => onChange();
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === ATTRIBUTION_PRESETS_STORAGE_KEY) {
      onChange();
    }
  };
  window.addEventListener(PRESETS_CHANGED_EVENT, handleCustom);
  window.addEventListener("storage", handleStorage);
  return () => {
    window.removeEventListener(PRESETS_CHANGED_EVENT, handleCustom);
    window.removeEventListener("storage", handleStorage);
  };
}

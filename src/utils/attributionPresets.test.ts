import { beforeEach, describe, expect, it } from "vitest";
import {
  ATTRIBUTION_PRESETS_STORAGE_KEY,
  createAttributionPreset,
  deleteAttributionPreset,
  loadAttributionPresets,
  tagsMatchPreset,
  updateAttributionPreset
} from "./attributionPresets";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  key(index: number): string | null {
    return Array.from(this.map.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe("attributionPresets", () => {
  beforeEach(() => {
    const store = new MemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: store,
      configurable: true,
      writable: true
    });
  });

  it("creates, loads, updates, and deletes named attribution presets", () => {
    expect(loadAttributionPresets()).toEqual([]);

    const { preset, presets } = createAttributionPreset("  Studio Archive  ", {
      creator: "Maya Lin Studio",
      copyright: "© 2026 Maya Lin Studio",
      caption: "Restored neon street scan",
      dateTaken: "1998-06-14 15:30",
      keywords: ["archival", "neon", "Archival", "  street "]
    });

    expect(preset.name).toBe("Studio Archive");
    expect(preset.tags.keywords).toEqual(["archival", "neon", "street"]);
    expect(presets).toHaveLength(1);
    expect(loadAttributionPresets()).toHaveLength(1);

    const updated = updateAttributionPreset(preset.id, {
      name: "Studio Archive v2",
      tags: {
        creator: "Maya Lin Studio",
        copyright: "© 2027 Maya Lin Studio"
      }
    });

    expect(updated.preset?.name).toBe("Studio Archive v2");
    expect(updated.preset?.tags.copyright).toBe("© 2027 Maya Lin Studio");
    expect(loadAttributionPresets()[0].name).toBe("Studio Archive v2");

    const afterDelete = deleteAttributionPreset(preset.id);
    expect(afterDelete).toHaveLength(0);
    expect(loadAttributionPresets()).toHaveLength(0);
  });

  it("rejects empty preset names and tolerates corrupted storage", () => {
    expect(() => createAttributionPreset("   ", { creator: "Test" })).toThrow();

    localStorage.setItem(ATTRIBUTION_PRESETS_STORAGE_KEY, "{not valid json");
    expect(loadAttributionPresets()).toEqual([]);
  });

  it("compares tags accurately via tagsMatchPreset", () => {
    expect(
      tagsMatchPreset(
        { creator: "Alice", keywords: ["a", "b"] },
        { creator: " Alice ", keywords: ["a", "b"] }
      )
    ).toBe(true);
    expect(
      tagsMatchPreset(
        { creator: "Alice", keywords: ["a", "b"] },
        { creator: "Bob", keywords: ["a", "b"] }
      )
    ).toBe(false);
  });
});

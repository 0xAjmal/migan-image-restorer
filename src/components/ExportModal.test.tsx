import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ExportModal,
  createDefaultExportModalState,
  isDefaultExportModalState
} from "./ExportModal";
import { DEFAULT_EXPORT_PREFS, EXPORT_PREFS_STORAGE_KEY } from "../utils/exportPrefs";
import type { ExtractedMetadata } from "../utils/imageMetadata";

function makeCanvas(width: number, height: number): HTMLCanvasElement {
  return { width, height } as HTMLCanvasElement;
}

function stubLocalStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const localStorageMock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
  vi.stubGlobal("window", { localStorage: localStorageMock });
}

const GPS_METADATA: ExtractedMetadata = {
  sourceFormat: "image/jpeg",
  totalBytes: 2048,
  summary: {
    camera: "Nikon Z8",
    dateTaken: "2026:03:10 14:22:00",
    colorProfile: "sRGB",
    attribution: "",
    hasGps: true,
    hasExif: true,
    hasIptc: false,
    hasIcc: false,
    hasXmp: false
  }
};

describe("ExportModal default-state comparison and reset helpers", () => {
  it("recognizes baseline default state and flags divergence on every single-file export control", () => {
    const base = createDefaultExportModalState(1200, 800);
    expect(isDefaultExportModalState(base, 1200, 800)).toBe(true);

    expect(
      isDefaultExportModalState(
        { ...base, prefs: { ...DEFAULT_EXPORT_PREFS, format: "image/webp" } },
        1200,
        800
      )
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, avifSpeed: "smallest" }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, selectedPreset: "1" }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, unit: "in" }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, dpi: 300 }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, dpiMode: "custom" }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, hasExplicitDpi: true }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, width: 1000 }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, height: 600 }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, lockAspect: false }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, metadataPolicy: "preserve_all" }, 1200, 800)
    ).toBe(false);
    expect(
      isDefaultExportModalState({ ...base, outputMode: "compare" }, 1200, 800)
    ).toBe(false);
  });
});

describe("ExportModal markup", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders PNG target-size guidance listing JPEG, WebP, and AVIF and disables Reset defaults when at defaults", () => {
    stubLocalStorage();
    const html = renderToStaticMarkup(
      <ExportModal
        sourceCanvas={makeCanvas(1200, 800)}
        defaultName="cutout.png"
        onClose={() => {}}
      />
    );

    expect(html).toContain(
      "Lossless PNG does not support size limits. Switch to JPEG, WebP, or AVIF."
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reset defaults<\/button>/);
  });

  it("enables Reset defaults when non-persisted controls such as metadataPolicy diverge from defaults", () => {
    stubLocalStorage();
    const html = renderToStaticMarkup(
      <ExportModal
        sourceCanvas={makeCanvas(1200, 800)}
        defaultName="photo.png"
        metadata={GPS_METADATA}
        metadataPolicy="preserve_all"
        onClose={() => {}}
      />
    );

    expect(html).toMatch(/<button[^>]*>Reset defaults<\/button>/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Reset defaults<\/button>/);
  });

  it("displays effective white background for JPEG while preserving transparent intent in prefs", () => {
    stubLocalStorage({
      [EXPORT_PREFS_STORAGE_KEY]: JSON.stringify({
        ...DEFAULT_EXPORT_PREFS,
        format: "image/jpeg",
        bgMode: "transparent"
      })
    });

    const html = renderToStaticMarkup(
      <ExportModal
        sourceCanvas={makeCanvas(1200, 800)}
        defaultName="cutout.png"
        onClose={() => {}}
      />
    );

    expect(html).toContain(
      "JPEG does not support transparency. Transparent areas use a solid fill."
    );
    expect(html).toContain('<option value="white" selected="">White</option>');
  });

  it("shows AVIF stripped GPS and no-DPI-header readouts in MetadataInspector even under preserve_all", () => {
    stubLocalStorage({
      [EXPORT_PREFS_STORAGE_KEY]: JSON.stringify({
        ...DEFAULT_EXPORT_PREFS,
        format: "image/avif"
      })
    });

    const html = renderToStaticMarkup(
      <ExportModal
        sourceCanvas={makeCanvas(1200, 800)}
        defaultName="photo.jpg"
        metadata={GPS_METADATA}
        metadataPolicy="preserve_all"
        onClose={() => {}}
      />
    );

    expect(html).toContain("GPS detected (will be stripped)");
    expect(html).toContain("72 DPI (no DPI header)");
  });
});

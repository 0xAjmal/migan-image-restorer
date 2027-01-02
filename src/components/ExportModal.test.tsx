import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SPLIT_PCT, type ComparisonExportOptions } from "../utils/comparisonExport";
import { DEFAULT_EXPORT_PREFS, EXPORT_PREFS_STORAGE_KEY } from "../utils/exportPrefs";
import type { ExtractedMetadata } from "../utils/imageMetadata";
import {
  ExportModal,
  SPLIT_COMMIT_DEBOUNCE_MS,
  createDefaultExportModalState,
  createSplitCommitController,
  isDefaultExportModalState,
  resolveEffectiveSplitPct,
  syncComparisonCanvasSlot,
  type ComparisonCanvasSlot
} from "./ExportModal";

function makeCanvas(width = 3840, height = 2160): HTMLCanvasElement {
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

describe("ExportModal split slider commit deferral", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("defers composeComparisonCanvas and cache clearing across 60 rapid pointer drag ticks until release", () => {
    const originalCanvas = makeCanvas(3840, 2160);
    const sourceCanvas = makeCanvas(3840, 2160);
    const slot: ComparisonCanvasSlot = { canvas: null, inputs: null };
    const clearCache = vi.fn();
    const composeMock = vi.fn(
      (_before: HTMLCanvasElement, _after: HTMLCanvasElement, opts: ComparisonExportOptions) => {
        const out = makeCanvas(3840, 2160) as HTMLCanvasElement & { __splitPct?: number };
        out.__splitPct = opts.splitPct;
        return out;
      }
    );

    const liveUpdates: number[] = [];
    const committedUpdates: number[] = [];

    // Initial composition at 50%
    const initialSync = syncComparisonCanvasSlot(
      slot,
      {
        originalCanvas,
        sourceCanvas,
        layout: "split",
        splitPct: 50,
        showLabels: true,
        bgColor: "transparent"
      },
      { clear: clearCache },
      composeMock
    );
    expect(initialSync.composed).toBe(true);
    composeMock.mockClear();
    clearCache.mockClear();

    const controller = createSplitCommitController({
      initialSplitPct: 50,
      onLiveChange: pct => {
        liveUpdates.push(pct);
      },
      onCommit: committedPct => {
        committedUpdates.push(committedPct);
        syncComparisonCanvasSlot(
          slot,
          {
            originalCanvas,
            sourceCanvas,
            layout: "split",
            splitPct: resolveEffectiveSplitPct("split", committedPct),
            showLabels: true,
            bgColor: "transparent"
          },
          { clear: clearCache },
          composeMock
        );
      }
    });

    // Simulate pointer down + 60 rapid slider ticks (10% -> 69%)
    controller.handlePointerDown();
    expect(controller.isDragging).toBe(true);

    for (let i = 0; i < 60; i++) {
      controller.handleChange(10 + i);
    }

    expect(liveUpdates).toHaveLength(60);
    expect(liveUpdates[liveUpdates.length - 1]).toBe(69);
    expect(controller.liveSplitPct).toBe(69);
    expect(controller.committedSplitPct).toBe(50);
    expect(committedUpdates).toHaveLength(0);
    expect(composeMock).not.toHaveBeenCalled();
    expect(clearCache).not.toHaveBeenCalled();

    // Release pointer -> commits once
    controller.commitNow();
    expect(controller.isDragging).toBe(false);
    expect(controller.committedSplitPct).toBe(69);
    expect(committedUpdates).toEqual([69]);
    expect(composeMock).toHaveBeenCalledTimes(1);
    expect(composeMock.mock.calls[0][2].splitPct).toBe(69);
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(initialSync.canvas.width).toBe(0);
    expect(initialSync.canvas.height).toBe(0);

    // Duplicate pointerup/blur commit is a no-op
    controller.commitNow();
    expect(composeMock).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledTimes(1);
  });

  it("debounces keyboard changes by 150ms and flushes immediately when export runs before debounce finishes", () => {
    vi.useFakeTimers();

    const originalCanvas = makeCanvas(1920, 1080);
    const sourceCanvas = makeCanvas(1920, 1080);
    const slot: ComparisonCanvasSlot = { canvas: null, inputs: null };
    const clearCache = vi.fn();
    const composeMock = vi.fn(
      (_before: HTMLCanvasElement, _after: HTMLCanvasElement, opts: ComparisonExportOptions) => {
        const out = makeCanvas(1920, 1080) as HTMLCanvasElement & { __splitPct?: number };
        out.__splitPct = opts.splitPct;
        return out;
      }
    );

    // Initial composition at 50%
    syncComparisonCanvasSlot(
      slot,
      {
        originalCanvas,
        sourceCanvas,
        layout: "split",
        splitPct: 50,
        showLabels: true,
        bgColor: "#ffffff"
      },
      { clear: clearCache },
      composeMock
    );
    composeMock.mockClear();
    clearCache.mockClear();

    let committedState = 50;
    const controller = createSplitCommitController({
      initialSplitPct: 50,
      onLiveChange: () => {},
      onCommit: next => {
        committedState = next;
      }
    });

    // Keyboard arrow increments without pointer drag
    controller.handleChange(60);
    vi.advanceTimersByTime(50);
    controller.handleChange(78);
    vi.advanceTimersByTime(SPLIT_COMMIT_DEBOUNCE_MS - 50);

    // Still within debounce window -> not yet committed or composed
    expect(committedState).toBe(50);
    expect(composeMock).not.toHaveBeenCalled();

    // User triggers Export / Copy PNG before the 150ms debounce finishes
    const flush = controller.flushForExport();
    expect(flush).toEqual({ flushed: true, splitPct: 78 });
    expect(committedState).toBe(78);

    const flushed = syncComparisonCanvasSlot(
      slot,
      {
        originalCanvas,
        sourceCanvas,
        layout: "split",
        splitPct: flush.splitPct,
        showLabels: true,
        bgColor: "#ffffff"
      },
      { clear: clearCache },
      composeMock
    );
    expect(flushed.composed).toBe(true);
    expect((flushed.canvas as HTMLCanvasElement & { __splitPct?: number }).__splitPct).toBe(78);
    expect(composeMock).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledTimes(1);

    // Advancing past the original debounce window + React effect re-running with committedState=78 must NOT double-compose
    vi.advanceTimersByTime(SPLIT_COMMIT_DEBOUNCE_MS * 2);
    const effectSync = syncComparisonCanvasSlot(
      slot,
      {
        originalCanvas,
        sourceCanvas,
        layout: "split",
        splitPct: resolveEffectiveSplitPct("split", committedState),
        showLabels: true,
        bgColor: "#ffffff"
      },
      { clear: clearCache },
      composeMock
    );
    expect(effectSync.composed).toBe(false);
    expect(effectSync.canvas).toBe(flushed.canvas);
    expect(composeMock).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledTimes(1);
  });

  it("commits debounced keyboard updates after 150ms and cancels pending timers on unmount or layout change", () => {
    vi.useFakeTimers();

    const onCommit = vi.fn();
    const controller = createSplitCommitController({
      initialSplitPct: 50,
      onLiveChange: () => {},
      onCommit
    });

    // Normal keyboard update commits after 150ms
    controller.handleChange(62);
    vi.advanceTimersByTime(SPLIT_COMMIT_DEBOUNCE_MS - 1);
    expect(onCommit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith(62);

    // Pending timer cancelled on unmount does not fire stale commit
    controller.handleChange(80);
    controller.cancelPending(false);
    vi.advanceTimersByTime(SPLIT_COMMIT_DEBOUNCE_MS * 2);
    expect(onCommit).toHaveBeenCalledTimes(1);

    // Effective split pct is DEFAULT_SPLIT_PCT for non-split layouts
    expect(resolveEffectiveSplitPct("side-by-side", 80)).toBe(DEFAULT_SPLIT_PCT);
    expect(resolveEffectiveSplitPct("stacked", 80)).toBe(DEFAULT_SPLIT_PCT);
    expect(resolveEffectiveSplitPct("split", 80)).toBe(80);
  });

  it("renders ExportModal cleanly with initial split settings", () => {
    const html = renderToStaticMarkup(
      <ExportModal
        sourceCanvas={makeCanvas(1200, 800)}
        originalBlob={new Blob(["orig"], { type: "image/png" })}
        initialCompareActive
        initialCompareLayout="slider"
        initialSplitPct={65}
        defaultName="photo.png"
        onClose={() => {}}
      />
    );

    expect(html).toContain("Export Image");
    expect(html).toContain("Before / After");
  });
});

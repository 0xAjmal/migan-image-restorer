import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  applyDownloadedModelToInspection,
  DEFAULT_TRIGGER_TITLE,
  formatClearAllPrompt,
  formatDownloadAllLabel,
  formatTriggerDownloadSummary,
  ModelCachePopover,
  resolvePopoverEscapeAction,
  runBatchModelDownload
} from "./ModelCachePopover";
import {
  MODEL_CACHE_NAME,
  MODEL_CATALOG,
  MODEL_CATALOG_LIST,
  type ModelCacheInspection
} from "../utils/modelCache";

describe("ModelCachePopover helpers", () => {
  it("returns null trigger summary when no download is active", () => {
    expect(formatTriggerDownloadSummary(null, null, false)).toBeNull();
  });

  it("formats single-model determinate and indeterminate download badges and labels", () => {
    const determinate = formatTriggerDownloadSummary(
      { key: "cutout", loaded: 18_612_386, total: 44_315_205, statusText: "Downloading…" },
      null,
      false
    );
    expect(determinate).toEqual({
      badgeText: "Downloading 42%",
      pct: 42,
      ariaLabel: `Engine & Models — Downloading ${MODEL_CATALOG.cutout.name} (42%)`,
      title: `Engine & Models — Downloading ${MODEL_CATALOG.cutout.name} (42%)`
    });

    const indeterminate = formatTriggerDownloadSummary(
      { key: "denoise", loaded: 0, total: 0, statusText: "Downloading…" },
      null,
      false
    );
    expect(indeterminate).toEqual({
      badgeText: "Downloading…",
      pct: null,
      ariaLabel: `Engine & Models — Downloading ${MODEL_CATALOG.denoise.name}`,
      title: `Engine & Models — Downloading ${MODEL_CATALOG.denoise.name}`
    });
    const indeterminateWithBytes = formatTriggerDownloadSummary(
      { key: "denoise", loaded: 12 * 1024 * 1024, total: 0, statusText: "Downloading…" },
      null,
      false
    );
    expect(indeterminateWithBytes).toEqual({
      badgeText: "Downloading… (12.0 MB)",
      pct: null,
      ariaLabel: `Engine & Models — Downloading ${MODEL_CATALOG.denoise.name} (12.0 MB)`,
      title: `Engine & Models — Downloading ${MODEL_CATALOG.denoise.name} (12.0 MB)`
    });
  });

  it("formats multi-model bulk download badges with step count and percentage", () => {
    const bulkDeterminate = formatTriggerDownloadSummary(
      { key: "cutout", loaded: 18_612_386, total: 44_315_205, statusText: "Downloading…" },
      { current: 2, total: 9 },
      true
    );
    expect(bulkDeterminate).toEqual({
      badgeText: "2/9 · 42%",
      pct: 42,
      ariaLabel: `Engine & Models — Downloading ${MODEL_CATALOG.cutout.name} (2 of 9, 42%)`,
      title: `Engine & Models — Downloading ${MODEL_CATALOG.cutout.name} (2 of 9, 42%)`
    });

    const bulkIndeterminate = formatTriggerDownloadSummary(
      null,
      { current: 3, total: 9 },
      true
    );
    expect(bulkIndeterminate).toEqual({
      badgeText: "3/9",
      pct: null,
      ariaLabel: "Engine & Models — Downloading AI models (3 of 9)",
      title: "Engine & Models — Downloading AI models (3 of 9)"
    });

    const bulkIndeterminateBytes = formatTriggerDownloadSummary(
      { key: "denoise", loaded: 5 * 1024 * 1024, total: 0, statusText: "Downloading…" },
      { current: 3, total: 9 },
      true
    );
    expect(bulkIndeterminateBytes).toEqual({
      badgeText: "3/9 · 5.0 MB",
      pct: null,
      ariaLabel: `Engine & Models — Downloading ${MODEL_CATALOG.denoise.name} (3 of 9, 5.0 MB)`,
      title: `Engine & Models — Downloading ${MODEL_CATALOG.denoise.name} (3 of 9, 5.0 MB)`
    });
  });

  it("formats Download all label, title, and aria-label with uncached count and total MB", () => {
    expect(formatDownloadAllLabel(9, 308_242_449, false)).toEqual({
      label: "Download all (9 · ~294.0 MB)",
      title: "Download all 9 uncached models (~294.0 MB)",
      ariaLabel: "Download all 9 uncached models (~294.0 MB)"
    });
    expect(formatDownloadAllLabel(1, 28_079_181, false)).toEqual({
      label: "Download all (1 · ~26.8 MB)",
      title: "Download all 1 uncached model (~26.8 MB)",
      ariaLabel: "Download all 1 uncached model (~26.8 MB)"
    });
    expect(formatDownloadAllLabel(0, 0, false)).toEqual({
      label: "Download all",
      title: "All AI models are already cached",
      ariaLabel: "Download all"
    });
    expect(formatDownloadAllLabel(5, 100_000_000, true)).toEqual({
      label: "Downloading…",
      title: "Downloading remaining AI models",
      ariaLabel: "Downloading remaining AI models"
    });
  });

  it("formats inline Clear all confirmation prompts with singular/plural count and total size", () => {
    expect(formatClearAllPrompt(1, 28 * 1024 * 1024)).toBe("Clear 1 cached model (28.0 MB)?");
    expect(formatClearAllPrompt(2, 70 * 1024 * 1024)).toBe("Clear 2 cached models (70.0 MB)?");
    expect(formatClearAllPrompt(3, 0)).toBe("Clear 3 cached models?");
  });

  it("cancels active confirmation on first Escape and closes popover when no confirmation is active", () => {
    expect(resolvePopoverEscapeAction("migan")).toBe("cancel-confirm");
    expect(resolvePopoverEscapeAction("all")).toBe("cancel-confirm");
    expect(resolvePopoverEscapeAction(null)).toBe("close-popover");
  });

  it("updates inspection incrementally after each downloaded model without drifting totalCachedBytes", () => {
    const initial: ModelCacheInspection = {
      supported: true,
      entries: MODEL_CATALOG_LIST.map(entry => ({
        key: entry.key,
        name: entry.name,
        description: entry.description,
        displayName: entry.displayName,
        taskSummary: entry.taskSummary,
        technicalName: entry.technicalName,
        approxSize: entry.approxSize,
        label: entry.label,
        url: entry.url,
        maxBytes: entry.maxBytes,
        status: "uncached",
        cached: false,
        sizeBytes: null,
        assetCount: entry.assets.length,
        cachedAssetCount: 0,
        assets: entry.assets.map(asset => ({
          localFile: asset.localFile,
          url: asset.url,
          label: asset.label,
          maxBytes: asset.maxBytes,
          cached: false,
          sizeBytes: null
        }))
      })),
      totalCachedBytes: 0
    };

    const afterMigan = applyDownloadedModelToInspection(initial, "migan", 28_079_181);
    expect(afterMigan?.entries.find(e => e.key === "migan")).toMatchObject({
      cached: true,
      sizeBytes: 28_079_181
    });
    expect(afterMigan?.totalCachedBytes).toBe(28_079_181);

    const afterSpan2x = applyDownloadedModelToInspection(afterMigan, "span2x", 1_659_067);
    expect(afterSpan2x?.entries.find(e => e.key === "span2x")).toMatchObject({
      cached: true,
      sizeBytes: 1_659_067
    });
    expect(afterSpan2x?.totalCachedBytes).toBe(28_079_181 + 1_659_067);

    // Re-applying with the same key replaces its byte count rather than double-counting.
    const afterRedownload = applyDownloadedModelToInspection(afterSpan2x, "span2x", 1_659_067);
    expect(afterRedownload?.totalCachedBytes).toBe(28_079_181 + 1_659_067);
    expect(applyDownloadedModelToInspection(null, "migan", 100)).toBeNull();
  });

  it("downloads all uncached models with suppressCacheRefresh, updates state incrementally, and runs only 1 reconciliation refresh", async () => {
    let inspection: ModelCacheInspection | null = {
      supported: true,
      entries: MODEL_CATALOG_LIST.map(entry => ({
        key: entry.key,
        name: entry.name,
        description: entry.description,
        displayName: entry.displayName,
        taskSummary: entry.taskSummary,
        technicalName: entry.technicalName,
        approxSize: entry.approxSize,
        label: entry.label,
        url: entry.url,
        maxBytes: entry.maxBytes,
        status: "uncached",
        cached: false,
        sizeBytes: null,
        assetCount: entry.assets.length,
        cachedAssetCount: 0,
        assets: entry.assets.map(asset => ({
          localFile: asset.localFile,
          url: asset.url,
          label: asset.label,
          maxBytes: asset.maxBytes,
          cached: false,
          sizeBytes: null
        }))
      })),
      totalCachedBytes: 0
    };

    const refresh = vi.fn(async () => {});
    const onDownloadModel = vi.fn(
      async (
        key: keyof typeof MODEL_CATALOG,
        _onProgress: unknown,
        _options?: { suppressCacheRefresh?: boolean }
      ) => MODEL_CATALOG[key].maxBytes
    );
    const observedCounts: number[] = [];

    await runBatchModelDownload({
      entries: inspection.entries,
      isCancelled: () => false,
      onStep: () => {},
      onDownloadModel,
      onProgress: () => {},
      onModelDownloaded: (key, sizeBytes) => {
        // Refresh must not be called inside the per-model loop.
        expect(refresh).not.toHaveBeenCalled();
        inspection = applyDownloadedModelToInspection(inspection, key, sizeBytes);
        observedCounts.push(inspection!.entries.filter(e => e.cached).length);
      },
      onError: err => {
        throw err;
      },
      onFinally: async () => {
        await refresh();
      }
    });

    expect(onDownloadModel).toHaveBeenCalledTimes(MODEL_CATALOG_LIST.length);
    for (const call of onDownloadModel.mock.calls) {
      expect(call[2]).toEqual({ suppressCacheRefresh: true });
    }
    expect(observedCounts).toEqual(MODEL_CATALOG_LIST.map((_, index) => index + 1));
    const expectedTotal = MODEL_CATALOG_LIST.reduce((sum, entry) => sum + entry.maxBytes, 0);
    expect(inspection?.totalCachedBytes).toBe(expectedTotal);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("ModelCachePopover markup", () => {
  it("renders compact Engine & Models trigger button without raw cache key", () => {
    const html = renderToStaticMarkup(
      <ModelCachePopover
        busy={false}
        refreshToken={0}
        engine="wasm"
        webGpuSupported={false}
        onEngineChange={() => {}}
        procRes="2048"
        onProcResChange={() => {}}
        onClearModel={async () => {}}
        onClearAll={async () => {}}
        onDownloadModel={async () => {}}
        onCancelDownload={() => {}}
      />
    );

    expect(html).toContain("Engine &amp; Models");
    expect(html).toContain(`title="${DEFAULT_TRIGGER_TITLE}"`);
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).not.toContain(MODEL_CACHE_NAME);
    expect(html).not.toContain("models-trigger-badge");
  });

  it("renders MiniT2I and DreamLite2 as single logical rows with file counts, partial Resume+Clear actions, and filenames hidden until technical details are toggled", () => {
    const inspection: ModelCacheInspection = {
      supported: true,
      entries: [
        {
          ...MODEL_CATALOG.minit2i,
          status: "partial",
          cached: false,
          sizeBytes: 2_336_435,
          assetCount: MODEL_CATALOG.minit2i.assets.length,
          cachedAssetCount: 1,
          assets: MODEL_CATALOG.minit2i.assets.map((asset, idx) => ({
            localFile: asset.localFile,
            url: asset.url,
            label: asset.label,
            maxBytes: asset.maxBytes,
            cached: idx === 0,
            sizeBytes: idx === 0 ? asset.maxBytes : null
          }))
        },
        {
          ...MODEL_CATALOG.dreamlite2,
          status: "uncached",
          cached: false,
          sizeBytes: null,
          assetCount: MODEL_CATALOG.dreamlite2.assets.length,
          cachedAssetCount: 0,
          assets: MODEL_CATALOG.dreamlite2.assets.map(asset => ({
            localFile: asset.localFile,
            url: asset.url,
            label: asset.label,
            maxBytes: asset.maxBytes,
            cached: false,
            sizeBytes: null
          }))
        }
      ],
      totalCachedBytes: 2_336_435
    };

    const htmlDefault = renderToStaticMarkup(
      <ModelCachePopover
        busy={false}
        refreshToken={0}
        engine="wasm"
        webGpuSupported={false}
        onEngineChange={() => {}}
        procRes="2048"
        onProcResChange={() => {}}
        onClearModel={async () => {}}
        onClearAll={async () => {}}
        onDownloadModel={async () => {}}
        onCancelDownload={() => {}}
        initialOpen
        initialInspection={inspection}
      />
    );

    expect(htmlDefault).toContain("MiniT2I Generator (Default)");
    expect(htmlDefault).toContain("DreamLite2 Generator (Backup)");
    expect(htmlDefault).toContain("3 files");
    expect(htmlDefault).toContain("6 files");
    expect(htmlDefault).toContain("Partially cached (1/3)");
    expect(htmlDefault).toContain(">Resume</button>");
    expect(htmlDefault).toContain(">Clear</button>");
    expect(htmlDefault).toContain("Not cached");
    expect(htmlDefault).not.toContain("minit2i.onnx.data");

    const htmlTech = renderToStaticMarkup(
      <ModelCachePopover
        busy={false}
        refreshToken={0}
        engine="wasm"
        webGpuSupported={false}
        onEngineChange={() => {}}
        procRes="2048"
        onProcResChange={() => {}}
        onClearModel={async () => {}}
        onClearAll={async () => {}}
        onDownloadModel={async () => {}}
        onCancelDownload={() => {}}
        initialOpen
        initialInspection={inspection}
        initialShowTechnicalDetails
      />
    );

    expect(htmlTech).toContain("minit2i.onnx, minit2i.onnx.data, minit2i_vocab.json");
    expect(htmlTech).toContain("text_encoder.onnx");
  });
});

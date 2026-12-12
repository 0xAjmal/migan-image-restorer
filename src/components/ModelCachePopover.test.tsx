import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_TRIGGER_TITLE,
  formatClearAllPrompt,
  formatTriggerDownloadSummary,
  ModelCachePopover,
  resolvePopoverEscapeAction
} from "./ModelCachePopover";
import { MODEL_CACHE_NAME, MODEL_CATALOG } from "../utils/modelCache";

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
});

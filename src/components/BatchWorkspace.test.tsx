import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_BATCH_RECIPE, type BatchQueueItem } from "../utils/batchRunner";
import { BatchWorkspace } from "./BatchWorkspace";

function makeItem(id: string, name: string, status: BatchQueueItem["status"]): BatchQueueItem {
  const file = new File(["img"], name, { type: "image/png" });
  return {
    id,
    file,
    name,
    fileSize: file.size,
    width: 100,
    height: 100,
    thumbnailUrl: `blob:${id}`,
    status,
    progress: status === "processing" ? 40 : status === "done" ? 100 : 0,
    stageLabel: status,
    ...(status === "done"
      ? {
          outputBlob: new Blob(["out"], { type: "image/png" }),
          outputName: name,
          outputThumbnailUrl: `blob:out-${id}`
        }
      : {}),
    ...(status === "error" ? { error: "Decode failed" } : {})
  };
}

function renderWorkspace(
  items: BatchQueueItem[],
  overrides: { running?: boolean; busy?: boolean } = {}
): string {
  return renderToStaticMarkup(
    <BatchWorkspace
      items={items}
      recipe={DEFAULT_BATCH_RECIPE}
      presets={[]}
      activePresetId=""
      colorPresets={[]}
      engine="wasm"
      running={overrides.running ?? false}
      busy={overrides.busy ?? false}
      zipping={false}
      progressPct={null}
      etaLabel={null}
      onAddFiles={() => {}}
      onRemoveItem={() => {}}
      onRetryItem={() => {}}
      onRetryFailed={() => {}}
      onOpenInStudio={() => {}}
      onPreviewItem={async () => false}
      onClearQueue={() => {}}
      onRecipeChange={() => {}}
      onSelectPreset={() => {}}
      onSavePreset={() => {}}
      onDeletePreset={() => {}}
      onDownloadItem={() => {}}
      onRunBatch={() => {}}
      onCancelBatch={() => {}}
      onDownloadZip={() => {}}
      onOpenFilePicker={() => {}}
    />
  );
}

describe("BatchWorkspace Studio handoff and bulk retry", () => {
  it("renders Open in Studio on every non-processing row and omits it on processing rows", () => {
    const html = renderWorkspace([
      makeItem("1", "done.png", "done"),
      makeItem("2", "queued.png", "queued"),
      makeItem("3", "failed.png", "error"),
      makeItem("4", "cancelled.png", "cancelled"),
      makeItem("5", "active.png", "processing")
    ]);

    expect(html).toContain('aria-label="Open done.png in Studio"');
    expect(html).toContain('aria-label="Open queued.png in Studio"');
    expect(html).toContain('aria-label="Open failed.png in Studio"');
    expect(html).toContain('aria-label="Open cancelled.png in Studio"');
    expect(html).not.toContain('aria-label="Open active.png in Studio"');
  });

  it("renders Retry failed (N) whenever failedCount > 0 and omits it when failedCount === 0", () => {
    const htmlWithFailed = renderWorkspace([
      makeItem("1", "a.png", "error"),
      makeItem("2", "b.png", "error"),
      makeItem("3", "c.png", "done")
    ]);
    expect(htmlWithFailed).toContain("Retry failed (2)");

    const htmlWithoutFailed = renderWorkspace([
      makeItem("1", "c.png", "done"),
      makeItem("2", "d.png", "queued")
    ]);
    expect(htmlWithoutFailed).not.toContain("Retry failed");
  });

  it("disables Open in Studio and Retry failed while batch running or Studio inference is busy", () => {
    const items = [makeItem("1", "failed.png", "error")];

    for (const flags of [{ running: true, busy: false }, { running: false, busy: true }]) {
      const html = renderWorkspace(items, flags);
      const retryFailedTag = html.match(/<button\b[^>]*class="[^"]*\bbatch-retry-failed-btn\b[^"]*"[^>]*>/);
      const studioTag = html.match(/<button\b[^>]*class="[^"]*\bbatch-studio-btn\b[^"]*"[^>]*>/);
      expect(retryFailedTag?.[0]).toContain("disabled");
      expect(studioTag?.[0]).toContain("disabled");
    }
  });
});

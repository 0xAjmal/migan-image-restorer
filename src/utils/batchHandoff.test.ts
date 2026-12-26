import { describe, expect, it } from "vitest";
import type { BatchQueueItem } from "./batchRunner";
import { buildStudioBatchFilename, resolveBatchItemStudioFile } from "./batchHandoff";

function makeQueueItem(overrides: Partial<BatchQueueItem> = {}): BatchQueueItem {
  const sourceFile = new File(["source-bytes"], "photo.jpg", { type: "image/jpeg" });
  return {
    id: "batch-1",
    file: sourceFile,
    name: sourceFile.name,
    fileSize: sourceFile.size,
    width: 640,
    height: 480,
    thumbnailUrl: "blob:thumb-source",
    included: true,
    status: "queued",
    progress: 0,
    stageLabel: "Queued",
    ...overrides
  };
}

describe("resolveBatchItemStudioFile", () => {
  it("returns a File built from outputBlob when item is done and matches currentRecipeHash", async () => {
    const outputBlob = new Blob(["processed-png"], { type: "image/png" });
    const item = makeQueueItem({
      status: "done",
      outputBlob,
      outputName: "photo-restored.png",
      appliedRecipeHash: "hash-v1"
    });

    const result = resolveBatchItemStudioFile(item, "hash-v1");
    expect(result).not.toBe(item.file);
    expect(result.name).toBe("photo-restored.png");
    expect(result.type).toBe("image/png");
    expect(await result.text()).toBe("processed-png");
  });

  it("falls back to item.name when outputName is missing on a fresh completed item", () => {
    const outputBlob = new Blob(["processed-webp"], { type: "image/webp" });
    const item = makeQueueItem({
      status: "done",
      outputBlob,
      appliedRecipeHash: "hash-v1"
    });

    const result = resolveBatchItemStudioFile(item, "hash-v1");
    expect(result.name).toBe("photo.jpg");
    expect(result.type).toBe("image/webp");
  });

  it("returns the source file when a completed item is outdated", () => {
    const outputBlob = new Blob(["stale-output"], { type: "image/png" });
    const item = makeQueueItem({
      status: "done",
      outputBlob,
      outputName: "photo-restored.png",
      appliedRecipeHash: "hash-v1"
    });

    const result = resolveBatchItemStudioFile(item, "hash-v2");
    expect(result).toBe(item.file);
  });

  it("returns the source file for queued, error, and cancelled items", () => {
    for (const status of ["queued", "error", "cancelled"] as const) {
      const item = makeQueueItem({ status });
      expect(resolveBatchItemStudioFile(item, "hash-v1")).toBe(item.file);
    }
  });
});

describe("buildStudioBatchFilename", () => {
  it("replaces common image extensions with .png", () => {
    expect(buildStudioBatchFilename("portrait.jpg")).toBe("portrait.png");
    expect(buildStudioBatchFilename("scan.JPEG")).toBe("scan.png");
    expect(buildStudioBatchFilename("cutout.webp")).toBe("cutout.png");
    expect(buildStudioBatchFilename("already.png")).toBe("already.png");
  });

  it("handles blank or extension-less filenames safely", () => {
    expect(buildStudioBatchFilename("")).toBe("studio-image.png");
    expect(buildStudioBatchFilename("   ")).toBe("studio-image.png");
    expect(buildStudioBatchFilename("untitled")).toBe("untitled.png");
  });
});

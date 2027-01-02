import { describe, expect, it } from "vitest";
import {
  computeRecipeHash,
  DEFAULT_BATCH_RECIPE,
  inspectFilesForQueue,
  type BatchQueueItem
} from "./batchRunner";
import {
  computeBatchFilterCounts,
  computeVisibleBatchSelection,
  getBatchRunCandidates,
  getBatchZipExportPlan,
  isBatchItemIncluded,
  matchesBatchStatusFilter,
  pruneBatchSelection,
  restoreRemovedBatchItems,
  toggleBatchSelectionId,
  toggleVisibleBatchSelection
} from "./batchSelection";

function makeItem(
  id: string,
  overrides: Partial<BatchQueueItem> = {}
): BatchQueueItem {
  const file = new File(["img"], `${id}.png`, { type: "image/png" });
  return {
    id,
    file,
    name: `${id}.png`,
    fileSize: file.size,
    width: 100,
    height: 100,
    thumbnailUrl: `blob:${id}`,
    included: true,
    status: "queued",
    progress: 0,
    stageLabel: "Queued",
    ...overrides
  };
}

describe("batchSelection helpers", () => {
  it("defaults included to true when files enter the queue via inspectFilesForQueue", async () => {
    const okFile = new File(["a"], "ok.png", { type: "image/png" });
    const badFile = new File(["b"], "bad.png", { type: "image/png" });
    const items = await inspectFilesForQueue(
      [
        { id: "1", file: okFile },
        { id: "2", file: badFile }
      ],
      {
        inspectFile: async file => {
          if (file.name === "bad.png") throw new Error("Decode error");
          return { width: 200, height: 150, thumbnailUrl: "blob:ok" };
        }
      }
    );

    expect(items).toHaveLength(2);
    expect(items[0].included).toBe(true);
    expect(items[0].status).toBe("queued");
    expect(items[1].included).toBe(true);
    expect(items[1].status).toBe("error");
  });

  it("computes status filter counts and matches filter pills without mutating items", () => {
    const hash = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const items: BatchQueueItem[] = [
      makeItem("1", { status: "done", outputBlob: new Blob(["1"]), appliedRecipeHash: hash, included: true }),
      makeItem("2", { status: "done", outputBlob: new Blob(["2"]), appliedRecipeHash: hash, included: true }),
      makeItem("3", { status: "done", outputBlob: new Blob(["3"]), appliedRecipeHash: hash, included: true }),
      makeItem("4", { status: "queued", included: true }),
      makeItem("5", { status: "queued", included: false }),
      makeItem("6", { status: "error", error: "Decode failed", included: false })
    ];

    const counts = computeBatchFilterCounts(items);
    expect(counts).toEqual({
      all: 6,
      queued: 1,
      done: 3,
      failed: 1,
      skipped: 2,
      included: 4
    });

    expect(items.filter(i => matchesBatchStatusFilter(i, "all")).map(i => i.id)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6"
    ]);
    expect(items.filter(i => matchesBatchStatusFilter(i, "queued")).map(i => i.id)).toEqual(["4"]);
    expect(items.filter(i => matchesBatchStatusFilter(i, "done")).map(i => i.id)).toEqual([
      "1",
      "2",
      "3"
    ]);
    expect(items.filter(i => matchesBatchStatusFilter(i, "failed")).map(i => i.id)).toEqual(["6"]);
    expect(items.filter(i => matchesBatchStatusFilter(i, "skipped")).map(i => i.id)).toEqual([
      "5",
      "6"
    ]);
    expect(items.map(isBatchItemIncluded)).toEqual([true, true, true, true, false, false]);
  });

  it("scopes runBatch candidates to included pending/outdated items and leaves unchecked items untouched", () => {
    const hash = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const items = [
      makeItem("done-included", {
        status: "done",
        outputBlob: new Blob(["1"]),
        appliedRecipeHash: hash,
        included: true
      }),
      makeItem("queued-included", { status: "queued", included: true }),
      makeItem("outdated-included", {
        status: "done",
        outputBlob: new Blob(["2"]),
        appliedRecipeHash: "old-hash",
        included: true
      }),
      makeItem("queued-skipped", { status: "queued", included: false }),
      makeItem("outdated-skipped", {
        status: "done",
        outputBlob: new Blob(["3"]),
        appliedRecipeHash: "old-hash",
        included: false
      })
    ];

    const plan = getBatchRunCandidates(items, hash);
    expect(plan.includedItems.map(i => i.id)).toEqual([
      "done-included",
      "queued-included",
      "outdated-included"
    ]);
    expect(plan.pendingItems.map(i => i.id)).toEqual([
      "queued-included",
      "outdated-included"
    ]);
    expect(plan.shouldResetIncluded).toBe(false);

    // When all included items are up-to-date, shouldResetIncluded is true and unchecked items are excluded
    const allDonePlan = getBatchRunCandidates(
      [
        makeItem("done-1", { status: "done", outputBlob: new Blob(["1"]), appliedRecipeHash: hash, included: true }),
        makeItem("skipped-1", { status: "queued", included: false })
      ],
      hash
    );
    expect(allDonePlan.pendingItems).toEqual([]);
    expect(allDonePlan.shouldResetIncluded).toBe(true);
    expect(allDonePlan.includedItems.map(i => i.id)).toEqual(["done-1"]);

    // When zero items are included, nothing runs
    const nonePlan = getBatchRunCandidates(
      [makeItem("skipped-only", { status: "queued", included: false })],
      hash
    );
    expect(nonePlan.includedItems).toEqual([]);
    expect(nonePlan.pendingItems).toEqual([]);
    expect(nonePlan.shouldResetIncluded).toBe(false);
  });

  it("scopes downloadBatchZip outdated checks and ready outputs to included items only", () => {
    const hash = computeRecipeHash(DEFAULT_BATCH_RECIPE);
    const items = [
      makeItem("done-included", {
        status: "done",
        outputBlob: new Blob(["1"]),
        appliedRecipeHash: hash,
        included: true
      }),
      makeItem("done-skipped-outdated", {
        status: "done",
        outputBlob: new Blob(["2"]),
        appliedRecipeHash: "stale-hash",
        included: false
      }),
      makeItem("queued-skipped", { status: "queued", included: false })
    ];

    const plan = getBatchZipExportPlan(items, hash);
    expect(plan.hasOutdatedIncluded).toBe(false);
    expect(plan.readyItems.map(i => i.id)).toEqual(["done-included"]);

    // When an included item is outdated, hasOutdatedIncluded must be true
    const staleIncludedPlan = getBatchZipExportPlan(
      [
        makeItem("done-included-stale", {
          status: "done",
          outputBlob: new Blob(["1"]),
          appliedRecipeHash: "stale-hash",
          included: true
        })
      ],
      hash
    );
    expect(staleIncludedPlan.hasOutdatedIncluded).toBe(true);
  });

  it("restores bulk-removed items at their original indices with state intact and no duplicates", () => {
    const a = makeItem("a", { status: "done", outputThumbnailUrl: "blob:out-a", included: true });
    const b = makeItem("b", { status: "error", error: "Failed", included: true });
    const c = makeItem("c", { status: "queued", included: false });
    const d = makeItem("d", { status: "done", outputThumbnailUrl: "blob:out-d", included: true });

    // Suppose a (index 0) and c (index 2) were removed, leaving [b, d]
    const restored = restoreRemovedBatchItems(
      [b, d],
      [
        { item: c, index: 2 },
        { item: a, index: 0 }
      ]
    );
    expect(restored.map(i => i.id)).toEqual(["a", "b", "c", "d"]);
    expect(restored[0].outputThumbnailUrl).toBe("blob:out-a");
    expect(restored[2].included).toBe(false);

    // Calling restore again with an item already present should not duplicate
    const deduped = restoreRemovedBatchItems(restored, [{ item: a, index: 0 }]);
    expect(deduped.map(i => i.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("restores a single removed item at its original index with thumbnail and output intact", () => {
    const a = makeItem("a", { status: "done", thumbnailUrl: "blob:thumb-a", outputThumbnailUrl: "blob:out-a" });
    const b = makeItem("b", { status: "done", thumbnailUrl: "blob:thumb-b", outputThumbnailUrl: "blob:out-b", included: false });
    const c = makeItem("c", { status: "queued", thumbnailUrl: "blob:thumb-c" });

    // Remove single item b (index 1), leaving [a, c]
    const restored = restoreRemovedBatchItems([a, c], [{ item: b, index: 1 }]);
    expect(restored.map(i => i.id)).toEqual(["a", "b", "c"]);
    expect(restored[1].thumbnailUrl).toBe("blob:thumb-b");
    expect(restored[1].outputThumbnailUrl).toBe("blob:out-b");
    expect(restored[1].included).toBe(false);
  });

  it("decouples selection helpers from included state and scopes counts to visible items", () => {
    const items = [
      makeItem("1", { status: "queued", included: true }),
      makeItem("2", { status: "done", outputBlob: new Blob(["2"]), included: true }),
      makeItem("3", { status: "queued", included: false }),
      makeItem("4", { status: "error", error: "Decode failed", included: false }),
      makeItem("5", { status: "queued", included: false })
    ];

    // Toggle individual selection IDs without mutating item.included
    let selected = toggleBatchSelectionId([], "3");
    selected = toggleBatchSelectionId(selected, "4");
    expect(selected).toEqual(["3", "4"]);
    expect(items[2].included).toBe(false);
    expect(items[3].included).toBe(false);

    // On the Skipped tab (3 skipped items), 2 of 3 are selected: Include (2) and Remove (2) enabled, Skip (0)
    const skippedVisible = items.filter(item => matchesBatchStatusFilter(item, "skipped"));
    const skippedSelection = computeVisibleBatchSelection(skippedVisible, selected);
    expect(skippedSelection).toEqual({
      visibleSelectedIds: ["3", "4"],
      visibleSelectedCount: 2,
      allVisibleSelected: false,
      someVisibleSelected: true,
      includableSelectedIds: ["3", "4"],
      skippableSelectedIds: []
    });

    // Master checkbox on Skipped tab selects only visible skipped items, then deselects all
    const allSkippedSelected = toggleVisibleBatchSelection(selected, skippedVisible);
    expect(allSkippedSelected).toEqual(["3", "4", "5"]);
    expect(toggleVisibleBatchSelection(allSkippedSelected, skippedVisible)).toEqual([]);

    // Mixed selection on All tab reports exact affected counts for Include, Skip, and Remove
    const mixedSelection = computeVisibleBatchSelection(items, ["1", "2", "3"]);
    expect(mixedSelection).toEqual({
      visibleSelectedIds: ["1", "2", "3"],
      visibleSelectedCount: 3,
      allVisibleSelected: false,
      someVisibleSelected: true,
      includableSelectedIds: ["3"],
      skippableSelectedIds: ["1", "2"]
    });

    // Pruning removes hidden or deleted IDs and preserves reference when unchanged
    const failedVisibleIds = new Set(
      items.filter(item => matchesBatchStatusFilter(item, "failed")).map(item => item.id)
    );
    const prunedForFailed = pruneBatchSelection(["1", "3", "4", "missing"], failedVisibleIds);
    expect(prunedForFailed).toEqual(["4"]);
    expect(pruneBatchSelection(prunedForFailed, failedVisibleIds)).toBe(prunedForFailed);
  });
});

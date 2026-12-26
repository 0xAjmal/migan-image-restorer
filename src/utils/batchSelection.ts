import { isBatchItemOutdated, type BatchQueueItem } from "./batchRunner";

export type BatchStatusFilter = "all" | "queued" | "done" | "failed" | "skipped";

export interface BatchFilterCounts {
  all: number;
  queued: number;
  done: number;
  failed: number;
  skipped: number;
  included: number;
}

export interface BatchRemovedEntry {
  item: BatchQueueItem;
  index: number;
}

export interface BatchRunCandidates {
  includedItems: BatchQueueItem[];
  pendingItems: BatchQueueItem[];
  shouldResetIncluded: boolean;
}

export interface BatchZipExportPlan {
  hasOutdatedIncluded: boolean;
  readyItems: Array<BatchQueueItem & { outputBlob: Blob }>;
}

export function isBatchItemIncluded(item: Pick<BatchQueueItem, "included">): boolean {
  return item.included !== false;
}

export function matchesBatchStatusFilter(
  item: BatchQueueItem,
  filter: BatchStatusFilter
): boolean {
  const included = isBatchItemIncluded(item);
  switch (filter) {
    case "all":
      return true;
    case "queued":
      return included && (item.status === "queued" || item.status === "processing" || item.status === "cancelled");
    case "done":
      return item.status === "done" && Boolean(item.outputBlob);
    case "failed":
      return item.status === "error";
    case "skipped":
      return !included;
  }
}

export function computeBatchFilterCounts(items: readonly BatchQueueItem[]): BatchFilterCounts {
  let queued = 0;
  let done = 0;
  let failed = 0;
  let skipped = 0;
  let included = 0;

  for (const item of items) {
    const isIncluded = isBatchItemIncluded(item);
    if (isIncluded) {
      included += 1;
      if (item.status === "queued" || item.status === "processing" || item.status === "cancelled") {
        queued += 1;
      }
    } else {
      skipped += 1;
    }
    if (item.status === "done" && Boolean(item.outputBlob)) {
      done += 1;
    }
    if (item.status === "error") {
      failed += 1;
    }
  }

  return {
    all: items.length,
    queued,
    done,
    failed,
    skipped,
    included
  };
}

export function getBatchRunCandidates(
  items: readonly BatchQueueItem[],
  currentRecipeHash: string
): BatchRunCandidates {
  const includedItems = items.filter(isBatchItemIncluded);
  const pendingItems = includedItems.filter(
    item => item.status !== "done" || isBatchItemOutdated(item, currentRecipeHash)
  );
  return {
    includedItems,
    pendingItems,
    shouldResetIncluded: includedItems.length > 0 && pendingItems.length === 0
  };
}

export function getBatchZipExportPlan(
  items: readonly BatchQueueItem[],
  currentRecipeHash: string
): BatchZipExportPlan {
  const includedItems = items.filter(isBatchItemIncluded);
  const hasOutdatedIncluded = includedItems.some(item =>
    isBatchItemOutdated(item, currentRecipeHash)
  );
  const readyItems = includedItems.filter(
    (item): item is BatchQueueItem & { outputBlob: Blob } =>
      item.status === "done" && Boolean(item.outputBlob)
  );
  return {
    hasOutdatedIncluded,
    readyItems
  };
}

export function restoreRemovedBatchItems(
  currentItems: readonly BatchQueueItem[],
  removedEntries: readonly BatchRemovedEntry[]
): BatchQueueItem[] {
  if (removedEntries.length === 0) return [...currentItems];
  const next = [...currentItems];
  const existingIds = new Set(next.map(item => item.id));
  const sorted = [...removedEntries].sort((a, b) => a.index - b.index);
  for (const entry of sorted) {
    if (existingIds.has(entry.item.id)) continue;
    const insertAt = Math.max(0, Math.min(entry.index, next.length));
    next.splice(insertAt, 0, entry.item);
    existingIds.add(entry.item.id);
  }
  return next;
}

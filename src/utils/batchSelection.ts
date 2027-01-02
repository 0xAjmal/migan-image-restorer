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

export interface BatchVisibleSelection {
  visibleSelectedIds: string[];
  visibleSelectedCount: number;
  allVisibleSelected: boolean;
  someVisibleSelected: boolean;
  includableSelectedIds: string[];
  skippableSelectedIds: string[];
}

export function pruneBatchSelection(
  selectedIds: readonly string[],
  validIds: ReadonlySet<string>
): string[] {
  let changed = false;
  const seen = new Set<string>();
  const next: string[] = [];
  for (const id of selectedIds) {
    if (!validIds.has(id) || seen.has(id)) {
      changed = true;
      continue;
    }
    seen.add(id);
    next.push(id);
  }
  return changed ? next : (selectedIds as string[]);
}

export function toggleBatchSelectionId(
  selectedIds: readonly string[],
  id: string
): string[] {
  if (selectedIds.includes(id)) {
    return selectedIds.filter(existingId => existingId !== id);
  }
  return [...selectedIds, id];
}

export function toggleVisibleBatchSelection(
  selectedIds: readonly string[],
  visibleItems: readonly Pick<BatchQueueItem, "id">[]
): string[] {
  if (visibleItems.length === 0) return [];
  const selectedSet = new Set(selectedIds);
  const allVisibleSelected = visibleItems.every(item => selectedSet.has(item.id));
  if (allVisibleSelected) {
    return [];
  }
  return visibleItems.map(item => item.id);
}

export function computeVisibleBatchSelection(
  visibleItems: readonly BatchQueueItem[],
  selectedIds: readonly string[]
): BatchVisibleSelection {
  const selectedSet = new Set(selectedIds);
  const visibleSelectedIds: string[] = [];
  const includableSelectedIds: string[] = [];
  const skippableSelectedIds: string[] = [];

  for (const item of visibleItems) {
    if (!selectedSet.has(item.id)) continue;
    visibleSelectedIds.push(item.id);
    if (isBatchItemIncluded(item)) {
      skippableSelectedIds.push(item.id);
    } else {
      includableSelectedIds.push(item.id);
    }
  }

  const visibleSelectedCount = visibleSelectedIds.length;
  return {
    visibleSelectedIds,
    visibleSelectedCount,
    allVisibleSelected: visibleItems.length > 0 && visibleSelectedCount === visibleItems.length,
    someVisibleSelected: visibleSelectedCount > 0 && visibleSelectedCount < visibleItems.length,
    includableSelectedIds,
    skippableSelectedIds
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

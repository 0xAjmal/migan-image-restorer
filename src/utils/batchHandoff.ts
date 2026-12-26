import { isBatchItemOutdated, type BatchQueueItem } from "./batchRunner";
import { extractLeafFilename } from "./zipPackager";

/**
 * Resolves the File to open in Studio for a batch queue item.
 * Completed, up-to-date items hand off their processed outputBlob;
 * queued, outdated, cancelled, or failed items hand off their original source file.
 */
export function resolveBatchItemStudioFile(
  item: BatchQueueItem,
  currentRecipeHash: string
): File {
  const isFreshDone =
    item.status === "done" &&
    Boolean(item.outputBlob) &&
    !isBatchItemOutdated(item, currentRecipeHash);

  if (isFreshDone && item.outputBlob) {
    const fileName = extractLeafFilename(item.outputName || item.name);
    const mimeType = item.outputBlob.type || item.file.type || "image/png";
    return new File([item.outputBlob], fileName, { type: mimeType });
  }

  return item.file;
}

/**
 * Builds a clean PNG filename when capturing the current Studio canvas into the batch queue.
 */
export function buildStudioBatchFilename(fileName: string): string {
  const trimmed = fileName.trim();
  if (!trimmed) return "studio-image.png";
  const withoutExt = trimmed.replace(/\.(png|jpe?g|webp|bmp|gif|avif|kroma)$/i, "");
  const stem = withoutExt.trim() || "studio-image";
  return `${stem}.png`;
}

import { releaseCanvas } from "./comparisonExport";

export const COLLAGE_CLEAR_UNDO_MS = 8000;

export interface CollageUndoItemLike {
  id: string;
  thumbUrl: string;
}

export interface CollageClearUndoSnapshot<T extends CollageUndoItemLike = CollageUndoItemLike> {
  id: number;
  items: T[];
  proxies: Map<string, HTMLCanvasElement>;
}

/**
 * Releases all retained proxy canvases and revokes all thumbnail object URLs
 * held by a pending Collage Clear All undo snapshot.
 */
export function releaseCollageUndoSnapshot<T extends CollageUndoItemLike>(
  snapshot: CollageClearUndoSnapshot<T>,
  revokeObjectURL: (url: string) => void = url => URL.revokeObjectURL(url)
): void {
  for (const proxy of snapshot.proxies.values()) {
    releaseCanvas(proxy);
  }
  snapshot.proxies.clear();
  for (const item of snapshot.items) {
    if (item.thumbUrl) {
      revokeObjectURL(item.thumbUrl);
    }
  }
}

import { canvasToBlob } from "./sessionStorage";

export type CanvasBlobEncoder = (
  canvas: HTMLCanvasElement,
  type?: string,
  quality?: number
) => Promise<Blob>;

export interface VersionedCanvasBlobCache {
  getCanvas(): HTMLCanvasElement | null;
  getVersion(): number;
  getCachedBlob(): Blob | undefined;
  set(nextCanvas: HTMLCanvasElement | null, seededBlob?: Blob): number;
  invalidate(): number;
  clear(): number;
  getOrEncode(type?: string): Promise<Blob | undefined>;
}

/**
 * Tracks a mutable HTMLCanvasElement reference alongside a monotonic version
 * counter and its last encoded Blob.
 *
 * - Every `set(...)` or `invalidate()` bumps `version`, ensuring in-place pixel
 *   mutations on the same canvas instance invalidate any cached blob.
 * - `getOrEncode(...)` snapshots `(canvas, version)` before awaiting the
 *   encoder and only stores the resulting blob if both still match afterwards,
 *   preventing mid-encode mutations from poisoning the cache.
 * - Clearing the canvas (`set(null)` / `clear()`) immediately drops any cached
 *   blob reference so memory can be reclaimed.
 */
export function createVersionedCanvasBlobCache(
  encode: CanvasBlobEncoder = canvasToBlob
): VersionedCanvasBlobCache {
  let canvas: HTMLCanvasElement | null = null;
  let version = 0;
  let blob: Blob | undefined;

  function getCanvas(): HTMLCanvasElement | null {
    return canvas;
  }

  function getVersion(): number {
    return version;
  }

  function getCachedBlob(): Blob | undefined {
    return canvas ? blob : undefined;
  }

  function set(nextCanvas: HTMLCanvasElement | null, seededBlob?: Blob): number {
    version += 1;
    canvas = nextCanvas;
    blob = nextCanvas ? seededBlob : undefined;
    return version;
  }

  function invalidate(): number {
    version += 1;
    blob = undefined;
    return version;
  }

  function clear(): number {
    return set(null);
  }

  async function getOrEncode(type: string = "image/png"): Promise<Blob | undefined> {
    const targetCanvas = canvas;
    const targetVersion = version;
    if (!targetCanvas) return undefined;
    if (blob !== undefined) return blob;

    const encoded = await encode(targetCanvas, type);
    if (canvas === targetCanvas && version === targetVersion) {
      blob = encoded;
    }
    return encoded;
  }

  return {
    getCanvas,
    getVersion,
    getCachedBlob,
    set,
    invalidate,
    clear,
    getOrEncode
  };
}

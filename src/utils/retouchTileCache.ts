import type { Rect } from "./maskRoi";

export const RETOUCH_TILE_SIZE = 128;

export interface TilePixelReader {
  readRect(x: number, y: number, w: number, h: number): Uint8ClampedArray;
}

/**
 * Creates a TilePixelReader backed by a 2D canvas context.
 * Only reads bounded tile rectangles via `getImageData(x, y, w, h)`.
 */
export function createCanvasTileReader(ctx: CanvasRenderingContext2D): TilePixelReader {
  return {
    readRect(x: number, y: number, w: number, h: number): Uint8ClampedArray {
      return ctx.getImageData(x, y, w, h).data;
    }
  };
}

/**
 * Creates a TilePixelReader backed by a flat RGBA buffer.
 * Useful for unit tests and benchmarks without requiring a DOM canvas.
 */
export function createBufferTileReader(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): TilePixelReader {
  return {
    readRect(x: number, y: number, w: number, h: number): Uint8ClampedArray {
      const out = new Uint8ClampedArray(w * h * 4);
      const clampedW = Math.max(0, Math.min(w, width - x));
      const clampedH = Math.max(0, Math.min(h, height - y));
      for (let row = 0; row < clampedH; row++) {
        const srcStart = ((y + row) * width + x) * 4;
        out.set(rgba.subarray(srcStart, srcStart + clampedW * 4), row * w * 4);
      }
      return out;
    }
  };
}

/**
 * Sparse 128x128 pixel tile cache for interactive retouch strokes (Clone Stamp / Healing Brush).
 *
 * - `preStrokeTiles` are populated lazily at most once per tile via bounded `reader.readRect` calls.
 * - `workingTiles` are lazily cloned from `preStrokeTiles` only for destination tiles actually modified.
 * - `maskAlphaTiles` are lazily zero-allocated only for destination tiles actually modified.
 */
export class RetouchTileCache {
  readonly width: number;
  readonly height: number;
  readonly tileSize: number;
  readonly tilesX: number;
  readonly tilesY: number;

  private readonly reader: TilePixelReader;
  private readonly preStrokeTiles = new Map<number, Uint8ClampedArray>();
  private readonly workingTiles = new Map<number, Uint8ClampedArray>();
  private readonly maskAlphaTiles = new Map<number, Uint8Array>();

  constructor(
    width: number,
    height: number,
    reader: TilePixelReader,
    tileSize: number = RETOUCH_TILE_SIZE
  ) {
    this.width = Math.max(0, Math.floor(width));
    this.height = Math.max(0, Math.floor(height));
    this.tileSize = Math.max(1, Math.floor(tileSize));
    this.tilesX = this.width > 0 ? Math.ceil(this.width / this.tileSize) : 0;
    this.tilesY = this.height > 0 ? Math.ceil(this.height / this.tileSize) : 0;
    this.reader = reader;
  }

  tileKey(tx: number, ty: number): number {
    return ty * this.tilesX + tx;
  }

  tileWidth(tx: number): number {
    return Math.min(this.tileSize, this.width - tx * this.tileSize);
  }

  tileHeight(ty: number): number {
    return Math.min(this.tileSize, this.height - ty * this.tileSize);
  }

  /**
   * Returns the immutable pre-stroke RGBA buffer for tile `(tx, ty)`.
   * Populates the tile at most once via a bounded `reader.readRect` call.
   */
  getPreStrokeTile(tx: number, ty: number): Uint8ClampedArray {
    const key = this.tileKey(tx, ty);
    let tile = this.preStrokeTiles.get(key);
    if (!tile) {
      const x0 = tx * this.tileSize;
      const y0 = ty * this.tileSize;
      const tw = this.tileWidth(tx);
      const th = this.tileHeight(ty);
      tile = this.reader.readRect(x0, y0, tw, th);
      this.preStrokeTiles.set(key, tile);
    }
    return tile;
  }

  /**
   * Returns the mutable working RGBA buffer for tile `(tx, ty)`, lazily cloning
   * the pre-stroke tile on first write.
   */
  getOrCreateWorkingTile(tx: number, ty: number): Uint8ClampedArray {
    const key = this.tileKey(tx, ty);
    let tile = this.workingTiles.get(key);
    if (!tile) {
      const pre = this.getPreStrokeTile(tx, ty);
      tile = new Uint8ClampedArray(pre);
      this.workingTiles.set(key, tile);
    }
    return tile;
  }

  /**
   * Returns the working RGBA buffer for tile `(tx, ty)` if already allocated, without allocating.
   */
  getWorkingTile(tx: number, ty: number): Uint8ClampedArray | undefined {
    return this.workingTiles.get(this.tileKey(tx, ty));
  }

  /**
   * Returns the per-pixel stroke mask alpha buffer for tile `(tx, ty)`, lazily allocating
   * a zeroed `Uint8Array` on first write.
   */
  getOrCreateMaskTile(tx: number, ty: number): Uint8Array {
    const key = this.tileKey(tx, ty);
    let tile = this.maskAlphaTiles.get(key);
    if (!tile) {
      const tw = this.tileWidth(tx);
      const th = this.tileHeight(ty);
      tile = new Uint8Array(tw * th);
      this.maskAlphaTiles.set(key, tile);
    }
    return tile;
  }

  /**
   * Returns the stroke mask alpha buffer for tile `(tx, ty)` if already allocated, without allocating.
   */
  getMaskTile(tx: number, ty: number): Uint8Array | undefined {
    return this.maskAlphaTiles.get(this.tileKey(tx, ty));
  }

  /**
   * Copies working RGBA pixels for `rect` into `out` (or a newly allocated buffer).
   * Falls back to pre-stroke tiles for any untouched tiles intersecting `rect`.
   */
  readWorkingRect(rect: Rect, out?: Uint8ClampedArray): Uint8ClampedArray {
    const { x: rx, y: ry, w: rw, h: rh } = rect;
    const dst = out ?? new Uint8ClampedArray(rw * rh * 4);
    if (rw <= 0 || rh <= 0 || this.width <= 0 || this.height <= 0) {
      return dst;
    }

    const x0 = Math.max(0, rx);
    const y0 = Math.max(0, ry);
    const x1 = Math.min(this.width, rx + rw);
    const y1 = Math.min(this.height, ry + rh);
    if (x0 >= x1 || y0 >= y1) {
      return dst;
    }

    const tileSize = this.tileSize;
    const minTx = Math.floor(x0 / tileSize);
    const maxTx = Math.floor((x1 - 1) / tileSize);
    const minTy = Math.floor(y0 / tileSize);
    const maxTy = Math.floor((y1 - 1) / tileSize);

    for (let ty = minTy; ty <= maxTy; ty++) {
      const tileY0 = ty * tileSize;
      const copyY0 = Math.max(y0, tileY0);
      const copyY1 = Math.min(y1, tileY0 + this.tileHeight(ty));

      for (let tx = minTx; tx <= maxTx; tx++) {
        const tileX0 = tx * tileSize;
        const tw = this.tileWidth(tx);
        const copyX0 = Math.max(x0, tileX0);
        const copyX1 = Math.min(x1, tileX0 + tw);
        const copyW = copyX1 - copyX0;
        const srcTile = this.getWorkingTile(tx, ty) ?? this.getPreStrokeTile(tx, ty);
        const localX = copyX0 - tileX0;
        const dstLocalX = copyX0 - rx;

        for (let y = copyY0; y < copyY1; y++) {
          const srcStart = ((y - tileY0) * tw + localX) * 4;
          const dstStart = ((y - ry) * rw + dstLocalX) * 4;
          dst.set(srcTile.subarray(srcStart, srcStart + copyW * 4), dstStart);
        }
      }
    }

    return dst;
  }

  get preStrokeTileCount(): number {
    return this.preStrokeTiles.size;
  }

  get workingTileCount(): number {
    return this.workingTiles.size;
  }

  get maskTileCount(): number {
    return this.maskAlphaTiles.size;
  }

  get allocatedBytes(): number {
    let total = 0;
    for (const t of this.preStrokeTiles.values()) total += t.byteLength;
    for (const t of this.workingTiles.values()) total += t.byteLength;
    for (const t of this.maskAlphaTiles.values()) total += t.byteLength;
    return total;
  }
}

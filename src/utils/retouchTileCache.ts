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

export interface RetouchTileDabOptions {
  dstX: number;
  dstY: number;
  radius: number;
  hardness: number;
  /** Brush opacity or strength in [0, 100]. */
  strength: number;
  /** Optional custom inclusive pixel bounds clamp. */
  minX?: number;
  maxX?: number;
  minY?: number;
  maxY?: number;
  /**
   * Optional hook invoked once at the start of each scanline `y` within a visited tile.
   * Useful for resetting per-row source tile caches without per-pixel overhead.
   */
  onRowStart?: (y: number) => void;
  /**
   * Optional per-pixel weight scale evaluated for each non-transparent destination pixel
   * inside the dab circle. Returning `<= 0` skips the pixel before falloff and mask updates.
   */
  getWeightScale?: (x: number, y: number) => number;
  /**
   * Writes blended RGB bytes into `workingTile` at `dstOff..dstOff + 2`.
   * Destination alpha (`workingTile[dstOff + 3]`) is preserved automatically by the traversal helper.
   */
  blendPixel: (
    baseTile: Uint8ClampedArray,
    workingTile: Uint8ClampedArray,
    dstOff: number,
    effectiveWeight: number,
    x: number,
    y: number
  ) => void;
}

/**
 * Shared sparse tile-cache dab traversal helper for retouch brushes (Clone Stamp, Dodge, Burn, Sponge).
 * Handles parameter clamping, destination/custom bounds clamping, circle-to-tile AABB culling,
 * smoothstep radial falloff, monotonic `maskAlpha` capping, lazy tile allocation,
 * destination alpha preservation, and dirty bounding box tracking.
 */
export function applyDabToTileCache(
  cache: RetouchTileCache,
  options: RetouchTileDabOptions
): Rect | null {
  const w = cache.width;
  const h = cache.height;
  const {
    dstX,
    dstY,
    radius,
    hardness,
    strength,
    minX: customMinX,
    maxX: customMaxX,
    minY: customMinY,
    maxY: customMaxY,
    onRowStart,
    getWeightScale,
    blendPixel
  } = options;

  if (w <= 0 || h <= 0 || radius <= 0 || strength <= 0) {
    return null;
  }

  const clampedHardness = Math.max(0, Math.min(100, hardness)) / 100;
  const clampedStrength = Math.max(0, Math.min(100, strength)) / 100;
  const r = Math.max(0.5, radius);
  const rSq = r * r;

  const minX =
    customMinX !== undefined
      ? Math.max(0, Math.floor(dstX - r), customMinX)
      : Math.max(0, Math.floor(dstX - r));
  const maxX =
    customMaxX !== undefined
      ? Math.min(w - 1, Math.ceil(dstX + r), customMaxX)
      : Math.min(w - 1, Math.ceil(dstX + r));
  const minY =
    customMinY !== undefined
      ? Math.max(0, Math.floor(dstY - r), customMinY)
      : Math.max(0, Math.floor(dstY - r));
  const maxY =
    customMaxY !== undefined
      ? Math.min(h - 1, Math.ceil(dstY + r), customMaxY)
      : Math.min(h - 1, Math.ceil(dstY + r));
  if (minX > maxX || minY > maxY) {
    return null;
  }

  const tileSize = cache.tileSize;
  const minDstTx = Math.floor(minX / tileSize);
  const maxDstTx = Math.floor(maxX / tileSize);
  const minDstTy = Math.floor(minY / tileSize);
  const maxDstTy = Math.floor(maxY / tileSize);

  let dirtyMinX = w;
  let dirtyMinY = h;
  let dirtyMaxX = -1;
  let dirtyMaxY = -1;

  for (let dstTy = minDstTy; dstTy <= maxDstTy; dstTy++) {
    const dstTileY0 = dstTy * tileSize;
    const dstTileH = cache.tileHeight(dstTy);
    const tileMinY = Math.max(minY, dstTileY0);
    const tileMaxY = Math.min(maxY, dstTileY0 + dstTileH - 1);

    for (let dstTx = minDstTx; dstTx <= maxDstTx; dstTx++) {
      const dstTileX0 = dstTx * tileSize;
      const dstTileW = cache.tileWidth(dstTx);
      const tileMinX = Math.max(minX, dstTileX0);
      const tileMaxX = Math.min(maxX, dstTileX0 + dstTileW - 1);

      // Skip tiles that do not intersect the dab circle
      const nearX = Math.max(tileMinX, Math.min(dstX, tileMaxX));
      const nearY = Math.max(tileMinY, Math.min(dstY, tileMaxY));
      const nearDx = nearX - dstX;
      const nearDy = nearY - dstY;
      if (nearDx * nearDx + nearDy * nearDy > rSq) {
        continue;
      }

      const baseTile = cache.getPreStrokeTile(dstTx, dstTy);
      let workingTile = cache.getWorkingTile(dstTx, dstTy);
      let maskTile = cache.getMaskTile(dstTx, dstTy);

      for (let y = tileMinY; y <= tileMaxY; y++) {
        const dy = y - dstY;
        const dySq = dy * dy;
        const dstLocalRow = (y - dstTileY0) * dstTileW;
        if (onRowStart) {
          onRowStart(y);
        }

        for (let x = tileMinX; x <= tileMaxX; x++) {
          const dx = x - dstX;
          const distSq = dx * dx + dySq;
          if (distSq > rSq) continue;

          const dstPix = dstLocalRow + (x - dstTileX0);
          const dstOff = dstPix * 4;
          const dstA = baseTile[dstOff + 3];
          if (dstA === 0) continue;

          let weightScale = 1;
          if (getWeightScale) {
            weightScale = getWeightScale(x, y);
            if (weightScale <= 0) continue;
          }

          const normDist = Math.sqrt(distSq) / r;
          let falloff = 1;
          if (normDist > clampedHardness) {
            const denom = Math.max(1e-5, 1 - clampedHardness);
            const t = Math.min(1, (normDist - clampedHardness) / denom);
            falloff = 1 - t * t * (3 - 2 * t);
          }

          const weight = getWeightScale
            ? falloff * clampedStrength * weightScale
            : falloff * clampedStrength;
          if (weight <= 0) continue;

          const nextMask = Math.round(weight * 255);
          const prevMask = maskTile ? maskTile[dstPix] : 0;
          if (nextMask <= prevMask) continue;

          if (!maskTile) {
            maskTile = cache.getOrCreateMaskTile(dstTx, dstTy);
          }
          if (!workingTile) {
            workingTile = cache.getOrCreateWorkingTile(dstTx, dstTy);
          }

          maskTile[dstPix] = nextMask;
          const effectiveW = nextMask / 255;
          blendPixel(baseTile, workingTile, dstOff, effectiveW, x, y);
          workingTile[dstOff + 3] = dstA;

          if (x < dirtyMinX) dirtyMinX = x;
          if (x > dirtyMaxX) dirtyMaxX = x;
          if (y < dirtyMinY) dirtyMinY = y;
          if (y > dirtyMaxY) dirtyMaxY = y;
        }
      }
    }
  }

  if (dirtyMaxX < dirtyMinX || dirtyMaxY < dirtyMinY) {
    return null;
  }
  return {
    x: dirtyMinX,
    y: dirtyMinY,
    w: dirtyMaxX - dirtyMinX + 1,
    h: dirtyMaxY - dirtyMinY + 1
  };
}

export interface RetouchStrokeSegmentOptions {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  brushDiameter: number;
  applyDab: (cx: number, cy: number, radius: number) => Rect | null;
}

/**
 * Shared stroke-segment interpolation helper for sparse `RetouchTileCache` brushes.
 * Steps from `(x0, y0)` to `(x1, y1)` using `step = Math.max(1, radius * 0.28)` and returns
 * the union dirty bounding rectangle across all applied dabs, or `null` if no pixel changed.
 */
export function applyStrokeSegmentToTileCache(
  cache: RetouchTileCache,
  options: RetouchStrokeSegmentOptions
): Rect | null {
  const { x0, y0, x1, y1, brushDiameter, applyDab } = options;
  const radius = Math.max(0.5, brushDiameter / 2);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(1, radius * 0.28);
  const steps = Math.max(1, Math.ceil(dist / step));

  let minX = cache.width;
  let minY = cache.height;
  let maxX = -1;
  let maxY = -1;

  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 1 : i / steps;
    const cx = x0 + dx * t;
    const cy = y0 + dy * t;
    const dirty = applyDab(cx, cy, radius);
    if (dirty) {
      if (dirty.x < minX) minX = dirty.x;
      if (dirty.y < minY) minY = dirty.y;
      if (dirty.x + dirty.w - 1 > maxX) maxX = dirty.x + dirty.w - 1;
      if (dirty.y + dirty.h - 1 > maxY) maxY = dirty.y + dirty.h - 1;
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}
